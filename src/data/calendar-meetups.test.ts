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

describe('recordCalendarMeetings — attendees who are already someone in the graph', () => {
  /**
   * Insert a person the way another importer would have — a NON-`cal_` id, which
   * is the whole point: `cal_<email>` is the only id an `onConflictDoNothing`
   * insert can recognise.
   */
  function seedPerson(o: { id: string; name: string; email: string; hidden?: 0 | 1 }): void {
    client.execSync(
      `INSERT INTO people (id, name, initials, circle, cadence, channel_label, email,
         last_contact_at, source, created_at, hidden)
       VALUES ('${o.id}', '${o.name}', 'XX', 'network', 'yearly', '', '${o.email}',
         0, 'contacts', 1, ${o.hidden ?? 0})`,
    );
  }

  const countPeople = (): number =>
    client.getAllSync<{ n: number }>('SELECT COUNT(*) AS n FROM people')[0].n;

  const personIdOf = (email: string): string | undefined =>
    client.getAllSync<{ person_id: string }>(
      `SELECT person_id FROM touchpoints WHERE id LIKE 'cal_${email}_%'`,
    )[0]?.person_id;

  it('should NOT create a duplicate person when the attendee is an existing HIDDEN person', async () => {
    seedPerson({ id: 'contact_ABC', name: 'Ryan Holmes', email: 'ryanh@loi.vc', hidden: 1 });

    await recordCalendarMeetings([
      { email: 'ryanh@loi.vc', name: 'ryanh', occurredAt: 1_000, location: 'Cafe A' },
    ]);

    const people = countPeople();
    const owner = personIdOf('ryanh@loi.vc');

    expect(people).toBe(1);
    expect(owner).toBe('contact_ABC');
  });

  it('should NOT un-hide the existing person it attached the meeting to', async () => {
    seedPerson({ id: 'contact_ABC', name: 'Ryan Holmes', email: 'ryanh@loi.vc', hidden: 1 });

    await recordCalendarMeetings([
      { email: 'ryanh@loi.vc', name: 'Ryan Holmes', occurredAt: 1_000 },
    ]);

    const [row] = client.getAllSync<{ hidden: number; name: string }>(
      "SELECT hidden, name FROM people WHERE id = 'contact_ABC'",
    );

    expect(row.hidden).toBe(1);
    expect(row.name).toBe('Ryan Holmes');
  });

  it('should still create a person for a genuinely NEW attendee (control)', async () => {
    seedPerson({ id: 'contact_ABC', name: 'Ryan Holmes', email: 'ryanh@loi.vc', hidden: 1 });

    await recordCalendarMeetings([
      { email: 'brand.new@x.com', name: 'Brand New', occurredAt: 2_000 },
    ]);

    const [row] = client.getAllSync<{ id: string; hidden: number }>(
      "SELECT id, hidden FROM people WHERE email = 'brand.new@x.com'",
    );
    const owner = personIdOf('brand.new@x.com');

    expect(row.id).toBe('cal_brand.new@x.com');
    expect(row.hidden).toBe(0);
    expect(owner).toBe('cal_brand.new@x.com');
  });

  it('should keep the people count stable across repeated passes (the sync-churn regression)', async () => {
    // The live bug: every calendar pass re-minted `cal_<email>` for an attendee
    // the device-sync merge had just collapsed into an existing row, so the
    // people count moved on EVERY sync and no pass was ever "unchanged".
    seedPerson({ id: 'imp_paola@vueltasur.com', name: 'paola', email: 'paola@vueltasur.com', hidden: 1 });
    const meetings = [{ email: 'paola@vueltasur.com', name: 'paola', occurredAt: 3_000 }];

    await recordCalendarMeetings(meetings);
    const afterFirst = countPeople();
    await recordCalendarMeetings(meetings);
    const afterSecond = countPeople();

    expect(afterFirst).toBe(1);
    expect(afterSecond).toBe(1);
  });

  it('should match an existing person by a SECONDARY email held in contact_points', async () => {
    seedPerson({ id: 'contact_XYZ', name: 'Work Self', email: 'primary@x.com' });
    client.execSync(
      `INSERT INTO contact_points (id, person_id, kind, value, normalized_key, is_primary, created_at)
       VALUES ('cp1', 'contact_XYZ', 'email', 'alt@x.com', 'alt@x.com', 0, 1)`,
    );

    await recordCalendarMeetings([{ email: 'alt@x.com', name: 'Alt', occurredAt: 4_000 }]);

    const people = countPeople();
    const owner = personIdOf('alt@x.com');

    expect(people).toBe(1);
    expect(owner).toBe('contact_XYZ');
  });
});

