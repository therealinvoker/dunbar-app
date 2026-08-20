/**
 * The suppression scopes under ASYNCHRONOUS change-event delivery.
 *
 * `store.test.ts` proves the scopes work when the native listener fires inline with the write. That was
 * the assumption the whole digest-probe optimisation rested on, and a device disproved it: one plain
 * foreground reported `fg=6790; def=17412` — 17,412 user-data bumps landed AFTER the apply's scope had
 * closed, and inline + deferred (24,202) matched the row count the snapshot apply rewrites. iOS delivers
 * expo-sqlite change events on a later tick, and a synchronous depth counter structurally cannot cover
 * an event that fires after its `finally` has run. So the sync's own apply dirtied the gate every pass,
 * `knownDigest` was never offered, and the phone re-pulled ~23.9MB forever.
 *
 * Every earlier round survived because the offline harness fires events synchronously — it could only
 * ever exercise the half that already worked. These tests deliver the apply's events on a LATER
 * macrotask, the way the device does, and assert the counter still ends up where the paired call-home
 * needs it. The controls matter as much as the fix: a genuine user edit must still advance the counter
 * and withhold the digest under async delivery, or the phone would silently strand local changes.
 *
 * The fake handle models SQLite's `total_changes()` — the cumulative row counter the fix reads across a
 * scope to learn how many events it is owed — so a write here means "bump the row counter, deliver the
 * events whenever the test says to".
 */

import {
  getSuppressedRowTotal,
  getSuppressionCredit,
  getUserDataVersion,
  runWhileApplyingSyncSnapshot,
  runWhileStampingInfoRequestPollCursor,
  runWhileWritingDeviceLocalSetting,
  whenChangeEventsSettle,
} from './store';

// Hoisted above the imports by babel-jest, so the real store loads through these and registers its
// listener against the holder at import time.
jest.mock('@/data/native-sqlite', () => {
  const holder: { fire: ((event: { tableName: string }) => void) | null } = { fire: null };
  return {
    __holder: holder,
    openDatabaseSync: () => ({}),
    addDatabaseChangeListener: (listener: (event: { tableName: string }) => void) => {
      holder.fire = listener;
      return { remove: () => { holder.fire = null; } };
    },
  };
});
jest.mock('@/data/db', () => {
  // Stands in for the real handle's `total_changes()`: a cumulative count of rows modified, which the
  // suppression scopes read before and after their body to learn how many events they are owed.
  const handle = {
    totalChanges: 0,
    getFirstSync: (sql: string) =>
      sql.includes('total_changes') ? { n: handle.totalChanges } : null,
  };
  return { expoDb: handle, db: null, hasDatabase: true, __handle: handle };
});

const changeHolder = (jest.requireMock('@/data/native-sqlite') as {
  __holder: { fire: ((event: { tableName: string }) => void) | null };
}).__holder;
const dbHandle = (jest.requireMock('@/data/db') as { __handle: { totalChanges: number } }).__handle;

function emitChange(tableName: string): void {
  changeHolder.fire?.({ tableName });
}

/**
 * A write of `rows` rows to `tableName` that does NOT deliver its change events yet — the returned
 * function delivers them, so a test can put an arbitrary tick boundary between the write and its events.
 */
function writeDeferred(tableName: string, rows: number): () => void {
  dbHandle.totalChanges += rows;
  return () => {
    for (let i = 0; i < rows; i += 1) emitChange(tableName);
  };
}

/** A write whose events arrive inline, the way the harness (and any sync-delivery platform) fires them. */
function writeInline(tableName: string, rows: number): void {
  dbHandle.totalChanges += rows;
  for (let i = 0; i < rows; i += 1) emitChange(tableName);
}

/**
 * Let the credit expire: the grace period has to elapse with no event arriving, and the timer re-arms
 * once when it fires having seen activity, so run it out twice.
 */
