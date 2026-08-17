/**
 * ONE reconciliation for a resume, not one per writer.
 *
 * A background→active transition is not a burst of writes 140ms apart, which is what `emitSoon`'s trailing
 * debounce was built for. It is a thundering herd spread over a second or two: every interval iOS froze
 * fires at once, the foreground maintenance battery starts, the paired call-home stamps its heartbeat, and
 * the info-request and shared-circle relays poll — each landing far enough apart that the 140ms window
 * closes between them and fires a SEPARATE bump. Every one of those bumps re-runs every reactive loader in
 * the mounted tree, which is why the 2026-08-17 capture's worst measured event was a resume: a 1,325ms
 * full scan inside a 3,837ms JS-thread block, then another 2,739ms block two seconds later.
 *
 * `noteAppForegrounded()` opens a window in which coalesced emits collapse into a single trailing bump at
 * the END of the window. The controls matter as much as the win: an explicit `bumpVersion()` (a user
 * action) must still notify immediately, and once the window closes the normal 140ms debounce must be back
 * exactly as it was.
 *
 * Mirrors the mock setup in `store.change-echo.test.ts`: a fake handle models `total_changes()` so writes
 * can be placed on arbitrary tick boundaries relative to the delivery of their change events.
 */

import {
  __resetResumeCoalescingForTest,
  bumpVersion,
  getVersion,
  noteAppForegrounded,
  subscribe,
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
      return {
        remove: () => {
          holder.fire = null;
        },
      };
    },
  };
});
jest.mock('@/data/db', () => {
  const handle = {
    totalChanges: 0,
    getFirstSync: (sql: string) => (sql.includes('total_changes') ? { n: handle.totalChanges } : null),
  };
  return { expoDb: handle, db: null, hasDatabase: true, __handle: handle };
});

const changeHolder = (
  jest.requireMock('@/data/native-sqlite') as {
    __holder: { fire: ((event: { tableName: string }) => void) | null };
  }
).__holder;
const dbHandle = (jest.requireMock('@/data/db') as { __handle: { totalChanges: number } }).__handle;

/** The window `emitSoon` normally schedules its trailing bump through. */
const SOFT_EMIT_MS = 140;
/** The window a resume collapses into one bump (see `RESUME_COALESCE_MS`). */
const RESUME_COALESCE_MS = 900;

/**
 * Model one writer in the herd: a row lands (so the change is not dropped as a redundant echo) and its
 * native change event is delivered, `ms` after the previous one.
 */
function writerLands(ms: number, tableName = 'people'): void {
  jest.advanceTimersByTime(ms);
  dbHandle.totalChanges += 1;
  changeHolder.fire?.({ tableName });
}

let unsubscribe: () => void;
let notifications: number;

beforeEach(() => {
  jest.useFakeTimers();
  __resetResumeCoalescingForTest();
  // `totalChanges` is deliberately NOT reset between tests: it models SQLite's session-lifetime
  // `total_changes()`, and the store's echo filter compares against the value at the last bump — rewinding
  // it would make a fresh write look like the late echo of an earlier one and be dropped.
  notifications = 0;
  unsubscribe = subscribe(() => {
    notifications += 1;
  });
});

afterEach(() => {
  unsubscribe();
  __resetResumeCoalescingForTest();
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
});

describe('the resume-coalescing window', () => {
  it('should collapse a resume herd of writers into ONE bump', () => {
    // Arrange: the app comes back to the foreground.
    noteAppForegrounded();

    // Act: five writers land across ~800ms — spaced FAR wider than the 140ms debounce, so before this
    // each one produced its own bump and its own full loader cascade.
    writerLands(0);
    writerLands(200);
    writerLands(200);
    writerLands(200);
    writerLands(200);
    // Nothing has fired yet: the single timer is armed for the end of the window.
    expect(notifications).toBe(0);
    jest.advanceTimersByTime(RESUME_COALESCE_MS);

    // Assert: one bump for the whole herd, so the mounted tree reconciles once instead of five times.
    expect(notifications).toBe(1);
  });

  it('should not delay a user-initiated write, which bumps immediately', () => {
    // Arrange: inside the resume window.
    noteAppForegrounded();
    writerLands(0);
    const before = getVersion();

    // Act: the user taps something that writes and bumps explicitly (`setCircle`, `recordSkip`, …).
    bumpVersion();

    // Assert: notified in the same tick, and the pending herd timer was superseded rather than added to.
    expect(notifications).toBe(1);
    expect(getVersion()).toBe(before + 1);
    jest.advanceTimersByTime(RESUME_COALESCE_MS * 2);
    expect(notifications).toBe(1);
  });

  it('should be back to the normal 140ms debounce once the window has passed', () => {
    // Arrange: a resume window that has since expired.
    noteAppForegrounded();
    jest.advanceTimersByTime(RESUME_COALESCE_MS + 1);
    notifications = 0;

    // Act: a write lands in steady-state use.
    dbHandle.totalChanges += 1;
    changeHolder.fire?.({ tableName: 'people' });
    jest.advanceTimersByTime(SOFT_EMIT_MS - 1);
    expect(notifications).toBe(0);
    jest.advanceTimersByTime(2);

    // Assert: refreshed on the ordinary short window, so nothing in normal use got slower.
    expect(notifications).toBe(1);
  });

  it('should still coalesce steady-state bursts after a resume, one bump per burst', () => {
    // Arrange: no resume in progress.
    __resetResumeCoalescingForTest();

    // Act: a bulk write's per-row events, all inside one debounce window.
    for (let i = 0; i < 20; i += 1) {
      dbHandle.totalChanges += 1;
      changeHolder.fire?.({ tableName: 'touchpoints' });
    }
    jest.advanceTimersByTime(SOFT_EMIT_MS + 1);

    // Assert
    expect(notifications).toBe(1);
  });
});
