/**
 * The duplicate-candidate scan must not re-run when nothing could have changed its answer — and MUST
 * re-run whenever anything could.
 *
 * `findDuplicateCandidates` reads every non-hidden person row, shapes a name per row and runs two
 * union-find passes. The Settings duplicate badge re-ran all of it on EVERY store bump while Settings
 * was the visible surface, because its only memo (`dedupeCache` in `use-dunbar-data.ts`) is keyed on the
 * store `version` — which a bump that wrote no row at all still moves. The 2026-08-19 device capture
 * clocked 633–810ms per such bump.
 *
 * THE RISK THESE TESTS EXIST FOR is the opposite of slowness. A gate that serves a stale cluster list
 * silently stops surfacing duplicates, and the screen just shows an empty list — nobody notices. So the
 * cache-hit case gets one test and the invalidation cases get the rest, and the invalidation tests
 * assert on the CLUSTERS, not on whether a read happened: the question is whether a newly-added
 * duplicate actually reaches the caller.
 *
 * `should re-scan after a circle move` is the load-bearing one. Unlike every other read-set-gated
 * loader, this scan opts OUT of `readSetUnchanged`'s allowance for circle-only writes
 * (`circleMovesInvalidate`), because it selects whole person rows and ranks merge survivors with
 * `mergeRank`, which weights `circleLocked` at +100 so a user-curated record is never the row a merge
 * discards. A circle move sets `circleLocked = 1`. Serving a cluster computed before it would invert
 * which row survives, so that test also pins the survivor flip, not just the re-scan.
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
  __notePeopleTableChangeForTest,
  __resetReadSetCachesForTest,
  findDuplicateCandidates,
  setCircle,
} from './repository';

const dbMock = jest.requireMock('@/data/db') as {
  db: unknown;
  __handle: { totalChanges: number; getFirstSync: ((sql: string) => unknown) | undefined };
};
const handle = dbMock.__handle;

/** A `people` row shaped for the duplicate scan: everything `buildCluster`/`mergeRank` read. */
type PersonFixture = {
  id: string;
  name: string;
  initials: string;
  circle: string;
  circleLocked: number;
  hidden: number;
  phone: string | null;
  email: string | null;
  photoThumb: string | null;
  photoUri: string | null;
  source: string;
  inContacts: number;
  messageCount: number;
  emailCount: number;
  lastContactAt: number;
};

function person(id: string, name: string, over: Partial<PersonFixture> = {}): PersonFixture {
  return {
    id,
    name,
    initials: name.slice(0, 1).toUpperCase(),
    circle: 'network',
    circleLocked: 0,
    hidden: 0,
    phone: null,
    email: null,
    photoThumb: null,
    photoUri: null,
    source: 'imessage',
    inContacts: 0,
    messageCount: 0,
    emailCount: 0,
    lastContactAt: 1_700_000_000_000,
    ...over,
  };
}

/**
 * A drizzle stand-in for the one query the scan makes: `select().from(people).where(...).all()`. The
 * row array is LIVE, so a test can model an insert or an in-place column write and the next scan that
 * actually runs will see it — which is what makes "did the gate let the new duplicate through?"
 * observable rather than inferred.
 */
