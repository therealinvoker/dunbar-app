/// <reference types="jest" />
import TestRenderer, { act } from 'react-test-renderer';

// Reactivity guard for the DESKTOP regression: the host resolves the active tab from
// expo-router's `useSegments()`. The earlier implementation read the navigation
// CONTAINER ref's `getRootState()`, which on the real desktop/Electron web build
// returned a PARTIAL root tree (`stack#0[*__root]` — the nested `__root.state` never
// populated for the host), so it resolved to `undefined` and search stayed hidden
// everywhere. `useSegments()` is a first-class navigation-context subscription (same
// mechanism `usePathname()` uses at the root layout): it resolves on first paint and
// re-renders on every navigation, with no container-ref attach race. These tests mock
// `useSegments` to model both the initial `[]` (not-yet-resolved) state and its
// resolution/updates, isolating the host's segment-driven gating.
//
// The pure `activeTabFromSegments` walk + the mounted-router integration live in
// GlobalSearchHost.test.tsx; here we isolate the segments-driven reactivity only.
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
    // A hook that returns the current segments and subscribes the caller to updates,
    // exactly like the real `useSegments()` re-renders on navigation state changes.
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

jest.mock('./GlobalSearch', () => {
  const React = require('react');
  const RN = require('react-native');
  return {
    GlobalSearch: () => React.createElement(RN.Text, { testID: 'global-search' }, 'search'),
  };
});

import { GlobalSearchHost } from './GlobalSearchHost';

const hasSearch = (tree: TestRenderer.ReactTestRenderer): boolean =>
  tree.root.findAll((n) => n.props?.testID === 'global-search').length > 0;

describe('GlobalSearchHost ▸ segments-driven reactivity (desktop initial-mount race)', () => {
  beforeEach(() => {
    mockCurrentSegments = [];
    mockSegmentsListeners.clear();
  });

  it('stays hidden while segments are still unresolved on first paint', () => {
    let tree!: TestRenderer.ReactTestRenderer;

    act(() => {
      tree = TestRenderer.create(<GlobalSearchHost />);
    });

    const shownBeforeResolve = hasSearch(tree);

    expect(shownBeforeResolve).toBe(false);

    act(() => tree.unmount());
  });

  it('shows search once segments resolve to a tab AFTER first render, without remounting', () => {
    let tree!: TestRenderer.ReactTestRenderer;

    act(() => {
      tree = TestRenderer.create(<GlobalSearchHost />);
    });

    act(() => setSegments(['(tabs)', 'circles']));

    const shownAfterResolve = hasSearch(tree);

    expect(shownAfterResolve).toBe(true);

    act(() => tree.unmount());
  });

  it('reflects later navigation between tabs and onto/away from modals', () => {
    let tree!: TestRenderer.ReactTestRenderer;

    act(() => {
      tree = TestRenderer.create(<GlobalSearchHost />);
    });

    act(() => setSegments(['(tabs)', 'circles']));
    expect(hasSearch(tree)).toBe(true);

    act(() => setSegments(['(tabs)', 'where']));
    expect(hasSearch(tree)).toBe(false);

    act(() => setSegments(['person', '[id]']));
    expect(hasSearch(tree)).toBe(false);

    // Tab switch while the modal is focused (desktop) — destination tab regains search.
    act(() => setSegments(['(tabs)', 'today']));
    expect(hasSearch(tree)).toBe(true);

    act(() => tree.unmount());
  });
});
