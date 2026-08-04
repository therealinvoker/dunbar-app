/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { useCircleSwipeMove, type CircleSwipeMoveParams } from './use-circle-swipe-move';

// No worklets runtime under Jest — collapse the reanimated surface the hook uses
// to inert values, and make the animated-style/interpolate hooks return statics.
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  useSharedValue: (v: unknown) => ({ value: v }),
  useAnimatedStyle: (factory: () => object) => {
    try {
      return factory();
    } catch {
      return {};
    }
  },
  interpolate: () => 0,
  Extrapolation: { CLAMP: 'clamp' },
  runOnJS: (fn: (...a: unknown[]) => unknown) => fn,
  withSpring: (v: unknown) => v,
  withTiming: (v: unknown) => v,
}));

// Gesture handler has no native module under Jest — a chainable no-op gesture
// keeps the builder calls (.enabled().activeOffsetX()… .blocksExternalGesture())
// from throwing while the hook assembles the pan.
jest.mock('react-native-gesture-handler', () => {
  const makeGesture = () =>
    new Proxy(function () {} as unknown as Record<string, unknown>, {
      get() {
        return (..._args: unknown[]) => makeGesture();
      },
      apply() {
        return makeGesture();
      },
    });
  return {
    Gesture: new Proxy({}, { get: () => () => makeGesture() }),
  };
});

const ORDER = ['inner', 'close', 'friends', 'acquaintances', 'network'];

type Api = ReturnType<typeof useCircleSwipeMove>;

let latest!: Api;

const params = (over: Partial<CircleSwipeMoveParams> = {}): CircleSwipeMoveParams => ({
  id: 'p1',
  name: 'Jane Doe',
  fromCircle: 'friends',
  orderKeys: ORDER,
  closerKey: 'close',
  distantKey: 'acquaintances',
  width: 390,
  listIndex: 0,
  enabled: true,
  onMove: jest.fn(),
  ...over,
});

const Host = ({ p }: { p: CircleSwipeMoveParams }) => {
  const api = useCircleSwipeMove(p);
  useEffect(() => {
    latest = api;
  });
  return null;
};

let renderer: ReactTestRenderer | null = null;
const mount = (p: CircleSwipeMoveParams) => {
  act(() => {
    renderer = create(createElement(Host, { p }));
  });
};

describe('useCircleSwipeMove', () => {
  afterEach(() => {
    act(() => {
      renderer?.unmount();
    });
    renderer = null;
  });

  it('should build a pan gesture and animated styles', () => {
    mount(params());

    expect(latest.pan).toBeDefined();
    expect(latest.cardStyle).toBeDefined();
    expect(latest.distantHintStyle).toBeDefined();
    expect(latest.closerHintStyle).toBeDefined();
  });

  it('should reveal the immediate neighbours before any drag crosses a band', () => {
    mount(params({ closerKey: 'close', distantKey: 'acquaintances' }));

    expect(latest.closerRevealKey).toBe('close');
    expect(latest.distantRevealKey).toBe('acquaintances');
  });

  it('should not mark a mid-list circle as terminal even when delete is allowed', () => {
    mount(params({ fromCircle: 'friends', distantKey: 'acquaintances', allowTerminalDelete: true }));

    expect(latest.isTerminal).toBe(false);
  });

  it('should mark the outermost circle terminal only when delete is allowed', () => {
    mount(params({ fromCircle: 'network', distantKey: null, allowTerminalDelete: true }));

    expect(latest.isTerminal).toBe(true);
  });

  it('should never be terminal when terminal-delete is off (move-only surfaces)', () => {
    mount(params({ fromCircle: 'network', distantKey: null, allowTerminalDelete: false }));

    expect(latest.isTerminal).toBe(false);
  });

  it('should still build the gesture and reveal neighbours when a shared TARGET key is supplied (copy destinations)', () => {
    // A shared destination (`acquaintances` here) is a COPY target, not a move:
    // the hook still assembles the pan + reveal exactly as normal (the copy vs.
    // slide-off choice happens in the pan worklet at commit time).
    mount(params({ distantKey: 'acquaintances', sharedTargetKeys: ['acquaintances'] }));

    expect(latest.pan).toBeDefined();
    expect(latest.distantRevealKey).toBe('acquaintances');
  });
});
