import { getTableColumns } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/expo-sqlite/driver';

import * as schema from '@/data/schema';

import { planUpsert, upsertRows, type PreparedClient } from './snapshot-upsert';

// The generator reads Drizzle's own column metadata, which pulls in the schema module; the repository
// side of that graph opens the SQLite-backed db at load time (no native binding under Jest). Stub it
// to the web/no-db shape, matching db-merge.test.ts.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// A client that satisfies the Drizzle expo-sqlite session surface without executing anything, so the
// reference query can be built (and `.toSQL()` read) with no native driver present.
const inertClient = {
  prepareSync: () => ({ executeSync: () => ({}), finalizeSync: () => {} }),
  runSync: () => ({}),
  getAllSync: () => [],
  execSync: () => {},
};
const referenceDb = drizzle(inertClient as never, { schema });

/** Every table the device-sync snapshot upserts, with the conflict target `applyMergedSnapshot` uses. */
const SYNCED_TABLES = [
  { name: 'people', table: schema.people, conflict: 'id', column: schema.people.id },
  {
    name: 'suppressedIdentities',
    table: schema.suppressedIdentities,
    conflict: 'key',
    column: schema.suppressedIdentities.key,
  },
  { name: 'touchpoints', table: schema.touchpoints, conflict: 'id', column: schema.touchpoints.id },
  { name: 'circles', table: schema.circles, conflict: 'key', column: schema.circles.key },
  { name: 'settings', table: schema.settings, conflict: 'key', column: schema.settings.key },
  { name: 'contactPoints', table: schema.contactPoints, conflict: 'id', column: schema.contactPoints.id },
  { name: 'relationships', table: schema.relationships, conflict: 'id', column: schema.relationships.id },
  { name: 'personTags', table: schema.personTags, conflict: 'id', column: schema.personTags.id },
  { name: 'sharedCircles', table: schema.sharedCircles, conflict: 'id', column: schema.sharedCircles.id },
  {
    name: 'sharedCircleMembers',
    table: schema.sharedCircleMembers,
    conflict: 'id',
    column: schema.sharedCircleMembers.id,
  },
] as const;

/** What Drizzle itself emits for `insert().values(row).onConflictDoUpdate({ target, set: row })`. */
function drizzleReference(
  table: (typeof SYNCED_TABLES)[number]['table'],
  column: (typeof SYNCED_TABLES)[number]['column'],
  row: Record<string, unknown>,
): { sql: string; params: unknown[] } {
  const query = referenceDb
    .insert(table as never)
    .values(row as never)
    .onConflictDoUpdate({ target: column as never, set: row as never });
  const { sql, params } = query.toSQL();
  return { sql, params: params as unknown[] };
}

/** A deterministic pseudo-random generator so a failure is always reproducible. */
function makeRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

/** A plausible value for a column, varied by index so params are distinguishable in a diff. */
function sampleValue(columnName: string, index: number): unknown {
  if (columnName.endsWith('_at') || columnName.startsWith('birthday_')) return 1_700_000_000_000 + index;
  if (columnName === 'position' || columnName.endsWith('_days') || columnName.endsWith('_count')) return index;
  if (columnName === 'lat' || columnName === 'lng') return index / 7;
  return `v${index}`;
}

