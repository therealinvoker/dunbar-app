/**
 * @jest-environment node
 */
/// <reference types="jest" />

// Exercises the DB-backed import-history helpers (`recordImportEvent` /
// `listImportEvents`) against a REAL SQLite via the sql.js sync adapter — the
// same engine the desktop/web path runs — so the insert, the most-recent-first
// ordering, the best-effort (nullable) counts, and the cap are all proven end to
// end rather than mocked. Runs in a Node env so sql.js loads its asm.js build via
// fs (see `sqljs-driver.test.ts` for the same rationale).

import { drizzle } from 'drizzle-orm/expo-sqlite';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

// The repository reads `db`/`expoDb` from this module. sql.js init is async but
// jest.mock factories are sync, so hand back a mutable holder and populate it in
// `beforeEach` once the client exists (babel compiles the named imports to live
// property reads, so the repository sees the assigned values).
const dbHolder: { db: unknown; expoDb: unknown; hasDatabase: boolean } = {
  db: null,
  expoDb: null,
  hasDatabase: false,
};
jest.mock('@/data/db', () => dbHolder);
// The native change-listener attach is a load-time side effect in the store; the
// sql.js client has no such listener, so stub the native module to a no-op.
jest.mock('@/data/native-sqlite', () => ({
  openDatabaseSync: jest.fn(),
  addDatabaseChangeListener: jest.fn(() => ({ remove: jest.fn() })),
}));

// Imported AFTER the mocks above are registered (jest hoists the mocks).
// eslint-disable-next-line import/first
import { listImportEvents, recordImportEvent } from './repository';

let SQL: SqlJsStatic;
let client: SqlJsClient;

beforeAll(async () => {
  SQL = await initSqlJs();
});

beforeEach(() => {
  client = createSqlJsClient(SQL, null);
  client.execSync(DDL);
  dbHolder.db = drizzle(client as never, { schema });
  dbHolder.expoDb = client;
  dbHolder.hasDatabase = true;
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('recordImportEvent / listImportEvents', () => {
  it('should persist an import event with its source and counts', async () => {
    await recordImportEvent({ source: 'meta', added: 42, updated: 3 });

    const events = await listImportEvents();

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ source: 'meta', addedCount: 42, updatedCount: 3 });
  });

  it('should store NULL counts when the import path omits them', async () => {
    await recordImportEvent({ source: 'contacts' });

    const events = await listImportEvents();
    const { addedCount, updatedCount } = events[0];

    expect(addedCount).toBeNull();
    expect(updatedCount).toBeNull();
  });

  it('should return events most-recent-first', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1_000);
    await recordImportEvent({ source: 'contacts' });
    jest.spyOn(Date, 'now').mockReturnValue(2_000);
    await recordImportEvent({ source: 'calendar' });
    jest.spyOn(Date, 'now').mockReturnValue(3_000);
    await recordImportEvent({ source: 'spreadsheet', added: 5, updated: 0 });

    const events = await listImportEvents();
    const sources = events.map((e) => e.source);

    expect(sources).toEqual(['spreadsheet', 'calendar', 'contacts']);
  });

  it('should cap the history at 50 most-recent events', async () => {
    for (let i = 0; i < 55; i += 1) {
      jest.spyOn(Date, 'now').mockReturnValue(10_000 + i);
      await recordImportEvent({ source: 'imessage', added: i });
    }

    const events = await listImportEvents();
    const newest = events[0];
    const oldest = events[events.length - 1];

    expect(events).toHaveLength(50);
    expect(newest.addedCount).toBe(54);
    expect(oldest.addedCount).toBe(5);
  });

  it('should return an empty list before any import has been recorded', async () => {
    const events = await listImportEvents();

    expect(events).toEqual([]);
  });
});
