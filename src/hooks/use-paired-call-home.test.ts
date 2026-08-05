/// <reference types="jest" />
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AppState, InteractionManager, Platform, type AppStateStatus } from 'react-native';

import { FOREGROUND_SYNC_MIN_INTERVAL_MS, usePairedCallHome } from './use-paired-call-home';

// `runPairedCallHome` reaches for the LAN server + shared stores; mock the whole orchestration so this
// test only asserts the TRIGGER contract (when/how often it fires), not the sync itself.
const mockRunPairedCallHome = jest.fn().mockResolvedValue({ status: 'not-paired' });
jest.mock('@/lib/paired-callhome', () => ({
  runPairedCallHome: (...args: unknown[]) => mockRunPairedCallHome(...args),
}));

// The foreground throttle reads the reactive store version to decide whether a re-entry has unpushed
// local edits. Mock it so the trigger test never drags the real (native-backed) store in and can drive
// the "pending local changes" signal directly.
const mockGetVersion = jest.fn(() => 0);
jest.mock('@/data/store', () => ({ getVersion: () => mockGetVersion() }));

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
    mockPush.mockClear();
    mockRemove.mockClear();
    mockRouter = { push: mockPush };
    appStateListener = null;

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
      mockGetVersion.mockReturnValue(0);
      jest.useFakeTimers();
      jest.setSystemTime(0);
      mountHost(true);
      await flushSync();

      mockGetVersion.mockReturnValue(1);
      jest.setSystemTime(5_000);
      foreground();
      await flushSync();

      const callCount = mockRunPairedCallHome.mock.calls.length;

      expect(callCount).toBe(2);
    });

    it('should NOT arm the throttle after an unreachable pass, so the next foreground retries', async () => {
      mockRunPairedCallHome.mockResolvedValue({ status: 'unreachable' });
      jest.useFakeTimers();
      jest.setSystemTime(0);
      mountHost(true);
      await flushSync();

      jest.setSystemTime(5_000);
      foreground();
      await flushSync();

      const callCount = mockRunPairedCallHome.mock.calls.length;

      expect(callCount).toBe(2);
    });
  });
});
