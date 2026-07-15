/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { WHERE_SLIDER_HINT_CAPTION } from '@/lib/where-slider-hint';

import { WhereSliderHint } from './WhereSliderHint';

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path so the component
// renders in isolation. `jest.mock` is hoisted above the imports by babel.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Reanimated needs its worklets runtime, absent under Jest. Stub the surface the
// hint uses so the animation is inert: `Animated.View` is a passthrough, the
// hooks/timing helpers collapse to no-ops, and `withTiming` fires its completion
// callback synchronously so the fade-out can hand control back to the parent.
jest.mock('react-native-reanimated', () => {
  const React = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    __esModule: true,
    default: {
      View: ({ children, ...props }: { children?: React.ReactNode }) =>
        React.createElement(View, props, children),
    },
    useSharedValue: (initial: number) => ({ value: initial }),
    useAnimatedStyle: (factory: () => object) => factory(),
    withRepeat: (animation: number) => animation,
    withTiming: (toValue: number, _cfg?: object, cb?: (finished: boolean) => void) => {
      if (cb) cb(true);
      return toValue;
    },
    cancelAnimation: () => {},
    runOnJS: (fn: (...args: unknown[]) => unknown) => fn,
    Easing: { inOut: () => () => 0, cubic: () => 0 },
  };
});

const TRACK = { trackWidth: 320, trackInset: 18, trackHeight: 76 } as const;

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

const hasText = (text: string) => (node: ReactTestInstance) => {
  const { children } = node.props as { children?: unknown };
  return children === text;
};

describe('WhereSliderHint', () => {
  it('should render the explanatory caption', () => {
    const tree = render(
      <WhereSliderHint visible onHidden={jest.fn()} {...TRACK} />,
    );

    const caption = tree.root.findAll(hasText(WHERE_SLIDER_HINT_CAPTION));

    expect(caption.length).toBeGreaterThan(0);
  });

  it('should render a custom caption when provided', () => {
    const tree = render(
      <WhereSliderHint visible onHidden={jest.fn()} caption="Slide me" {...TRACK} />,
    );

    const caption = tree.root.findAll(hasText('Slide me'));

    expect(caption.length).toBeGreaterThan(0);
  });

  it('should be a non-interactive, screen-reader-hidden decorative layer', () => {
    const tree = render(
      <WhereSliderHint visible onHidden={jest.fn()} {...TRACK} />,
    );

    const decorative = tree.root.findAll(
      (n) =>
        n.props.pointerEvents === 'none' &&
        n.props.accessibilityElementsHidden === true &&
        n.props.importantForAccessibility === 'no-hide-descendants',
    );

    expect(decorative.length).toBeGreaterThan(0);
  });

  it('should notify the parent once the dismiss fade-out finishes', () => {
    const onHidden = jest.fn();
    const tree = render(<WhereSliderHint visible onHidden={onHidden} {...TRACK} />);

    act(() => {
      tree.update(<WhereSliderHint visible={false} onHidden={onHidden} {...TRACK} />);
    });

    expect(onHidden).toHaveBeenCalledTimes(1);
  });
});
