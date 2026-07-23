/// <reference types="jest" />
import { act, create } from 'react-test-renderer';
import { createElement } from 'react';
import { Platform } from 'react-native';

import { useNotificationRouting } from './use-notification-routing';

// `expo-notifications` is a native module; drive its response APIs from the test.
// `mock`-prefixed names are allowed inside a jest.mock factory.
let mockLastResponse: unknown = null;
let mockListener: ((response: unknown) => void) | null = null;
const mockRemove = jest.fn();
const mockClearLast = jest.fn();
const mockGetLast = jest.fn(() => mockLastResponse);
jest.mock('expo-notifications', () => ({
  getLastNotificationResponse: () => mockGetLast(),
  clearLastNotificationResponse: () => mockClearLast(),
  addNotificationResponseReceivedListener: (listener: (response: unknown) => void) => {
    mockListener = listener;
    return { remove: mockRemove };
  },
}));

const mockNavigate = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ navigate: mockNavigate }) }));

/** Build a minimal tapped-notification response with a delivery `date`. */
function tap(identifier: string, opts: { date?: number; focusPerson?: string } = {}) {
  return {
    actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
    notification: {
      date: opts.date ?? 1,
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
    mockLastResponse = null;
    mockListener = null;
    mockRemove.mockClear();
    mockClearLast.mockClear();
    mockGetLast.mockClear();
    mockNavigate.mockClear();
  });

  afterEach(() => {
    // Restore in case a test switched platforms.
    (Platform as { OS: string }).OS = originalOS;
  });

  it('should route a tapped "connect today" nudge to the Today tab (foreground/background)', () => {
    act(() => {
      create(createElement(Host, { ready: true }));
    });

    act(() => {
      mockListener?.(tap('dunbar-daily-nudge'));
    });

    expect(mockNavigate).toHaveBeenCalledWith('/(tabs)/today');
  });

  it('should route a cold-start "connect today" tap via getLastNotificationResponse', () => {
    mockLastResponse = tap('dunbar-daily-nudge');

    act(() => {
      create(createElement(Host, { ready: true }));
    });

    expect(mockNavigate).toHaveBeenCalledWith('/(tabs)/today');
    // The consumed launch response is cleared so a later ordinary launch can't replay it.
    expect(mockClearLast).toHaveBeenCalledTimes(1);
  });

  it('should route a cold-start birthday reminder to the Today tab', () => {
    mockLastResponse = tap('dunbar-birthdays-2026-03-05');

    act(() => {
      create(createElement(Host, { ready: true }));
    });

    expect(mockNavigate).toHaveBeenCalledWith('/(tabs)/today');
    expect(mockClearLast).toHaveBeenCalledTimes(1);
  });

  it('should deep-link a birthday reminder carrying a focusPerson to that Today card (foreground)', () => {
    act(() => {
      create(createElement(Host, { ready: true }));
    });

    act(() => {
      mockListener?.(tap('dunbar-birthdays-2026-03-05', { focusPerson: 'contact_42' }));
    });

    expect(mockNavigate).toHaveBeenCalledWith('/(tabs)/today?focusPerson=contact_42');
  });

  it('should deep-link a cold-start nudge carrying a focusPerson payload to that Today card', () => {
    mockLastResponse = tap('dunbar-daily-nudge', { focusPerson: 'contact_92' });

    act(() => {
      create(createElement(Host, { ready: true }));
    });

    expect(mockNavigate).toHaveBeenCalledWith('/(tabs)/today?focusPerson=contact_92');
  });

  it('should route the cold-start tap exactly once even when the live listener replays it', () => {
    mockLastResponse = tap('dunbar-daily-nudge', { date: 42 });

    act(() => {
      create(createElement(Host, { ready: true }));
    });

    act(() => {
      // Same launch response, same delivery timestamp — must be de-duped.
      mockListener?.(tap('dunbar-daily-nudge', { date: 42 }));
    });

    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });

  it('should not navigate (nor clear) on an ordinary launch with no notification tap', () => {
    act(() => {
      create(createElement(Host, { ready: true }));
    });

    expect(mockNavigate).not.toHaveBeenCalled();
    expect(mockClearLast).not.toHaveBeenCalled();
  });

  it('should not subscribe or navigate until the router is ready', () => {
    mockLastResponse = tap('dunbar-daily-nudge');

    act(() => {
      create(createElement(Host, { ready: false }));
    });

    expect(mockGetLast).not.toHaveBeenCalled();
    expect(mockListener).toBeNull();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('should be a complete no-op on web (expo-notifications has no web impl)', () => {
    // On web, touching any expo-notifications method throws in the desktop
    // (Electron) bundle, so the hook must not call a single one — even when ready
    // and a launch response would otherwise be present.
    (Platform as { OS: string }).OS = 'web';
    mockLastResponse = tap('dunbar-daily-nudge');

    act(() => {
      create(createElement(Host, { ready: true }));
    });

    expect(mockGetLast).not.toHaveBeenCalled();
    expect(mockClearLast).not.toHaveBeenCalled();
    expect(mockListener).toBeNull();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
