/**
 * Bulk row UPSERT for the device-sync apply — the same statement Drizzle emits, prepared ONCE per
 * table instead of rebuilt per row.
 *
 * WHY THIS EXISTS. `applyMergedSnapshot` (`sync-devices.ts`) upserts the WHOLE union row-by-row
 * through Drizzle:
 *
 *     for (const p of merged.people)
 *       db.insert(people).values(p).onConflictDoUpdate({ target: people.id, set: p }).run();
 *
 * Drizzle's expo-sqlite session does `client.prepareSync(sql)` + `stmt.executeSync(params)` per call
 * (see `drizzle-orm/expo-sqlite/session.js`), so every one of those iterations rebuilds the query AST,
 * re-serializes an identical ~44-column SQL string, and re-prepares it. On a production snapshot
 * (4,679 people · 8,368 touchpoints · 8,542 contact points · 1,951 tags ≈ 24k rows) that is ~6.9s of
 * pure JS — measured against a real phone backup with the native driver stubbed out, so it is query
 * BUILDING alone, before a single byte is written. It all runs inside one `withTransactionSync`, which
 * is why a sync freezes the UI: the JS thread cannot service a tab tap for the whole stretch.
 *
 * The SQL is identical for every row of a table that carries the same COLUMNS, so this module
 * generates it once per (table, column-presence) shape, prepares it once, and then only binds
 * parameters per row. Same statement, same parameters, same order, same transaction — the saving is
 * purely the work Drizzle repeats.
 *
 * BIT-FOR-BIT EQUIVALENCE. Sync merge semantics are load-bearing, so this does not invent SQL: it
 * reproduces Drizzle's exact output, including the two subtleties that matter when a peer's row is
 * missing a column this device has (an older desktop that predates it):
 *
 *   - INSERT always lists EVERY schema column. An absent column with a `.default()` binds that default
 *     as a parameter; an absent column WITHOUT one is emitted as an inline `null` literal (no param).
 *   - `DO UPDATE SET` lists ONLY the columns actually present on the row — so a column the peer omitted
 *     keeps this device's existing value on conflict instead of being reset. Using `excluded.<col>`
 *     here (the obvious "one statement for the whole table" shortcut) would silently overwrite those
 *     columns with defaults, quietly corrupting rows on every sync with an older peer.
 *
 * `snapshot-upsert.test.ts` asserts the generated `{ sql, params }` deep-equals Drizzle's own
 * `.toSQL()` for every synced table across randomized column-presence masks, so a Drizzle upgrade that
 * changed its emitted SQL would fail loudly rather than diverge in production.
 */

import { getTableColumns, getTableName, type Column, type Table } from 'drizzle-orm';

/** The minimal `expo-sqlite` surface used here — also satisfied by the desktop's sql.js client. */
export type PreparedClient = {
  prepareSync: (sql: string) => {
    executeSync: (params: unknown[]) => unknown;
    finalizeSync?: () => void;
  };
};

/** One schema column, flattened to what statement generation needs. */
type ColumnPlan = {
  /** JS property name on the row object (camelCase). */
  key: string;
  /** SQL column name (snake_case). */
  name: string;
  /** True when the column declares a literal `.default(...)`. */
  hasDefault: boolean;
  /** The literal default value, bound as a parameter when the row omits the column. */
  defaultValue: unknown;
};

/** A prepared statement plus the columns whose values it binds, in bind order. */
type ShapedStatement = {
  sql: string;
  statement: { executeSync: (params: unknown[]) => unknown; finalizeSync?: () => void };
  /** Columns contributing a parameter to the VALUES clause, in column order. */
  valueColumns: ColumnPlan[];
  /** Columns contributing a parameter to the DO UPDATE SET clause, in column order. */
  setColumns: ColumnPlan[];
};

const columnPlanCache = new WeakMap<Table, ColumnPlan[]>();

/**
 * The table's columns in DECLARATION order — the order Drizzle emits them in. `getTableColumns`
 * preserves the object key order of the `sqliteTable({...})` definition, which is what Drizzle's own
 * insert builder iterates, so the two stay aligned by construction.
 */
function columnPlans(table: Table): ColumnPlan[] {
  const cached = columnPlanCache.get(table);
  if (cached) return cached;
  const plans = Object.entries(getTableColumns(table)).map(([key, column]) => {
    const col = column as Column;
    return {
      key,
      name: col.name,
      hasDefault: col.hasDefault === true,
      defaultValue: (col as unknown as { default: unknown }).default,
    };
  });
  columnPlanCache.set(table, plans);
  return plans;
}

/**
 * True when every defaulted column exposes a reproducible LITERAL default. A column declared with
 * `$defaultFn`/`sql\`…\`` reports `hasDefault` but carries no literal value, and Drizzle would emit
 * something this generator can't mirror — so callers fall back to Drizzle rather than guess. No column
 * in the synced schema does this today; the guard exists so adding one degrades safely instead of
 * writing wrong data.
 */
function isReproducible(plans: ColumnPlan[]): boolean {
  return plans.every((p) => !p.hasDefault || p.defaultValue !== undefined);
}

