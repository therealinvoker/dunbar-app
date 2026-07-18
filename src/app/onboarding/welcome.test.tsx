/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import Welcome from './welcome';

// The theme hook reaches the SQLite-backed db at load time; stub it to the
// no-db path so the intro renders in isolation. Hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockReplace = jest.fn();
let mockParams: { entry?: string } = {};
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({
    push: mockPush,
    back: mockBack,
    replace: mockReplace,
    canGoBack: () => true,
  }),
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

// The rings diagram pulls in react-native-svg; render nothing so the test stays
// focused on the intro copy + the primary action.
jest.mock('@/components/CirclesDiagram', () => ({ CirclesDiagram: () => null }));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <Welcome />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const primaryButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((node) => node.props.accessibilityRole === 'button');

const hasText = (tree: TestRenderer.ReactTestRenderer, text: string): boolean =>
  tree.root.findAll((node) => node.props.children === text).length > 0;

describe('Welcome', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockBack.mockClear();
    mockReplace.mockClear();
    mockParams = {};
  });

  it('should render the very first intro headline', () => {
    const tree = render();

    const headline = hasText(tree, 'Keep the people who matter, close.');

    expect(headline).toBe(true);
  });

  it('should advance a first-run visitor into the connect step', () => {
    const tree = render();

    const button = primaryButton(tree);
    act(() => {
      button.props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith('/onboarding/connect');
  });

  it('should expose the primary action as an accessible button', () => {
    const tree = render();

    const button = primaryButton(tree);

    expect(button.props.accessibilityRole).toBe('button');
  });

  describe('replay from Settings (entry=settings)', () => {
    beforeEach(() => {
      mockParams = { entry: 'settings' };
    });

    it('should label the action Done rather than Next', () => {
      const tree = render();

      const doneLabel = hasText(tree, 'Done');

      expect(doneLabel).toBe(true);
    });

    it('should return to the caller without pushing the connect setup step', () => {
      const tree = render();

      const button = primaryButton(tree);
      act(() => {
        button.props.onPress();
      });

      expect(mockBack).toHaveBeenCalledTimes(1);
      expect(mockPush).not.toHaveBeenCalled();
    });
  });
});
