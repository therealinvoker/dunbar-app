/// <reference types="jest" />
import { InteractionManager } from 'react-native';

import {
  STORE_REVIEW_ASKS_KEY,
  STORE_REVIEW_CAUGHT_UP_USED_KEY,
  STORE_REVIEW_COOLDOWN_DAYS,
  STORE_REVIEW_MAX_ASKS_PER_YEAR,
  STORE_REVIEW_MAX_SYNC_PASS_MS,
  STORE_REVIEW_MIN_APP_RUNS,
  STORE_REVIEW_SETTLE_DELAY_MS,
  STORE_REVIEW_YEAR_DAYS,
  maybeAskForReview,
  noteCaughtUpReached,
  noteDesktopSyncOutcome,
  parseAskLedger,
  pruneAskLedger,
  resetStoreReviewSessionForTests,
  shouldAskForReview,
  syncOutcomeChangedSomething,
  syncPassWasBriskEnough,
} from './store-review';

// A mutable stand-in for the SQLite settings table, so the ledger genuinely persists across calls
// within a test (and across a simulated relaunch). `mock`-prefixed names are allowed inside the
// hoisted jest.mock factory and are only read lazily, so they're initialized by the time it runs.
const mockSettings: Record<string, string> = {};
jest.mock('@/data/repository', () => ({
  getSetting: (key: string): Promise<string | undefined> => Promise.resolve(mockSettings[key]),
  setSetting: (key: string, value: string): Promise<void> => {
    mockSettings[key] = value;
    return Promise.resolve();
  },
}));

// The store API is the one dependency we can never observe the effects of in production (no
// callback), so the test drives both of its answers directly.
let mockAvailable = true;
const mockRequestReview = jest.fn(() => Promise.resolve());
jest.mock('expo-store-review', () => ({
  isAvailableAsync: (): Promise<boolean> => Promise.resolve(mockAvailable),
  requestReview: (): Promise<void> => mockRequestReview(),
}));

// Cold-start count backing the day-one guard. Held well above any plausible threshold by default so
// the guard is out of the way except in the test that exercises it.
let mockAppRuns = 50;
jest.mock('@/hooks/use-onboarding-hints', () => ({
  getAppRunCount: (): number => mockAppRuns,
}));

const DAY_MS = 86_400_000;
/** A fixed "now" well past the rolling year, so ledger entries can be dated either side of it. */
const NOW = Date.UTC(2026, 5, 1);

/** Seed the persisted ledger with explicit attempt timestamps. */
function seedLedger(...asks: number[]): void {
  mockSettings[STORE_REVIEW_ASKS_KEY] = JSON.stringify(asks);
}

/** The attempt timestamps currently persisted. */
function storedLedger(): number[] {
  return parseAskLedger(mockSettings[STORE_REVIEW_ASKS_KEY]);
}

/**
 * Let a fire-and-forget trigger's async chain settle. The `note*` entry points return `void` by
 * contract (a success path must never be able to await, or fail on, a review prompt), so there is no
 * promise to hold; draining the microtask queue is what makes their effects observable. Purely
 * microtasks, so it works the same whether or not the test has fake timers installed.
 */
async function flush(): Promise<void> {
  for (let tick = 0; tick < 10; tick++) await Promise.resolve();
}

