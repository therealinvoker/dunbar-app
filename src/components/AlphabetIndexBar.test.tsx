/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { AlphabetIndexBar } from './AlphabetIndexBar';

// The theme hook imports the SQLite-backed db at load time, which has no native
// binding under Jest. Stub it to the no-db path. `jest.mock` is hoisted above
// the imports by babel.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Reanimated needs its worklets runtime, absent under Jest. Stub the small
// surface the bar uses so the animated bubble renders as an inert passthrough.
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { View: ({ children }: { children?: React.ReactNode }) => children },
  useSharedValue: (v: number) => ({ value: v }),
  useAnimatedStyle: () => ({}),
  withTiming: (v: number) => v,
  runOnJS: (fn: (...args: unknown[]) => unknown) => fn,
}));

// The gesture layer is native; render children and hand back a chainable, inert
// gesture builder so the component mounts without the gesture runtime.
jest.mock('react-native-gesture-handler', () => {
  const chainable = new Proxy(
    {},
    {
      get: () => () => chainable,
    },
  );
  return {
    __esModule: true,
    GestureDetector: ({ children }: { children?: React.ReactNode }) => children,
    Gesture: { Pan: () => chainable },
  };
});

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

// Match the Pressable composite node (carries both the tap handler and the
// button role) so each letter counts once, not once per underlying host view.
const isButton = (node: ReactTestInstance) =>
  typeof node.props.onPress === 'function' && node.props.accessibilityRole === 'button';
const pagerRef = { current: undefined };

describe('AlphabetIndexBar', () => {
  it('should render a button for every A-Z letter plus #', () => {
    const tree = render(
      <AlphabetIndexBar letters={['A']} activeColor="#2F6FE0" onSelectLetter={jest.fn()} pagerRef={pagerRef} />,
    );

    const buttons = tree.root.findAll(isButton);

    expect(buttons).toHaveLength(27);
  });

  it('should disable letters that have no present section', () => {
    const tree = render(
      <AlphabetIndexBar letters={['A', 'C']} activeColor="#2F6FE0" onSelectLetter={jest.fn()} pagerRef={pagerRef} />,
    );

    const enabled = tree.root
      .findAll(isButton)
      .filter((n) => !n.props.accessibilityState?.disabled)
      .map((n) => n.props.accessibilityLabel);

    expect(enabled).toEqual(['Jump to A', 'Jump to C']);
  });

  it('should fire onSelectLetter when a present letter is tapped', () => {
    const onSelectLetter = jest.fn();
    const tree = render(
      <AlphabetIndexBar letters={['A', 'C']} activeColor="#2F6FE0" onSelectLetter={onSelectLetter} pagerRef={pagerRef} />,
    );

    const [cButton] = tree.root.findAll(
      (n) => isButton(n) && n.props.accessibilityLabel === 'Jump to C',
    );
    act(() => {
      cButton.props.onPress();
    });

    expect(onSelectLetter).toHaveBeenCalledWith('C');
  });

  it('should label the # bucket for screen readers as number', () => {
    const tree = render(
      <AlphabetIndexBar letters={['#']} activeColor="#2F6FE0" onSelectLetter={jest.fn()} pagerRef={pagerRef} />,
    );

    const [hashButton] = tree.root.findAll(
      (n) => isButton(n) && n.props.accessibilityLabel === 'Jump to number',
    );

    expect(hashButton.props.accessibilityState.disabled).toBe(false);
  });
});
