/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import {
  clearPersistentToast,
  type PersistentToast,
  showPersistentToast,
  usePersistentToast,
} from './use-persistent-toast';

// A tiny host mirroring the store's value into a module-scope probe (captured in
// an effect, never during render), mirroring the use-undo-toast test host.
let latest: PersistentToast | null = null;
const Host = () => {
  const value = usePersistentToast();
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

describe('usePersistentToast', () => {
  beforeEach(() => {
    latest = null;
    clearPersistentToast();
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

  it('should expose a raised toast with its press handler', () => {
    const onPress = jest.fn();
    mount();

    act(() => {
      showPersistentToast('3 suggested updates', { onPress });
    });
    latest?.onPress();

    const message = latest?.message;

    expect(message).toBe('3 suggested updates');
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('should carry an optional dismiss handler', () => {
    const onDismiss = jest.fn();
    mount();

    act(() => {
      showPersistentToast('Address update from Jane', { onPress: jest.fn(), onDismiss });
    });
    latest?.onDismiss?.();

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('should trim the message and ignore a blank one', () => {
    mount();

    act(() => {
      showPersistentToast('  Updated info from Jane  ', { onPress: jest.fn() });
    });

    const trimmed = latest?.message;

    expect(trimmed).toBe('Updated info from Jane');

    act(() => {
      clearPersistentToast();
    });
    act(() => {
      showPersistentToast('   ', { onPress: jest.fn() });
    });

    expect(latest).toBeNull();
  });

  it('should clear the live toast', () => {
    mount();

    act(() => {
      showPersistentToast('3 suggested updates', { onPress: jest.fn() });
    });
    act(() => {
      clearPersistentToast();
    });

    expect(latest).toBeNull();
  });

  it('should assign a new id each time so re-firing re-shows it', () => {
    mount();

    act(() => {
      showPersistentToast('3 suggested updates', { onPress: jest.fn() });
    });
    const firstId = latest?.id;

    act(() => {
      showPersistentToast('2 suggested updates', { onPress: jest.fn() });
    });
    const secondId = latest?.id;

    expect(typeof firstId).toBe('number');
    expect(secondId).not.toBe(firstId);
  });
});
