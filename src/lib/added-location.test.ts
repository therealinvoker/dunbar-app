/// <reference types="jest" />
import {
  ADDED_LOCATION_CAPTURE_TIMEOUT_MS,
  LOCATION_PRIMING_DECLINED_KEY,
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
