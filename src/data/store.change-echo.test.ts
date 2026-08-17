/**
 * Dropping the LATE ECHO of a write the writer already bumped for.
 *
 * Every explicit writer (`setCircle`, `recordSkip`, `addTouchpoint`, …) writes its row and calls
 * `bumpVersion()` in the same tick, so subscribers re-render against the finished write immediately.
 * iOS then delivers that row's native change event on a much later tick — measured at 640–840ms after
 * the write on an 8.3k-person database — and the listener used to notify AGAIN for it. That second
 * notification carries no new rows, but it re-runs every `useDbValue` loader in the mounted tree and
 * re-renders every screen, which is precisely the residual ~800ms JS-thread block the device log showed
 * after each circle pick (`sc #<n>` → cascade, then a second identical cascade ~800ms later).
 *
 * The discriminator is SQLite's `total_changes()`: an event that arrives without the row counter having
 * moved past the last bump cannot be showing anyone a row they have not already seen. The controls are
 * the point — a write that never bumped, and a write that lands AFTER the bump, must both still notify,
 * or the fix would silently strand real changes on screen.
 *
 * Mirrors the mock setup in `store.async-change-delivery.test.ts`: a fake handle models `total_changes()`
 * so a test can put an arbitrary tick boundary between a write and the delivery of its events.
 */

import { bumpVersion, getVersion, isRedundantChangeEcho, runBatched, subscribe } from './store';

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

/** The coalescing window `emitSoon` schedules its trailing bump through. */
const SOFT_EMIT_MS = 140;

function emitChange(tableName = 'people'): void {
  changeHolder.fire?.({ tableName });
}

/** Write `rows` rows WITHOUT delivering their change events; the returned function delivers them. */
function writeDeferred(tableName: string, rows: number): () => void {
  dbHandle.totalChanges += rows;
  return () => {
    for (let i = 0; i < rows; i += 1) emitChange(tableName);
  };
}

/** Let any pending coalesced (`emitSoon`) notification fire. */
function settleSoftEmit(): void {
  jest.advanceTimersByTime(SOFT_EMIT_MS + 1);
}

describe('isRedundantChangeEcho', () => {
  it('should treat an event that did not advance the row counter as an echo', () => {
    // Arrange: the last bump was taken with 10 rows written in the session's history.
    const lastFired = 10;

    // Act / Assert: the counter standing still (or, defensively, going backwards) means no unseen row.
    expect(isRedundantChangeEcho(lastFired, 10)).toBe(true);
    expect(isRedundantChangeEcho(lastFired, 9)).toBe(true);
  });

  it('should treat an event that advanced the row counter as a real change', () => {
    // Arrange / Act / Assert: a row landed after the bump, so somebody has something new to render.
    expect(isRedundantChangeEcho(10, 11)).toBe(false);
  });

  it('should never claim an echo before the first bump or without a row counter', () => {
    // Arrange / Act / Assert: with no baseline (or no `total_changes()` at all, as on the web host)
    // the only safe answer is "notify".
    expect(isRedundantChangeEcho(null, 10)).toBe(false);
    expect(isRedundantChangeEcho(10, null)).toBe(false);
    expect(isRedundantChangeEcho(null, null)).toBe(false);
  });
});

