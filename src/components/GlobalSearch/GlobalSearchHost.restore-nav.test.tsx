/// <reference types="jest" />
import { Platform, Pressable, Text } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

// expo-router's own test mocks so the REAL router + js-tabs navigator mount.
require('expo-router/build/testing-library/mocks');

// The theme / people / name hooks reach the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path so the REAL GlobalSearch web box,
// the REAL SidePanel web overlay, and the REAL host all mount.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));
jest.mock('@/components/TabBar', () => ({ TabBar: () => null }));

const { ExpoRoot } = require('expo-router/build/ExpoRoot');
const { getMockContext } = require('expo-router/build/testing-library/mock-config');
const { Stack, router, useRouter } = require('expo-router');

import TabsLayout from '@/app/(tabs)/_layout';
// The route uses the WEB SidePanel directly: jest resolves `@/components/SidePanel`
// to the native stub (returns null), so import the web implementation the desktop
// build actually renders to exercise the overlay-registry suppression path.
import { SidePanel } from '@/components/SidePanel/SidePanel.web';

import { GlobalSearchHost } from './GlobalSearchHost';

// A faithful stand-in for the `/recently-removed` route: a web SidePanel with a
// Restore affordance that (like the real screen) does NOT navigate — it stays open
// after a restore. The bug is the navigation that follows, not the restore itself.
const mockRestore = jest.fn();
const RecentlyRemovedRoute = () => {
  const r = useRouter();
  return (
    <SidePanel visible onClose={() => r.back()} label="Recently deleted">
      <Pressable accessibilityRole="button" accessibilityLabel="Restore Jane" onPress={mockRestore}>
        <Text>Restore</Text>
      </Pressable>
    </SidePanel>
  );
};

const Screen = (label: string) => {
  const S = () => <Text>{label}</Text>;
  S.displayName = `Screen(${label})`;
  return S;
};

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 1200, height: 800 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

const RootLayout = () => (
  <SafeAreaProvider initialMetrics={metrics}>
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="(tabs)" />
      <Stack.Screen
        name="recently-removed"
        options={{ presentation: 'transparentModal', animation: 'none' }}
      />
    </Stack>
    <GlobalSearchHost />
  </SafeAreaProvider>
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
  'recently-removed': RecentlyRemovedRoute,
};

function mountAt(location: string): TestRenderer.ReactTestRenderer {
  process.env.EXPO_ROUTER_IMPORT_MODE = 'sync';
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<ExpoRoot context={getMockContext(routes)} location={location} />);
  });
  return tree;
}

// The web global-search TextInput carries this accessibility label.
const hasSearchBox = (tree: TestRenderer.ReactTestRenderer): boolean =>
  tree.root.findAll(
    (n) =>
      n.props?.accessibilityLabel === 'Search your people' &&
      typeof n.props?.onChangeText === 'function',
  ).length > 0;

describe('GlobalSearchHost ▸ Settings ▸ Recently deleted ▸ restore → Circles (regression)', () => {
  const originalOS = Platform.OS;
  beforeEach(() => {
    Platform.OS = 'web';
    mockRestore.mockClear();
  });
  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('keeps the global search visible on Circles after restoring from the panel and tapping Circles', () => {
    const tree = mountAt('/settings');
    expect(hasSearchBox(tree)).toBe(true);

    // Open Settings ▸ Recently deleted: the panel suppresses the header search.
    act(() => router.push('/recently-removed'));
    expect(hasSearchBox(tree)).toBe(false);

    // Restore a person — the panel stays open (mirrors the real screen).
    act(() => {
      tree.root
        .findAll((n) => n.props?.accessibilityLabel === 'Restore Jane')[0]
        .props.onPress();
    });
    expect(mockRestore).toHaveBeenCalledTimes(1);

    // Tap the Circles top-bar tab while the panel is still open (desktop). The
    // still-mounted panel must release its suppression so search returns here.
    act(() => router.navigate('/circles'));
    expect(hasSearchBox(tree)).toBe(true);

    act(() => tree.unmount());
  });
});
