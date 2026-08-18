/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * The settings slice of `repository.ts`, against a REAL SQLite.
 *
 * Mirrors `repository.relationships.test.ts`: mocks `@/data/db` to a live sql.js-backed
 * Drizzle instance (the adapter the desktop shell runs) in a Node env so sql.js can load
 * its engine from disk. Reading/writing settings — and, crucially, bumping the reactive
 * store version so `useSetting` readers re-read — IS database behaviour the null-db stub
 * in `repository.test.ts` can't exercise.
 *
 * Regression: on web/desktop there is no native SQLite change listener
 * (`native-sqlite.web.ts` stubs it out), so a settings write only invalidates the
 * reactive store if `setSetting` bumps the version itself. Without that bump the
 * Today ▸ Birthdays gate never re-reads and birthday cards linger after the toggle
 * flips off (the reported bug).
 */

import { drizzle } from 'drizzle-orm/expo-sqlite';
import { getTableColumns, getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';
import { deleteSetting, getSetting, setSetting } from './repository';
import { getVersion } from './store';

// Live bindings so the mocked module hands out whichever database the current test built.
let mockClient: SqlJsClient | null = null;
let mockDrizzle: ReturnType<typeof drizzle> | null = null;
jest.mock('@/data/db', () => ({
  get db() {
    return mockDrizzle;
  },
  get expoDb() {
    return mockClient;
  },
  get hasDatabase() {
    return !!mockDrizzle;
  },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

let SQL: SqlJsStatic;

beforeAll(async () => {
  SQL = await initSqlJs();
});

/**
 * `DDL` is the ORIGINAL schema; columns added since arrive through `createSchema`'s
 * `ensureColumn` migrations (in the mocked `@/data/db`). Diff the Drizzle table
 * definitions against what DDL created so the fixture can't drift (same approach as
 * repository.relationships.test.ts).
 */
function migrateToCurrentSchema(client: SqlJsClient): void {
  for (const table of Object.values(schema)) {
    if (!is(table, SQLiteTable)) continue;
    const name = getTableName(table);
    const existing = new Set(
      client.getAllSync<{ name: string }>(`PRAGMA table_info(${name})`).map((c) => c.name),
    );
    for (const column of Object.values(getTableColumns(table))) {
      if (existing.has(column.name)) continue;
      const literal = typeof column.default === 'string' ? `'${column.default}'` : column.default;
      const constraint = column.hasDefault ? ` NOT NULL DEFAULT ${literal}` : '';
      client.execSync(
        `ALTER TABLE ${name} ADD COLUMN ${column.name} ${column.getSQLType()}${
          column.notNull ? constraint : ''
        }`,
      );
    }
  }
}

beforeEach(() => {
  mockClient = createSqlJsClient(SQL, null);
  mockClient.execSync(DDL);
  migrateToCurrentSchema(mockClient);
  mockDrizzle = drizzle(mockClient as never, { schema });
});

afterEach(() => {
  jest.resetModules();
  mockClient = null;
  mockDrizzle = null;
});

const KEY = 'birthday_reminders_enabled';

/**
 * SQLite's connection-level row-change count — the same thing the native `onDatabaseChange` update hook
 * fires on. Lets a test assert that a write was genuinely ELIDED rather than merely idempotent in effect.
 */
function totalChanges(): number {
  return mockClient?.getFirstSync<{ n: number }>('SELECT total_changes() AS n')?.n ?? -1;
}

describe('setSetting / getSetting', () => {
  it('should persist a value that getSetting reads back', async () => {
    await setSetting(KEY, '0');

    const stored = await getSetting(KEY);

    expect(stored).toBe('0');
  });

  it('should overwrite an existing value on conflict', async () => {
    await setSetting(KEY, '1');
    await setSetting(KEY, '0');

    const stored = await getSetting(KEY);

    expect(stored).toBe('0');
  });

  it('should bump the store version so reactive useSetting readers re-read (Today ▸ Birthdays gate)', async () => {
    const before = getVersion();

    await setSetting(KEY, '0');

    const after = getVersion();

    expect(after).toBeGreaterThan(before);
  });

  it('should write NO row when the stored value is already identical', async () => {
    // `ON CONFLICT DO UPDATE` rewrites the row even for an unchanged value, and SQLite counts that as a
    // row change — which fires the native update hook and so advances the store's USER-DATA counter, the
    // signal the paired call-home reads to decide whether it may offer its cheap `/sync-digest.json`
    // probe instead of re-pulling the whole ~23.9MB snapshot. Foreground routines re-assert unchanged
    // settings on every pass (most expensively `syncNewContacts`, re-serializing the same ~167KB
    // `contact_snapshot_ids`), so an identical rewrite here dirtied that gate on every single pass.
    await setSetting(KEY, '1');
    const changesAfterRealWrite = totalChanges();

    await setSetting(KEY, '1');
    const changesAfterIdenticalWrite = totalChanges();

    expect(changesAfterIdenticalWrite).toBe(changesAfterRealWrite);
  });

  it('should still write a row when the value actually differs', async () => {
    // The control for the no-op guard: a real change must still reach the row (and so the sync snapshot).
    await setSetting(KEY, '1');
    const changesAfterFirstWrite = totalChanges();

    await setSetting(KEY, '0');
    const changesAfterSecondWrite = totalChanges();

    const stored = await getSetting(KEY);

    expect(changesAfterSecondWrite).toBeGreaterThan(changesAfterFirstWrite);
    expect(stored).toBe('0');
  });

  it('should still bump the store version on an identical write so reactive readers stay correct', async () => {
    // The guard skips the DB write, not the reactive notification: `useSetting` subscribers re-read off
    // the version, and a caller that re-asserts a value it believes it just changed must not be left
    // looking at a stale render. Cheap, and keeps the guard purely an I/O optimisation.
    await setSetting(KEY, '1');
    const before = getVersion();

    await setSetting(KEY, '1');

    const after = getVersion();

    expect(after).toBeGreaterThan(before);
  });
});

describe('deleteSetting', () => {
  it('should remove the stored value so getSetting resolves undefined', async () => {
    await setSetting(KEY, '0');

    await deleteSetting(KEY);
    const stored = await getSetting(KEY);

    expect(stored).toBeUndefined();
  });

  it('should bump the store version so reactive useSetting readers revert', async () => {
    await setSetting(KEY, '0');
    const before = getVersion();

    await deleteSetting(KEY);

    const after = getVersion();

    expect(after).toBeGreaterThan(before);
  });
});