describe('listCalendarMeetups — email-only attendees resolve to the real friend', () => {
  // Regression: an event with TWO attendees showed only ONE because the second
  // attendee's backing row was a HIDDEN, email-only import shadow
  // (`imp_<email>`). `listCalendarMeetups` filtered `hidden = 0`, so that row was
  // never joined and the attendee vanished from the card. It now keeps every
  // attendee AND resolves the email-only shadow to the friend who owns that
  // address via `contact_points` (name + photo), so neither is dropped.
  function seed(o: {
    id: string;
    name: string;
    email: string;
    hidden?: 0 | 1;
    source?: string;
    photoThumb?: string;
  }): void {
    client.execSync(
      `INSERT INTO people (id, name, initials, circle, cadence, channel_label, email,
         last_contact_at, source, created_at, hidden, photo_thumb)
       VALUES ('${o.id}', '${o.name}', 'XX', 'network', 'yearly', '', '${o.email}',
         0, '${o.source ?? 'contacts'}', 1, ${o.hidden ?? 0}, ${
           o.photoThumb ? `'${o.photoThumb}'` : 'NULL'
         })`,
    );
  }

  const whenMs = 1_785_866_400_000;
  const place = 'The Bunker Cafe, 7015 Nesters Rd #104, Whistler, BC V8E 0X1, Canada';

  function seedEvent(): void {
    // Real friend "Ryan" (the user) + the real friend "Paola", whose SECONDARY
    // email `paola@vueltasur.com` lives in contact_points (primary differs).
    seed({ id: 'contact_ryan', name: 'Ryan Holmes', email: 'ryanh@loi.vc' });
    const photo = 'data:image/jpeg;base64,PAOLA';
    seed({
      id: 'contact_paola',
      name: 'Paola Velasquez Holmes',
      email: 'paolacastelo4@gmail.com',
      photoThumb: photo,
    });
    client.execSync(
      `INSERT INTO contact_points (id, person_id, kind, value, normalized_key, is_primary, created_at)
       VALUES ('cp_paola', 'contact_paola', 'email', 'paola@vueltasur.com', 'paola@vueltasur.com', 0, 1)`,
    );
    // The email-only import shadow the calendar poll actually attached the
    // attendee touchpoint to — hidden, name is a bare email.
    seed({
      id: 'imp_paola@vueltasur.com',
      name: 'paola@vueltasur.com',
      email: 'paola@vueltasur.com',
      source: 'calendar',
      hidden: 1,
    });
    // The two attendee touchpoints of the SAME event (same day + place).
    for (const [tpId, personId] of [
      ['cal_ryanh@loi.vc_1', 'contact_ryan'],
      ['cal_paola@vueltasur.com_1', 'imp_paola@vueltasur.com'],
    ] as const) {
      client.execSync(
        `INSERT INTO touchpoints (id, person_id, kind, channel, detail, occurred_at, source, location, title)
         VALUES ('${tpId}', '${personId}', 'met', 'calendar', '', ${whenMs}, 'calendar', '${place}', 'Coffee -test')`,
      );
    }
  }

  it('should return BOTH attendees, with the email-only one resolved to the friend (name + photo)', async () => {
    seedEvent();

    const meetups = await listCalendarMeetups();
    const event = meetups.filter((m) => m.title === 'Coffee -test' || m.location === place);

    // Both attendee touchpoints are returned — neither dropped.
    expect(event).toHaveLength(2);
    const byId = new Map(event.map((m) => [m.person.id, m.person]));

    // Ryan is present and unchanged.
    expect(byId.get('contact_ryan')?.name).toBe('Ryan Holmes');

    // The email-only shadow resolved to the real friend — her name + photo, NOT
    // the raw email, and NOT the hidden `imp_…` id.
    expect(byId.has('imp_paola@vueltasur.com')).toBe(false);
    const paola = byId.get('contact_paola');
    expect(paola?.name).toBe('Paola Velasquez Holmes');
    expect(paola?.photoUri).toBe('data:image/jpeg;base64,PAOLA');
  });

  it('should keep an email-only attendee that matches NO existing friend (initials fallback, not dropped)', async () => {
    // A hidden email-only attendee with no owning friend must still appear.
    seed({
      id: 'imp_stranger@x.com',
      name: 'stranger@x.com',
      email: 'stranger@x.com',
      source: 'calendar',
      hidden: 1,
    });
    client.execSync(
      `INSERT INTO touchpoints (id, person_id, kind, channel, detail, occurred_at, source, location, title)
       VALUES ('cal_stranger@x.com_1', 'imp_stranger@x.com', 'met', 'calendar', '', ${whenMs}, 'calendar', 'Cafe Z', 'Solo')`,
    );

    const meetups = await listCalendarMeetups();
    const solo = meetups.find((m) => m.location === 'Cafe Z');

    expect(solo).toBeDefined();
    expect(solo?.person.id).toBe('imp_stranger@x.com');
    expect(solo?.person.photoUri).toBeUndefined();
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
