/// <reference types="jest" />
import {
  ADD_FLOW_DECLINE_CAP,
  ADDED_LOCATION_CAPTURE_TIMEOUT_MS,
  LOCATION_PRIMING_DECLINED_KEY,
  locationRowState,
  nextPrimingAction,
  parseDeclineCount,
  type PermissionState,
  WHERE_HINT_DECLINE_CAP,
  whereLocationHint,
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

describe('parseDeclineCount', () => {
  it('should read the two values that predate the count as the counts they already were', () => {
    // The whole licence for widening the key without a data migration: a device holding the
    // old flag is already holding a valid count, seeded '0' included.
    expect(parseDeclineCount('0')).toBe(0);
    expect(parseDeclineCount('1')).toBe(1);
  });

  it('should read a real count', () => {
    expect(parseDeclineCount('2')).toBe(2);
    expect(parseDeclineCount('3')).toBe(3);
  });

  it.each([
    ['absent — a row never seeded, or deleted by an older build', undefined],
    ['null — what a miss looks like from some stores', null],
    ['empty — a row written blank', ''],
    ['non-numeric — a value no build of this flow ever wrote', 'yes'],
    ['negative — arithmetic gone wrong somewhere upstream', '-4'],
  ])('should read %s as zero declines', (_label, raw) => {
    // Every malformed case fails OPEN, toward asking. Failing the other way would suppress the
    // feature permanently and invisibly, with no path back short of the Settings row.
    expect(parseDeclineCount(raw)).toBe(0);
  });

  it('should floor a fraction, so a cap comparison stays whole', () => {
    expect(parseDeclineCount('2.7')).toBe(2);
  });
});

describe('whereLocationHint', () => {
  it('should say nothing before the permission read lands, rather than flash a state', () => {
    expect(whereLocationHint({ state: null, declineCount: 0 })).toBe('none');
  });

  it('should say nothing once permission is granted — there is no offer left to make', () => {
    expect(whereLocationHint({ state: 'granted', declineCount: 0 })).toBe('none');
  });

  it('should offer the explainer while the OS prompt is still unspent', () => {
    expect(whereLocationHint({ state: 'ask', declineCount: 0 })).toBe('prime');
  });

  it('should offer iOS Settings once the prompt is spent, never a soft-ask', () => {
    // A soft-ask here would lead to a dialog the OS suppresses, which is worse than silence.
    expect(whereLocationHint({ state: 'blocked', declineCount: 0 })).toBe('settings');
  });

  it('should keep offering the explainer right up to the cap, then stop for good', () => {
    const upToCap = Array.from({ length: WHERE_HINT_DECLINE_CAP }, (_, declineCount) =>
      whereLocationHint({ state: 'ask', declineCount }),
    );

    expect(upToCap).toEqual(['prime', 'prime', 'prime']);
    expect(whereLocationHint({ state: 'ask', declineCount: WHERE_HINT_DECLINE_CAP })).toBe('none');
    expect(whereLocationHint({ state: 'ask', declineCount: 99 })).toBe('none');
  });

  it('should still name the repair route when blocked, whatever the decline count', () => {
    // The cap retires an OFFER. `settings` is a fact about a state the user built deliberately
    // plus its one way out, and withholding that would just leave them stuck.
    expect(whereLocationHint({ state: 'blocked', declineCount: 99 })).toBe('settings');
  });

  it('should outlast the add flow, which retires its own soft-ask on the first decline', () => {
    // The two caps are deliberately different and must not be collapsed: one decline is a whole
    // answer to a modal that interrupted you, and a lesser answer to a line you can ignore.
    const afterOneDecline = parseDeclineCount('1');

    expect(ADD_FLOW_DECLINE_CAP).toBeLessThan(WHERE_HINT_DECLINE_CAP);
    expect(
      nextPrimingAction({
        permission: perm({ status: 'undetermined' }),
        declined: afterOneDecline >= ADD_FLOW_DECLINE_CAP,
      }),
    ).toBe('skip');
    expect(whereLocationHint({ state: 'ask', declineCount: afterOneDecline })).toBe('prime');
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
