/// <reference types="jest" />
import { InteractionManager, Linking, Platform } from 'react-native';

import {
  STORE_REVIEW_ASKS_KEY,
  STORE_REVIEW_CAUGHT_UP_USED_KEY,
  STORE_REVIEW_COOLDOWN_DAYS,
  STORE_REVIEW_MAX_ASKS_PER_YEAR,
  STORE_REVIEW_MIN_APP_RUNS,
  STORE_REVIEW_SETTLE_DELAY_MS,
  STORE_REVIEW_URL,
  STORE_REVIEW_YEAR_DAYS,
  isAskablePlatform,
  maybeAskForReview,
  noteAssistantAnswerApplied,
  noteCaughtUpReached,
  noteDevicePaired,
  parseAskLedger,
  pruneAskLedger,
  resetStoreReviewSessionForTests,
  shouldAskForReview,
  type StoreReviewDeps,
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

// THE PROBE. `requireOptionalNativeModule` is what decides between the in-app sheet and the consented
// deep link, so the test drives it directly: `null` reproduces every binary shipped so far, an object
// reproduces a FUTURE native build containing `expo-store-review`. That second case is the only cover
// the native branch has — it cannot run on a real device today.
let mockSheet: unknown = null;
const mockRequireOptional = jest.fn((name: string) => (name === 'ExpoStoreReview' ? mockSheet : null));
jest.mock('expo', () => ({
  requireOptionalNativeModule: (name: string): unknown => mockRequireOptional(name),
}));

// The in-app consent dialog, reduced to its answer.
let mockConsent = true;
const mockRequestConsent = jest.fn(() => Promise.resolve(mockConsent));
jest.mock('@/hooks/use-review-prompt', () => ({
  requestReviewConsent: (): Promise<boolean> => mockRequestConsent(),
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

/** Seed the persisted ledger with explicit delivered-ask timestamps. */
function seedLedger(...asks: number[]): void {
  mockSettings[STORE_REVIEW_ASKS_KEY] = JSON.stringify(asks);
}

/** The delivered-ask timestamps currently persisted. */
function storedLedger(): number[] {
  return parseAskLedger(mockSettings[STORE_REVIEW_ASKS_KEY]);
}

/**
 * The delivery promise the last `immediate()` evaluation handed to the scheduler, so a test can await
 * exactly the chain it started. Holding it is what keeps one test's fire-and-forget prompt from
 * resolving inside the next one and corrupting its call counts.
 */
let delivery: Promise<void> | null = null;

/**
 * Deps that make delivery immediate and awaitable: the scheduler runs the task at once instead of
 * waiting out the settle delay, and the clock is fixed. Everything else keeps its production
 * implementation, so these tests still exercise the real probe, consent and `openURL` wiring.
 */
function immediate(overrides: Partial<StoreReviewDeps> = {}): Partial<StoreReviewDeps> {
  return {
    now: () => NOW,
    schedule: (task) => {
      delivery = task();
    },
    ...overrides,
  };
}

/**
 * Settle everything the evaluation under test set in motion: the delivery promise when the test used
 * `immediate()`, plus a microtask drain for the cases that go through the REAL scheduler, where there
 * is no promise to hold — the `note*` entry points return `void` by contract, because a success path
 * must never be able to await, or fail on, a review prompt.
 */
async function flush(): Promise<void> {
  for (let tick = 0; tick < 20; tick++) await Promise.resolve();
  if (delivery) {
    const pending = delivery;
    delivery = null;
    await pending;
  }
}

let openURL: jest.SpiedFunction<typeof Linking.openURL>;

beforeEach(() => {
  for (const key of Object.keys(mockSettings)) delete mockSettings[key];
  mockSheet = null;
  mockConsent = true;
  mockAppRuns = 50;
  delivery = null;
  // `jest.restoreAllMocks()` does not restore a spy on jest-expo's `react-native` mock — the property
  // survives, so its call history would accumulate across the whole file and every count below would
  // be measuring the suite instead of the test. Clear everything explicitly, then re-establish the
  // implementations the cleared mocks need.
  jest.clearAllMocks();
  // `mockReset`, not `mockClear`: one test replaces the probe's implementation with a throw, and a
  // cleared-but-not-reset mock would carry that into every test after it.
  mockRequireOptional.mockReset();
  mockRequireOptional.mockImplementation((name: string) =>
    name === 'ExpoStoreReview' ? mockSheet : null,
  );
  mockRequestConsent.mockReset();
  mockRequestConsent.mockImplementation(() => Promise.resolve(mockConsent));
  resetStoreReviewSessionForTests();
  openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  // Fake timers throughout, so the settle delay never lets a scheduled prompt escape into a later
  // test. The cases that care about the delay advance them explicitly.
  jest.useFakeTimers();
});

afterEach(async () => {
  // Absorb any chain still in flight BEFORE the next test's counters are reset.
  await flush();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('parseAskLedger', () => {
  it('should read a well-formed ledger of delivered-ask timestamps', () => {
    expect(parseAskLedger(JSON.stringify([1000, 2000]))).toEqual([1000, 2000]);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['empty', '   '],
    ['not JSON', '{oh no'],
    ['not an array', JSON.stringify({ asks: [1] })],
  ])('should degrade a %s ledger to no record rather than throwing', (_label, raw) => {
    expect(parseAskLedger(raw)).toEqual([]);
  });

  it('should drop entries that are not finite numbers', () => {
    expect(parseAskLedger(JSON.stringify([1000, 'x', null, Infinity, 2000]))).toEqual([1000, 2000]);
  });
});

describe('pruneAskLedger', () => {
  it('should drop asks older than the rolling year and sort the rest oldest-first', () => {
    const old = NOW - (STORE_REVIEW_YEAR_DAYS + 1) * DAY_MS;
    const recent = NOW - 10 * DAY_MS;

    expect(pruneAskLedger([recent, old, NOW], NOW)).toEqual([recent, NOW]);
  });
});

describe('shouldAskForReview', () => {
  const base = { now: NOW, asks: [], askedThisSession: false, available: true, appRuns: 50 };

  it('should allow an ask when nothing stands in the way', () => {
    expect(shouldAskForReview(base)).toBe(true);
  });

  it('should refuse where asking makes no sense at all', () => {
    expect(shouldAskForReview({ ...base, available: false })).toBe(false);
  });

  it('should refuse a second ask in the same session', () => {
    expect(shouldAskForReview({ ...base, askedThisSession: true })).toBe(false);
  });

  it('should refuse until the day-one launch guard is satisfied', () => {
    expect(shouldAskForReview({ ...base, appRuns: STORE_REVIEW_MIN_APP_RUNS - 1 })).toBe(false);
    expect(shouldAskForReview({ ...base, appRuns: STORE_REVIEW_MIN_APP_RUNS })).toBe(true);
  });

  it('should refuse once the yearly cap is reached', () => {
    const spread = Array.from(
      { length: STORE_REVIEW_MAX_ASKS_PER_YEAR },
      (_, i) => NOW - (STORE_REVIEW_COOLDOWN_DAYS + 1 + i * 10) * DAY_MS,
    );

    expect(shouldAskForReview({ ...base, asks: spread })).toBe(false);
  });

  it('should not count asks that have aged out of the rolling year toward the cap', () => {
    const expired = Array.from(
      { length: STORE_REVIEW_MAX_ASKS_PER_YEAR },
      (_, i) => NOW - (STORE_REVIEW_YEAR_DAYS + 1 + i) * DAY_MS,
    );

    expect(shouldAskForReview({ ...base, asks: expired })).toBe(true);
  });

  it('should refuse inside the cooldown and allow once it has elapsed', () => {
    const inside = NOW - (STORE_REVIEW_COOLDOWN_DAYS - 1) * DAY_MS;
    const outside = NOW - (STORE_REVIEW_COOLDOWN_DAYS + 1) * DAY_MS;

    expect(shouldAskForReview({ ...base, asks: [inside] })).toBe(false);
    expect(shouldAskForReview({ ...base, asks: [outside] })).toBe(true);
  });
});

describe('isAskablePlatform', () => {
  it('should be true on native, where there is an App Store app to open', () => {
    expect(isAskablePlatform()).toBe(true);
  });

  it('should be false on web, which is what the Mac desktop app embeds', () => {
    const original = Platform.OS;
    try {
      // Reassigning `Platform.OS` is this repo's standard way to drive a platform branch in tests.
      Platform.OS = 'web';
      expect(isAskablePlatform()).toBe(false);
    } finally {
      Platform.OS = original;
    }
  });

  it('should stop a trigger dead on web, opening nothing and recording nothing', async () => {
    const original = Platform.OS;
    try {
      Platform.OS = 'web';
      const asked = await maybeAskForReview('caught-up', immediate());

      expect(asked).toBe(false);
      expect(mockRequestConsent).not.toHaveBeenCalled();
      expect(openURL).not.toHaveBeenCalled();
      expect(storedLedger()).toEqual([]);
    } finally {
      Platform.OS = original;
    }
  });
});

describe('the native sheet probe', () => {
  it('should find nothing on a binary without ExpoStoreReview — every build shipped so far', async () => {
    mockSheet = null;

    await maybeAskForReview('caught-up', immediate());
    await flush();

    expect(mockRequireOptional).toHaveBeenCalledWith('ExpoStoreReview');
    // Falls through to the consented deep link.
    expect(mockRequestConsent).toHaveBeenCalledTimes(1);
    expect(openURL).toHaveBeenCalledWith(STORE_REVIEW_URL);
  });

  it('should probe once per launch, not once per ask — a binary cannot gain a module while it runs', async () => {
    // Two deliveries inside ONE launch: the session lock allows only one ask, so drive the probe
    // through the caught-up trigger and then a fresh session with the ledger cleared.
    await maybeAskForReview('caught-up', immediate());
    await flush();
    expect(mockRequireOptional).toHaveBeenCalledTimes(1);

    // Same launch, so `sheetProbed` still holds: clear only the per-session lock and the ledger.
    delete mockSettings[STORE_REVIEW_ASKS_KEY];
    await maybeAskForReview('assistant-answer', immediate());
    await flush();

    // Refused by the session lock, and in any case the cached probe answer is reused.
    expect(mockRequireOptional).toHaveBeenCalledTimes(1);
  });

  // ── The future native build. None of this can execute on a device today; these tests are its
  //    only cover, and the reason the branch must not be deleted as dead code.
  it('should use the in-app sheet instead of the App Store when a future binary provides one', async () => {
    const requestReview = jest.fn(() => Promise.resolve());
    mockSheet = { isAvailableAsync: () => Promise.resolve(true), requestReview };

    await maybeAskForReview('caught-up', immediate());
    await flush();

    expect(requestReview).toHaveBeenCalledTimes(1);
    // The whole point: nobody is ejected from the app.
    expect(mockRequestConsent).not.toHaveBeenCalled();
    expect(openURL).not.toHaveBeenCalled();
    expect(storedLedger()).toEqual([NOW]);
  });

  it('should record the caught-up flag when the sheet spends the guaranteed first ask', async () => {
    mockSheet = { isAvailableAsync: () => Promise.resolve(true), requestReview: () => Promise.resolve() };

    await maybeAskForReview('caught-up', immediate());
    await flush();

    expect(mockSettings[STORE_REVIEW_CAUGHT_UP_USED_KEY]).toBe('1');
  });

  it('should treat a module with no isAvailableAsync as usable', async () => {
    const requestReview = jest.fn(() => Promise.resolve());
    mockSheet = { requestReview };

    await maybeAskForReview('caught-up', immediate());
    await flush();

    expect(requestReview).toHaveBeenCalledTimes(1);
  });

  it('should fall back to the consent dialog when the sheet reports itself unusable', async () => {
    const requestReview = jest.fn(() => Promise.resolve());
    mockSheet = { isAvailableAsync: () => Promise.resolve(false), requestReview };

    await maybeAskForReview('caught-up', immediate());
    await flush();

    expect(requestReview).not.toHaveBeenCalled();
    expect(mockRequestConsent).toHaveBeenCalledTimes(1);
    expect(openURL).toHaveBeenCalledWith(STORE_REVIEW_URL);
  });

  it('should fall back to the consent dialog when isAvailableAsync throws', async () => {
    mockSheet = {
      isAvailableAsync: () => Promise.reject(new Error('bridge gone')),
      requestReview: jest.fn(),
    };

    await maybeAskForReview('caught-up', immediate());
    await flush();

    expect(mockRequestConsent).toHaveBeenCalledTimes(1);
  });

  it('should not record an ask when the sheet itself rejects', async () => {
    mockSheet = {
      isAvailableAsync: () => Promise.resolve(true),
      requestReview: () => Promise.reject(new Error('OS declined')),
    };

    await maybeAskForReview('caught-up', immediate());
    await flush();

    expect(storedLedger()).toEqual([]);
    expect(mockSettings[STORE_REVIEW_CAUGHT_UP_USED_KEY]).toBeUndefined();
  });
});

describe('the consent dialog', () => {
  it('should open the App Store write-review URL when the user consents', async () => {
    mockConsent = true;

    await maybeAskForReview('caught-up', immediate());
    await flush();

    expect(openURL).toHaveBeenCalledWith(STORE_REVIEW_URL);
    expect(STORE_REVIEW_URL).toContain('action=write-review');
    expect(storedLedger()).toEqual([NOW]);
  });

  it('should open NOTHING when the user declines', async () => {
    mockConsent = false;

    await maybeAskForReview('caught-up', immediate());
    await flush();

    expect(mockRequestConsent).toHaveBeenCalledTimes(1);
    expect(openURL).not.toHaveBeenCalled();
  });

  // Deliberate policy, not an oversight: a decline is a completed interruption. If it did not start
  // the cooldown, the users least interested in reviewing us would be the ones asked most often.
  it('should spend an ask when the user declines, so the cooldown starts', async () => {
    mockConsent = false;

    await maybeAskForReview('caught-up', immediate());
    await flush();

    expect(storedLedger()).toEqual([NOW]);
    expect(mockSettings[STORE_REVIEW_CAUGHT_UP_USED_KEY]).toBe('1');
  });

  it('should NOT spend an ask when the user consents but the store fails to open', async () => {
    openURL.mockRejectedValue(new Error('no handler'));

    await maybeAskForReview('caught-up', immediate());
    await flush();

    expect(openURL).toHaveBeenCalledTimes(1);
    // They said yes and we broke; charging them a cooldown for our failure would be backwards.
    expect(storedLedger()).toEqual([]);
    expect(mockSettings[STORE_REVIEW_CAUGHT_UP_USED_KEY]).toBeUndefined();
  });

  it('should still refuse to re-ask this session after a failed open', async () => {
    openURL.mockRejectedValue(new Error('no handler'));
    await maybeAskForReview('caught-up', immediate());
    await flush();
    mockRequestConsent.mockClear();

    const second = await maybeAskForReview('device-paired', immediate());

    expect(second).toBe(false);
    expect(mockRequestConsent).not.toHaveBeenCalled();
  });

  it('should stamp the ledger with the delivery time, not the decision time', async () => {
    const later = NOW + 5_000;
    let clock = NOW;

    await maybeAskForReview('caught-up', {
      now: () => clock,
      schedule: (task) => {
        clock = later;
        task();
      },
    });
    await flush();

    expect(storedLedger()).toEqual([later]);
  });
});

describe('maybeAskForReview', () => {
  it('should wait out the settle delay before interrupting, then run off the interaction path', async () => {
    const runAfter = jest.spyOn(InteractionManager, 'runAfterInteractions');

    await maybeAskForReview('caught-up', { now: () => NOW });

    expect(mockRequestConsent).not.toHaveBeenCalled();
    jest.advanceTimersByTime(STORE_REVIEW_SETTLE_DELAY_MS);
    expect(runAfter).toHaveBeenCalledTimes(1);
  });

  it('should refuse a second trigger once one has committed this session', async () => {
    expect(await maybeAskForReview('caught-up', immediate())).toBe(true);
    await flush();

    expect(await maybeAskForReview('device-paired', immediate())).toBe(false);
  });

  // THE ORDERING HAZARD. The ledger is written on delivery, so it cannot be what stops two triggers
  // firing in the same tick from both passing the gate — `evaluationInFlight` is.
  it('should let only one of two triggers fired in the same tick commit an ask', async () => {
    const [a, b] = await Promise.all([
      maybeAskForReview('caught-up', immediate()),
      maybeAskForReview('device-paired', immediate()),
    ]);
    await flush();

    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(mockRequestConsent).toHaveBeenCalledTimes(1);
    expect(storedLedger()).toHaveLength(1);
  });

  it('should release the in-flight guard when an evaluation refuses, so a later trigger can ask', async () => {
    mockAppRuns = STORE_REVIEW_MIN_APP_RUNS - 1;
    expect(await maybeAskForReview('caught-up', immediate())).toBe(false);

    mockAppRuns = 50;
    expect(await maybeAskForReview('device-paired', immediate())).toBe(true);
  });

  it('should spend the caught-up ask exactly once, ever', async () => {
    expect(await maybeAskForReview('caught-up', immediate())).toBe(true);
    await flush();
    expect(mockSettings[STORE_REVIEW_CAUGHT_UP_USED_KEY]).toBe('1');

    // A later launch, with the cooldown long expired.
    resetStoreReviewSessionForTests();
    seedLedger(NOW - (STORE_REVIEW_COOLDOWN_DAYS + 1) * DAY_MS);

    expect(await maybeAskForReview('caught-up', immediate())).toBe(false);
  });

  it('should still allow a different trigger after the caught-up ask is spent', async () => {
    mockSettings[STORE_REVIEW_CAUGHT_UP_USED_KEY] = '1';

    expect(await maybeAskForReview('assistant-answer', immediate())).toBe(true);
  });

  it('should refuse inside the cooldown', async () => {
    seedLedger(NOW - (STORE_REVIEW_COOLDOWN_DAYS - 1) * DAY_MS);

    expect(await maybeAskForReview('device-paired', immediate())).toBe(false);
  });

  it('should not add a second entry to the ledger when it refuses', async () => {
    const recent = NOW - (STORE_REVIEW_COOLDOWN_DAYS - 1) * DAY_MS;
    seedLedger(recent);

    await maybeAskForReview('device-paired', immediate());
    await flush();

    expect(storedLedger()).toEqual([recent]);
  });

  it('should prune the year-old entries it rewrites', async () => {
    const expired = NOW - (STORE_REVIEW_YEAR_DAYS + 5) * DAY_MS;
    seedLedger(expired);

    await maybeAskForReview('device-paired', immediate());
    await flush();

    expect(storedLedger()).toEqual([NOW]);
  });

  it('should survive a settings layer that throws, without asking', async () => {
    const asked = await maybeAskForReview('caught-up', {
      ...immediate(),
      read: () => Promise.reject(new Error('db closed')),
    });

    expect(asked).toBe(false);
  });

  it('should survive a settings WRITE that throws after the user was asked', async () => {
    await expect(
      maybeAskForReview('caught-up', {
        ...immediate(),
        write: () => Promise.reject(new Error('db closed')),
      }),
    ).resolves.toBe(true);
    await flush();

    expect(openURL).toHaveBeenCalledTimes(1);
  });
});

describe('trigger entry points', () => {
  it('should return void so no success path can await or fail on a review prompt', () => {
    expect(noteCaughtUpReached()).toBeUndefined();
    expect(noteAssistantAnswerApplied()).toBeUndefined();
    expect(noteDevicePaired()).toBeUndefined();
  });

  it('should evaluate the caught-up card once per session however often it is reached', async () => {
    // Asserted at the SCHEDULER rather than at the dialog: this goes through the real
    // `scheduleAfterMoment`, and "one prompt was scheduled" is precisely the property under test.
    const runAfter = jest.spyOn(InteractionManager, 'runAfterInteractions');

    noteCaughtUpReached();
    noteCaughtUpReached();
    noteCaughtUpReached();
    await flush();
    jest.advanceTimersByTime(STORE_REVIEW_SETTLE_DELAY_MS);

    expect(runAfter).toHaveBeenCalledTimes(1);
  });

  it('should not throw out of a trigger when everything underneath fails', async () => {
    openURL.mockRejectedValue(new Error('nope'));
    mockRequireOptional.mockImplementation(() => {
      throw new Error('registry gone');
    });

    expect(() => noteDevicePaired()).not.toThrow();
    await flush();
    jest.advanceTimersByTime(STORE_REVIEW_SETTLE_DELAY_MS);
    await flush();
  });
});
