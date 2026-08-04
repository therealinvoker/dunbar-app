/// <reference types="jest" />
import { Platform, Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

// expo-router's own test mocks (async-storage, linking, native-modules, …) so the
// REAL router + js-tabs navigator mount under react-test-renderer.
require('expo-router/build/testing-library/mocks');

// Sentinel stand-in for the actual search UI: we only care WHETHER the host mounts
// `GlobalSearch` for a given route/state — not its internals (covered in
// GlobalSearch.test.tsx). Mocking the sibling module keeps the REAL `GlobalSearchHost`
// gating logic under test while swapping the heavy search box for a cheap marker.
jest.mock('./GlobalSearch', () => {
  const React = require('react');
  const RN = require('react-native');
  return {
    GlobalSearch: () => React.createElement(RN.Text, { testID: 'global-search' }, 'search'),
  };
});
jest.mock('@/components/TabBar', () => ({ TabBar: () => null }));

const { ExpoRoot } = require('expo-router/build/ExpoRoot');
const { getMockContext } = require('expo-router/build/testing-library/mock-config');
const { Stack, router, Redirect } = require('expo-router');

import TabsLayout from '@/app/(tabs)/_layout';

import { activeTabFromSegments, GlobalSearchHost } from './GlobalSearchHost';

// ---------------------------------------------------------------------------
// Pure `activeTabFromSegments` unit tests — the exact `useSegments()` arrays seen
// at runtime (captured from the real router), including the modal-over-tabs and
// navigate-tab-over-modal cases that the desktop `router.navigate` produces.
// ---------------------------------------------------------------------------

describe('activeTabFromSegments', () => {
  it('resolves a tab segments array to its focused non-Where tab', () => {
    expect(activeTabFromSegments(['(tabs)', 'today'])).toBe('today');
    expect(activeTabFromSegments(['(tabs)', 'circles'])).toBe('circles');
    expect(activeTabFromSegments(['(tabs)', 'insights'])).toBe('insights');
    expect(activeTabFromSegments(['(tabs)', 'settings'])).toBe('settings');
  });

  it('resolves the Where tab (so the host will hide search there)', () => {
    expect(activeTabFromSegments(['(tabs)', 'where'])).toBe('where');
  });

  it('returns undefined when a /person/[id] modal is focused over the tabs', () => {
    // Segments reflect the globally-focused leaf — the modal, not the tab behind it.
    expect(activeTabFromSegments(['person', '[id]'])).toBeUndefined();
  });

  it('resolves to the destination tab when navigate stacks a new (tabs) over the modal (regression)', () => {
    // Where → open /person/[id] → router.navigate('/today'): segments become the
    // destination tab, not the buried stale `where` instance.
    expect(activeTabFromSegments(['(tabs)', 'today'])).toBe('today');
  });

  it('returns undefined when the focused (tabs) group has no tab segment yet', () => {
    expect(activeTabFromSegments(['(tabs)'])).toBeUndefined();
  });

  it('returns undefined for non-tab surfaces (onboarding, index)', () => {
    expect(activeTabFromSegments(['onboarding', 'welcome'])).toBeUndefined();
    expect(activeTabFromSegments([])).toBeUndefined();
  });

  it('returns undefined for empty / malformed segments', () => {
    expect(activeTabFromSegments(undefined)).toBeUndefined();
    expect(activeTabFromSegments([''])).toBeUndefined();
    expect(activeTabFromSegments(['(tabs)', ''])).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Mounted integration — the REAL expo-router + js-tabs navigator, with the host
// rendered as a sibling of the root <Stack> (exactly like app/_layout.tsx), driven
// through the failing desktop sequence via `router.navigate` / `router.push`.
// ---------------------------------------------------------------------------

const Screen = (label: string) => {
  const S = () => <Text>{label}</Text>;
  S.displayName = `Screen(${label})`;
  return S;
};

/** Root layout mirroring production: (tabs) + a /person/[id] transparentModal sibling,
 *  with the single global-search host rendered as a navigator sibling. */
const RootLayout = () => (
  <>
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="(tabs)" />
      <Stack.Screen
        name="person/[id]"
        options={{ presentation: 'transparentModal', animation: 'none' }}
      />
    </Stack>
    <GlobalSearchHost />
  </>
);

const routes = {
  _layout: RootLayout,
  index: Screen('index'),
  '(tabs)/_layout': TabsLayout,
  '(tabs)/circles': Screen('circles'),
  '(tabs)/today': Screen('today'),
  '(tabs)/where': Screen('where'),
  '(tabs)/insights': Screen('insights'),
  '(tabs)/settings': Screen('settings'),
  'person/[id]': Screen('person'),
};

function mountAt(location: string): TestRenderer.ReactTestRenderer {
  process.env.EXPO_ROUTER_IMPORT_MODE = 'sync';
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<ExpoRoot context={getMockContext(routes)} location={location} />);
  });
  return tree;
}

const hasSearch = (tree: TestRenderer.ReactTestRenderer): boolean =>
  tree.root.findAll((n) => n.props?.testID === 'global-search').length > 0;

describe('GlobalSearchHost ▸ mounted with the real router', () => {
  const originalOS = Platform.OS;
  beforeEach(() => {
    Platform.OS = 'web';
  });
  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('shows search on non-Where tabs and hides it on Where (single tree, tab switches)', () => {
    const tree = mountAt('/circles');
    expect(hasSearch(tree)).toBe(true);

    act(() => router.navigate('/today'));
    expect(hasSearch(tree)).toBe(true);

    act(() => router.navigate('/where'));
    expect(hasSearch(tree)).toBe(false);

    act(() => router.navigate('/insights'));
    expect(hasSearch(tree)).toBe(true);

    act(() => router.navigate('/settings'));
    expect(hasSearch(tree)).toBe(true);

    act(() => tree.unmount());
  });

  it('keeps search VISIBLE after Where → /person/[id] → navigate(/today) (regression)', () => {
    const tree = mountAt('/circles');
    expect(hasSearch(tree)).toBe(true);

    act(() => router.navigate('/where'));
    expect(hasSearch(tree)).toBe(false);

    act(() => router.push('/person/1'));
    expect(hasSearch(tree)).toBe(false);

    // Tap the Today top-bar tab while the profile modal is open (desktop behavior).
    act(() => router.navigate('/today'));
    expect(hasSearch(tree)).toBe(true); // must return on the destination tab

    act(() => tree.unmount());
  });

  it('keeps search VISIBLE after Where → /person/[id] → navigate(/circles) (original bug)', () => {
    const tree = mountAt('/circles');
    expect(hasSearch(tree)).toBe(true);

    act(() => router.navigate('/where'));
    expect(hasSearch(tree)).toBe(false);

    act(() => router.push('/person/1'));
    expect(hasSearch(tree)).toBe(false);

    // The exact sequence f6e653b fixed: from a profile opened over Where, tap the
    // Circles top-bar tab — the destination tab must regain the search.
    act(() => router.navigate('/circles'));
    expect(hasSearch(tree)).toBe(true);

    act(() => tree.unmount());
  });

  it('hides search when navigating back to Where from under a profile modal', () => {
    const tree = mountAt('/circles');
    act(() => router.navigate('/where'));
    act(() => router.push('/person/1'));
    act(() => router.navigate('/where'));
    expect(hasSearch(tree)).toBe(false);
    act(() => tree.unmount());
  });
});

// ---------------------------------------------------------------------------
// Desktop first-paint: the app boots at `/` and `index` REDIRECTS to a tab (see
// src/app/index.tsx). This is the scenario where the old container-ref
// `getRootState()` walk read a partial `stack#0[*__root]` root and left search
// hidden on first paint everywhere. With `useSegments()` the host must resolve the
// destination tab and SHOW search once the redirect settles — no navigation needed.
// ---------------------------------------------------------------------------

describe('GlobalSearchHost ▸ desktop first paint (index redirect → tab)', () => {
  const originalOS = Platform.OS;
  beforeEach(() => {
    Platform.OS = 'web';
  });
  afterEach(() => {
    Platform.OS = originalOS;
  });

  const IndexRedirect = () => <Redirect href="/(tabs)/circles" />;
  const redirectRoutes = { ...routes, index: IndexRedirect };

  function mountRedirectAt(location: string): TestRenderer.ReactTestRenderer {
    process.env.EXPO_ROUTER_IMPORT_MODE = 'sync';
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <ExpoRoot context={getMockContext(redirectRoutes)} location={location} />,
      );
    });
    return tree;
  }

  it('shows search on first paint after booting at "/" and redirecting to a tab', () => {
    const tree = mountRedirectAt('/');

    const shownOnFirstPaint = hasSearch(tree);

    expect(shownOnFirstPaint).toBe(true);

    act(() => tree.unmount());
  });
});
