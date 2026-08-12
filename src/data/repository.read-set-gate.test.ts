/**
 * Not re-answering a question nothing changed the answer to.
 *
 * Every store bump re-runs every `useDbValue` loader in the mounted tree. The most expensive of them,
 * `listCalendarMeetups`, re-scanned every calendar touchpoint, every person row (hidden included) and
 * every contact point, then locale-collated the visible people — 378–706ms on an 8.3k-person database,
 * measured on EVERY circle pick in the device log, always producing the identical list. `listPeople`
 * already refuses to re-scan on a bump it can prove was only circle writes; these tests hold the same
 * line for the loaders, via the read-set gate.
 *
 * The controls carry the weight. A gate that never invalidates is fast and wrong, so a real touchpoint
 * write, a real person write, and a write whose change event has not been delivered yet must each still
 * force the scan. The last of those is the honest one: unproven means recompute.
 *
 * `should keep the circle-move columns out of every gated projection` is the load-bearing invariant —
 * it derives BOTH sides from the source (the projections the queries actually pass, and the patch the
 * circle writers actually write) so adding, say, `photoThumb` to the move patch fails here instead of
 * silently serving a stale avatar in the Where timeline forever.
 */

import * as schema from './schema';

jest.mock('@/data/native-sqlite', () => ({
  openDatabaseSync: () => ({}),
  addDatabaseChangeListener: () => ({ remove: () => undefined }),
}));

jest.mock('@/data/db', () => {
  const handle = {
    totalChanges: 0,
    getFirstSync: (sql: string) => (sql.includes('total_changes') ? { n: handle.totalChanges } : null),
  };
  return { expoDb: handle, db: null as unknown, hasDatabase: true, __handle: handle };
});

import {
  __getCircleOnlyWriteRows,
  __notePeopleTableChangeForTest,
  __resetReadSetCachesForTest,
  listCalendarMeetups,
  listPeopleAddedLocations,
  manualCircleMovePatch,
  setCircle,
} from './repository';

const dbMock = jest.requireMock('@/data/db') as {
  db: unknown;
  __handle: { totalChanges: number; getFirstSync: ((sql: string) => unknown) | undefined };
};
const handle = dbMock.__handle;

/** `other` absorbs incidental reads the loaders make on the way, like the circles registry. */
type TableKey = 'people' | 'touchpoints' | 'contactPoints' | 'other';

/** One recorded query: which table it hit and the column projection it asked for. */
type Read = { table: TableKey; projection: Record<string, unknown> };

/**
 * A drizzle stand-in that answers `select(...).from(t)[.where(...)].all()` from fixed rows and counts
 * every read, so "did the loader run?" is observable rather than inferred from timings.
 */
function fakeDb(rows: Record<TableKey, unknown[]>) {
  const reads: Read[] = [];
  const tableOf = (table: unknown): TableKey =>
    table === schema.people
      ? 'people'
      : table === schema.touchpoints
        ? 'touchpoints'
        : table === schema.contactPoints
          ? 'contactPoints'
          : 'other';

  const db = {
    select: (projection: Record<string, unknown>) => ({
      from: (table: unknown) => {
        const key = tableOf(table);
        const all = () => {
          reads.push({ table: key, projection });
          return rows[key];
        };
        const leaf: Record<string, unknown> = { all, get: () => (all() as unknown[])[0] ?? null };
        leaf.where = () => leaf;
        leaf.orderBy = () => leaf;
        leaf.limit = () => leaf;
        return leaf;
      },
    }),
    update: () => ({ set: () => ({ where: () => ({ run: () => undefined }) }) }),
  };

  const countFor = (table: TableKey): number => reads.filter((r) => r.table === table).length;
  return { db, reads, countFor };
}

const PEOPLE_ROWS = [
  {
    id: 'p1',
    name: 'Ada Lovelace',
    initials: 'AL',
    photoThumb: null,
    photoUri: null,
    email: 'ada@example.com',
    phone: null,
    source: 'contacts',
    hidden: 0,
    // The added-location loader's own projection, on the same rows.
    lat: 49.28,
    lng: -123.12,
  },
];

const TOUCHPOINT_ROWS = [
  {
    personId: 'p1',
    occurredAt: 1_700_000_000_000,
    location: 'Cafe Medina',
    title: 'Coffee',
    description: null,
  },
];

function mountFakeDb() {
  const fake = fakeDb({
    people: PEOPLE_ROWS,
    touchpoints: TOUCHPOINT_ROWS,
    contactPoints: [],
    other: [],
  });
  dbMock.db = fake.db;
  return fake;
}

/** Model a write landing in SQLite: `total_changes()` advances by the rows it touched. */
function advanceRowCounter(rows = 1): void {
  handle.totalChanges += rows;
}

beforeEach(() => {
  handle.totalChanges = 0;
  __resetReadSetCachesForTest();
});

afterEach(() => {
  dbMock.db = null;
});

