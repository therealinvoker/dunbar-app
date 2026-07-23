/// <reference types="jest" />
import { createElement } from 'react';
import { Platform } from 'react-native';
import { act, create } from 'react-test-renderer';

import { useNotificationRouting } from './use-notification-routing';

// `expo-notifications` is a native module; drive its response listener from the
// test. `mock`-prefixed names are allowed inside a jest.mock factory.
let mockListener: ((response: unknown) => void) | null = null;
const mockRemove = jest.fn();
jest.mock('expo-notifications', () => ({
  addNotificationResponseReceivedListener: (listener: (response: unknown) => void) => {
    mockListener = listener;
    return { remove: mockRemove };
  },
}));

const mockNavigate = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ navigate: mockNavigate }) }));

/** Build a minimal tapped-notification response. */
function tap(identifier: string, opts: { focusPerson?: string } = {}) {
  return {
    actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
    notification: {
      request: {
        identifier,
        content: { data: opts.focusPerson ? { focusPerson: opts.focusPerson } : {} },
      },
    },
  };
}

const Host = ({ ready }: { ready: boolean }) => {
  useNotificationRouting(ready);
  return null;
};

const originalOS = Platform.OS;

describe('useNotificationRouting', () => {
  beforeEach(() => {
    mockListener = null;
    mockRemove.mockClear();
    mockNavigate.mockClear();
  });

  afterEach(() => {
    // Restore in case a test switched platforms.
    (Platform as { OS: string }).OS = originalOS;
  });

  it('should route a tapped "connect today" nudge to the Today tab', () => {
    act(() => {
      create(createElement(Host, { ready: true }));
    });

    act(() => {
      mockListener?.(tap('dunbar-daily-nudge'));
    });

    expect(mockNavigate).toHaveBeenCalledWith('/(tabs)/today');
  });

  it('should route a tapped birthday reminder to the Insights tab', () => {
    act(() => {
      create(createElement(Host, { ready: true }));
    });

    act(() => {
      mockListener?.(tap('dunbar-birthdays-2026-03-05'));
    });

    expect(mockNavigate).toHaveBeenCalledWith('/(tabs)/insights');
  });

  it('should deep-link a nudge carrying a focusPerson payload to that Today card', () => {
    act(() => {
      create(createElement(Host, { ready: true }));
    });

    act(() => {
      mockListener?.(tap('dunbar-daily-nudge', { focusPerson: 'contact_42' }));
    });

    expect(mockNavigate).toHaveBeenCalledWith('/(tabs)/today?focusPerson=contact_42');
  });

  it('should not subscribe or navigate until the router is ready', () => {
    act(() => {
      create(createElement(Host, { ready: false }));
    });

    expect(mockListener).toBeNull();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('should be a complete no-op on web (expo-notifications has no web impl)', () => {
    // On web, touching any expo-notifications method throws in the desktop
    // (Electron) bundle, so the hook must not subscribe or navigate at all.
    (Platform as { OS: string }).OS = 'web';

    act(() => {
      create(createElement(Host, { ready: true }));
    });

    expect(mockListener).toBeNull();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
