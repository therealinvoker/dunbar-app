/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { setSetting } from '@/data/repository';
import {
  loadOnboardingHintsSync,
  markCirclesSwipeHintSeen,
  markFriendCardSwipeHintSeen,
  type OnboardingHints,
  useOnboardingHints,
} from './use-onboarding-hints';

// A mutable in-memory stand-in for the SQLite settings table so the store's
// reads/writes persist within a test and survive a `loadOnboardingHintsSync()`
// "restart". `mock`-prefixed names are allowed inside the hoisted jest.mock
// factory, and are only read lazily (inside the mocked functions), so they're
// initialized by the time any test calls them.
const mockSettings: Record<string, string> = {};
jest.mock('@/data/repository', () => ({
  getSettingSync: (key: string): string | undefined => mockSettings[key],
  setSetting: jest.fn((key: string, value: string): Promise<void> => {
    mockSettings[key] = value;
    return Promise.resolve();
  }),
}));

// A tiny host that mirrors the store's current value into a module-scope probe
// so tests can assert what subscribers see, captured in an effect (never during
// render) so the host stays pure.
let latest: OnboardingHints | null = null;
const Host = () => {
  const value = useOnboardingHints();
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

describe('useOnboardingHints', () => {
  beforeEach(() => {
    latest = null;
    for (const key of Object.keys(mockSettings)) delete mockSettings[key];
    (setSetting as jest.Mock).mockClear();
    // Reset the module store from the (now-empty) backing store.
    loadOnboardingHintsSync();
  });

  afterEach(() => {
    act(() => {
      renderer?.unmount();
    });
    renderer = null;
  });

  it('should default both hints to not-seen', () => {
    mount();

    expect(latest).toEqual({ circlesSwipeHintSeen: false, friendCardSwipeHintSeen: false });
  });

  it('should mark the circles-swipe hint seen and persist it', () => {
    mount();

    act(() => {
      markCirclesSwipeHintSeen();
    });

    expect(latest?.circlesSwipeHintSeen).toBe(true);
    expect(latest?.friendCardSwipeHintSeen).toBe(false);
    expect(setSetting).toHaveBeenCalledWith('circles_swipe_hint_seen', '1');
  });

  it('should mark the friend-card swipe hint seen and persist it', () => {
    mount();

    act(() => {
      markFriendCardSwipeHintSeen();
    });

    expect(latest?.friendCardSwipeHintSeen).toBe(true);
    expect(latest?.circlesSwipeHintSeen).toBe(false);
    expect(setSetting).toHaveBeenCalledWith('friend_card_swipe_hint_seen', '1');
  });

  it('should not persist again once a hint is already seen', () => {
    mount();

    act(() => {
      markCirclesSwipeHintSeen();
    });
    act(() => {
      markCirclesSwipeHintSeen();
    });

    expect(setSetting).toHaveBeenCalledTimes(1);
  });

  it('should stay seen across a reload once persisted', () => {
    // First run: mark both seen (persists to the backing store).
    mount();
    act(() => {
      markCirclesSwipeHintSeen();
      markFriendCardSwipeHintSeen();
    });
    act(() => {
      renderer?.unmount();
    });
    renderer = null;

    // Simulate an app restart: reload the module store from persistence, then a
    // fresh subscriber should still see both hints as seen.
    act(() => {
      loadOnboardingHintsSync();
    });
    mount();

    expect(latest).toEqual({ circlesSwipeHintSeen: true, friendCardSwipeHintSeen: true });
  });
});