describe('read-set gating for the calendar meet-up loader', () => {
  it('should skip the entire scan when the only write since the last load was a circle move', async () => {
    // Arrange: one full load, so the gate has a baseline to compare against.
    const fake = mountFakeDb();
    const before = await listCalendarMeetups();
    const scanned = () =>
      fake.countFor('touchpoints') + fake.countFor('people') + fake.countFor('contactPoints');
    expect(scanned()).toBe(3);
    expect(before).toHaveLength(1);

    // Act: a real circle move — the writer records the row, SQLite counts it.
    const recordedBefore = __getCircleOnlyWriteRows();
    await setCircle('p1', 'inner');
    advanceRowCounter();
    const after = await listCalendarMeetups();

    // Assert: the write was recorded as circle-only, and the reload read none of the three tables and
    // handed back the very same array — so `buildMeetups` and the map memos downstream skip too. (The
    // circle write itself reads the circles registry for its cadence word; that is not the loader.)
    expect(__getCircleOnlyWriteRows()).toBe(recordedBefore + 1);
    expect(scanned()).toBe(3);
    expect(after).toBe(before);
  });

  it('should re-scan when a calendar touchpoint actually changed', async () => {
    // Arrange
    const fake = mountFakeDb();
    const before = await listCalendarMeetups();
    const readsAfterFirstLoad = fake.reads.length;

    // Act: a touchpoint write, with its change event delivered.
    advanceRowCounter();
    __notePeopleTableChangeForTest('touchpoints');
    const after = await listCalendarMeetups();

    // Assert
    expect(fake.reads.length).toBeGreaterThan(readsAfterFirstLoad);
    expect(after).not.toBe(before);
    expect(after).toEqual(before);
  });

  it('should re-scan when a person row changed for a reason other than a circle move', async () => {
    // Arrange
    const fake = mountFakeDb();
    await listCalendarMeetups();
    const readsAfterFirstLoad = fake.reads.length;

    // Act: a person write nobody recorded as circle-only — a rename, an enrichment, a sync merge.
    advanceRowCounter();
    __notePeopleTableChangeForTest('people');
    await listCalendarMeetups();

    // Assert
    expect(fake.reads.length).toBeGreaterThan(readsAfterFirstLoad);
  });

  it('should re-scan when a write landed but its change event has not been delivered yet', async () => {
    // Arrange
    const fake = mountFakeDb();
    await listCalendarMeetups();
    const readsAfterFirstLoad = fake.reads.length;

    // Act: the row counter moved by more than we recorded, and no event has arrived to say which table
    // it hit. Unproven is not the same as unchanged.
    advanceRowCounter(3);
    await listCalendarMeetups();

    // Assert
    expect(fake.reads.length).toBeGreaterThan(readsAfterFirstLoad);
  });

  it('should re-scan when the row counter is unavailable, as it is on the web host', async () => {
    // Arrange: no `total_changes()` means no proof is possible at all.
    const fake = mountFakeDb();
    const readable = handle.getFirstSync;
    await listCalendarMeetups();
    const readsAfterFirstLoad = fake.reads.length;

    // Act
    handle.getFirstSync = undefined;
    await listCalendarMeetups();
    handle.getFirstSync = readable;

    // Assert
    expect(fake.reads.length).toBeGreaterThan(readsAfterFirstLoad);
  });
});

describe('read-set gating for the added-locations loader', () => {
  it('should skip the person scan when the only write since the last load was a circle move', async () => {
    // Arrange
    const fake = mountFakeDb();
    const before = await listPeopleAddedLocations();
    expect(fake.countFor('people')).toBe(1);
    expect(before).toHaveLength(1);

    // Act
    await setCircle('p1', 'inner');
    advanceRowCounter();
    const after = await listPeopleAddedLocations();

    // Assert
    expect(fake.countFor('people')).toBe(1);
    expect(after).toBe(before);
  });

  it('should re-scan when a person row changed for a reason other than a circle move', async () => {
    // Arrange
    const fake = mountFakeDb();
    await listPeopleAddedLocations();

    // Act
    advanceRowCounter();
    __notePeopleTableChangeForTest('people');
    await listPeopleAddedLocations();

    // Assert
    expect(fake.countFor('people')).toBe(2);
  });
});

describe('the invariant the gate rests on', () => {
  it('should keep the circle-move columns out of every gated projection', async () => {
    // Arrange: collect the person columns the gated loaders actually read, straight from the
    // projections the queries pass — no hand-maintained list to drift.
    const fake = mountFakeDb();
    await listCalendarMeetups();
    __resetReadSetCachesForTest();
    await listPeopleAddedLocations();
    const readColumns = new Set(
      fake.reads
        .filter((r) => r.table === 'people')
        .flatMap((r) => Object.values(r.projection)),
    );
    expect(readColumns.size).toBeGreaterThan(0);

    // Act: the columns every circle writer writes, straight from the patch they all share.
    const patchKeys = Object.keys(manualCircleMovePatch('inner'));
    const patchColumns = patchKeys.map((key) => (schema.people as unknown as Record<string, unknown>)[key]);

    // Assert: a circle move may leave the caches alone precisely because it touches none of what they
    // read. Every patch key must also still name a real column, or this comparison proves nothing.
    expect(patchColumns.every((column) => column !== undefined)).toBe(true);
    const overlap = patchKeys.filter((_, i) => readColumns.has(patchColumns[i]));
    expect(overlap).toEqual([]);
  });
});
