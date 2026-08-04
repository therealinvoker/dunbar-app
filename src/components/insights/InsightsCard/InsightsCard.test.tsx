/// <reference types="jest" />
import { StyleSheet, Text } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { Radius } from '@/constants/theme';
import { setThemePref } from '@/hooks/use-theme';

import { InsightsCard } from './InsightsCard';

// The theme hook (via the repository) imports the SQLite-backed db at load time,
// which has no native binding under Jest. Stub it to the no-db path so the
// component renders in isolation. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

const joinChildren = (children: unknown): string =>
  (Array.isArray(children) ? children : [children]).map(String).join('');

const textNodes = (tree: TestRenderer.ReactTestRenderer, value: string): ReactTestInstance[] =>
  tree.root.findAll((n) => typeof n.type === 'string' && joinChildren(n.props.children) === value);

// The base Card surface is identified by its rounded (Radius.xl) bordered
// corner. Match only host instances (string `type`, e.g. 'View') so the single
// logical surface isn't double-counted through its composite wrappers.
const surfaceCards = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll((n) => {
    if (typeof n.type !== 'string') return false;
    const flat = StyleSheet.flatten(n.props.style) as { borderRadius?: number; borderWidth?: number } | undefined;
    return !!flat && flat.borderRadius === Radius.xl && flat.borderWidth === 1;
  });

// The shared light-mode "card lift" (see `lightCardLift`): shadowOpacity 0.14 +
// elevation 4 uniquely identify a lifted surface once the style array flattens.
const liftedSurfaceCount = (tree: TestRenderer.ReactTestRenderer): number =>
  tree.root.findAll((n) => {
    if (typeof n.type !== 'string') return false;
    const flat = StyleSheet.flatten(n.props.style) as { shadowOpacity?: number; elevation?: number } | undefined;
    return !!flat && flat.shadowOpacity === 0.14 && flat.elevation === 4;
  }).length;

describe('InsightsCard', () => {
  afterEach(() => {
    // Wrapped in act() since the emit re-renders any still-mounted tree.
    act(() => setThemePref('system'));
  });

  it('should render its children inside a surface card', () => {
    const tree = render(
      <InsightsCard>
        <Text>Hello</Text>
      </InsightsCard>,
    );

    const child = textNodes(tree, 'Hello');
    const cards = surfaceCards(tree);

    expect(child).toHaveLength(1);
    expect(cards).toHaveLength(1);
  });

  it('should lift the surface in light mode', () => {
    act(() => setThemePref('light'));

    const tree = render(
      <InsightsCard>
        <Text>x</Text>
      </InsightsCard>,
    );

    expect(liftedSurfaceCount(tree)).toBe(1);
  });

  it('should leave the surface flat (no lift) in dark mode', () => {
    act(() => setThemePref('dark'));

    const tree = render(
      <InsightsCard>
        <Text>x</Text>
      </InsightsCard>,
    );

    expect(liftedSurfaceCount(tree)).toBe(0);
  });
});
