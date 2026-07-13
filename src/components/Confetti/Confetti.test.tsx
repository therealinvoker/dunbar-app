/// <reference types="jest" />
import { AccessibilityInfo } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { buildConfettiPieces, Confetti, RING_CONFETTI_COLORS } from './Confetti';

// Reanimated needs its worklets runtime, absent under Jest. Stub the surface the
// burst uses so the animation is inert — `Animated.View` is a transparent
// passthrough and the hooks/timing helpers collapse to no-ops.
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { View: ({ children }: { children?: React.ReactNode }) => children ?? null },
  useSharedValue: (initial: number) => ({ value: initial }),
  useAnimatedStyle: (factory: () => object) => factory(),
  withTiming: (toValue: number) => toValue,
  withDelay: (_delay: number, animation: number) => animation,
  interpolate: (value: number) => value,
  Easing: { out: () => () => 0, quad: () => 0 },
}));

async function render(element: React.ReactElement): Promise<TestRenderer.ReactTestRenderer> {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

describe('buildConfettiPieces', () => {
  it('should build exactly the requested number of pieces', () => {
    const pieces = buildConfettiPieces(24, 390, 844, RING_CONFETTI_COLORS);

    expect(pieces).toHaveLength(24);
  });

  it('should only color pieces from the supplied palette', () => {
    const palette = ['#111111', '#222222'];
    const pieces = buildConfettiPieces(10, 390, 844, palette);
    const colors = pieces.map((p) => p.color);

    expect(colors.every((c) => palette.includes(c))).toBe(true);
  });
});

describe('Confetti', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should render a single non-interactive decorative layer when motion is allowed', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);

    const tree = await render(<Confetti count={12} colors={RING_CONFETTI_COLORS} />);

    const layer = tree.root.findAll((n) => n.props.pointerEvents === 'none');

    expect(layer.length).toBeGreaterThan(0);
  });

  it('should render nothing when the reduce-motion setting is on', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);

    const tree = await render(<Confetti count={12} colors={RING_CONFETTI_COLORS} />);

    const layer = tree.root.findAll((n) => n.props.pointerEvents === 'none');

    expect(layer).toHaveLength(0);
  });
});
