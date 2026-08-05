/**
 * @jest-environment node
 */
/// <reference types="jest" />
/// <reference types="node" />

/**
 * END-TO-END equivalence for the fast snapshot applier: write the SAME merged snapshot into two REAL
 * SQLite databases — one through the original per-row Drizzle upsert loop, one through
 * `upsertRows` — and assert the resulting databases are byte-identical, table by table and row by row.
 *
 * `snapshot-upsert.test.ts` proves the generated SQL string matches Drizzle's. This proves what
 * actually lands on disk matches, which is the property device sync depends on. It runs against a real
 * phone backup from `~/Library/Application Support/Dunbar/backups/phone-*.sqlite` when one is present
 * (production row shapes, including columns older desktops never wrote), and falls back to a
 * synthesized snapshot with the same mixed-presence characteristics elsewhere, so it is meaningful in
 * CI too.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { getTableColumns, type Column } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/expo-sqlite/driver';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from '@/data/ddl';
import * as schema from '@/data/schema';
import { createSqlJsClient, type SqlJsClient } from '@/data/sqljs-driver';

import { upsertRows, type PreparedClient } from './snapshot-upsert';

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

const BACKUP_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'Dunbar', 'backups');

/** The tables device sync writes, with the conflict target `applyMergedSnapshot` uses. */
const TABLES = [
  { field: 'people', sqlName: 'people', table: schema.people, conflict: 'id', column: schema.people.id },
  {
    field: 'suppressed',
    sqlName: 'suppressed_identities',
    table: schema.suppressedIdentities,
    conflict: 'key',
    column: schema.suppressedIdentities.key,
  },
  {
    field: 'touchpoints',
    sqlName: 'touchpoints',
    table: schema.touchpoints,
    conflict: 'id',
    column: schema.touchpoints.id,
  },
  { field: 'circles', sqlName: 'circles', table: schema.circles, conflict: 'key', column: schema.circles.key },
  { field: 'settings', sqlName: 'settings', table: schema.settings, conflict: 'key', column: schema.settings.key },
  {
    field: 'contactPoints',
    sqlName: 'contact_points',
    table: schema.contactPoints,
    conflict: 'id',
    column: schema.contactPoints.id,
  },
  {
    field: 'relationships',
    sqlName: 'relationships',
    table: schema.relationships,
    conflict: 'id',
    column: schema.relationships.id,
  },
  {
    field: 'personTags',
    sqlName: 'person_tags',
    table: schema.personTags,
    conflict: 'id',
    column: schema.personTags.id,
  },
] as const;

type Snapshot = Record<string, Record<string, unknown>[]>;

const toCamel = (s: string): string => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** The newest real phone backup, if this machine has one. */
function findPhoneBackup(): string | null {
  try {
    const files = fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.startsWith('phone-') && f.endsWith('.sqlite'))
      .sort();
    return files.length ? path.join(BACKUP_DIR, files[files.length - 1]) : null;
  } catch {
    return null;
  }
}

/**
 * Rows per table kept from a real backup. Equivalence is a PER-ROW property — what varies between
 * rows is which columns they carry, and a few hundred production rows cover every shape a table has —
 * so sampling keeps the two in-memory sql.js databases within the asm build's heap while losing no
 * signal. Full-scale behaviour is covered by the benchmark, not by this test.
 */
const SAMPLE_PER_TABLE = 250;

/** Evenly spread `limit` rows across the table so late rows aren't systematically excluded. */
function sample<T>(rows: T[], limit: number): T[] {
  if (rows.length <= limit) return rows;
  const stride = rows.length / limit;
  return Array.from({ length: limit }, (_, i) => rows[Math.floor(i * stride)]);
}

/** Read a real backup into the camelCase row arrays `readLocalSnapshot()` produces. */
function snapshotFromBackup(SQL: SqlJsStatic, file: string): Snapshot {
  const db = new SQL.Database(new Uint8Array(fs.readFileSync(file)));
  const snapshot: Snapshot = {};
  for (const { field, sqlName } of TABLES) {
    let result;
    try {
      result = db.exec(`SELECT * FROM ${sqlName}`);
    } catch {
      snapshot[field] = [];
      continue;
    }
    if (!result.length) {
      snapshot[field] = [];
      continue;
    }
    const { columns, values } = result[0];
    const keys = columns.map(toCamel);
    snapshot[field] = sample(values, SAMPLE_PER_TABLE).map((row) => {
      const obj: Record<string, unknown> = {};
      for (let i = 0; i < keys.length; i += 1) obj[keys[i]] = row[i];
      return obj;
    });
  }
  db.close();
  return snapshot;
}