describe('store change-event echo suppression', () => {
  let notified: number;
  let unsubscribe: () => void;

  beforeEach(() => {
    jest.useFakeTimers();
    notified = 0;
    unsubscribe = subscribe(() => {
      notified += 1;
    });
  });

  afterEach(() => {
    unsubscribe();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('should not re-notify when the late echo of an already-bumped write arrives', () => {
    // Arrange: a circle pick — one row written, then the writer's own synchronous `bumpVersion()`.
    const deliver = writeDeferred('people', 1);
    bumpVersion();
    expect(notified).toBe(1);
    const afterWrite = getVersion();

    // Act: iOS delivers that row's change event hundreds of ms later.
    jest.advanceTimersByTime(800);
    deliver();
    settleSoftEmit();

    // Assert: the echo showed nobody a row they hadn't already rendered, so it changed nothing.
    expect(notified).toBe(1);
    expect(getVersion()).toBe(afterWrite);
  });

  it('should still notify for a write whose only signal is its change event', () => {
    // Arrange: baseline the echo filter, then let a background job write without bumping.
    bumpVersion();
    notified = 0;
    const deliver = writeDeferred('people', 1);

    // Act.
    deliver();
    settleSoftEmit();

    // Assert: the row counter moved past the last bump, so the screen must refresh.
    expect(notified).toBe(1);
  });

  it('should still notify for a write that lands after the bump it was not part of', () => {
    // Arrange: a user edit bumps, and only THEN does an unrelated write land.
    writeDeferred('people', 1);
    bumpVersion();
    notified = 0;
    const deliverLater = writeDeferred('touchpoints', 1);

    // Act: both events arrive together — the stale echo and the genuinely newer row.
    deliverLater();
    settleSoftEmit();

    // Assert: the newer row wins; suppression can only ever drop a duplicate.
    expect(notified).toBe(1);
  });

  it('should coalesce a batched bulk write into exactly one notification', () => {
    // Arrange: a merge repointing many rows, whose per-row events fire inline inside the batch.
    bumpVersion();
    notified = 0;

    // Act.
    runBatched(() => {
      const deliver = writeDeferred('people', 25);
      deliver();
    });
    settleSoftEmit();

    // Assert: the batch unwind fires once — the echo filter must not add or remove a notification here.
    expect(notified).toBe(1);
  });
});

/**
 * Fix #2 — coalescing the background bookkeeping bump storm (the paired-desktop `last_synced_at`
 * heartbeat stamped on EVERY foreground sync pass). Its only reactive reader is the Settings "last
 * synced" label, so it takes a longer-debounced refresh path: the delay lets its late-delivered change
 * event classify BEFORE the bump, so the people reload folds instead of full-scanning, and a burst
 * collapses into one refresh. A user-data write always takes the fast path and supersedes it — the
 * point being that this can only ever DELAY a bookkeeping-only refresh, never drop a real change.
 */
describe('store bookkeeping-only bump coalescing', () => {
  /** Must match `BOOKKEEPING_EMIT_MS` in store.ts. */
  const BOOKKEEPING_EMIT_MS = 1000;

  let notified: number;
  let unsubscribe: () => void;

  beforeEach(() => {
    jest.useFakeTimers();
    notified = 0;
    unsubscribe = subscribe(() => {
      notified += 1;
    });
    // Baseline the echo filter so subsequent deferred writes are seen as real (counter-advancing).
    bumpVersion();
    notified = 0;
  });

  afterEach(() => {
    unsubscribe();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('should NOT fire a heartbeat on the fast window, but fire on the longer bookkeeping window', () => {
    const deliver = writeDeferred('paired_desktop', 1);
    deliver();

    // The 140ms fast window elapses — a bookkeeping-only refresh must not have fired yet.
    jest.advanceTimersByTime(SOFT_EMIT_MS + 1);
    expect(notified).toBe(0);

    // It settles on the longer window (so the row's change event has time to classify first).
    jest.advanceTimersByTime(BOOKKEEPING_EMIT_MS);
    expect(notified).toBe(1);
  });

  it('should collapse a burst of heartbeats into a single refresh', () => {
    for (let i = 0; i < 5; i += 1) {
      const deliver = writeDeferred('paired_desktop', 1);
      deliver();
      jest.advanceTimersByTime(100); // still inside the window; each event re-arms the trailing timer
    }
    expect(notified).toBe(0);

    jest.advanceTimersByTime(BOOKKEEPING_EMIT_MS);
    expect(notified).toBe(1); // one refresh for the whole burst
  });

  it('should let a user-data write take the fast path and supersede a pending heartbeat', () => {
    const beat = writeDeferred('paired_desktop', 1);
    beat(); // arms the slow bookkeeping timer
    const edit = writeDeferred('people', 1);
    edit(); // a real user-data write → fast path

    jest.advanceTimersByTime(SOFT_EMIT_MS + 1);
    expect(notified).toBe(1); // fast bump fired, covering the heartbeat row too

    // The fast bump cleared the slow timer, so no second (redundant) refresh follows.
    jest.advanceTimersByTime(BOOKKEEPING_EMIT_MS);
    expect(notified).toBe(1);
  });

  it('should never DROP a real user-data change that follows a heartbeat', () => {
    const beat = writeDeferred('paired_desktop', 1);
    beat();
    jest.advanceTimersByTime(BOOKKEEPING_EMIT_MS + 1); // heartbeat refresh settles
    expect(notified).toBe(1);

    // A genuine edit afterwards still notifies on its own fast path.
    const edit = writeDeferred('touchpoints', 1);
    edit();
    jest.advanceTimersByTime(SOFT_EMIT_MS + 1);
    expect(notified).toBe(2);
  });
});
