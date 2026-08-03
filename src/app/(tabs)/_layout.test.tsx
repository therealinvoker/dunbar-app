/// <reference types="jest" />
import { Platform, Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

// expo-router's own test mocks (async-storage, linking, native-modules, …) so the
// REAL router + js-tabs navigator mount under react-test-renderer.
require('expo-router/build/testing-library/mocks');

// Sentinel stand-ins: we only care about WHETHER `GlobalSearch` is mounted for a
// given route/platform — not its internals (covered in GlobalSearch.test.tsx).
jest.mock('@/components/GlobalSearch', () => {
  const React = require('react');
  const RN = require('react-native');
  return {
    GlobalSearch: () => React.createElement(RN.Text, { testID: 'global-search' }, 'search'),
  };
});
jest.mock('@/components/TabBar', () => ({ TabBar: () => null }));

const { ExpoRoot } = require('expo-router/build/ExpoRoot');
const { getMockContext } = require('expo-router/build/testing-library/mock-config');

import TabsLayout from './_layout';

const TabScreen = (label: string) => {
  const Screen = () => <Text>{label}</Text>;
  Screen.displayName = `TabScreen(${label})`;
  return Screen;
};

/** The route tree used for every case — the REAL tabs layout + stub tab screens. */
const routes = {
  index: TabScreen('index'),
  '(tabs)/_layout': TabsLayout,
  '(tabs)/circles': TabScreen('circles-screen'),
  '(tabs)/today': TabScreen('today-screen'),
  '(tabs)/where': TabScreen('where-screen'),
  '(tabs)/insights': TabScreen('insights-screen'),
  '(tabs)/settings': TabScreen('settings-screen'),
};

/** Mount the app at `location` and report whether the GlobalSearch sentinel rendered. */
function mountAt(location: string): { tree: TestRenderer.ReactTestRenderer; hasSearch: boolean } {
  process.env.EXPO_ROUTER_IMPORT_MODE = 'sync';
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<ExpoRoot context={getMockContext(routes)} location={location} />);
  });
  const hasSearch = tree.root.findAll((n) => n.props?.testID === 'global-search').length > 0;
  return { tree, hasSearch };
}

describe('(tabs)/_layout ▸ GlobalSearch mount', () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    Platform.OS = originalOS;
  });

  describe('web (desktop)', () => {
    beforeEach(() => {
      Platform.OS = 'web';
    });

    it('should mount the global search on a non-Where tab (Circles)', () => {
      const { tree, hasSearch } = mountAt('/circles');

      expect(hasSearch).toBe(true);

      act(() => tree.unmount());
    });

    it('should hide the global search on the Where tab (its own location search + rail)', () => {
      const { tree, hasSearch } = mountAt('/where');

      expect(hasSearch).toBe(false);

      act(() => tree.unmount());
    });
  });

  describe('native', () => {
    beforeEach(() => {
      Platform.OS = 'ios';
    });

    it('should mount the global search on a non-Where tab (Circles)', () => {
      const { tree, hasSearch } = mountAt('/circles');

      expect(hasSearch).toBe(true);

      act(() => tree.unmount());
    });

    it('should hide the global search on the Where tab (its own full-width search bar)', () => {
      const { tree, hasSearch } = mountAt('/where');

      expect(hasSearch).toBe(false);

      act(() => tree.unmount());
    });
  });
});
