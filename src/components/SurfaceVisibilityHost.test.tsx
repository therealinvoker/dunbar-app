/// <reference types="jest" />
/**
 * The one publisher of "which surface is the user looking at".
 *
 * The reactive data layer gates its heavy loaders on this (see `hooks/use-dunbar-data.gate.test.ts`), and a
 * gate is only ever dangerous when it is CLOSED at the wrong moment — so the cases that must resolve to
 * `undefined` ("visibility unknown → recompute everything") carry as much weight here as the tab cases: a
 * modal over the tabs, onboarding, a navigator that has not initialized, and teardown.
 *
 * Mirrors the `useSegments` mock in `GlobalSearch/GlobalSearchHost.reactivity.test.tsx`, since the host
 * deliberately reuses that same focused-leaf signal rather than a per-screen focus hook.
 */

import TestRenderer, { act } from 'react-test-renderer';

// `mock`-prefixed so jest's `jest.mock` factory may reference them (hoisting rule).
let mockCurrentSegments: string[] = [];
const mockSegmentsListeners = new Set<() => void>();
const setSegments = (next: string[]) => {
  mockCurrentSegments = next;
  mockSegmentsListeners.forEach((cb) => cb());
};

jest.mock('expo-router', () => {
  const React = require('react');
  return {
    useSegments: () => {
      const [, force] = React.useReducer((n: number) => n + 1, 0);
      React.useEffect(() => {
        mockSegmentsListeners.add(force);
        return () => {
          mockSegmentsListeners.delete(force);
        };
      }, []);
      return mockCurrentSegments;
    },
  };
});

// The host reuses `useActiveTabName` from the search host, which imports the search UI and with it the
// whole avatar/theme/database chain. Only the segments walk is under test, so cut it at the source.
jest.mock('@/components/GlobalSearch/GlobalSearch', () => ({ GlobalSearch: () => null }));

import {
  __resetSurfaceVisibilityForTest,
  getVisibleSurface,
  isForegroundState,
  isSurfaceVisible,
} from '@/lib/surface-visibility';

import { SurfaceVisibilityHost } from './SurfaceVisibilityHost';

describe('SurfaceVisibilityHost', () => {
  beforeEach(() => {
    mockCurrentSegments = [];
    mockSegmentsListeners.clear();
    __resetSurfaceVisibilityForTest();
  });

  afterEach(() => {
    __resetSurfaceVisibilityForTest();
  });

  it('should publish the focused tab, and republish as the user navigates between tabs', () => {
    // Arrange: mounted on Circles.
    mockCurrentSegments = ['(tabs)', 'circles'];
    let tree: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<SurfaceVisibilityHost />);
    });
    expect(getVisibleSurface()).toBe('circles');

    // Act / Assert: a tab press moves the focused leaf, and the gate follows it.
    act(() => {
      setSegments(['(tabs)', 'insights']);
    });
    expect(getVisibleSurface()).toBe('insights');

    act(() => {
      tree!.unmount();
    });
  });

  it('should publish "unknown" for anything that is not one of the five tabs', () => {
    // Arrange: a `/person/[id]` modal is the focused leaf. Nothing should be gated behind a modal — the
    // tabs are still mounted underneath and must stay current for when it closes.
    mockCurrentSegments = ['person', '[id]'];
    act(() => {
      TestRenderer.create(<SurfaceVisibilityHost />);
    });

    // Assert
    expect(getVisibleSurface()).toBeUndefined();
  });

  it('should publish "unknown" before the navigator has resolved its segments', () => {
    // Arrange: the first-paint state, where `useSegments()` is still `[]`.
    mockCurrentSegments = [];
    act(() => {
      TestRenderer.create(<SurfaceVisibilityHost />);
    });

    // Assert: fail open, so a loader is never held back by a navigator that has not booted.
    expect(getVisibleSurface()).toBeUndefined();
  });

  it('should not pin the last tab as visible after teardown', () => {
    // Arrange
    mockCurrentSegments = ['(tabs)', 'settings'];
    let tree: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<SurfaceVisibilityHost />);
    });
    expect(getVisibleSurface()).toBe('settings');

    // Act
    act(() => {
      tree!.unmount();
    });

    // Assert
    expect(getVisibleSurface()).toBeUndefined();
  });
});

describe('isSurfaceVisible', () => {
  it('should treat an ungated loader as always visible', () => {
    // Arrange / Act / Assert: no surface means it never opted in.
    expect(isSurfaceVisible(undefined, 'insights')).toBe(true);
  });

  it('should treat every surface as visible while the active one is unknown', () => {
    // Arrange / Act / Assert
    expect(isSurfaceVisible('insights', undefined)).toBe(true);
  });

  it('should hide a surface that is not the active one', () => {
    // Arrange / Act / Assert
    expect(isSurfaceVisible('insights', 'circles')).toBe(false);
    expect(isSurfaceVisible('insights', 'insights')).toBe(true);
  });
});

describe('isForegroundState', () => {
  it('should count only background as not-foregrounded', () => {
    // Arrange / Act / Assert: `inactive` is the iOS app-switcher sliver — a screen the user is looking
    // THROUGH, so it must not be allowed to go stale. Anything unrecognised also fails open.
    expect(isForegroundState('active')).toBe(true);
    expect(isForegroundState('inactive')).toBe(true);
    expect(isForegroundState('background')).toBe(false);
    expect(isForegroundState(undefined)).toBe(true);
  });
});
