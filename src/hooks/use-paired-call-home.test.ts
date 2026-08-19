/// <reference types="jest" />
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AppState, InteractionManager, Platform, type AppStateStatus } from 'react-native';

import { FOREGROUND_SYNC_MIN_INTERVAL_MS, usePairedCallHome } from './use-paired-call-home';
import { markSyncSuccess, resetSyncRecencyForTests } from '@/lib/sync-recency';

// `runPairedCallHome` reaches for the LAN server + shared stores; mock the whole orchestration so this
// test only asserts the TRIGGER contract (when/how often it fires), not the sync itself.
const mockRunPairedCallHome = jest.fn().mockResolvedValue({ status: 'not-paired' });
jest.mock('@/lib/paired-callhome', () => ({
  runPairedCallHome: (...args: unknown[]) => mockRunPairedCallHome(...args),
}));

// The foreground throttle reads the USER-DATA version to decide whether a re-entry has unpushed local
// edits. Both counters are modelled so the leaky-throttle regression can be pinned directly: the UI
// `version` is what routine bookkeeping churns (this pass's own `last_synced_at` stamp and its change-
// listener echo), and keying the gate off it is what made the two-minute throttle never hold. Mocked so
// the trigger test never drags the real (native-backed) store in, and can drive each signal separately.
const mockGetVersion = jest.fn(() => 0);
const mockGetUserDataVersion = jest.fn(() => 0);
jest.mock('@/data/store', () => ({
  getVersion: () => mockGetVersion(),
  getUserDataVersion: () => mockGetUserDataVersion(),
}));

// The unreachable notice is a module-level store the root-mounted card subscribes to; mock it so this
// test asserts the WIRING (what the hook reports, and what it hands the notice to retry with) without
// pulling a React store into a trigger-contract test.
const mockNoteSyncUnreachable = jest.fn();
const mockResetSyncUnreachable = jest.fn();
jest.mock('@/hooks/use-sync-unreachable', () => ({
  noteSyncUnreachable: (...args: unknown[]) => mockNoteSyncUnreachable(...args),
  resetSyncUnreachable: () => mockResetSyncUnreachable(),
}));

// The review prompt is a fire-and-forget policy module of its own (cooldown, yearly cap, slow-sync
// guard — all tested in `lib/store-review.test.ts`). Mocked here so this file asserts only the WIRING:
// that the hook hands it the outcome plus a wall-clock duration measured around the pass itself.
const mockNoteDesktopSyncOutcome = jest.fn();
jest.mock('@/lib/store-review', () => ({
  noteDesktopSyncOutcome: (...args: unknown[]) => mockNoteDesktopSyncOutcome(...args),
}));

// Drive `useRouter()`'s reference from the test so we can simulate expo-router handing back a NEW object
// on navigation (the regression's root cause). `mock`-prefixed names are allowed in a jest.mock factory.
const mockPush = jest.fn();
let mockRouter: { push: typeof mockPush } = { push: mockPush };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));

const Host = ({ ready }: { ready: boolean }) => {
  usePairedCallHome(ready);
  return null;
};

const originalOS = Platform.OS;

/** Capture the AppState 'change' listener so tests can drive foreground/background transitions. */
let appStateListener: ((next: AppStateStatus) => void) | null = null;
const mockRemove = jest.fn();
const mountedRoots: ReactTestRenderer[] = [];

/** Mount the trigger hook in a throwaway host, tracking the root so it can be unmounted after the test. */
function mountHost(ready: boolean): ReactTestRenderer {
  let root: ReactTestRenderer;
  act(() => {
    root = create(createElement(Host, { ready }));
  });
  mountedRoots.push(root!);
  return root!;
}

