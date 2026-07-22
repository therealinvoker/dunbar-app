/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { Fonts } from '@/constants/theme';

import { CirclesDiagram } from './CirclesDiagram';

// The theme hook reaches the SQLite-backed db at load time; stub it to the
// no-db path so the diagram renders in isolation.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Reanimated isn't set up under Jest here; provide just enough of the API the
// diagram touches at module load / render time.
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { createAnimatedComponent: (component: unknown) => component },
  useAnimatedProps: (fn: () => unknown) => fn(),
}));

// Render react-native-svg primitives as plain pass-through views so we can
// inspect the props (fill/fontFamily/textAnchor) handed to each label.
jest.mock('react-native-svg', () => {
  const React = require('react');
  const { View } = require('react-native');
  const passthrough = (props: Record<string, unknown>) =>
    React.createElement(View, props, props.children as React.ReactNode);
  return {
    __esModule: true,
    default: passthrough,
    Svg: passthrough,
    Circle: passthrough,
    G: passthrough,
    Text: passthrough,
  };
});

const rings = [
  { label: 'Acquaintances', r: 1, color: '#a' },
  { label: 'Friends', r: 0.72, color: '#b' },
  { label: 'Close', r: 0.48, color: '#c' },
  { label: 'Inner', r: 0.28, color: '#d' },
];

function render(props: Partial<React.ComponentProps<typeof CirclesDiagram>> = {}) {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<CirclesDiagram rings={rings} centerLabel="You" {...props} />);
  });
  return tree;
}

/**
 * Every text label the diagram draws carries `textAnchor="middle"`. The mocked
 * svg primitives spread props through a couple of nested views, so keep only the
 * topmost node of each chain to get exactly one instance per label.
 */
const labelNodes = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) => n.props.textAnchor === 'middle' && n.parent?.props.textAnchor !== 'middle',
  );

describe('CirclesDiagram', () => {
  it('should draw a label for every ring plus the center node', () => {
    const tree = render();

    const labels = labelNodes(tree).map((n) => n.props.children);

    expect(labels).toEqual(['Acquaintances', 'Friends', 'Close', 'Inner', 'You']);
  });

  it('should render every diagram label in the app sans/system font', () => {
    const tree = render();

    const fonts = labelNodes(tree).map((n) => n.props.fontFamily);

    expect(fonts).toEqual(Array(fonts.length).fill(Fonts.sans));
  });

  it('should not render any diagram label in the serif font', () => {
    const tree = render();

    const serifLabels = labelNodes(tree).filter((n) => n.props.fontFamily === Fonts.serif);

    expect(serifLabels).toHaveLength(0);
  });
});
