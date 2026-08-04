/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { beginSyncStatus, endSyncStatus, useSyncStatus } from './use-sync-status';

// A tiny host that mirrors the store's current value into a module-scope probe so
// tests can assert what subscribers see, without a real UI. The value is captured
// in an effect (never during render) so the host stays pure. Mirrors the
// `use-success-toast` test harness.
let latest: boolean | null = null;
const Host = () => {
  const value = useSyncStatus();
  useEffect(() => {
    latest = value;
  }, [value]);
  return null;
};

let renderer: ReactTestRenderer | null = null;
const mount = () => {
  act(() => {
    renderer = create(createElement(Host));
  });
};

describe('useSyncStatus', () => {
  beforeEach(() => {
    latest = null;
  });

  afterEach(() => {
    act(() => {
      renderer?.unmount();
    });
    renderer = null;
    // Drain any leftover active count so tests stay independent.
    endSyncStatus();
    endSyncStatus();
  });

  it('should start not syncing', () => {
    mount();

    expect(latest).toBe(false);
  });

  it('should report syncing once a sync begins', () => {
    mount();

    act(() => {
      beginSyncStatus();
    });

    expect(latest).toBe(true);
  });

  it('should report not syncing once the sync ends', () => {
    mount();

    act(() => {
      beginSyncStatus();
    });
    act(() => {
      endSyncStatus();
    });

    expect(latest).toBe(false);
  });

  it('should stay syncing until the LAST of overlapping runs ends (reference-counted)', () => {
    mount();

    act(() => {
      beginSyncStatus();
      beginSyncStatus();
    });
    const afterTwoStarts = latest;

    act(() => {
      endSyncStatus();
    });
    const afterOneEnd = latest;

    act(() => {
      endSyncStatus();
    });
    const afterBothEnd = latest;

    expect(afterTwoStarts).toBe(true);
    expect(afterOneEnd).toBe(true);
    expect(afterBothEnd).toBe(false);
  });

  it('should ignore an unbalanced end (never go below not-syncing)', () => {
    mount();

    act(() => {
      endSyncStatus();
    });

    expect(latest).toBe(false);
  });
});