function drainCreditExpiry(): void {
  jest.advanceTimersByTime(5000);
  jest.advanceTimersByTime(5000);
}

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  drainCreditExpiry();
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
});

describe('store — sync snapshot apply under ASYNCHRONOUS change-event delivery', () => {
  it('should NOT advance the user-data counter when the apply events arrive after the scope closed', () => {
    const before = getUserDataVersion();

    const deliver = runWhileApplyingSyncSnapshot(() => writeDeferred('people', 2400));
    deliver(); // iOS: the update hook fires a tick late, long after the depth counter went back to zero

    const after = getUserDataVersion();
    expect(after).toBe(before);
  });

  it('should still cover the apply when its events straddle several later ticks', () => {
    const before = getUserDataVersion();

    const deliverPeople = runWhileApplyingSyncSnapshot(() => writeDeferred('people', 30));
    const deliverTouchpoints = runWhileApplyingSyncSnapshot(() => writeDeferred('touchpoints', 12));
    deliverPeople();
    jest.advanceTimersByTime(0);
    deliverTouchpoints();

    const after = getUserDataVersion();
    expect(after).toBe(before);
  });

  it('should let a genuine user edit made after the apply still advance the counter', () => {
    const before = getUserDataVersion();

    const deliver = runWhileApplyingSyncSnapshot(() => writeDeferred('people', 40));
    deliver();
    writeInline('people', 1); // the user edits a friend while the apply's events are still settling

    const after = getUserDataVersion();
    expect(after).toBe(before + 1);
  });

  it('should let a user edit interleaved WITH the deferred apply events still advance the counter', () => {
    const before = getUserDataVersion();

    const deliver = runWhileApplyingSyncSnapshot(() => writeDeferred('people', 10));
    writeInline('people', 1); // edit lands first; the apply's own events are still queued behind it
    deliver();

    const after = getUserDataVersion();
    expect(after).toBe(before + 1);
  });

  it('should drop unclaimed credit once events stop arriving, so a later edit is never swallowed', () => {
    const before = getUserDataVersion();

    // The scope wrote 5 rows but only 2 events ever arrive — a row whose event SQLite coalesced away, or
    // a bookkeeping row that inflated total_changes(). The leftover credit must not sit around.
    const deliver = runWhileApplyingSyncSnapshot(() => writeDeferred('people', 5));
    deliver();
    dbHandle.totalChanges -= 3;
    drainCreditExpiry();
    writeInline('people', 1); // a real edit, minutes later

    const after = getUserDataVersion();
    expect(getSuppressionCredit()).toBe(0);
    expect(after).toBe(before + 1);
  });

  it('should credit a nested apply exactly once, leaving no surplus to swallow a later edit', () => {
    const before = getUserDataVersion();

    const deliver = runWhileApplyingSyncSnapshot(() =>
      runWhileApplyingSyncSnapshot(() => writeDeferred('people', 8)),
    );
    deliver();
    writeInline('people', 1);

    const after = getUserDataVersion();
    expect(getSuppressionCredit()).toBe(0);
    expect(after).toBe(before + 1);
  });

  it('should credit an apply nested inside a device-local settings scope exactly once', () => {
    const before = getUserDataVersion();

    const deliver = runWhileWritingDeviceLocalSetting(() =>
      runWhileApplyingSyncSnapshot(() => writeDeferred('settings', 4)),
    );
    deliver();
    writeInline('settings', 1);

    const after = getUserDataVersion();
    expect(getSuppressionCredit()).toBe(0);
    expect(after).toBe(before + 1);
  });

  it('should not credit anything for a bookkeeping-only apply', () => {
    const before = getUserDataVersion();

    runWhileApplyingSyncSnapshot(() => {
      emitChange('paired_desktop');
    });
    writeInline('people', 1);

    const after = getUserDataVersion();
    expect(after).toBe(before + 1);
  });
});

