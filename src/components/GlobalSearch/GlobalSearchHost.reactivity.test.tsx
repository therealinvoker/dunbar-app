/// <reference types="jest" />
import TestRenderer, { act } from 'react-test-renderer';

// Reactivity guard for the DESKTOP regression: the host reads the root navigation
// state from the navigation CONTAINER ref (`useNavigationContainerRef`). On the real
// desktop/Electron web build the container attaches (and emits its FIRST `state`) as
// part of the <Stack> subtree's commit — which, for a later sibling like the host,
// runs BEFORE the host's own effect subscribes. So the host's FIRST render reads a
// not-yet-attached ref (`getRootState()` → undefined), the initial `state` emit is
// missed, and — if the user never navigates — no further event arrives, leaving the
// search hidden forever. These tests mock the container to model that exact timing.
//
// The pure `activeTabName` walk + the mounted-router integration live in
// GlobalSearchHost.test.tsx; here we isolate the container-ref reactivity only, so we
// mock expo-router down to just the hook the host consumes.
const mockGetRootState = jest.fn();
const mockAddListener = jest.fn();

jest.mock('expo-router', () => {
  // A STABLE ref object, exactly like the real `useNavigationContainerRef`, which
  // returns the app-wide `store.navigationRef` (identity-stable across renders — an
  // UNSTABLE ref would re-fire the host's `[containerRef]` effect every render). Built
  // lazily so it delegates to the `mock*` fns after their `const`s initialize.
  let stableRef: { getRootState: () => unknown; addListener: () => () => void } | undefined;
  return {
    useNavigationContainerRef: () => {
      stableRef ??= {
        getRootState: () => mockGetRootState(),
        addListener: (...args: unknown[]) => mockAddListener(...args),
      };
      return stableRef;
    },
  };
});

jest.mock('./GlobalSearch', () => {
  const React = require('react');
  const RN = require('react-native');
  return {
    GlobalSearch: () => React.createElement(RN.Text, { testID: 'global-search' }, 'search'),
  };
});

import { GlobalSearchHost } from './GlobalSearchHost';

const RESOLVED_CIRCLES = {
  type: 'stack',
  index: 0,
  routes: [
    {
      name: '(tabs)',
      state: { type: 'tab', index: 0, routes: [{ name: 'circles' }, { name: 'today' }] },
    },
  ],
};

const hasSearch = (tree: TestRenderer.ReactTestRenderer): boolean =>
  tree.root.findAll((n) => n.props?.testID === 'global-search').length > 0;

describe('GlobalSearchHost ▸ container-ref reactivity (desktop initial-mount race)', () => {
  beforeEach(() => {
    mockGetRootState.mockReset();
    mockAddListener.mockReset();
    // Model the desktop timing: the container is NOT attached during the host's first
    // render (undefined), but IS resolved by the time any re-render re-reads it — and
    // the container never fires another `state` event (the initial emit was missed).
    mockAddListener.mockReturnValue(() => {});
    mockGetRootState
      .mockImplementationOnce(() => undefined)
      .mockImplementation(() => RESOLVED_CIRCLES);
  });

  it('shows search once the container resolves after first render, without a navigation event', () => {
    let tree!: TestRenderer.ReactTestRenderer;

    act(() => {
      tree = TestRenderer.create(<GlobalSearchHost />);
    });

    const shown = hasSearch(tree);

    expect(shown).toBe(true);

    act(() => tree.unmount());
  });

  it('subscribes to the container state event so later navigation is reflected', () => {
    let tree!: TestRenderer.ReactTestRenderer;

    act(() => {
      tree = TestRenderer.create(<GlobalSearchHost />);
    });

    const [eventName] = mockAddListener.mock.calls[0] ?? [];

    expect(eventName).toBe('state');

    act(() => tree.unmount());
  });
});