/**
 * Build the INSERT … ON CONFLICT DO UPDATE statement for one column-presence shape, mirroring
 * Drizzle's formatting exactly (lowercase keywords, double-quoted identifiers, table-qualified
 * conflict target). `present` marks the columns the row actually carries.
 */
export function buildUpsertSql(
  table: Table,
  conflictColumnName: string,
  present: (plan: ColumnPlan, index: number) => boolean,
): { sql: string; valueColumns: ColumnPlan[]; setColumns: ColumnPlan[] } {
  const tableName = getTableName(table);
  const plans = columnPlans(table);
  const valueColumns: ColumnPlan[] = [];
  const setColumns: ColumnPlan[] = [];
  const valueParts: string[] = [];

  for (const [index, plan] of plans.entries()) {
    if (present(plan, index)) {
      valueParts.push('?');
      valueColumns.push(plan);
      setColumns.push(plan);
    } else if (plan.hasDefault) {
      // Drizzle binds the declared default as a parameter rather than inlining it.
      valueParts.push('?');
      valueColumns.push(plan);
    } else {
      // No value and no default → an inline null literal, contributing no parameter.
      valueParts.push('null');
    }
  }

  const columnList = plans.map((p) => `"${p.name}"`).join(', ');
  const setList = setColumns.map((p) => `"${p.name}" = ?`).join(', ');
  const sql =
    `insert into "${tableName}" (${columnList}) values (${valueParts.join(', ')}) ` +
    `on conflict ("${tableName}"."${conflictColumnName}") do update set ${setList}`;

  return { sql, valueColumns, setColumns };
}

/** Bind order for one row: the VALUES parameters, then the DO UPDATE SET parameters. */
export function buildUpsertParams(
  row: Record<string, unknown>,
  valueColumns: ColumnPlan[],
  setColumns: ColumnPlan[],
): unknown[] {
  const params: unknown[] = [];
  for (const plan of valueColumns) {
    params.push(plan.key in row && row[plan.key] !== undefined ? row[plan.key] : plan.defaultValue);
  }
  for (const plan of setColumns) params.push(row[plan.key]);
  return params;
}

/**
 * The `{ sql, params }` this module would run for one row — the shape Drizzle's `.toSQL()` returns, so
 * the equivalence test can compare them directly. Not used on the hot path (which reuses a prepared
 * statement across rows); exported for the test and for debugging.
 */
export function planUpsert(
  table: Table,
  conflictColumnName: string,
  row: Record<string, unknown>,
): { sql: string; params: unknown[] } {
  const present = (plan: ColumnPlan) => plan.key in row && row[plan.key] !== undefined;
  const { sql, valueColumns, setColumns } = buildUpsertSql(table, conflictColumnName, present);
  return { sql, params: buildUpsertParams(row, valueColumns, setColumns) };
}

/**
 * Upsert every row of one table through a per-shape prepared statement.
 *
 * Rows are grouped by which columns they carry; in practice a snapshot yields ONE shape per table (all
 * rows come from the same schema), so this prepares a single statement and binds ~4,700 parameter sets
 * against it. A mixed snapshot (rows from peers at different schema versions) simply prepares one
 * statement per distinct shape — still a handful, never one per row.
 *
 * Returns false WITHOUT writing anything when the table's defaults can't be reproduced faithfully (see
 * {@link isReproducible}), so the caller can fall back to Drizzle for that table. Must be called inside
 * the caller's transaction; statements are finalized before returning.
 */
export function upsertRows(
  client: PreparedClient,
  table: Table,
  conflictColumnName: string,
  rows: readonly Record<string, unknown>[],
): boolean {
  const plans = columnPlans(table);
  if (!isReproducible(plans)) return false;
  if (rows.length === 0) return true;

  const byShape = new Map<string, ShapedStatement>();
  try {
    for (const row of rows) {
      // Shape key: one character per column, so rows sharing a shape share a statement. Cheap to
      // build and stable across rows regardless of key insertion order.
      let shapeKey = '';
      for (const plan of plans) {
        shapeKey += plan.key in row && row[plan.key] !== undefined ? '1' : '0';
      }

      let shaped = byShape.get(shapeKey);
      if (!shaped) {
        const key = shapeKey;
        const { sql, valueColumns, setColumns } = buildUpsertSql(
          table,
          conflictColumnName,
          (_plan, index) => key[index] === '1',
        );
        // A row carrying no columns at all would produce `do update set ` — invalid SQL, and something
        // Drizzle would choke on too. Hand the whole table back to the Drizzle path instead.
        if (setColumns.length === 0) return false;
        shaped = { sql, statement: client.prepareSync(sql), valueColumns, setColumns };
        byShape.set(shapeKey, shaped);
      }

      shaped.statement.executeSync(buildUpsertParams(row, shaped.valueColumns, shaped.setColumns));
    }
  } finally {
    for (const shaped of byShape.values()) {
      try {
        shaped.statement.finalizeSync?.();
      } catch {
        // A statement the driver already reclaimed — nothing to release.
      }
    }
  }
  return true;
}