describe('usePairedCallHome', () => {
  beforeEach(() => {
    mockRunPairedCallHome.mockClear();
    mockRunPairedCallHome.mockResolvedValue({ status: 'not-paired' });
    mockGetVersion.mockClear();
    mockGetVersion.mockReturnValue(0);
    mockGetUserDataVersion.mockClear();
    mockGetUserDataVersion.mockReturnValue(0);
    mockPush.mockClear();
    mockRemove.mockClear();
    mockNoteSyncUnreachable.mockClear();
    mockResetSyncUnreachable.mockClear();
    mockNoteDesktopSyncOutcome.mockClear();
    mockRouter = { push: mockPush };
    appStateListener = null;

    // The shared "last successful sync" signal is module-scoped and survives between tests; reset it so
    // each case starts from a cold signal (as if freshly relaunched), never inside a stale grace window.
    resetSyncRecencyForTests();

    // The hook seeds `useRef(AppState.currentState)` and later calls `.match()` on it; jest-expo leaves
    // `currentState` unset, so pin it to a realistic foreground value.
    (AppState as { currentState: string }).currentState = 'active';

    // `runAfterInteractions` defers the pass off the first paint — run it synchronously so the test can
    // assert the call count without fake timers.
    jest.spyOn(InteractionManager, 'runAfterInteractions').mockImplementation((task: unknown) => {
      (task as () => void)();
      return { then: jest.fn(), done: jest.fn(), cancel: jest.fn() } as never;
    });

    jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((type: string, listener: (next: AppStateStatus) => void) => {
        if (type === 'change') appStateListener = listener;
        return { remove: mockRemove } as never;
      });
  });

  afterEach(() => {
    // Unmount every host so a lingering effect can't leak a listener into the next test.
    act(() => {
      for (const root of mountedRoots.splice(0)) root.unmount();
    });
    jest.restoreAllMocks();
    jest.useRealTimers();
    (Platform as { OS: string }).OS = originalOS;
  });

  it('should fire callHome exactly once on mount', () => {
    mountHost(true);

    const callCount = mockRunPairedCallHome.mock.calls.length;

    expect(callCount).toBe(1);
  });

  it('should NOT re-fire callHome or tear down the listener when navigation hands back a new router', () => {
    const root = mountHost(true);

    // Simulate expo-router returning a NEW object reference (what happens on EVERY route change — the
    // regression's root cause) and re-render. The effect must not tear down and re-run: it depended on
    // `router`, so each navigation re-ran `callHome()` and fired a fresh sync pass ("constantly syncing").
    mockRouter = { push: mockPush };
    act(() => {
      root.update(createElement(Host, { ready: true }));
    });

    const callCount = mockRunPairedCallHome.mock.calls.length;

    // No second pass fired (callHome ran only on mount) and the original subscription was never removed —
    // together these prove the effect neither re-ran nor re-subscribed on navigation.
    expect(callCount).toBe(1);
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it('should fire callHome again on a real background → active transition', () => {
    mountHost(true);

    act(() => {
      appStateListener?.('background');
      appStateListener?.('active');
    });

    const callCount = mockRunPairedCallHome.mock.calls.length;

    expect(callCount).toBe(2);
  });

  it('should NOT re-fire while staying active (no background in between)', () => {
    mountHost(true);

    act(() => {
      appStateListener?.('active');
      appStateListener?.('active');
    });

    const callCount = mockRunPairedCallHome.mock.calls.length;

    expect(callCount).toBe(1);
  });

  it('should navigate review using the LATEST router after a route change', () => {
    const root = mountHost(true);
    const deps = mockRunPairedCallHome.mock.calls[0][0] as {
      navigateToReview: (c: { host: string; port: number; token: string }) => void;
    };

    // A later navigation swapped the router object and re-rendered; review navigation must use the newest
    // router (read off the ref), not the stale one captured when the effect first ran.
    const laterPush = jest.fn();
    mockRouter = { push: laterPush };
    act(() => {
      root.update(createElement(Host, { ready: true }));
    });
    act(() => {
      deps.navigateToReview({ host: '10.0.0.2', port: 8080, token: 'tok' });
    });

    expect(laterPush).toHaveBeenCalledWith({
      pathname: '/import',
      params: { host: '10.0.0.2', port: '8080', token: 'tok', mode: 'syncdevices' },
    });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('should be inert until ready', () => {
    mountHost(false);

    const callCount = mockRunPairedCallHome.mock.calls.length;

    expect(callCount).toBe(0);
    expect(appStateListener).toBeNull();
  });

  it('should be a complete no-op on web', () => {
    (Platform as { OS: string }).OS = 'web';

    mountHost(true);

    const callCount = mockRunPairedCallHome.mock.calls.length;

    expect(callCount).toBe(0);
    expect(appStateListener).toBeNull();
  });

  describe('foreground throttle', () => {
    // The throttle arms only after a pass that actually reached the desktop, so the trigger contract
    // above (which resolves `not-paired`) is unaffected. These drive a settled `unchanged` pass and
    // control the clock + store version to prove the recency gate and its pending-edits bypass.

    /** Let the `.then` that arms the throttle refs (lastSyncAt/version) run after each scheduled pass. */
    const flushSync = async () => {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
    };

    /** Simulate a real background → active cycle so the hook sees `cameToForeground`. */
    const foreground = () => {
      act(() => {
        appStateListener?.('background');
        appStateListener?.('active');
      });
    };

    it('should NOT re-sync on a foreground within the interval when nothing changed locally', async () => {
      mockRunPairedCallHome.mockResolvedValue({ status: 'unchanged' });
      jest.useFakeTimers();
      jest.setSystemTime(0);
      mountHost(true);
      await flushSync();

      jest.setSystemTime(FOREGROUND_SYNC_MIN_INTERVAL_MS - 1_000);
      foreground();
      await flushSync();

      const callCount = mockRunPairedCallHome.mock.calls.length;

      expect(callCount).toBe(1);
    });

    it('should NOT immediately re-probe on the foreground right after a fresh pair recorded a successful sync', async () => {
      // The false-negative fix (requirement 1): a pairing/converge completes off this hook (import.tsx),
      // recording a success into the SHARED recency signal. The very next foreground must be throttled
      // out — the phone must not re-probe a Mac it JUST synced with, whose single-threaded LAN server may
      // still be finishing the heavy post-pairing merge (which is what times out the ~3s probe).
      jest.useFakeTimers();
      jest.setSystemTime(1_000);
      mountHost(true);
      await flushSync();

      markSyncSuccess(1_000); // import.tsx completed a pairing/converge just now

      jest.setSystemTime(6_000);
      foreground();
      await flushSync();

      const callCount = mockRunPairedCallHome.mock.calls.length;

      expect(callCount).toBe(1);
    });

    it('should STILL re-sync within the grace window after a fresh pair when there are pending local edits', async () => {
      // The upload guarantee: recording a pairing success must not swallow a genuine local edit made
      // afterwards. A moved store version past the success version falls out of the grace and still syncs.
      mockRunPairedCallHome.mockResolvedValue({ status: 'unchanged' });
      jest.useFakeTimers();
      jest.setSystemTime(1_000);
      mockGetUserDataVersion.mockReturnValue(5);
      mountHost(true);
      await flushSync();

      markSyncSuccess(1_000, 5); // a pairing recorded success at user-data version 5
      mockGetUserDataVersion.mockReturnValue(6); // a local edit landed since
      jest.setSystemTime(6_000);
      foreground();
      await flushSync();

      const callCount = mockRunPairedCallHome.mock.calls.length;

      expect(callCount).toBe(2);
    });

    it('should re-sync on a foreground once the interval has elapsed', async () => {
      mockRunPairedCallHome.mockResolvedValue({ status: 'unchanged' });
      jest.useFakeTimers();
      jest.setSystemTime(0);
      mountHost(true);
      await flushSync();

      jest.setSystemTime(FOREGROUND_SYNC_MIN_INTERVAL_MS + 1_000);
      foreground();
      await flushSync();

      const callCount = mockRunPairedCallHome.mock.calls.length;

      expect(callCount).toBe(2);
    });

    it('should re-sync within the interval when there are pending local changes to push', async () => {
      mockRunPairedCallHome.mockResolvedValue({ status: 'unchanged' });
      mockGetUserDataVersion.mockReturnValue(0);
      jest.useFakeTimers();
      jest.setSystemTime(0);
      mountHost(true);
      await flushSync();

      mockGetUserDataVersion.mockReturnValue(1);
      jest.setSystemTime(5_000);
      foreground();
      await flushSync();

      const callCount = mockRunPairedCallHome.mock.calls.length;

      expect(callCount).toBe(2);
    });

    it('should ARM the throttle after a `pushed-only` pass, so the delivered edit stops forcing re-entry', async () => {
      // A `pushed-only` pass is the pull short-circuit: the Mac's digest matched, so nothing was downloaded,
      // but a local edit was pushed. It REACHED the Mac and settled the pass, so it must arm the window
      // exactly like `decided` does. Leaving it out would be a throttle leak with teeth — that outcome only
      // occurs while the user-data version has moved, so `pendingLocalEdits` would keep beating the window
      // on every single foreground with nothing left to deliver.
      mockRunPairedCallHome.mockResolvedValue({ status: 'pushed-only' });
      mockGetUserDataVersion.mockReturnValue(1); // the edit that provoked the push
      jest.useFakeTimers();
      jest.setSystemTime(0);
      mountHost(true);
      await flushSync();

      // The pass delivered it; the counter does not move again. A glance back inside the window must not
      // re-run anything.
      jest.setSystemTime(5_000);
      foreground();
      await flushSync();

      expect(mockRunPairedCallHome.mock.calls.length).toBe(1);
    });

    it('should HOLD the throttle when only the UI store version moved (routine bookkeeping, no user edit)', async () => {
      // THE LEAKY THROTTLE. The gate used to read the UI store version, which this pass's OWN bookkeeping
      // moves before the next foreground ever reads it: `updatePairedDesktopConnection` stamps
      // `last_synced_at`, the persisted-digest write follows, and on a device the native change listener
      // echoes each of those rows. So the gate answered "pending local edits" on essentially every
      // re-entry, the two-minute window never held, and an app-switcher glance re-ran the whole pass —
      // probe, ~20MB pull, merge, apply, ~20MB push. Keying off the USER-DATA counter (which excludes
      // those bookkeeping tables) is what makes the window real.
      mockRunPairedCallHome.mockResolvedValue({ status: 'unchanged' });
      jest.useFakeTimers();
      jest.setSystemTime(0);
      mountHost(true);
      await flushSync();

      // Exactly what a settled pass leaves behind: UI version churned, user data untouched.
      mockGetVersion.mockReturnValue(42);
      jest.setSystemTime(5_000);
      foreground();
      await flushSync();

      const callCount = mockRunPairedCallHome.mock.calls.length;

      expect(callCount).toBe(1);
    });

    it('should STILL sync a genuine local edit made while bookkeeping was also churning the UI version', async () => {
      // The complement, so the fix can't be satisfied by simply ignoring both counters: a real user edit
      // moves the user-data counter and must beat the window even though the UI version moved too.
      mockRunPairedCallHome.mockResolvedValue({ status: 'unchanged' });
      jest.useFakeTimers();
      jest.setSystemTime(0);
      mountHost(true);
      await flushSync();

      mockGetVersion.mockReturnValue(42); // bookkeeping churn
      mockGetUserDataVersion.mockReturnValue(1); // …and a genuine local edit
      jest.setSystemTime(5_000);
      foreground();
      await flushSync();

      const callCount = mockRunPairedCallHome.mock.calls.length;

      expect(callCount).toBe(2);
    });

    it('should ARM the throttle after an unreachable pass so an idle foreground within the window does not re-run the walk', async () => {
      // Complement to the module's dormant backoff: a normally-off Mac must stop re-running the ~38s
      // reachability walk on every open. The old code left the refs untouched here and re-paid it each
      // foreground; now an idle within-window re-entry is throttled out.
      mockRunPairedCallHome.mockResolvedValue({ status: 'unreachable' });
      jest.useFakeTimers();
      jest.setSystemTime(0);
      mountHost(true);
      await flushSync();

      jest.setSystemTime(5_000);
      foreground();
      await flushSync();

      const callCount = mockRunPairedCallHome.mock.calls.length;

      expect(callCount).toBe(1);
    });

    it('should STILL retry within the window after an unreachable pass when there are pending local edits', async () => {
      // The escape hatch: a moved store version means there is something to push, so the pass must fire
      // even inside the backoff window — an offline stretch can never swallow an upload.
      mockRunPairedCallHome.mockResolvedValue({ status: 'unreachable' });
      mockGetUserDataVersion.mockReturnValue(0);
      jest.useFakeTimers();
      jest.setSystemTime(0);
      mountHost(true);
      await flushSync();

      mockGetUserDataVersion.mockReturnValue(1); // a local edit landed since the unreachable pass
      jest.setSystemTime(5_000);
      foreground();
      await flushSync();

      const callCount = mockRunPairedCallHome.mock.calls.length;

      expect(callCount).toBe(2);
    });

    it('should retry after an unreachable pass once the window has fully elapsed', async () => {
      mockRunPairedCallHome.mockResolvedValue({ status: 'unreachable' });
      jest.useFakeTimers();
      jest.setSystemTime(0);
      mountHost(true);
      await flushSync();

      jest.setSystemTime(FOREGROUND_SYNC_MIN_INTERVAL_MS + 1_000);
      foreground();
      await flushSync();

      const callCount = mockRunPairedCallHome.mock.calls.length;

      expect(callCount).toBe(2);
    });
  });

  describe('unreachable notice', () => {
    // An unreachable pass is reported through the ACTIONABLE notice rather than the orchestration's
    // default info pill, so the user gets a way out (retry / pair again) instead of a dead end.

    /** Let the `.then` that reacts to the resolved outcome run. */
    const flushSync = async () => {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
    };

    it('should report an unreachable pass through the actionable notice', () => {
      mountHost(true);

      const { onUnreachable } = mockRunPairedCallHome.mock.calls[0][0] as {
        onUnreachable: () => void;
      };
      act(() => {
        onUnreachable();
      });

      expect(mockNoteSyncUnreachable).toHaveBeenCalledTimes(1);
    });

    it('should hand the notice a retry that runs a REAL call-home pass', () => {
      mountHost(true);

      const { onUnreachable } = mockRunPairedCallHome.mock.calls[0][0] as {
        onUnreachable: () => void;
      };
      act(() => {
        onUnreachable();
      });
      const retry = mockNoteSyncUnreachable.mock.calls[0][0] as () => void;
      act(() => {
        retry();
      });

      // The retry re-enters the same path (deferred pass + review navigation), so "Try again" is a
      // genuine sync attempt rather than a cosmetic dismissal.
      const callCount = mockRunPairedCallHome.mock.calls.length;

      expect(callCount).toBe(2);
      expect(typeof (mockRunPairedCallHome.mock.calls[1][0] as { navigateToReview: unknown }).navigateToReview)
        .toBe('function');
    });

    it('should clear the notice once a pass reaches the Mac', async () => {
      mockRunPairedCallHome.mockResolvedValue({ status: 'unchanged' });

      mountHost(true);
      await flushSync();

      expect(mockResetSyncUnreachable).toHaveBeenCalled();
    });

    it('should LEAVE the notice up when a pass never reached the Mac', async () => {
      mockRunPairedCallHome.mockResolvedValue({ status: 'unreachable' });

      mountHost(true);
      await flushSync();

      expect(mockResetSyncUnreachable).not.toHaveBeenCalled();
    });
  });

  describe('review-prompt reporting', () => {
    // The hook's only job here is to hand the review policy the outcome plus how long the pass really
    // took; whether that duration EARNS an ask (threshold, cooldown, cap) is `lib/store-review`'s.

    /** Let the `.then` that reacts to the resolved outcome run. */
    const flushSync = async () => {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
    };

    /** A pass that resolves `outcome` after `elapsedMs` of (fake) wall-clock time has gone by. */
    const passTaking = (elapsedMs: number, outcome: unknown) => {
      mockRunPairedCallHome.mockImplementation(() => {
        jest.setSystemTime(Date.now() + elapsedMs);
        return Promise.resolve(outcome);
      });
    };

    it('should report the outcome and the measured wall-clock duration of the pass', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(0);
      const outcome = { status: 'decided', decision: 'auto-apply' };
      passTaking(4_321, outcome);

      mountHost(true);
      await flushSync();

      expect(mockNoteDesktopSyncOutcome).toHaveBeenCalledWith(outcome, 4_321);
    });

    it('should EXCLUDE the runAfterInteractions deferral from the reported duration', async () => {
      // The bracket sits inside `runAfterInteractions` on purpose: waiting for an idle gap is a delay we
      // chose, not one the sync imposed, and billing it to the pass would make a healthy sync look slow
      // (and silently suppress the ask) on a busy launch.
      jest.useFakeTimers();
      jest.setSystemTime(0);
      jest.spyOn(InteractionManager, 'runAfterInteractions').mockImplementation((task: unknown) => {
        jest.setSystemTime(Date.now() + 30_000); // a long wait for the interaction path to clear
        (task as () => void)();
        return { then: jest.fn(), done: jest.fn(), cancel: jest.fn() } as never;
      });
      passTaking(750, { status: 'decided', decision: 'auto-apply' });

      mountHost(true);
      await flushSync();

      expect(mockNoteDesktopSyncOutcome).toHaveBeenCalledWith(expect.anything(), 750);
    });

    it('should report every pass, leaving which outcomes qualify to the policy', async () => {
      // The hook deliberately does NOT pre-filter by status: `syncOutcomeChangedSomething` owns that
      // judgement, so a change to what counts as a good moment is a one-file change.
      jest.useFakeTimers();
      jest.setSystemTime(0);
      passTaking(120, { status: 'unreachable' });

      mountHost(true);
      await flushSync();

      expect(mockNoteDesktopSyncOutcome).toHaveBeenCalledWith({ status: 'unreachable' }, 120);
    });
  });
});
