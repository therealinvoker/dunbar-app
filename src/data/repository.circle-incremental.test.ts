/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * The incremental circle-move fold in `listPeople`, against a REAL SQLite.
 *
 * A single-row circle change (a swipe move, the profile picker, an undo) bumps
 * the store, which re-runs `listPeople`. The fix here is that such a change must
 * NOT re-scan the whole people table + re-run `rowToPerson` over every row:
 * `listPeople` folds just the moved person(s) into the previous snapshot,
 * proven safe by SQLite's `total_changes()` delta. This suite drives that end to
 * end on a live sql.js-backed Drizzle instance (mirrors
 * `repository.group-circles.test.ts`).
 */

import { drizzle } from 'drizzle-orm/expo-sqlite';
import { eq, getTableColumns, getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';
import {
  __getLastScanCause,
  __getPeopleReloadStats,
  __notePeopleTableChangeForTest,
  __resetPeopleReloadStats,
  listPeople,
  removeFromCircle,
  setCircle,
  setCircleQuiet,
} from './repository';
import { bumpVersion } from './store';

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

jest.mock('@/lib/avatar-storage', () => ({
  isEphemeralContactPhotoUri: () => false,
  isRemoteContactPhotoUri: () => false,
  parseDataImageUri: () => null,
  persistContactPhoto: async () => undefined,
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

let SQL: SqlJsStatic;

beforeAll(async () => {
  SQL = await initSqlJs();
});

const NOW = 1_700_000_000_000;

/** Add any columns newer than the original DDL, so the fixture can't drift. */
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

/** Insert a minimal person row in a known circle. */
function seedPerson(id: string, circle: string, name: string): void {
  mockDrizzle!
    .insert(schema.people)
    .values({
      id,
      name,
      initials: name.slice(0, 2).toUpperCase(),
      circle: circle as never,
      cadence: 'Weekly',
      lastContactAt: NOW,
      createdAt: NOW,
    })
    .run();
}

const findPerson = async (id: string) => (await listPeople()).find((p) => p.id === id);

beforeEach(() => {
  mockClient = createSqlJsClient(SQL, null);
  mockClient.execSync(DDL);
  migrateToCurrentSchema(mockClient);
  mockDrizzle = drizzle(mockClient as never, { schema });
  seedPerson('p1', 'inner', 'Ada Lovelace');
  seedPerson('p2', 'friends', 'Bell Hooks');
  seedPerson('p3', 'network', 'Carl Sagan');
  // Discard any snapshot/total_changes baseline captured against a PRIOR test's
  // (now-closed) sql.js connection, so each test starts from a clean fold state.
  __resetPeopleReloadStats();
});

afterEach(() => {
  jest.resetModules();
  mockClient = null;
  mockDrizzle = null;
});

describe('listPeople — incremental circle-move fold', () => {
  it('should fold a single circle change in without a full re-scan', async () => {
    await listPeople(); // baseline snapshot (one full scan)
    const before = __getPeopleReloadStats();

    await setCircle('p3', 'friends');
    const moved = await findPerson('p3');
    const after = __getPeopleReloadStats();

    expect(moved?.circle).toBe('friends');
    expect(after.incrementalFolds).toBe(before.incrementalFolds + 1);
    expect(after.fullReloads).toBe(before.fullReloads); // no extra full scan
  });

  it('should recompute the moved person\u2019s circle-derived fields exactly as a full scan would', async () => {
    await listPeople();

    await setCircle('p3', 'inner');
    const folded = await findPerson('p3');

    // Force a full re-scan of the SAME db state and compare the moved person.
    __resetPeopleReloadStats();
    const full = (await listPeople()).find((p) => p.id === 'p3');

    expect(__getPeopleReloadStats().fullReloads).toBe(1); // the forced full scan
    expect(folded?.circle).toBe(full?.circle);
    expect(folded?.cadence).toBe(full?.cadence);
    expect(folded?.intervalDays).toBe(full?.intervalDays);
    expect(folded?.rhythmProgress).toBe(full?.rhythmProgress);
  });

  it('should keep the SAME object reference for people that did not move', async () => {
    const first = await listPeople();
    const p1Before = first.find((p) => p.id === 'p1');

    await setCircle('p3', 'friends');
    const second = await listPeople();
    const p1After = second.find((p) => p.id === 'p1');

    // Only the moved card should be a fresh object; every other card is reused
    // so the per-card memo skips re-rendering it.
    expect(p1After).toBe(p1Before);
    expect(second).not.toBe(first);
  });

  it('should fold a coalesced burst of quiet moves in a single pass', async () => {
    await listPeople();
    const before = __getPeopleReloadStats();

    // Two quiet writes (the swipe path), then ONE coalesced bump — mirrors
    // `setCircleQuiet` x N + a single `bumpVersionSoon` fire.
    await setCircleQuiet('p1', 'network');
    await setCircleQuiet('p2', 'network');
    bumpVersion();
    const people = await listPeople();
    const after = __getPeopleReloadStats();

    expect(people.find((p) => p.id === 'p1')?.circle).toBe('network');
    expect(people.find((p) => p.id === 'p2')?.circle).toBe('network');
    expect(after.incrementalFolds).toBe(before.incrementalFolds + 1);
    expect(after.fullReloads).toBe(before.fullReloads);
  });

  it('should land last-write-wins across repeated moves of the same person', async () => {
    await listPeople();

    await setCircle('p1', 'network');
    await setCircle('p1', 'friends');
    const moved = await findPerson('p1');

    expect(moved?.circle).toBe('friends');
    // Both moves took the cheap path; neither triggered a full re-scan.
    expect(__getPeopleReloadStats().fullReloads).toBe(1); // only the baseline
  });

  it('should fold a de-circle (removeFromCircle) back to Network', async () => {
    await listPeople();
    const before = __getPeopleReloadStats();

    await removeFromCircle('p1');
    const moved = await findPerson('p1');
    const after = __getPeopleReloadStats();

    expect(moved?.circle).toBe('network');
    expect(after.incrementalFolds).toBe(before.incrementalFolds + 1);
    expect(after.fullReloads).toBe(before.fullReloads);
  });

  it('should FALL BACK to a full re-scan when a non-circle write also landed', async () => {
    await listPeople();
    const before = __getPeopleReloadStats();

    // A circle move (records a patch) AND an unrelated people-row edit (does
    // not) both land before the reload. The `total_changes()` delta (2) no
    // longer matches the one recorded circle write, so the fold is skipped and
    // BOTH changes are picked up by the full scan.
    await setCircleQuiet('p3', 'inner');
    mockDrizzle!
      .update(schema.people)
      .set({ name: 'Carl E. Sagan' })
      .where(eq(schema.people.id, 'p3'))
      .run();
    bumpVersion();
    const moved = await findPerson('p3');
    const after = __getPeopleReloadStats();

    expect(moved?.circle).toBe('inner');
    expect(moved?.name).toBe('Carl E. Sagan');
    expect(after.fullReloads).toBe(before.fullReloads + 1);
    expect(after.incrementalFolds).toBe(before.incrementalFolds);
  });

  // The core regression: a single circle move should STILL fold even though an
  // always-on background poll wrote an unrelated, people-irrelevant table in the
  // same window — the case where the old exact `total_changes()` gate bailed to a
  // full scan. The native change stream (fed here via the test seam, since the
  // sql.js host fires no events) proves the extra churn missed the people inputs.
  it('should fold a single circle move even when an unrelated table also changed', async () => {
    await listPeople(); // baseline snapshot
    const before = __getPeopleReloadStats();

    // The user's move (a real people-row write) …
    await setCircleQuiet('p3', 'friends');
    __notePeopleTableChangeForTest('people');
    // … racing an unrelated background poll write to a people-irrelevant table.
    mockDrizzle!
      .insert(schema.placeCoords)
      .values({ location: 'Cafe', lat: 1, lng: 2, status: 'ok', geocodedAt: NOW })
      .run();
    __notePeopleTableChangeForTest('place_coords');
    bumpVersion();

    const moved = await findPerson('p3');
    const after = __getPeopleReloadStats();

    expect(moved?.circle).toBe('friends');
    // Folded despite the extra (irrelevant) write — no full re-scan.
    expect(after.incrementalFolds).toBe(before.incrementalFolds + 1);
    expect(after.fullReloads).toBe(before.fullReloads);
  });

  it('should produce the SAME output as a full scan when it folds past an unrelated write', async () => {
    await listPeople();

    await setCircleQuiet('p3', 'inner');
    __notePeopleTableChangeForTest('people');
    mockDrizzle!
      .insert(schema.placeCoords)
      .values({ location: 'Park', lat: 3, lng: 4, status: 'ok', geocodedAt: NOW })
      .run();
    __notePeopleTableChangeForTest('place_coords');
    bumpVersion();

    const folded = await listPeople();
    expect(__getPeopleReloadStats().incrementalFolds).toBeGreaterThan(0);

    // Force a full re-scan of the SAME db state and compare the whole list.
    __resetPeopleReloadStats();
    const full = await listPeople();
    expect(__getPeopleReloadStats().fullReloads).toBe(1);

    const shape = (list: Awaited<ReturnType<typeof listPeople>>) =>
      list
        .map((p) => ({
          id: p.id,
          circle: p.circle,
          cadence: p.cadence,
          intervalDays: p.intervalDays,
          rhythmProgress: p.rhythmProgress,
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
    expect(shape(folded)).toEqual(shape(full));
  });

  it('should still FULL-scan a genuine people change even with full change visibility', async () => {
    await listPeople();
    const before = __getPeopleReloadStats();

    // A recorded circle move …
    await setCircleQuiet('p3', 'inner');
    __notePeopleTableChangeForTest('people');
    // … plus a genuine, unrecorded people-row edit (affects the list). Even with
    // every event observed, input-table churn beyond our move must force a scan.
    mockDrizzle!
      .update(schema.people)
      .set({ name: 'Carl E. Sagan' })
      .where(eq(schema.people.id, 'p3'))
      .run();
    __notePeopleTableChangeForTest('people');
    bumpVersion();

    const moved = await findPerson('p3');
    const after = __getPeopleReloadStats();

    expect(moved?.circle).toBe('inner');
    expect(moved?.name).toBe('Carl E. Sagan');
    expect(after.fullReloads).toBe(before.fullReloads + 1);
    expect(after.incrementalFolds).toBe(before.incrementalFolds);
  });

  // The residual leak: a circle write bumps the store TWICE — once synchronously
  // (absorbed by the fold) and again ~1–2s later when iOS delivers the SQLite
  // change-event ECHO of the same write. That second bump re-runs `computePeople`
  // with the pending patch already cleared and `total_changes()` unmoved, so it
  // used to full-scan an unchanged table (~600ms). It must reuse the snapshot.
  it('should reuse the snapshot (not full-scan) on a spurious version bump after a fold', async () => {
    await listPeople(); // baseline snapshot
    await setCircle('p3', 'friends'); // records + bumps
    await findPerson('p3'); // folds the move in, clears pending
    const before = __getPeopleReloadStats();

    // The deferred change-event echo re-emits: a version bump with NO db write.
    bumpVersion();
    const moved = await findPerson('p3');
    const after = __getPeopleReloadStats();

    expect(moved?.circle).toBe('friends'); // snapshot still correct
    expect(after.fullReloads).toBe(before.fullReloads); // no ~600ms re-scan
    expect(after.incrementalFolds).toBe(before.incrementalFolds + 1);
  });

  it('should reuse the snapshot when only a people-irrelevant table changed after a fold', async () => {
    await listPeople();
    await setCircle('p3', 'friends');
    await findPerson('p3'); // fold, clears pending
    const before = __getPeopleReloadStats();

    // A background poll writes a people-irrelevant table, then the store bumps.
    mockDrizzle!
      .insert(schema.placeCoords)
      .values({ location: 'Cafe', lat: 1, lng: 2, status: 'ok', geocodedAt: NOW })
      .run();
    __notePeopleTableChangeForTest('place_coords');
    bumpVersion();

    const moved = await findPerson('p3');
    const after = __getPeopleReloadStats();

    expect(moved?.circle).toBe('friends');
    expect(after.fullReloads).toBe(before.fullReloads); // reused, not re-scanned
    expect(after.incrementalFolds).toBe(before.incrementalFolds + 1);
  });

  // Cold-start leak: background maintenance writes a NON-people table (a settings
  // cursor, a contact-sync side table) with no circle move pending, and its bump
  // used to force a ~600ms full people scan because the table was UNKNOWN to the
  // change gate. On device this was the ~1s outlier ~20s into launch, caused by
  // `primeBirthdayNotifications` stamping its last-prime `settings` cursor. Now
  // `settings` (and the person side tables) are known-irrelevant, so the snapshot
  // is reused in O(1) instead of rescanned.
  it('should reuse the snapshot when only a settings row changed (no people write)', async () => {
    await listPeople(); // baseline snapshot
    const before = __getPeopleReloadStats();

    // A pure settings write — e.g. the birthday-notification last-prime cursor.
    mockDrizzle!
      .insert(schema.settings)
      .values({ key: 'birthday_last_prime', value: String(NOW) })
      .run();
    __notePeopleTableChangeForTest('settings');
    bumpVersion();

    const people = await listPeople();
    const after = __getPeopleReloadStats();

    expect(people.find((p) => p.id === 'p3')?.circle).toBe('network'); // unchanged
    expect(after.fullReloads).toBe(before.fullReloads); // reused, not rescanned
    expect(after.incrementalFolds).toBe(before.incrementalFolds + 1);
  });

  it('should reuse the snapshot when only a per-person side table changed (tags)', async () => {
    await listPeople();
    const before = __getPeopleReloadStats();

    // Contact/LinkedIn sync writes a tag row — the people list never reads tags.
    mockDrizzle!
      .insert(schema.personTags)
      .values({ id: 't1', personId: 'p1', tag: 'Rust', normalizedKey: 'rust', createdAt: NOW })
      .run();
    __notePeopleTableChangeForTest('person_tags');
    bumpVersion();

    const people = await listPeople();
    const after = __getPeopleReloadStats();

    expect(people.length).toBe(3);
    expect(after.fullReloads).toBe(before.fullReloads); // reused, not rescanned
    expect(after.incrementalFolds).toBe(before.incrementalFolds + 1);
  });

  it('should still full-scan when a settings write is bundled with a genuine people edit', async () => {
    await listPeople();
    const before = __getPeopleReloadStats();

    // A settings write AND a real people-row edit land together: the people
    // change must still force a recompute — folding past it would drop the edit.
    mockDrizzle!
      .insert(schema.settings)
      .values({ key: 'name_order', value: 'given_first' })
      .run();
    __notePeopleTableChangeForTest('settings');
    mockDrizzle!
      .update(schema.people)
      .set({ name: 'Ada B. Lovelace' })
      .where(eq(schema.people.id, 'p1'))
      .run();
    __notePeopleTableChangeForTest('people');
    bumpVersion();

    const people = await listPeople();
    const after = __getPeopleReloadStats();

    expect(people.find((p) => p.id === 'p1')?.name).toBe('Ada B. Lovelace'); // reflected
    expect(after.fullReloads).toBe(before.fullReloads + 1);
    expect(after.incrementalFolds).toBe(before.incrementalFolds);
  });

  // Attribution breadcrumb: when a write forces a full scan, the diagnostic must
  // name the exact table(s) that changed and the gate check that rejected the
  // fold — the tool for pinning a recurring writer that keeps tripping the gate.
  it('should attribute a forced scan to the changed input table + gate check', async () => {
    await listPeople(); // baseline snapshot (resets the scan-cause tally)

    // A genuine people-row edit with NO recorded circle move → must full-scan.
    mockDrizzle!
      .update(schema.people)
      .set({ name: 'Carl E. Sagan' })
      .where(eq(schema.people.id, 'p3'))
      .run();
    __notePeopleTableChangeForTest('people');
    bumpVersion();
    await listPeople();

    const cause = __getLastScanCause();
    expect(cause?.cause).toBe('input>recorded'); // a real input-table change forced it
    expect(cause?.tables).toBe('people:1'); // names exactly what wrote
  });

  it('should NOT attribute a scan cause when a people-irrelevant write folds', async () => {
    await listPeople();
    await setCircle('p3', 'friends');
    await findPerson('p3'); // fold, clears pending

    // A settings-only write must reuse the snapshot — no NEW scan attributed.
    mockDrizzle!
      .insert(schema.settings)
      .values({ key: 'birthday_last_prime', value: String(NOW) })
      .run();
    __notePeopleTableChangeForTest('settings');
    bumpVersion();
    const before = __getPeopleReloadStats();
    await listPeople();
    const after = __getPeopleReloadStats();

    expect(after.fullReloads).toBe(before.fullReloads); // reused, not scanned
    expect(__getLastScanCause()?.cause).not.toBe('input>recorded');
  });

  it('should still full-scan a genuine people edit that lands after a fold (no recorded move)', async () => {
    await listPeople();
    await setCircle('p3', 'friends');
    await findPerson('p3'); // fold, clears pending
    const before = __getPeopleReloadStats();

    // An unrecorded people-row edit (affects the list) plus its observed event.
    mockDrizzle!
      .update(schema.people)
      .set({ name: 'Carl E. Sagan' })
      .where(eq(schema.people.id, 'p3'))
      .run();
    __notePeopleTableChangeForTest('people');
    bumpVersion();

    const moved = await findPerson('p3');
    const after = __getPeopleReloadStats();

    expect(moved?.name).toBe('Carl E. Sagan'); // recomputed
    expect(moved?.circle).toBe('friends');
    expect(after.fullReloads).toBe(before.fullReloads + 1);
    expect(after.incrementalFolds).toBe(before.incrementalFolds);
  });
});