describe('store — sync snapshot apply under SYNCHRONOUS change-event delivery', () => {
  it('should still suppress the apply when its events fire inline', () => {
    const before = getUserDataVersion();

    runWhileApplyingSyncSnapshot(() => writeInline('people', 25));

    const after = getUserDataVersion();
    expect(after).toBe(before);
  });

  it('should leave no credit behind after an inline apply, so the next edit counts immediately', () => {
    const before = getUserDataVersion();

    runWhileApplyingSyncSnapshot(() => writeInline('people', 25));

    expect(getSuppressionCredit()).toBe(0);

    writeInline('people', 1);

    const after = getUserDataVersion();
    expect(after).toBe(before + 1);
  });
});

/**
 * The two facts the paired call-home's watermark reseat is built on. It pairs the just-merged digest
 * with the version the counter SETTLES at rather than the pre-apply one, bounded by the rows the pass's
 * own suppression scopes wrote — so it needs to know when the burst is over and how much of it was the
 * sync's own doing.
 */
describe('store — settle + attribution signals for the merged watermark', () => {
  it('should count only the rows written inside suppression scopes', () => {
    const before = getSuppressedRowTotal();

    runWhileApplyingSyncSnapshot(() => writeDeferred('people', 12));
    writeInline('people', 5); // a plain write outside any scope is NOT the sync's own doing

    const after = getSuppressedRowTotal();
    expect(after - before).toBe(12);
  });

  it('should count a nested scope once, not once per level', () => {
    const before = getSuppressedRowTotal();

    runWhileApplyingSyncSnapshot(() => runWhileApplyingSyncSnapshot(() => writeDeferred('people', 7)));

    const after = getSuppressedRowTotal();
    expect(after - before).toBe(7);
  });

  it('should count the rows the caller DECLARED when total_changes() never moves', () => {
    // THE STARVED BUDGET, at the level it happens. A device that had just applied ~24k rows reported a
    // whole-session suppressed-row total of 1, so `reseatMergedWatermark`'s budget was ~0, every reseat
    // bailed, and the digest watermark stayed pinned at 0 while the counter climbed — the treadmill.
    // Offline this was invisible: the harness (and sql.js) count honestly.
    //
    // A safety bound that can silently read zero is not a bound, so the count now comes from the caller,
    // which knows it exactly, and SQLite may only raise that floor.
    const frozen = dbHandle.totalChanges; // the platform counter simply does not move
    const before = getSuppressedRowTotal();

    const deliver = runWhileApplyingSyncSnapshot(() => {
      for (let i = 0; i < 24_000; i += 1) void i; // the write happens; the counter does not notice
      return () => {
        for (let i = 0; i < 24_000; i += 1) emitChange('people');
      };
    }, 24_000);

    expect(dbHandle.totalChanges).toBe(frozen);
    expect(getSuppressedRowTotal() - before).toBe(24_000);

    // And the credit is granted from the same number, so the counter still holds when the burst lands.
    const versionBefore = getUserDataVersion();
    deliver();
    expect(getUserDataVersion()).toBe(versionBefore);
  });

  it('should take the LARGER of the declared and measured counts', () => {
    // The declaration is a floor, not a replacement: a trigger or cascade the caller did not tally still
    // shows up in `total_changes()`, and under-counting would let real movement look like the sync's own.
    const before = getSuppressedRowTotal();

    runWhileApplyingSyncSnapshot(() => writeDeferred('people', 30), 4);

    expect(getSuppressedRowTotal() - before).toBe(30);
  });

  it('should not settle while events are still arriving, and settle once they stop', async () => {
    const deliver = runWhileApplyingSyncSnapshot(() => writeDeferred('people', 3));
    let settled = false;
    void whenChangeEventsSettle().then(() => {
      settled = true;
    });

    // A burst that keeps arriving pushes the deadline out rather than settling mid-stream.
    await jest.advanceTimersByTimeAsync(1500);
    deliver();
    await jest.advanceTimersByTimeAsync(1500);

    expect(settled).toBe(false);

    await jest.advanceTimersByTimeAsync(5000);

    expect(settled).toBe(true);
  });
});

