/// <reference types="jest" />
import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

// expo-router's own test mocks (async-storage, linking, native-modules, …) so the
// REAL router + js-tabs navigator mount under react-test-renderer.
require('expo-router/build/testing-library/mocks');

// If the global search ever regresses back INTO this layout, this sentinel would
// render and the "no global-search here" assertions below would fail. The search is
// now owned by the ROOT layout (`GlobalSearchHost`) — see GlobalSearchHost.test.tsx
// for its visibility behavior.
jest.mock('@/components/GlobalSearch', () => {
  const React = require('react');
  const RN = require('react-native');
  return {
    GlobalSearch: () => React.createElement(RN.Text, { testID: 'global-search' }, 'search'),
    GlobalSearchHost: () => React.createElement(RN.Text, { testID: 'global-search' }, 'search'),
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

const routes = {
  index: TabScreen('index'),
  '(tabs)/_layout': TabsLayout,
  '(tabs)/circles': TabScreen('circles-screen'),
  '(tabs)/today': TabScreen('today-screen'),
  '(tabs)/where': TabScreen('where-screen'),
  '(tabs)/insights': TabScreen('insights-screen'),
  '(tabs)/settings': TabScreen('settings-screen'),
};

function mountAt(location: string): TestRenderer.ReactTestRenderer {
  process.env.EXPO_ROUTER_IMPORT_MODE = 'sync';
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<ExpoRoot context={getMockContext(routes)} location={location} />);
  });
  return tree;
}

const renders = (tree: TestRenderer.ReactTestRenderer, text: string): boolean =>
  tree.root.findAll((n) => n.props?.children === text).length > 0;
const hasSearch = (tree: TestRenderer.ReactTestRenderer): boolean =>
  tree.root.findAll((n) => n.props?.testID === 'global-search').length > 0;

describe('(tabs)/_layout', () => {
  it('mounts the js-tabs navigator and renders the focused tab screen', () => {
    const circles = mountAt('/circles');
    expect(renders(circles, 'circles-screen')).toBe(true);
    act(() => circles.unmount());

    const where = mountAt('/where');
    expect(renders(where, 'where-screen')).toBe(true);
    act(() => where.unmount());
  });

  it('does NOT mount the global search itself — that moved to the root layout host', () => {
    for (const tab of ['circles', 'where', 'today', 'insights', 'settings']) {
      const tree = mountAt(`/${tab}`);
      expect(hasSearch(tree)).toBe(false);
      act(() => tree.unmount());
    }
  });
});
