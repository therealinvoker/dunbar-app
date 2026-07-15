/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import Interest from './interest';

// The theme hook reaches the SQLite-backed db at load time; stub it to the
// no-db path so the screen renders in isolation. Hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ source: 'x' }),
  useRouter: () => ({ back: mockBack, push: jest.fn() }),
}));

// Reanimated isn't set up under Jest here; render its Animated.View as a plain
// View and stub the chainable entering builders (FadeInDown/ZoomIn).
jest.mock('react-native-reanimated', () => {
  const React = require('react');
  const { View } = require('react-native');
  const chainable = () => {
    const obj: Record<string, () => unknown> = {};
    const fn = () => obj;
    obj.delay = fn;
    obj.duration = fn;
    return obj;
  };
  return {
    __esModule: true,
    default: { View: (props: Record<string, unknown>) => React.createElement(View, props) },
    FadeInDown: chainable(),
    ZoomIn: chainable(),
  };
});

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>{element}</SafeAreaProvider>,
    );
  });
  return tree;
}

const closeButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find(
    (node) => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'Close',
  );

describe('Interest', () => {
  beforeEach(() => mockBack.mockClear());

  it('should render the interest confirmation copy', () => {
    const tree = render(<Interest />);
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('on the list');
  });

  it('should expose an accessible Close affordance that dismisses the sheet', () => {
    const tree = render(<Interest />);

    const close = closeButton(tree);
    act(() => {
      close.props.onPress();
    });

    expect(close.props.accessibilityLabel).toBe('Close');
    expect(mockBack).toHaveBeenCalledTimes(1);
  });
});
