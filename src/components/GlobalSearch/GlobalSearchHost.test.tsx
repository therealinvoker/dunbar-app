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
const { Stack, router } = require('expo-router');

import TabsLayout from '@/app/(tabs)/_layout';

import { activeTabName, GlobalSearchHost, type NavState } from './GlobalSearchHost';

// ---------------------------------------------------------------------------
// Pure `activeTabName` unit tests — hand-built nav-state trees that model the
// exact shapes seen at runtime, including the stacked/duplicate `(tabs)` case
// that the desktop `router.navigate` produces after a `/person/[id]` modal.
// ---------------------------------------------------------------------------

type Route = NonNullable<NavState['routes']>[number];

const TABS = ['circles', 'today', 'where', 'insights', 'settings'];
const tabsNav = (index: number, key = '(tabs)-a'): Route => ({
  name: '(tabs)',
  key,
  state: { type: 'tab', index, routes: TABS.map((n) => ({ name: n, key: `${n}-k` })) },
});
const rootStack = (index: number, routes: Route[]): NavState => ({
  type: 'stack',
  index,
  routes,
});

describe('activeTabName', () => {
  it('resolves a single-(tabs) tree to its focused non-Where tab', () => {
    expect(activeTabName(rootStack(0, [tabsNav(1)]))).toBe('today');
    expect(activeTabName(rootStack(0, [tabsNav(0)]))).toBe('circles');
    expect(activeTabName(rootStack(0, [tabsNav(3)]))).toBe('insights');
  });

  it('resolves the Where tab (so the host will hide search there)', () => {
    expect(activeTabName(rootStack(0, [tabsNav(2)]))).toBe('where');
  });

  it('returns undefined when a /person/[id] modal is focused over the tabs', () => {
    const state = rootStack(1, [tabsNav(2), { name: 'person/[id]', key: 'p1' }]);
    expect(activeTabName(state)).toBeUndefined();
  });

  it('resolves to the TOP (tabs) tab when navigate stacks a new (tabs) over the modal (regression)', () => {
    // Where → open /person/[id] → router.navigate('/today') pushes a SECOND (tabs).
    // The OLD (tabs) underneath still has `where` focused; the visible one is today.
    const state = rootStack(2, [
      tabsNav(2, '(tabs)-old'), // stale where instance, buried
      { name: 'person/[id]', key: 'p1' },
      tabsNav(1, '(tabs)-new'), // focused: today
    ]);
    expect(activeTabName(state)).toBe('today');
  });

  it('returns undefined when the freshly-stacked top (tabs) has no nested state yet', () => {
    const state = rootStack(2, [
      tabsNav(2, '(tabs)-old'),
      { name: 'person/[id]', key: 'p1' },
      { name: '(tabs)', key: '(tabs)-new' }, // nested tab state not built yet
    ]);
    expect(activeTabName(state)).toBeUndefined();
  });

  it('returns undefined for non-tab surfaces (onboarding, index)', () => {
    expect(activeTabName(rootStack(0, [{ name: 'onboarding', key: 'o' }]))).toBeUndefined();
    expect(activeTabName(rootStack(0, [{ name: 'index', key: 'i' }]))).toBeUndefined();
  });

  it('walks through wrapper navigators (container → __root → (tabs))', () => {
    const state = rootStack(0, [
      {
        name: '__root',
        key: 'root',
        state: rootStack(1, [{ name: 'index', key: 'i' }, tabsNav(4)]),
      },
      { name: '+not-found', key: 'nf' },
    ]);
    expect(activeTabName(state)).toBe('settings');
  });

  it('returns undefined for empty / malformed states', () => {
    expect(activeTabName(undefined)).toBeUndefined();
    expect(activeTabName({})).toBeUndefined();
    expect(activeTabName({ type: 'stack', index: 0, routes: [] })).toBeUndefined();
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