/**
 * A synthesized stand-in with the characteristic that actually stresses the generator: rows carrying
 * DIFFERENT subsets of columns, the way a peer at an older schema version sends them.
 */
function synthesizedSnapshot(): Snapshot {
  const random = (() => {
    let state = 987654321;
    return () => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return state / 0x7fffffff;
    };
  })();

  const snapshot: Snapshot = {};
  for (const { field, table, conflict } of TABLES) {
    const columns = Object.entries(table as unknown as Record<string, { name?: string }>).filter(
      ([, c]) => typeof c?.name === 'string',
    );
    snapshot[field] = Array.from({ length: 120 }, (_, i) => {
      const row: Record<string, unknown> = {};
      for (const [key, column] of columns) {
        if (key !== conflict && random() > 0.65) continue;
        const name = column.name as string;
        if (key === conflict) row[key] = `${field}-${i}`;
        else if (name.endsWith('_at') || name.endsWith('_count') || name.endsWith('_days') || name === 'position')
          row[key] = i;
        else row[key] = random() > 0.9 ? null : `${name}-${i}`;
      }
      return row;
    });
  }
  return snapshot;
}

/** Every row of every synced table, ordered deterministically, for a whole-database comparison. */
function dumpDatabase(client: SqlJsClient): Record<string, unknown[]> {
  const dump: Record<string, unknown[]> = {};
  for (const { sqlName, conflict } of TABLES) {
    const orderBy = conflict === 'key' ? 'key' : 'id';
    dump[sqlName] = client.getAllSync(`SELECT * FROM ${sqlName} ORDER BY ${orderBy}`, []) as unknown[];
  }
  return dump;
}

let SQL: SqlJsStatic;
let snapshot: Snapshot;
let source: string;

beforeAll(async () => {
  SQL = await initSqlJs();
  const backup = findPhoneBackup();
  if (backup) {
    snapshot = snapshotFromBackup(SQL, backup);
    source = `real backup ${path.basename(backup)}`;
  } else {
    snapshot = synthesizedSnapshot();
    source = 'synthesized snapshot (no local phone backup found)';
  }
}, 120_000);

/** SQLite storage class for a Drizzle column, for the migration pass below. */
function sqlTypeOf(column: Column): string {
  if (column.columnType === 'SQLiteInteger') return 'INTEGER';
  if (column.columnType === 'SQLiteReal') return 'REAL';
  if (column.columnType === 'SQLiteBlob' || column.columnType === 'SQLiteBlobBuffer') return 'BLOB';
  return 'TEXT';
}

/**
 * Bring the freshly-created database up to the CURRENT schema.
 *
 * `DDL` is the original table definition; production reaches today's shape by running it and then a
 * list of `ensureColumn(...)` migrations in `createSchema()` (which needs a native `expoDb` we don't
 * have here). Deriving the missing columns from Drizzle's own metadata gets the same result and stays
 * correct automatically as columns are added.
 */
function alignSchemaToDrizzle(client: SqlJsClient): void {
  for (const { sqlName, table } of TABLES) {
    const existing = new Set(
      (client.getAllSync(`PRAGMA table_info(${sqlName})`, []) as { name: string }[]).map((r) => r.name),
    );
    for (const column of Object.values(getTableColumns(table)) as Column[]) {
      if (existing.has(column.name)) continue;
      const def = (column as unknown as { default: unknown }).default;
      const suffix =
        column.hasDefault && def !== undefined
          ? ` NOT NULL DEFAULT ${typeof def === 'string' ? `'${def}'` : String(def)}`
          : '';
      client.execSync(`ALTER TABLE ${sqlName} ADD COLUMN ${column.name} ${sqlTypeOf(column)}${suffix}`);
    }
  }
}

// sql.js runs on ONE shared WASM heap for the whole file, and an unclosed database is never reclaimed
// — four tests' worth of leaked in-memory databases exhausts the asm build. Track and close them.
const openClients: SqlJsClient[] = [];

function freshClient(): SqlJsClient {
  const client = createSqlJsClient(SQL, null);
  client.execSync(DDL);
  alignSchemaToDrizzle(client);
  openClients.push(client);
  return client;
}

