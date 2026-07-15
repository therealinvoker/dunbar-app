/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import MessagesHelper from './messages-helper';

// The theme hook reaches the SQLite-backed db at load time; stub it to the
// no-db path so the screen renders in isolation. Hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ back: mockBack, push: jest.fn() }),
}));

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn().mockResolvedValue(undefined) }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));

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

describe('MessagesHelper', () => {
  beforeEach(() => mockBack.mockClear());

  it('should render the Mac Messages helper instructions', () => {
    const tree = render(<MessagesHelper />);
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Mac');
  });

  it('should expose an accessible Close affordance that dismisses the sheet', () => {
    const tree = render(<MessagesHelper />);

    const close = closeButton(tree);
    act(() => {
      close.props.onPress();
    });

    expect(close.props.accessibilityLabel).toBe('Close');
    expect(mockBack).toHaveBeenCalledTimes(1);
  });
});
