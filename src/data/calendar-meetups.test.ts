/**
 * @jest-environment node
 */
/// <reference types="jest" />

// Exercises the DB-backed calendar meet-up path (`recordCalendarMeetings` /
// `listCalendarMeetups`) against a REAL SQLite via the sql.js sync adapter — the
// SAME engine the desktop/web build runs, and the build with NO native change
// listener, so a reactive Where view refreshes ONLY on an explicit
// `bumpVersion()`. This proves two things end to end rather than mocked:
//   1. Events from a SECOND connected calendar account are stored and returned by
//      `listCalendarMeetups` (they are keyed by attendee + time, source-agnostic).
//   2. `recordCalendarMeetings` bumps the store version whenever it records a new
//      meeting OR backfills a location/title/description onto an existing one — so
//      the Where map/timeline actually re-reads a freshly-imported account. This
//      is the regression the "second calendar's events didn't show up" report hit:
//      the rows landed in SQLite but the reactive view was never invalidated.

import { getTableColumns, getTableName, is } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/expo-sqlite';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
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
// sql.js client has no such listener, so stub the native module to a no-op. This
// is exactly the desktop/web reality: without the listener, only an explicit
// `bumpVersion()` refreshes the reactive views.
jest.mock('@/data/native-sqlite', () => ({
  openDatabaseSync: jest.fn(),
  addDatabaseChangeListener: jest.fn(() => ({ remove: jest.fn() })),
}));

// Imported AFTER the mocks above are registered (jest hoists the mocks).
// eslint-disable-next-line import/first
import { listCalendarMeetups, recordCalendarMeetings } from './repository';
// eslint-disable-next-line import/first
import { getVersion } from './store';

let SQL: SqlJsStatic;
let client: SqlJsClient;

/**
 * `DDL` is the ORIGINAL schema; columns added since (e.g. `mailing_address`) arrive
 * through `createSchema`'s `ensureColumn` migrations, which live in the mocked
 * `@/data/db` module. Bring the fresh database up to the CURRENT schema by diffing
 * the Drizzle table definitions against what DDL created — mirrors the fixture in
 * `repository.explicit-add.test.ts` so it can't drift as new columns land.
 */
function migrateToCurrentSchema(c: SqlJsClient): void {
  for (const table of Object.values(schema)) {
    if (!is(table, SQLiteTable)) continue;
    const name = getTableName(table);
    const existing = new Set(
      c.getAllSync<{ name: string }>(`PRAGMA table_info(${name})`).map((col) => col.name),
    );
    for (const column of Object.values(getTableColumns(table))) {
      if (existing.has(column.name)) continue;
      const literal = typeof column.default === 'string' ? `'${column.default}'` : column.default;
      const constraint = column.hasDefault ? ` NOT NULL DEFAULT ${literal}` : '';
      c.execSync(
        `ALTER TABLE ${name} ADD COLUMN ${column.name} ${column.getSQLType()}${
          column.notNull ? constraint : ''
        }`,
      );
    }
  }
}

beforeAll(async () => {
  SQL = await initSqlJs();
});

beforeEach(() => {
  client = createSqlJsClient(SQL, null);
  client.execSync(DDL);
  migrateToCurrentSchema(client);
  dbHolder.db = drizzle(client as never, { schema });
  dbHolder.expoDb = client;
  dbHolder.hasDatabase = true;
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('recordCalendarMeetings — multi-account ingestion into Where', () => {
  it('should store and return events from a SECOND connected account alongside the first', async () => {
    // First account import (e.g. the primary Google Calendar).
    await recordCalendarMeetings([
      { email: 'bob@first.com', name: 'Bob First', occurredAt: 1_000, location: 'Cafe A' },
    ]);
    // Second account import (the "Add another" flow). Distinct attendees + place.
    await recordCalendarMeetings([
      { email: 'carol@second.com', name: 'Carol Second', occurredAt: 2_000, location: 'Cafe B' },
    ]);

    const meetups = await listCalendarMeetups();
    const emails = meetups.map((m) => m.person.name).sort();
    const locations = meetups.map((m) => m.location).sort();

    expect(meetups).toHaveLength(2);
    expect(emails).toEqual(['Bob First', 'Carol Second']);
    expect(locations).toEqual(['Cafe A', 'Cafe B']);
  });

  it('should bump the store version when a new meeting is recorded (so Where re-reads)', async () => {
    const before = getVersion();

    const { newMeetings } = await recordCalendarMeetings([
      { email: 'dana@second.com', name: 'Dana', occurredAt: 3_000, location: 'Cafe C' },
    ]);
    const afterFirst = getVersion();

    expect(newMeetings).toBe(1);
    expect(afterFirst).toBeGreaterThan(before);
  });

  it('should bump the store version when a re-scan backfills a location onto an existing meeting', async () => {
    // Original scan carried no location (e.g. the on-device path, or an event that
    // had no place at the time).
    await recordCalendarMeetings([{ email: 'e@x.com', name: 'Eve', occurredAt: 4_000 }]);
    const afterInitial = getVersion();

    // Reconnect / re-scan now carries the place — the same touchpoint gains it.
    const { newMeetings } = await recordCalendarMeetings([
      { email: 'e@x.com', name: 'Eve', occurredAt: 4_000, location: 'Backfilled Place' },
    ]);
    const afterBackfill = getVersion();
    const meetups = await listCalendarMeetups();
    const backfilled = meetups.find((m) => m.person.name === 'Eve');

    expect(newMeetings).toBe(0);
    expect(afterBackfill).toBeGreaterThan(afterInitial);
    expect(backfilled?.location).toBe('Backfilled Place');
  });

  it('should NOT bump the store version when a re-scan changes nothing (idempotent no-op)', async () => {
    await recordCalendarMeetings([
      { email: 'f@x.com', name: 'Finn', occurredAt: 5_000, location: 'Cafe D' },
    ]);
    const afterInitial = getVersion();

    // Re-scanning the identical event is a pure no-op: no new row, nothing to backfill.
    await recordCalendarMeetings([
      { email: 'f@x.com', name: 'Finn', occurredAt: 5_000, location: 'Cafe D' },
    ]);
    const afterRescan = getVersion();

    expect(afterRescan).toBe(afterInitial);
  });
});

describe('listCalendarMeetups — attendee avatar photos', () => {
  it("should forward a resolved photoUri for an attendee who has a stored photo", async () => {
    await recordCalendarMeetings([
      { email: 'grace@x.com', name: 'Grace Hopper', occurredAt: 6_000, location: 'Cafe E' },
    ]);
    // Give the created person an inline thumbnail — the same column the working
    // friends-list / person-detail path resolves through `displayPhotoUri`.
    const thumb = 'data:image/jpeg;base64,AAAA';
    client.execSync(`UPDATE people SET photo_thumb = '${thumb}' WHERE id = 'cal_grace@x.com'`);

    const meetups = await listCalendarMeetups();
    const grace = meetups.find((m) => m.person.name === 'Grace Hopper');

    expect(grace?.person.photoUri).toBe(thumb);
  });

  it('should leave photoUri undefined for an attendee with no stored photo', async () => {
    await recordCalendarMeetings([
      { email: 'ada@x.com', name: 'Ada Lovelace', occurredAt: 7_000, location: 'Cafe F' },
    ]);

    const meetups = await listCalendarMeetups();
    const ada = meetups.find((m) => m.person.name === 'Ada Lovelace');

    expect(ada?.person.photoUri).toBeUndefined();
  });
});