beforeEach(() => {
  for (const key of Object.keys(mockSettings)) delete mockSettings[key];
  mockAvailable = true;
  mockAppRuns = 50;
  mockRequestReview.mockClear();
  resetStoreReviewSessionForTests();
  // Fake timers throughout, so the settle delay never lets a scheduled request escape into a later
  // test. The one case that cares about the delay advances them explicitly.
  jest.useFakeTimers();
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('parseAskLedger', () => {
  it('should read a well-formed ledger of attempt timestamps', () => {
    const asks = parseAskLedger(JSON.stringify([1000, 2000]));

    expect(asks).toEqual([1000, 2000]);
  });

  it('should degrade a missing or corrupt ledger to "no record" rather than throwing', () => {
    // The failure direction matters: an unreadable ledger must never read as "we've asked a lot"
    // (which would silently disable the prompt forever), and must never take down the success path
    // that called us. iOS's own 365/3 cap still bounds the worst case.
    expect(parseAskLedger(undefined)).toEqual([]);
    expect(parseAskLedger('')).toEqual([]);
    expect(parseAskLedger('not json')).toEqual([]);
    expect(parseAskLedger('{"asks":[1]}')).toEqual([]);
  });

  it('should drop non-numeric entries rather than admitting them to the ledger', () => {
    const asks = parseAskLedger('[1000,"nope",null,2000]');

    expect(asks).toEqual([1000, 2000]);
  });
});

describe('pruneAskLedger', () => {
  it('should keep only attempts inside the rolling year, oldest first', () => {
    const insideYear = NOW - 10 * DAY_MS;
    const outsideYear = NOW - (STORE_REVIEW_YEAR_DAYS + 1) * DAY_MS;

    const pruned = pruneAskLedger([insideYear, outsideYear], NOW);

    expect(pruned).toEqual([insideYear]);
  });
});

describe('shouldAskForReview', () => {
  const base = { now: NOW, asks: [], askedThisSession: false, available: true, appRuns: 50 };

  it('should allow the first ask when nothing has been spent', () => {
    expect(shouldAskForReview(base)).toBe(true);
  });

  it('should refuse while the cooldown since the last attempt is still running', () => {
    const justInsideCooldown = NOW - (STORE_REVIEW_COOLDOWN_DAYS - 1) * DAY_MS;

    expect(shouldAskForReview({ ...base, asks: [justInsideCooldown] })).toBe(false);
  });

  it('should allow again once the cooldown has fully elapsed', () => {
    const pastCooldown = NOW - (STORE_REVIEW_COOLDOWN_DAYS + 1) * DAY_MS;

    expect(shouldAskForReview({ ...base, asks: [pastCooldown] })).toBe(true);
  });

  it('should refuse once the rolling-year cap is reached, even long past the cooldown', () => {
    // Every attempt is old enough that the cooldown alone would let this through — so a refusal here
    // can only be the cap, which is the thing under test.
    const spent = Array.from(
      { length: STORE_REVIEW_MAX_ASKS_PER_YEAR },
      (_, i) => NOW - (STORE_REVIEW_COOLDOWN_DAYS + 1 + i) * DAY_MS,
    );

    expect(shouldAskForReview({ ...base, asks: spent })).toBe(false);
  });

  it('should ignore attempts that have aged out of the rolling year when counting against the cap', () => {
    const agedOut = Array.from(
      { length: STORE_REVIEW_MAX_ASKS_PER_YEAR },
      (_, i) => NOW - (STORE_REVIEW_YEAR_DAYS + 1 + i) * DAY_MS,
    );

    expect(shouldAskForReview({ ...base, asks: agedOut })).toBe(true);
  });

  it('should refuse a second ask in the same session', () => {
    expect(shouldAskForReview({ ...base, askedThisSession: true })).toBe(false);
  });

  it('should refuse when the store review API reports no in-app sheet is available', () => {
    expect(shouldAskForReview({ ...base, available: false })).toBe(false);
  });

  it('should refuse the launches before the day-one guard and allow the one that meets it', () => {
    // The guard exists to stop a brand-new user reaching the caught-up card straight out of onboarding
    // from spending the guaranteed first ask. Asserted against the SHIPPED value rather than derived
    // from the constant, because a test written as `toBe(MIN_APP_RUNS <= n)` passes at every value
    // including 0 — it would pin nothing at all.
    expect(STORE_REVIEW_MIN_APP_RUNS).toBe(3);

    expect(shouldAskForReview({ ...base, appRuns: 0 })).toBe(false);
    expect(shouldAskForReview({ ...base, appRuns: 1 })).toBe(false);
    expect(shouldAskForReview({ ...base, appRuns: 2 })).toBe(false);
    expect(shouldAskForReview({ ...base, appRuns: 3 })).toBe(true);
  });
});

describe('syncPassWasBriskEnough', () => {
  it('should accept a pass that finished well inside the threshold', () => {
    expect(syncPassWasBriskEnough(0)).toBe(true);
    expect(syncPassWasBriskEnough(1_200)).toBe(true);
  });

  it('should refuse a pass slower than the threshold', () => {
    expect(syncPassWasBriskEnough(STORE_REVIEW_MAX_SYNC_PASS_MS * 2)).toBe(false);
  });

  it('should treat the boundary as inclusive, refusing only what EXCEEDS it', () => {
    // Documented behaviour, pinned so a later `<` vs `<=` edit can't drift from the docs.
    expect(syncPassWasBriskEnough(STORE_REVIEW_MAX_SYNC_PASS_MS - 1)).toBe(true);
    expect(syncPassWasBriskEnough(STORE_REVIEW_MAX_SYNC_PASS_MS)).toBe(true);
    expect(syncPassWasBriskEnough(STORE_REVIEW_MAX_SYNC_PASS_MS + 1)).toBe(false);
  });

  it('should refuse an unmeasurable duration rather than assume it was fast', () => {
    // A caller that couldn't measure the pass has given us no evidence of a good moment. Refusing is
    // the direction that can only cost a missed ask.
    expect(syncPassWasBriskEnough(Number.NaN)).toBe(false);
    expect(syncPassWasBriskEnough(Number.POSITIVE_INFINITY)).toBe(false);
    expect(syncPassWasBriskEnough(-1)).toBe(false);
  });
});

describe('syncOutcomeChangedSomething', () => {
  it('should accept a sync that succeeded and committed a non-empty union', () => {
    expect(syncOutcomeChangedSomething({ status: 'decided', decision: 'auto-apply' })).toBe(true);
  });

  it('should reject a FAILED sync', () => {
    // Prompting for a review right after telling the user we couldn't reach their Mac is the most
    // reliable way to buy a one-star review.
    expect(syncOutcomeChangedSomething({ status: 'unreachable' })).toBe(false);
  });

  it('should reject the no-op pass that runs on every foreground return', () => {
    // Both shapes of "nothing changed": the digest short-circuit that never merged at all, and a
    // completed merge whose delta was empty (`hasSnapshotDelta` false → `noop`).
    expect(syncOutcomeChangedSomething({ status: 'unchanged' })).toBe(false);
    expect(syncOutcomeChangedSomething({ status: 'decided', decision: 'noop' })).toBe(false);
  });

  it('should reject a pass that changed nothing locally or settled nothing', () => {
    expect(syncOutcomeChangedSomething({ status: 'pushed-only' })).toBe(false);
    expect(syncOutcomeChangedSomething({ status: 'decided', decision: 'prompt-conflicts' })).toBe(false);
    expect(syncOutcomeChangedSomething({ status: 'decided', decision: 'prompt-enrichment' })).toBe(false);
    expect(syncOutcomeChangedSomething({ status: 'decided', decision: 'full-preview' })).toBe(false);
    expect(syncOutcomeChangedSomething({ status: 'not-paired' })).toBe(false);
    expect(syncOutcomeChangedSomething({ status: 'already-running' })).toBe(false);
  });
});

describe('maybeAskForReview', () => {
  it('should book an ask and record the attempt in the ledger', async () => {
    const booked = await maybeAskForReview('caught-up', { now: () => NOW, schedule: () => {} });

    expect(booked).toBe(true);
    expect(storedLedger()).toEqual([NOW]);
  });

  it('should request the review only AFTER the moment settles, off the interaction path', async () => {
    const runAfterInteractions = jest
      .spyOn(InteractionManager, 'runAfterInteractions')
      .mockImplementation((task: unknown) => {
        (task as () => void)();
        return { then: jest.fn(), done: jest.fn(), cancel: jest.fn() } as never;
      });

    await maybeAskForReview('desktop-sync', { now: () => NOW });

    // Nothing fires in the same beat as the success moment.
    expect(mockRequestReview).not.toHaveBeenCalled();

    jest.advanceTimersByTime(STORE_REVIEW_SETTLE_DELAY_MS);

    expect(runAfterInteractions).toHaveBeenCalledTimes(1);
    expect(mockRequestReview).toHaveBeenCalledTimes(1);
  });

  it('should no-op safely when the store review API is unavailable', async () => {
    // Web (the Mac app's embedded export), TestFlight, a simulator. Nothing is asked, nothing is
    // spent, and — critically — no ledger entry is written, so the ask survives for a build that can
    // actually show the sheet.
    mockAvailable = false;

    const booked = await maybeAskForReview('caught-up', { now: () => NOW, schedule: () => {} });

    expect(booked).toBe(false);
    expect(mockRequestReview).not.toHaveBeenCalled();
    expect(mockSettings[STORE_REVIEW_ASKS_KEY]).toBeUndefined();
    expect(mockSettings[STORE_REVIEW_CAUGHT_UP_USED_KEY]).toBeUndefined();
  });

  it('should no-op safely when the store review API itself throws', async () => {
    const booked = await maybeAskForReview('caught-up', {
      now: () => NOW,
      available: () => Promise.reject(new Error('native module missing')),
      schedule: () => {},
    });

    expect(booked).toBe(false);
    expect(storedLedger()).toEqual([]);
  });

  it('should never ask twice in the same session', async () => {
    const first = await maybeAskForReview('caught-up', { now: () => NOW, schedule: () => {} });
    // A different trigger, minutes later in the same sitting, and well clear of the cooldown check
    // (there is only one prior attempt, and it's from this same session).
    const second = await maybeAskForReview('desktop-sync', {
      now: () => NOW + 5 * 60_000,
      schedule: () => {},
    });

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(storedLedger()).toEqual([NOW]);
  });

  it('should block the next session\u2019s ask until the cooldown elapses', async () => {
    seedLedger(NOW);
    // A fresh launch clears the session guard; only the persisted ledger stands between the user and
    // a second prompt, which is exactly the loophole the cooldown exists to close.
    resetStoreReviewSessionForTests();

    const tooSoon = await maybeAskForReview('desktop-sync', {
      now: () => NOW + (STORE_REVIEW_COOLDOWN_DAYS - 1) * DAY_MS,
      schedule: () => {},
    });

    expect(tooSoon).toBe(false);
    expect(storedLedger()).toEqual([NOW]);
  });

  it('should allow the next ask once the cooldown has elapsed', async () => {
    seedLedger(NOW);
    resetStoreReviewSessionForTests();
    const later = NOW + (STORE_REVIEW_COOLDOWN_DAYS + 1) * DAY_MS;

    const booked = await maybeAskForReview('desktop-sync', { now: () => later, schedule: () => {} });

    expect(booked).toBe(true);
    expect(storedLedger()).toEqual([NOW, later]);
  });

  it('should hold the rolling-year cap across sessions', async () => {
    // A full year's budget, every entry old enough that the cooldown would wave it through — so the
    // refusal can only come from the cap.
    seedLedger(
      ...Array.from(
        { length: STORE_REVIEW_MAX_ASKS_PER_YEAR },
        (_, i) => NOW - (STORE_REVIEW_COOLDOWN_DAYS + 1 + i) * DAY_MS,
      ),
    );
    resetStoreReviewSessionForTests();

    const booked = await maybeAskForReview('desktop-sync', { now: () => NOW, schedule: () => {} });

    expect(booked).toBe(false);
    expect(storedLedger()).toHaveLength(STORE_REVIEW_MAX_ASKS_PER_YEAR);
  });

  it('should prune attempts that aged out of the rolling year when it records a new one', async () => {
    const agedOut = NOW - (STORE_REVIEW_YEAR_DAYS + 5) * DAY_MS;
    seedLedger(agedOut);

    await maybeAskForReview('assistant-answer', { now: () => NOW, schedule: () => {} });

    expect(storedLedger()).toEqual([NOW]);
  });

  it('should not let a failed settings write take down the success path that called it', async () => {
    const booked = await maybeAskForReview('assistant-answer', {
      now: () => NOW,
      write: () => Promise.reject(new Error('database is locked')),
      schedule: () => {},
    });

    expect(booked).toBe(false);
  });
});

describe('noteCaughtUpReached', () => {
  it('should spend the guaranteed first ask and mark the trigger permanently used', async () => {
    noteCaughtUpReached();
    await flush();

    expect(mockSettings[STORE_REVIEW_CAUGHT_UP_USED_KEY]).toBe('1');
    expect(storedLedger()).toHaveLength(1);
  });

  it('should never fire a second time, in this session or any later one', async () => {
    noteCaughtUpReached();
    await flush();
    const afterFirst = storedLedger();

    // Landing on the card again in the same sitting: collapsed before it reaches the settings table.
    noteCaughtUpReached();
    await flush();

    // A relaunch a full year later — every budget gate would now permit an ask, so only the persisted
    // once-ever flag can be what stops this one.
    resetStoreReviewSessionForTests();
    noteCaughtUpReached();
    await flush();

    expect(afterFirst).toHaveLength(1);
    expect(storedLedger()).toEqual(afterFirst);
  });
});

describe('noteDesktopSyncOutcome', () => {
  /** A pass duration comfortably inside the slow-sync guard, for the cases that aren't about timing. */
  const BRISK_MS = 900;

  it('should not prompt after a sync that FAILED', async () => {
    noteDesktopSyncOutcome({ status: 'unreachable' }, BRISK_MS);
    await flush();

    expect(storedLedger()).toEqual([]);
    expect(mockRequestReview).not.toHaveBeenCalled();
  });

  it('should not prompt after the no-op pass that changed nothing', async () => {
    noteDesktopSyncOutcome({ status: 'unchanged' }, BRISK_MS);
    noteDesktopSyncOutcome({ status: 'decided', decision: 'noop' }, BRISK_MS);
    await flush();

    expect(storedLedger()).toEqual([]);
    expect(mockRequestReview).not.toHaveBeenCalled();
  });

  it('should prompt after a FAST sync that succeeded and changed something', async () => {
    noteDesktopSyncOutcome({ status: 'decided', decision: 'auto-apply' }, BRISK_MS);
    await flush();

    expect(storedLedger()).toHaveLength(1);
  });

  it('should NOT prompt after a slow sync, even though it succeeded and changed something', async () => {
    // The pass did everything right and the user still sat through it. Asking on the far side of a
    // stall is how a good feature earns a one-star review.
    noteDesktopSyncOutcome(
      { status: 'decided', decision: 'auto-apply' },
      STORE_REVIEW_MAX_SYNC_PASS_MS + 1,
    );
    await flush();

    expect(storedLedger()).toEqual([]);
    expect(mockRequestReview).not.toHaveBeenCalled();
  });

  it('should still prompt for a pass sitting exactly ON the threshold', async () => {
    noteDesktopSyncOutcome(
      { status: 'decided', decision: 'auto-apply' },
      STORE_REVIEW_MAX_SYNC_PASS_MS,
    );
    await flush();

    expect(storedLedger()).toHaveLength(1);
  });

  it('should leave the ask unspent when a slow pass is refused, so a later fast one can take it', async () => {
    // The refusal must be free: a slow pass writes no ledger entry and must not consume the
    // once-per-session allowance, or one bad LAN moment would cost the whole session's ask.
    noteDesktopSyncOutcome(
      { status: 'decided', decision: 'auto-apply' },
      STORE_REVIEW_MAX_SYNC_PASS_MS + 5_000,
    );
    await flush();
    expect(storedLedger()).toEqual([]);

    noteDesktopSyncOutcome({ status: 'decided', decision: 'auto-apply' }, BRISK_MS);
    await flush();

    expect(storedLedger()).toHaveLength(1);
  });
});
