/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import {
  clearSuccessToast,
  showErrorToast,
  showInfoPill,
  showSuccessToast,
  type SuccessToast,
  useSuccessToast,
} from './use-success-toast';

// A tiny host that mirrors the store's current value into a module-scope probe
// so tests can assert what subscribers see, without a real UI. The value is
// captured in an effect (never during render) so the host stays pure.
let latest: SuccessToast | null = null;
const Host = () => {
  const value = useSuccessToast();
  useEffect(() => {
    latest = value;
  }, [value]);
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

describe('useSuccessToast', () => {
  beforeEach(() => {
    latest = null;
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
      showSuccessToast('Added Jane');
    });

    expect(latest?.message).toBe('Added Jane');
  });

  it('should trim the message and ignore a blank one', () => {
    mount();

    act(() => {
      showSuccessToast('  Added Jane  ');
    });

    expect(latest?.message).toBe('Added Jane');

    act(() => {
      clearSuccessToast();
    });
    act(() => {
      showSuccessToast('   ');
    });

    expect(latest).toBeNull();
  });

  it('should clear the live toast', () => {
    mount();

    act(() => {
      showSuccessToast('Added Jane');
    });
    act(() => {
      clearSuccessToast();
    });

    expect(latest).toBeNull();
  });

  it('should default to the success tone', () => {
    mount();

    act(() => {
      showSuccessToast('Added Jane');
    });

    expect(latest?.tone).toBe('success');
  });

  it('should mark a reported failure so it does not read as a confirmation', () => {
    mount();

    act(() => {
      showErrorToast("Added Jane, but couldn't move them to Inner");
    });
    const { message, tone } = latest ?? {};

    expect(message).toBe("Added Jane, but couldn't move them to Inner");
    expect(tone).toBe('error');
  });

  it('should raise a neutral info tone via showInfoPill (not success, not error)', () => {
    mount();

    act(() => {
      showInfoPill('Pan or zoom to a city to find friends on LinkedIn.');
    });
    const { message, tone } = latest ?? {};

    expect(message).toBe('Pan or zoom to a city to find friends on LinkedIn.');
    expect(tone).toBe('info');
  });

  it('should assign a new id each time so re-firing the same message re-shows it', () => {
    mount();

    act(() => {
      showSuccessToast('Contact added');
    });
    const firstId = latest?.id;

    act(() => {
      showSuccessToast('Contact added');
    });
    const secondId = latest?.id;

    expect(typeof firstId).toBe('number');
    expect(secondId).not.toBe(firstId);
  });
});
