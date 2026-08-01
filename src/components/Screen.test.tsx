/// <reference types="jest" />
import { Platform, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import { Spacing } from '@/constants/theme';
import { DESKTOP_RAIL_WIDTH } from '@/lib/desktop-shell';

import { DialogContext } from './Dialog/context';
import { Screen } from './Screen';
import { SidePanelContext } from './SidePanel/context';

// The theme hook reaches through to the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path (mirrors the sibling tests).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

type ShellGlobal = { __DUNBAR_SQLJS_CLIENT__?: unknown };
const w = window as unknown as ShellGlobal;
const ORIGINAL_OS = Platform.OS;

// Synchronous safe-area metrics so the inset-reading Screen can render.
const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 1200, height: 800 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

const child = <View accessibilityLabel="screen-child" />;

function renderScreen(node: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<SafeAreaProvider initialMetrics={metrics}>{node}</SafeAreaProvider>);
  });
  return tree;
}

/** Flatten the ScrollView's contentContainerStyle — the padded content wrapper. */
function contentStyle(
  tree: TestRenderer.ReactTestRenderer,
): { paddingLeft?: number; paddingHorizontal?: number } {
  const scroll = tree.root.findByType(ScrollView as never);
  return StyleSheet.flatten(scroll.props.contentContainerStyle);
}

// Simulate running inside the Electron desktop shell (rail present) for the
// inset assertions; reset after each test so other suites are unaffected.
beforeEach(() => {
  Platform.OS = 'web';
  w.__DUNBAR_SQLJS_CLIENT__ = {};
});

afterEach(() => {
  Platform.OS = ORIGINAL_OS;
  delete w.__DUNBAR_SQLJS_CLIENT__;
});

describe('Screen ▸ desktop rail inset', () => {
  it('should reserve the rail inset when rendered OUTSIDE a SidePanel drawer', () => {
    const tree = renderScreen(<Screen>{child}</Screen>);

    const style = contentStyle(tree);

    expect(style.paddingLeft).toBe(DESKTOP_RAIL_WIDTH + Spacing.xl);
  });

  it('should drop the rail inset inside a SidePanel drawer so content spans the panel', () => {
    const tree = renderScreen(
      <SidePanelContext.Provider value>
        <Screen>{child}</Screen>
      </SidePanelContext.Provider>,
    );

    const style = contentStyle(tree);

    expect(style.paddingLeft).toBeUndefined();
  });

  it('should keep only the standard horizontal gutter inside a SidePanel drawer', () => {
    const tree = renderScreen(
      <SidePanelContext.Provider value>
        <Screen>{child}</Screen>
      </SidePanelContext.Provider>,
    );

    const style = contentStyle(tree);

    expect(style.paddingHorizontal).toBe(Spacing.xl);
  });

  it('should drop the rail inset inside a centered Dialog so the form fills the card', () => {
    const tree = renderScreen(
      <DialogContext.Provider value>
        <Screen>{child}</Screen>
      </DialogContext.Provider>,
    );

    const style = contentStyle(tree);

    expect(style.paddingLeft).toBeUndefined();
  });

  it('should keep only the standard horizontal gutter inside a Dialog', () => {
    const tree = renderScreen(
      <DialogContext.Provider value>
        <Screen>{child}</Screen>
      </DialogContext.Provider>,
    );

    const style = contentStyle(tree);

    expect(style.paddingHorizontal).toBe(Spacing.xl);
  });
});
