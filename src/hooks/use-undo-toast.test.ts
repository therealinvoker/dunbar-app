/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { clearSuccessToast, showSuccessToast, useSuccessToast } from './use-success-toast';
import { clearUndoToast, showUndoToast, type UndoToast, useUndoToast } from './use-undo-toast';

// A tiny host that mirrors the store's current value into a module-scope probe so
// tests can assert what subscribers see, without a real UI. Mirrors the
// `use-success-toast` test host: the value is captured in an effect (never during
// render) so the host stays pure.
let latest: UndoToast | null = null;
let latestSuccess: string | null = null;
const Host = () => {
  const value = useUndoToast();
  const success = useSuccessToast();
  useEffect(() => {
    latest = value;
  }, [value]);
  useEffect(() => {
    latestSuccess = success?.message ?? null;
  }, [success]);
  return null;
};

// Track the live renderer so each test unmounts its host — a lingering host from
// a prior test would still be subscribed and re-render outside its `act` scope
// the next time the store emits.
let renderer: ReactTestRenderer | null = null;
const mount = () => {
  act(() => {
    renderer = create(createElement(Host));
  });
};

describe('useUndoToast', () => {
  beforeEach(() => {
    latest = null;
    latestSuccess = null;
    clearUndoToast();
    clearSuccessToast();
  });

  afterEach(() => {
    act(() => {
      renderer?.unmount();
    });
    renderer = null;
  });

  it('should start with no toast', () => {
    mount();

    expect(latest).toBeNull();
  });

  it('should expose a raised toast to subscribers', () => {
    mount();

    act(() => {
      showUndoToast('Removed Jane Doe', jest.fn());
    });

    const message = latest?.message;

    expect(message).toBe('Removed Jane Doe');
  });

  it('should carry the reversal so a later screen can run it', () => {
    const undo = jest.fn();
    mount();

    act(() => {
      showUndoToast('Removed Jane Doe', undo);
    });
    latest?.undo();

    const calls = undo.mock.calls;

    expect(calls).toHaveLength(1);
  });

  it('should default the action label to Undo and accept an override', () => {
    mount();

    act(() => {
      showUndoToast('Removed Jane Doe', jest.fn());
    });

    const defaultLabel = latest?.actionLabel;

    expect(defaultLabel).toBe('Undo');

    act(() => {
      showUndoToast('Jane texted back some updates — review', jest.fn(), 'Review');
    });

    const overriddenLabel = latest?.actionLabel;

    expect(overriddenLabel).toBe('Review');
  });

  it('should trim the message and ignore a blank one', () => {
    mount();

    act(() => {
      showUndoToast('  Removed Jane Doe  ', jest.fn());
    });

    const trimmed = latest?.message;

    expect(trimmed).toBe('Removed Jane Doe');

    act(() => {
      clearUndoToast();
    });
    act(() => {
      showUndoToast('   ', jest.fn());
    });

    expect(latest).toBeNull();
  });

  it('should clear the live toast', () => {
    mount();

    act(() => {
      showUndoToast('Removed Jane Doe', jest.fn());
    });
    act(() => {
      clearUndoToast();
    });

    expect(latest).toBeNull();
  });

  it('should assign a new id each time so re-firing the same message re-shows it', () => {
    mount();

    act(() => {
      showUndoToast('Removed Jane Doe', jest.fn());
    });
    const firstId = latest?.id;

    act(() => {
      showUndoToast('Removed Jane Doe', jest.fn());
    });
    const secondId = latest?.id;

    expect(typeof firstId).toBe('number');
    expect(secondId).not.toBe(firstId);
  });

  it('should displace a live success toast, since both render at the same anchor', () => {
    mount();

    act(() => {
      showSuccessToast('Saved');
    });
    act(() => {
      showUndoToast('Removed Jane Doe', jest.fn());
    });

    const undoMessage = latest?.message;

    expect(undoMessage).toBe('Removed Jane Doe');
    expect(latestSuccess).toBeNull();
  });
});