describe('store — device-local setting writes under asynchronous delivery', () => {
  it('should NOT advance the user-data counter when the settings event arrives late', () => {
    const before = getUserDataVersion();

    const deliver = runWhileWritingDeviceLocalSetting(() => writeDeferred('settings', 1));
    deliver();

    const after = getUserDataVersion();
    expect(after).toBe(before);
  });

  it('should still count a genuine shared-settings edit made outside the scope', () => {
    const before = getUserDataVersion();

    const deliver = runWhileWritingDeviceLocalSetting(() => writeDeferred('settings', 1));
    deliver();
    writeInline('settings', 1); // e.g. the user changes name order — must reach the desktop

    const after = getUserDataVersion();
    expect(after).toBe(before + 1);
  });
});

/**
 * The `info_requests` poll cursor, which is the same leak one table over.
 *
 * `markInfoRequestsChecked` stamps `checked_at` on every polled token and has always declined to call
 * `bumpVersion()`, with a comment calling it "an internal poll cursor, not a user-visible change". But the
 * native change listener fires once per ROW regardless of what the writer does, and `info_requests` is not
 * a bookkeeping table — so up to 200 stamped rows a cycle (21 observed in real captures) advanced the
 * counter anyway. On a foreground where nothing else wrote, that alone would push the whole ~20.6MB
 * database to deliver a cursor column the Mac never reads.
 *
 * The SECOND test here is the one that matters most, and it is why this is a column-scoped write scope
 * rather than a `BOOKKEEPING_TABLES` entry. The same table carries `answer_json`, `status` and
 * `received_at` — a friend's actual answer — which the Mac DOES read and which rides no snapshot, so the
 * full-database push is its only transport. Suppressing the whole table would stop an arriving answer
 * triggering the push that carries it. Anyone tempted to simplify this into a table-level rule has to
 * delete that assertion first.
 */
describe('store — info-request poll cursor writes under asynchronous delivery', () => {
  it('should NOT advance the user-data counter when the checked_at events arrive late', () => {
    const before = getUserDataVersion();

    // One cycle's worth of round-robin stamps, delivered the way iOS does — well after the scope closed.
    const deliver = runWhileStampingInfoRequestPollCursor(() => writeDeferred('info_requests', 21));
    deliver();

    const after = getUserDataVersion();
    expect(after).toBe(before);
  });

  it('should still count a real change to the SAME table, so an answer still triggers its push', () => {
    const before = getUserDataVersion();

    const deliver = runWhileStampingInfoRequestPollCursor(() => writeDeferred('info_requests', 21));
    deliver();
    // A friend's answer lands: `status`/`answer_json`/`received_at` on this same table. The Mac reads
    // these and no snapshot carries them, so this MUST still dirty the counter.
    writeInline('info_requests', 1);

    const after = getUserDataVersion();
    expect(after).toBe(before + 1);
  });

  it('should suppress the stamps when the events fire inline', () => {
    const before = getUserDataVersion();

    runWhileStampingInfoRequestPollCursor(() => writeInline('info_requests', 8));

    expect(getUserDataVersion()).toBe(before);
    expect(getSuppressionCredit()).toBe(0);
  });

  it('should credit nothing when the stamp matched no rows, leaving no surplus to swallow an answer', () => {
    // Every token had been answered or expired away between the poll and the stamp, so the UPDATE
    // changed nothing. `declaredRows` is 0 precisely so this earns no credit — surplus credit would
    // absorb the next real answer's event and delay the push that carries it.
    const before = getUserDataVersion();

    runWhileStampingInfoRequestPollCursor(() => undefined);

    expect(getSuppressionCredit()).toBe(0);

    writeInline('info_requests', 1);

    expect(getUserDataVersion()).toBe(before + 1);
  });
});
