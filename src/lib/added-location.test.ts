/// <reference types="jest" />
import {
  ADDED_LOCATION_CAPTURE_TIMEOUT_MS,
  LOCATION_PRIMING_DECLINED_KEY,
  locationRowState,
  nextPrimingAction,
  type PermissionState,
  withTimeout,
} from './added-location';

const perm = (over: Partial<PermissionState> = {}): PermissionState => ({
  status: 'undetermined',
  canAskAgain: true,
  ...over,
});

describe('nextPrimingAction', () => {
  it('should capture without a modal when permission is already granted', () => {
    const action = nextPrimingAction({ permission: perm({ status: 'granted' }), declined: false });

    expect(action).toBe('capture');
  });

  it('should prime when undetermined and not previously declined', () => {
    const action = nextPrimingAction({ permission: perm({ status: 'undetermined' }), declined: false });

    expect(action).toBe('prime');
  });

  it('should skip (never re-nag) when undetermined but the user already declined', () => {
    const action = nextPrimingAction({ permission: perm({ status: 'undetermined' }), declined: true });

    expect(action).toBe('skip');
  });

  it('should skip (no dead prompt) when permission is denied', () => {
    const action = nextPrimingAction({ permission: perm({ status: 'denied' }), declined: false });

    expect(action).toBe('skip');
  });

  it('should skip when the OS will not ask again, even if undetermined', () => {
    const action = nextPrimingAction({
      permission: perm({ status: 'undetermined', canAskAgain: false }),
      declined: false,
    });

    expect(action).toBe('skip');
  });
});

describe('locationRowState', () => {
  it('should read as on when the OS has already granted', () => {
    const state = locationRowState(perm({ status: 'granted' }));

    expect(state).toBe('granted');
  });

  it('should offer the real prompt when undetermined — the soft-ask decline never spent it', () => {
    // The load-bearing case: "Not now" returns before `requestForegroundPermissionsAsync`, so this
    // user still has an unspent system prompt and must be asked, NOT deep-linked.
    const state = locationRowState(perm({ status: 'undetermined', canAskAgain: true }));

    expect(state).toBe('ask');
  });

  it('should fall back to iOS Settings once the OS prompt is spent', () => {
    const denied = locationRowState(perm({ status: 'denied', canAskAgain: false }));
    const exhausted = locationRowState(perm({ status: 'undetermined', canAskAgain: false }));

    expect(denied).toBe('blocked');
    expect(exhausted).toBe('blocked');
  });

  it('should never send an askable user to iOS Settings, which would not list Dunbar yet', () => {
    // iOS lists an app under Location Services only once it has actually requested. Collapsing
    // `ask` into `blocked` would land a decliner on a screen with no Dunbar row on it.
    const askable = locationRowState(perm({ status: 'undetermined', canAskAgain: true }));

    expect(askable).not.toBe('blocked');
  });

  it('should agree with the add-flow gate on which states can still be asked', () => {
    // The two decisions read the same permission and must not drift: exactly the states the row
    // offers to ask for are the states the add flow would still prime in.
    const askable = ([true, false] as const).flatMap((canAskAgain) =>
      (['granted', 'denied', 'undetermined'] as const).map((status) => ({
        status,
        canAskAgain,
        row: locationRowState(perm({ status, canAskAgain })),
        prime: nextPrimingAction({ permission: perm({ status, canAskAgain }), declined: false }),
      })),
    );

    for (const s of askable) {
      expect(s.row === 'ask').toBe(s.prime === 'prime');
    }
  });
});

describe('withTimeout', () => {
  it('should resolve with the value when the promise settles in time', async () => {
    const resolved = await withTimeout(Promise.resolve('ok'), 1_000);

    expect(resolved).toBe('ok');
  });

  it('should resolve null when the promise rejects', async () => {
    const resolved = await withTimeout(Promise.reject(new Error('boom')), 1_000);

    expect(resolved).toBeNull();
  });

  it('should resolve null when the promise never settles within the window', async () => {
    jest.useFakeTimers();

    const resolvedPromise = withTimeout(new Promise<string>(() => {}), 50);
    jest.advanceTimersByTime(51);
    const resolved = await resolvedPromise;

    expect(resolved).toBeNull();

    jest.useRealTimers();
  });

  it('should expose a bounded default capture timeout', () => {
    expect(ADDED_LOCATION_CAPTURE_TIMEOUT_MS).toBeGreaterThan(0);
    expect(LOCATION_PRIMING_DECLINED_KEY).toBe('location_priming_declined');
  });
});
