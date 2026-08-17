/**
 * Two loaders that stopped redoing work a bump cannot have changed the answer to.
 *
 * The 2026-08-17 device capture showed the people list itself folding in 0ms while the JS thread still
 * blocked for 2,739ms — the cost had moved entirely into the OTHER reactive loaders, every one of which
 * re-ran on every bump. Surface gating (see `use-dunbar-data.gate.test.ts`) stops the ones nobody is
 * looking at; these two are the ones that still run while their surface IS open, so they memoize instead:
 *
 *  - `countRemovedPeople` (2126ms measured) is a `hidden = 1` scan of every person row, so it joins the
 *    existing read-set gate: no person write since the last count means the previous count still holds.
 *  - `getTodayData` (inside the 2393ms pair) re-derived the day's nudges, "also this week" and the
 *    drifting count over all 8.3k people. It is PURE given the people array, and the fold hands back the
 *    SAME array when nothing people-relevant changed — so array identity is a sound cache key.
 *
 * The controls are the substance: a real write to what each loader reads must still recompute, or this
 * would be a fast way to show a stale number.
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
  __resetTodayDerivationForTest,
  countRemovedPeople,
  getTodayData,
} from './repository';

const dbMock = jest.requireMock('@/data/db') as { db: unknown; __handle: { totalChanges: number } };
const handle = dbMock.__handle;

/**
 * A drizzle stand-in for the removed-people COUNT: answers `select({n}).from(people).where(…).get()` with
 * a settable number and records every read, so "did the scan run?" is observable rather than timed.
 */
function fakeCountDb(initial: number) {
  const state = { hidden: initial, reads: 0 };
  const db = {
    select: () => ({
      from: (table: unknown) => {
        const leaf: Record<string, unknown> = {
          get: () => {
            if (table === schema.people) state.reads += 1;
            return { n: state.hidden };
          },
          all: () => [],
        };
        leaf.where = () => leaf;
        return leaf;
      },
    }),
  };
  return { db, state };
}

beforeEach(() => {
  handle.totalChanges = 0;
  __resetReadSetCachesForTest();
  __resetTodayDerivationForTest();
});

afterEach(() => {
  dbMock.db = null;
});

describe('countRemovedPeople', () => {
  it('should serve the previous count when no person row was written', async () => {
    // Arrange: one real count, so the gate has a baseline.
    const fake = fakeCountDb(3);
    dbMock.db = fake.db;
    expect(await countRemovedPeople()).toBe(3);
    expect(fake.state.reads).toBe(1);

    // Act: a bump whose write touched something this loader does not read — the paired-desktop heartbeat
    // is the one the capture caught, but a settings write or an info-request poll behaves the same.
    handle.totalChanges += 1;
    __notePeopleTableChangeForTest('paired_desktop');

    // Assert: no rescan, same answer.
    expect(await countRemovedPeople()).toBe(3);
    expect(fake.state.reads).toBe(1);
  });

  it('should recount when a person row actually changed', async () => {
    // Arrange
    const fake = fakeCountDb(3);
    dbMock.db = fake.db;
    expect(await countRemovedPeople()).toBe(3);

    // Act: someone was removed — a real `people` write, its change event delivered.
    fake.state.hidden = 4;
    handle.totalChanges += 1;
    __notePeopleTableChangeForTest('people');

    // Assert: the badge must move the moment the data does.
    expect(await countRemovedPeople()).toBe(4);
    expect(fake.state.reads).toBe(2);
  });

  it('should recount when a write has not been classified yet, because unproven means recompute', async () => {
    // Arrange
    const fake = fakeCountDb(3);
    dbMock.db = fake.db;
    await countRemovedPeople();

    // Act: SQLite counted a row but no change event has been delivered for it (iOS delivers them 640–840ms
    // late on this database), so the gate cannot prove which table it landed on.
    fake.state.hidden = 9;
    handle.totalChanges += 1;

    // Assert
    expect(await countRemovedPeople()).toBe(9);
    expect(fake.state.reads).toBe(2);
  });
});

describe('getTodayData', () => {
  it('should reuse the previous derivation while the people array is unchanged', async () => {
    // Arrange: no database, so `listPeople` resolves to the demo set — the point here is the array
    // IDENTITY the version cache preserves, not the rows.
    const first = await getTodayData();

    // Act: a second read at the same store version, which is what every people-irrelevant bump produces
    // once the fold proves it can hand the same array back.
    const second = await getTodayData();

    // Assert: the identical object, so the three whole-list selector passes were skipped and every memo
    // on the Today screen below it holds too.
    expect(second).toBe(first);
  });

  it('should re-derive when the people array is genuinely different', async () => {
    // Arrange
    const first = await getTodayData();

    // Act: force a different array, exactly as a full scan or a patched copy would produce.
    __resetTodayDerivationForTest();
    const second = await getTodayData();

    // Assert: a fresh object with the same content — recomputed, not served stale.
    expect(second).not.toBe(first);
    expect(second).toEqual(first);
  });
});