afterEach(() => {
  while (openClients.length) openClients.pop()?.closeSync();
});

describe('snapshot apply — Drizzle vs prepared-statement equivalence', () => {
  it('should produce an IDENTICAL database to the per-row Drizzle loop', () => {
    const viaDrizzleClient = freshClient();
    const viaUpsertClient = freshClient();
    const database = drizzle(viaDrizzleClient as never, { schema });

    // BEFORE: the original apply — one Drizzle query built, serialized and prepared per row.
    viaDrizzleClient.withTransactionSync(() => {
      for (const { field, table, column } of TABLES) {
        for (const row of snapshot[field] ?? []) {
          database
            .insert(table as never)
            .values(row as never)
            .onConflictDoUpdate({ target: column as never, set: row as never })
            .run();
        }
      }
    });

    // AFTER: one prepared statement per column shape, parameters bound per row.
    viaUpsertClient.withTransactionSync(() => {
      for (const { field, table, conflict } of TABLES) {
        const applied = upsertRows(
          viaUpsertClient as unknown as PreparedClient,
          table,
          conflict,
          snapshot[field] ?? [],
        );
        expect(applied).toBe(true);
      }
    });

    const expected = dumpDatabase(viaDrizzleClient);
    const actual = dumpDatabase(viaUpsertClient);

    expect(actual).toEqual(expected);
  }, 600_000);

  it('should stay identical when the SAME snapshot is applied twice (upsert idempotence)', () => {
    // Sync re-applies overlapping rows constantly; a second pass must be a no-op on both paths.
    const viaDrizzleClient = freshClient();
    const viaUpsertClient = freshClient();
    const database = drizzle(viaDrizzleClient as never, { schema });
    // Two passes over two databases doubles the row count, and Drizzle's session leaks a prepared
    // statement per row (it never finalizes them), so this pass runs on a smaller slice.
    const rowsFor = (field: string) => sample(snapshot[field] ?? [], 60);

    for (let pass = 0; pass < 2; pass += 1) {
      viaDrizzleClient.withTransactionSync(() => {
        for (const { field, table, column } of TABLES) {
          for (const row of rowsFor(field)) {
            database
              .insert(table as never)
              .values(row as never)
              .onConflictDoUpdate({ target: column as never, set: row as never })
              .run();
          }
        }
      });
      viaUpsertClient.withTransactionSync(() => {
        for (const { field, table, conflict } of TABLES) {
          upsertRows(viaUpsertClient as unknown as PreparedClient, table, conflict, rowsFor(field));
        }
      });
    }

    expect(dumpDatabase(viaUpsertClient)).toEqual(dumpDatabase(viaDrizzleClient));
  }, 600_000);

  it('should agree with Drizzle when a peer row OMITS columns this device already has', () => {
    // The case that would break an `excluded.*` shortcut: an older peer re-sends a row without the
    // columns it never knew about. Both paths must leave this device's existing values intact.
    const viaDrizzleClient = freshClient();
    const viaUpsertClient = freshClient();
    const database = drizzle(viaDrizzleClient as never, { schema });

    const full = { key: 'work', label: 'Work', shortLabel: 'WK', position: 3, cadenceDays: 30, createdAt: 10, deletedAt: 99 };
    const fromOlderPeer = { key: 'work', label: 'Work (renamed)', shortLabel: 'WK', position: 3, cadenceDays: 30, createdAt: 10 };

    for (const row of [full, fromOlderPeer]) {
      database.insert(schema.circles).values(row).onConflictDoUpdate({ target: schema.circles.key, set: row }).run();
      upsertRows(viaUpsertClient as unknown as PreparedClient, schema.circles, 'key', [row]);
    }

    const expected = dumpDatabase(viaDrizzleClient).circles;
    const actual = dumpDatabase(viaUpsertClient).circles;

    expect(actual).toEqual(expected);
    // Both must have PRESERVED the tombstone the older peer's row didn't mention.
    expect((actual[0] as { deleted_at: number }).deleted_at).toBe(99);
  });

  it('should have run against production-shaped data when a phone backup is available', () => {
    // Not an assertion about the machine — a visible record in the report of WHICH fixture ran.
    console.log(`[equivalence] fixture: ${source}`);

    expect(snapshot.people.length).toBeGreaterThan(0);
  });
});
