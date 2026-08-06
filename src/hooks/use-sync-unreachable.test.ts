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
    mount();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    resetSyncUnreachable();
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