describe('buildUpsertSql / planUpsert', () => {
  it.each(SYNCED_TABLES.map((t) => [t.name, t] as const))(
    'should emit exactly what Drizzle emits for a FULL %s row',
    (_name, entry) => {
      const row: Record<string, unknown> = {};
      for (const [key, column] of Object.entries(getTableColumns(entry.table))) {
        row[key] = sampleValue(column.name, key.length);
      }

      const generated = planUpsert(entry.table, entry.conflict, row);
      const reference = drizzleReference(entry.table, entry.column, row);

      expect(generated.sql).toBe(reference.sql);
      expect(generated.params).toEqual(reference.params);
    },
  );

  it.each(SYNCED_TABLES.map((t) => [t.name, t] as const))(
    'should match Drizzle across randomized column-presence masks for %s',
    (_name, entry) => {
      // A peer at an older schema version sends rows MISSING columns this device has. The insert must
      // still list every column (defaults bound, others inline null) while `do update set` covers only
      // the present ones — the subtlety that makes an `excluded.*` shortcut wrong.
      const random = makeRandom(entry.name.length * 7919 + 13);
      const columns = Object.entries(getTableColumns(entry.table));

      const mismatches: string[] = [];
      for (let round = 0; round < 60; round += 1) {
        const row: Record<string, unknown> = {};
        for (const [key, column] of columns) {
          // Always carry the conflict key — a row without its primary key is not a thing the merge
          // produces, and neither generator emits valid SQL for it.
          if (key === entry.conflict || random() > 0.4) {
            row[key] = random() > 0.85 ? null : sampleValue(column.name, round);
          }
        }

        const generated = planUpsert(entry.table, entry.conflict, row);
        const reference = drizzleReference(entry.table, entry.column, row);
        if (generated.sql !== reference.sql) {
          mismatches.push(`round ${round} SQL:\n  got ${generated.sql}\n  exp ${reference.sql}`);
        }
        if (JSON.stringify(generated.params) !== JSON.stringify(reference.params)) {
          mismatches.push(
            `round ${round} params:\n  got ${JSON.stringify(generated.params)}\n  exp ${JSON.stringify(reference.params)}`,
          );
        }
      }

      expect(mismatches).toEqual([]);
    },
  );

  it('should bind a declared default when the row omits that column', () => {
    // `people.source` is `.notNull().default('seed')`; `people.email` is nullable with no default.
    const row = { id: 'p1', name: 'A', initials: 'A', circle: 'inner', cadence: 'weekly', lastContactAt: 1, createdAt: 2 };

    const { sql, params } = planUpsert(schema.people, 'id', row);

    expect(params).toContain('seed');
    expect(sql).toContain('"email"');
  });

  it('should leave an omitted column OUT of the conflict update so a peer cannot reset it', () => {
    // The core non-destructiveness guarantee: an older peer that never heard of `deletedAt` must not
    // wipe this device's tombstone when its row upserts over ours.
    const partial = { key: 'c1', label: 'Inner', shortLabel: 'IN', position: 0, cadenceDays: 7, createdAt: 1 };

    const { sql } = planUpsert(schema.circles, 'key', partial);
    const updateClause = sql.slice(sql.indexOf('do update set'));

    expect(updateClause).not.toContain('"deleted_at"');
  });
});

describe('upsertRows', () => {
  it('should prepare ONE statement for many rows of the same shape', () => {
    const prepared: string[] = [];
    const executions: unknown[][] = [];
    const client: PreparedClient = {
      prepareSync: (sql) => {
        prepared.push(sql);
        return { executeSync: (params) => executions.push(params as unknown[]), finalizeSync: () => {} };
      },
    };
    const rows = Array.from({ length: 500 }, (_, i) => ({ key: `k${i}`, value: `v${i}` }));

    const ok = upsertRows(client, schema.settings, 'key', rows);

    expect(ok).toBe(true);
    expect(prepared).toHaveLength(1);
    expect(executions).toHaveLength(500);
  });

  it('should prepare one statement PER distinct column shape', () => {
    const prepared: string[] = [];
    const client: PreparedClient = {
      prepareSync: (sql) => {
        prepared.push(sql);
        return { executeSync: () => undefined, finalizeSync: () => {} };
      },
    };
    // Two shapes: a full circle row, and one from a peer that predates `deletedAt`.
    const rows = [
      { key: 'a', label: 'A', shortLabel: 'A', position: 0, cadenceDays: 7, createdAt: 1, deletedAt: 5 },
      { key: 'b', label: 'B', shortLabel: 'B', position: 1, cadenceDays: 7, createdAt: 1 },
      { key: 'c', label: 'C', shortLabel: 'C', position: 2, cadenceDays: 7, createdAt: 1 },
    ];

    upsertRows(client, schema.circles, 'key', rows);

    expect(prepared).toHaveLength(2);
  });

  it('should execute rows in the order given so ordering-dependent writes are unchanged', () => {
    const executions: unknown[][] = [];
    const client: PreparedClient = {
      prepareSync: () => ({
        executeSync: (params) => executions.push(params as unknown[]),
        finalizeSync: () => {},
      }),
    };
    const rows = [
      { key: 'first', value: '1' },
      { key: 'second', value: '2' },
      { key: 'third', value: '3' },
    ];

    upsertRows(client, schema.settings, 'key', rows);
    const boundKeys = executions.map((params) => params[0]);

    expect(boundKeys).toEqual(['first', 'second', 'third']);
  });

  it('should finalize every prepared statement even when a write throws', () => {
    let finalized = 0;
    const client: PreparedClient = {
      prepareSync: () => ({
        executeSync: () => {
          throw new Error('disk full');
        },
        finalizeSync: () => {
          finalized += 1;
        },
      }),
    };

    const run = () => upsertRows(client, schema.settings, 'key', [{ key: 'k', value: 'v' }]);

    expect(run).toThrow('disk full');
    expect(finalized).toBe(1);
  });

  it('should be a no-op for an empty row list', () => {
    let prepareCalls = 0;
    const client: PreparedClient = {
      prepareSync: () => {
        prepareCalls += 1;
        return { executeSync: () => undefined, finalizeSync: () => {} };
      },
    };

    const ok = upsertRows(client, schema.settings, 'key', []);

    expect(ok).toBe(true);
    expect(prepareCalls).toBe(0);
  });
});
