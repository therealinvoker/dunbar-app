/// <reference types="jest" />
import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

// expo-router's own test mocks (async-storage, linking, native-modules, …) so the
// REAL router + js-tabs navigator mount under react-test-renderer.
require('expo-router/build/testing-library/mocks');

// Sentinel stand-in for the real chip: we only care WHETHER the host mounts the
// indicator for a given route — not its internals (covered in
// SyncStatusIndicator.test.tsx). Mocking the sibling module keeps the REAL
// `SyncStatusIndicatorHost` gating logic under test while swapping the reanimated
// chip for a cheap marker.
jest.mock('@/components/SyncStatusIndicator', () => {
  const React = require('react');
  const RN = require('react-native');
  return {
    SyncStatusIndicator: () => React.createElement(RN.Text, { testID: 'sync-chip' }, 'Syncing…'),
  };
});
jest.mock('@/components/TabBar', () => ({ TabBar: () => null }));

const { ExpoRoot } = require('expo-router/build/ExpoRoot');
const { getMockContext } = require('expo-router/build/testing-library/mock-config');
const { Stack, router } = require('expo-router');

import TabsLayout from '@/app/(tabs)/_layout';

import { onTabSurface, SyncStatusIndicatorHost } from './SyncStatusIndicatorHost';

// ---------------------------------------------------------------------------
// Pure `onTabSurface` unit tests — the exact `useSegments()` arrays seen at
// runtime (mirrors the GlobalSearchHost cases), including the drawer-over-tabs and
// cold-started deep-link base-route cases the chip must NOT cover.
// ---------------------------------------------------------------------------

describe('onTabSurface', () => {
  it('is true on every bottom tab (incl. Where — the chip has no per-tab suppression)', () => {
    expect(onTabSurface(['(tabs)', 'today'])).toBe(true);
    expect(onTabSurface(['(tabs)', 'circles'])).toBe(true);
    expect(onTabSurface(['(tabs)', 'where'])).toBe(true);
    expect(onTabSurface(['(tabs)', 'insights'])).toBe(true);
    expect(onTabSurface(['(tabs)', 'settings'])).toBe(true);
  });

  it('is false when a /person/[id] drawer is focused over the tabs', () => {
    expect(onTabSurface(['person', '[id]'])).toBe(false);
  });

  it('is false for the friend-update responder (the reported overlap — base or pushed)', () => {
    expect(onTabSurface(['friend-update', '[token]'])).toBe(false);
  });

  it('is false for non-tab surfaces and malformed segments', () => {
    expect(onTabSurface(['onboarding', 'welcome'])).toBe(false);
    expect(onTabSurface(['(tabs)'])).toBe(false);
    expect(onTabSurface(['(tabs)', ''])).toBe(false);
    expect(onTabSurface([])).toBe(false);
    expect(onTabSurface(undefined)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Mounted integration — the REAL expo-router + js-tabs navigator, with the host
// rendered as a sibling of the root <Stack> (exactly like app/_layout.tsx). The
// chip must show on the tabs and disappear once a drawer/overlay is on top.
// ---------------------------------------------------------------------------

const Screen = (label: string) => {
  const S = () => <Text>{label}</Text>;
  S.displayName = `Screen(${label})`;
  return S;
};

/** Root layout mirroring production: (tabs) + the drawer routes that were covered,
 *  with the single sync host rendered as a navigator sibling. */
const RootLayout = () => (
  <>
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="(tabs)" />
      <Stack.Screen
        name="person/[id]"
        options={{ presentation: 'transparentModal', animation: 'none' }}
      />
      <Stack.Screen
        name="friend-update/[token]"
        options={{ presentation: 'transparentModal', animation: 'none' }}
      />
    </Stack>
    <SyncStatusIndicatorHost />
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
  'friend-update/[token]': Screen('friend-update'),
};

function mountAt(location: string): TestRenderer.ReactTestRenderer {
  process.env.EXPO_ROUTER_IMPORT_MODE = 'sync';
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<ExpoRoot context={getMockContext(routes)} location={location} />);
  });
  return tree;
}

const hasChip = (tree: TestRenderer.ReactTestRenderer): boolean =>
  tree.root.findAll((n) => n.props?.testID === 'sync-chip').length > 0;

describe('SyncStatusIndicatorHost ▸ mounted with the real router', () => {
  it('shows the chip on the tabs (incl. Where) and hides it over drawers', () => {
    const tree = mountAt('/circles');
    expect(hasChip(tree)).toBe(true);

    act(() => router.navigate('/where'));
    expect(hasChip(tree)).toBe(true);

    // Open the friend-update responder — the reported bug: the chip must NOT paint
    // over its title while it's the focused surface.
    act(() => router.push('/friend-update/abc'));
    expect(hasChip(tree)).toBe(false);

    // Back on a tab, the chip returns exactly as before.
    act(() => router.navigate('/today'));
    expect(hasChip(tree)).toBe(true);

    // A /person/[id] drawer also keeps the chip clear of the drawer content.
    act(() => router.push('/person/1'));
    expect(hasChip(tree)).toBe(false);

    act(() => tree.unmount());
  });
});