function fakeDb(peopleRows: PersonFixture[]) {
  let peopleReads = 0;
  const db = {
    select: () => ({
      from: (table: unknown) => {
        const all = () => {
          if (table === schema.people) {
            peopleReads += 1;
            return peopleRows;
          }
          return [];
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
  return { db, peopleReads: () => peopleReads };
}

function mount(peopleRows: PersonFixture[]) {
  const fake = fakeDb(peopleRows);
  dbMock.db = fake.db;
  return fake;
}

/** Model a write landing in SQLite: `total_changes()` advances by the rows it touched. */
function advanceRowCounter(rows = 1): void {
  handle.totalChanges += rows;
}

/** Model a person write whose change event HAS been delivered — the provable case. */
function notePersonWrite(rows = 1): void {
  advanceRowCounter(rows);
  for (let i = 0; i < rows; i += 1) __notePeopleTableChangeForTest('people');
}

beforeEach(() => {
  handle.totalChanges = 0;
  __resetReadSetCachesForTest();
});

afterEach(() => {
  dbMock.db = null;
});

describe('read-set gating for the duplicate-candidate scan', () => {
  it('should skip the scan entirely when nothing wrote since the last load', async () => {
    // Arrange: two people who are not duplicates of each other, so there is a stable answer to reuse.
    const rows = [person('p1', 'Ada Lovelace'), person('p2', 'Grace Hopper')];
    const fake = mount(rows);
    const before = await findDuplicateCandidates();
    expect(fake.peopleReads()).toBe(1);
    expect(before).toEqual([]);

    // Act: a bump with no write behind it at all — the case the 2026-08-19 capture was full of.
    const after = await findDuplicateCandidates();

    // Assert: no second scan, and the very same array back so the screen's memos skip too.
    expect(fake.peopleReads()).toBe(1);
    expect(after).toBe(before);
  });

  it('should surface a newly-added duplicate rather than serving the previous answer', async () => {
    // Arrange: baseline the gate on a database with NO duplicates in it.
    const rows = [person('p1', 'Ada Lovelace'), person('p2', 'Grace Hopper')];
    const fake = mount(rows);
    expect(await findDuplicateCandidates()).toEqual([]);
    expect(fake.peopleReads()).toBe(1);

    // Act: a new person lands who IS a duplicate of p1 (same name, different formatting).
    rows.push(person('p3', 'ada lovelace'));
    notePersonWrite();
    const clusters = await findDuplicateCandidates();

    // Assert: the scan re-ran and the caller can SEE the new candidate. A gate that wrongly held its
    // answer here is precisely the silent failure — an empty Duplicates screen forever.
    expect(fake.peopleReads()).toBe(2);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].confidence).toBe('high');
    expect(clusters[0].people.map((p) => p.id).sort()).toEqual(['p1', 'p3']);
  });

  it('should re-scan after a circle move, which the sibling loaders are allowed to ignore', async () => {
    // Arrange: two duplicates where p2 currently outranks p1 (p2 is a real Contacts record), so p2 is
    // the survivor the first scan picks.
    const rows = [
      person('p1', 'Ada Lovelace'),
      person('p2', 'ada lovelace', { source: 'contacts', inContacts: 1 }),
    ];
    const fake = mount(rows);
    const before = await findDuplicateCandidates();
    expect(fake.peopleReads()).toBe(1);
    expect(before[0].people.find((p) => p.survivor)?.id).toBe('p2');

    // Act: the user curates p1 into a circle. `manualCircleMovePatch` sets `circleLocked = 1`, which
    // `mergeRank` weights at +100 — so p1 must now be the row the merge KEEPS.
    rows[0].circleLocked = 1;
    rows[0].circle = 'inner';
    await setCircle('p1', 'inner');
    advanceRowCounter();
    const after = await findDuplicateCandidates();

    // Assert: the gate refused the circle-only allowance, re-scanned, and the survivor flipped. If this
    // test fails, a merge would discard the record the user just curated.
    expect(fake.peopleReads()).toBe(2);
    expect(after).not.toBe(before);
    expect(after[0].people.find((p) => p.survivor)?.id).toBe('p1');
  });

  it('should re-scan when a write landed but its change event has not been delivered yet', async () => {
    // Arrange
    const rows = [person('p1', 'Ada Lovelace'), person('p2', 'Grace Hopper')];
    const fake = mount(rows);
    await findDuplicateCandidates();
    expect(fake.peopleReads()).toBe(1);

    // Act: the row counter moved by more than anyone recorded, and no event has said which table it
    // hit. It could have been a rename that created a duplicate. Unproven is not unchanged.
    advanceRowCounter(3);
    await findDuplicateCandidates();

    // Assert
    expect(fake.peopleReads()).toBe(2);
  });

  it('should re-scan when a person row changed for a reason other than a circle move', async () => {
    // Arrange
    const rows = [person('p1', 'Ada Lovelace'), person('p2', 'Grace Hopper')];
    const fake = mount(rows);
    await findDuplicateCandidates();

    // Act: a rename / enrichment / merge — any people write nobody recorded as circle-only.
    notePersonWrite();
    await findDuplicateCandidates();

    // Assert
    expect(fake.peopleReads()).toBe(2);
  });

  it('should re-scan when the row counter is unavailable, as it is on the web host', async () => {
    // Arrange: no `total_changes()` means no proof is possible, so the gate must never claim one.
    const rows = [person('p1', 'Ada Lovelace'), person('p2', 'Grace Hopper')];
    const fake = mount(rows);
    const readable = handle.getFirstSync;
    await findDuplicateCandidates();
    expect(fake.peopleReads()).toBe(1);

    // Act
    handle.getFirstSync = undefined;
    await findDuplicateCandidates();
    handle.getFirstSync = readable;

    // Assert
    expect(fake.peopleReads()).toBe(2);
  });

  it('should re-scan after a person is hidden, so a merged-away row leaves the cluster', async () => {
    // Arrange: a live duplicate pair.
    const rows = [person('p1', 'Ada Lovelace'), person('p2', 'ada lovelace')];
    const fake = mount(rows);
    expect(await findDuplicateCandidates()).toHaveLength(1);

    // Act: p2 is absorbed by a merge — the survivor stays, the absorbed row is hidden. The scan filters
    // on `hidden`, so the pair should stop being a pair.
    rows[1].hidden = 1;
    rows.splice(1, 1);
    notePersonWrite();
    const after = await findDuplicateCandidates();

    // Assert
    expect(fake.peopleReads()).toBe(2);
    expect(after).toEqual([]);
  });
});
