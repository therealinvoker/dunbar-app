/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import {
  dismissSyncUnreachable,
  noteSyncUnreachable,
  resetSyncUnreachable,
  SYNC_UNREACHABLE_COOLDOWN_MS,
  useSyncUnreachable,
  type SyncUnreachableNotice,
} from './use-sync-unreachable';
import { markSyncSuccess, POST_SYNC_GRACE_MS, resetSyncRecencyForTests } from '@/lib/sync-recency';

// Read the store exactly as the mounted UI does — through the hook — rather than reaching for
// internals: the subscription is the contract that makes a background failure surface on any screen.
// The value is published from a commit-time effect (never during render), so what the test reads is
// what a real subscriber committed.
let seen: SyncUnreachableNotice | null = null;
const Host = () => {
  const notice = useSyncUnreachable();
  useEffect(() => {
    seen = notice;
  }, [notice]);
  return null;
};

let root: ReactTestRenderer | null = null;

function mount(): void {
  act(() => {
    root = create(createElement(Host));
  });
}

describe('use-sync-unreachable', () => {
  beforeEach(() => {
    seen = null;
    resetSyncUnreachable();
    // The post-success grace signal is module-scoped; cold-start it so a stale success from another case
    // can't suppress a notice this one expects to raise.
    resetSyncRecencyForTests();
    mount();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    resetSyncUnreachable();
    resetSyncRecencyForTests();
  });

  it('should raise a notice carrying the retry the UI will run', () => {
    const retry = jest.fn();

    act(() => {
      noteSyncUnreachable(retry, 1_000);
    });
    seen?.retry();

    expect(seen).not.toBeNull();
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('should THROTTLE a repeat inside the cooldown, so a normally-off Mac never nags on every open', () => {
    act(() => {
      noteSyncUnreachable(jest.fn(), 1_000);
    });
    const first = seen;

    act(() => {
      noteSyncUnreachable(jest.fn(), 1_000 + SYNC_UNREACHABLE_COOLDOWN_MS - 1);
    });
    const second = seen;

    expect(second).toBe(first);
  });

  it('should raise again once the cooldown has elapsed', () => {
    act(() => {
      noteSyncUnreachable(jest.fn(), 1_000);
    });
    const first = seen;

    act(() => {
      noteSyncUnreachable(jest.fn(), 1_000 + SYNC_UNREACHABLE_COOLDOWN_MS);
    });
    const second = seen;

    expect(second).not.toBe(first);
    expect(second?.id).toBeGreaterThan(first?.id ?? 0);
  });

  it('should keep the cooldown armed when the user merely dismisses, so dismissing cannot become nagging', () => {
    act(() => {
      noteSyncUnreachable(jest.fn(), 1_000);
    });

    act(() => {
      dismissSyncUnreachable();
    });
    act(() => {
      noteSyncUnreachable(jest.fn(), 2_000);
    });

    expect(seen).toBeNull();
  });

  it('should SUPPRESS the notice when a sync succeeded within the post-success grace window (false-negative fix)', () => {
    // Right after a successful pair/converge the Mac is provably present — its single-threaded LAN server
    // is just still finishing the heavy merge, so a probe fired seconds later can time out. A notice in
    // that window would be a FALSE "couldn't reach your Mac", so it is swallowed.
    markSyncSuccess(1_000, null);

    act(() => {
      noteSyncUnreachable(jest.fn(), 1_000 + POST_SYNC_GRACE_MS - 1);
    });

    expect(seen).toBeNull();
  });

  it('should STILL warn a genuine unreachable case with no recent successful sync (regression guard — do not over-suppress)', () => {
    // The grace is gated strictly on a recent SUCCESS. With none recorded (Mac actually asleep / off the
    // network), the notice must surface exactly as before — the fix must not blanket-disable warnings.
    act(() => {
      noteSyncUnreachable(jest.fn(), 1_000);
    });

    expect(seen).not.toBeNull();
  });

  it('should warn again once the post-success grace has elapsed even though a sync once succeeded', () => {
    // A success only buys the grace window; a Mac that vanishes after it must still be reported.
    markSyncSuccess(1_000, null);

    act(() => {
      noteSyncUnreachable(jest.fn(), 1_000 + POST_SYNC_GRACE_MS);
    });

    expect(seen).not.toBeNull();
  });

  it('should clear the notice AND the cooldown when a pass reaches the Mac, so a later failure reports promptly', () => {
    act(() => {
      noteSyncUnreachable(jest.fn(), 1_000);
    });

    act(() => {
      resetSyncUnreachable();
    });
    const cleared = seen;

    act(() => {
      noteSyncUnreachable(jest.fn(), 2_000);
    });

    expect(cleared).toBeNull();
    expect(seen).not.toBeNull();
  });
});
