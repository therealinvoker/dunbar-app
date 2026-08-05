/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';
import type { SharedValue } from 'react-native-reanimated';

import { BrightColors, Fonts, LightRingEmphasis } from '@/constants/theme';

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
  { label: 'Acquaintances', r: 1, color: '#a', circleKey: 'acquaintances' },
  { label: 'Friends', r: 0.72, color: '#b', circleKey: 'friends' },
  { label: 'Close', r: 0.48, color: '#c', circleKey: 'close' },
  { label: 'Inner', r: 0.28, color: '#d', circleKey: 'inner' },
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

/**
 * Each mocked svg primitive spreads its props through a composite node and the
 * host view beneath it, so a naive `findAll` reports every element twice. Keep
 * only the topmost node of each matching chain.
 */
const topmost = (
  tree: TestRenderer.ReactTestRenderer,
  match: (node: ReactTestInstance) => boolean,
): ReactTestInstance[] => tree.root.findAll((n) => match(n) && !(n.parent && match(n.parent)));

/** The group wrapping each ring; carries the ring's emphasis opacity. */
const ringGroups = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  topmost(tree, (n) => n.props.opacity !== undefined && n.props.fill === undefined);

/** The stroked ring outlines (the center node is filled, so it's excluded). */
const ringOutlines = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  topmost(tree, (n) => n.props.fill === 'none');

/** The filled center "You" disc. */
const centerNode = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  topmost(tree, (n) => n.props.r !== undefined && n.props.fill !== undefined && n.props.fill !== 'none')[0];

/**
 * The UI-thread groups/outlines of the `activeKeySV` path. The mocked
 * reanimated runtime resolves `useAnimatedProps` eagerly, so the emphasis the
 * worklet would push to the UI thread is readable as a plain `animatedProps`.
 */
const animatedRingGroups = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  topmost(tree, (n) => n.props.animatedProps?.opacity !== undefined);

const animatedRingOutlines = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  topmost(tree, (n) => n.props.animatedProps?.strokeWidth !== undefined);

/** A stand-in for the pager's shared value holding the active circle KEY. */
const sharedKey = (value: string | null) => ({ value }) as SharedValue<string | null>;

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

/**
 * The emphasis contract the header bullseye depends on: every ring is always
 * drawn, the center node is always fully lit, and the focused ring is separated
 * from the rest by enough contrast that no other circle's brand color reads as
 * a stray colored arc.
 */
describe('CirclesDiagram ring emphasis', () => {
  it('should still draw every ring when one of them is focused', () => {
    const tree = render({ activeIndex: 2 });

    const outlines = ringOutlines(tree);

    expect(outlines).toHaveLength(rings.length);
  });

  it('should fully light the focused ring and deeply recess every other one', () => {
    const tree = render({ activeIndex: 2 });

    const opacities = ringGroups(tree).map((n) => n.props.opacity);
    const widths = ringOutlines(tree).map((n) => n.props.strokeWidth);

    expect(opacities).toEqual([
      LightRingEmphasis.inactive.opacity,
      LightRingEmphasis.inactive.opacity,
      LightRingEmphasis.active.opacity,
      LightRingEmphasis.inactive.opacity,
    ]);
    expect(widths).toEqual([
      LightRingEmphasis.inactive.strokeWidth,
      LightRingEmphasis.inactive.strokeWidth,
      LightRingEmphasis.active.strokeWidth,
      LightRingEmphasis.inactive.strokeWidth,
    ]);
  });

  it('should separate the focused ring from the rest decisively enough that an unfocused ring never reads as a stray colored arc', () => {
    const { active, inactive } = LightRingEmphasis;

    const contrast = active.opacity / inactive.opacity;

    expect(active.opacity).toBe(1);
    expect(inactive.opacity).toBeLessThanOrEqual(0.15);
    expect(contrast).toBeGreaterThanOrEqual(6);
  });

  it('should keep the center node fully lit whichever ring is focused', () => {
    const onInner = render({ activeIndex: 3 });
    const onOuter = render({ activeIndex: 0 });
    const noFocus = render({ activeIndex: null });

    const innerCenter = centerNode(onInner).props.opacity;
    const outerCenter = centerNode(onOuter).props.opacity;
    const unfocusedCenter = centerNode(noFocus).props.opacity;

    expect(innerCenter).toBe(LightRingEmphasis.centerOpacity);
    expect(outerCenter).toBe(LightRingEmphasis.centerOpacity);
    expect(unfocusedCenter).toBe(LightRingEmphasis.centerOpacity);
  });

  it('should recess every ring when no ring is focused', () => {
    const tree = render({ activeIndex: null });

    const opacities = ringGroups(tree).map((n) => n.props.opacity);

    expect(opacities).toEqual(Array(rings.length).fill(LightRingEmphasis.inactive.opacity));
  });

  it('should render every ring uniformly when highlighting is off', () => {
    const tree = render();

    const opacities = ringGroups(tree).map((n) => n.props.opacity);

    expect(opacities).toEqual(Array(rings.length).fill(LightRingEmphasis.uniform.opacity));
  });

  it('should source the center node and every ring color from the theme rather than from literals', () => {
    const tree = render({ activeIndex: 2 });

    const center = centerNode(tree).props.fill;
    const strokes = ringOutlines(tree).map((n) => n.props.stroke);

    expect(center).toBe(BrightColors.accent);
    expect(strokes).toEqual(rings.map((r) => r.color));
  });
});

/**
 * The header bullseye drives the focus from a Reanimated shared value so a
 * swipe between circles re-emphasises on the UI thread, without a re-render.
 */
describe('CirclesDiagram ring emphasis driven by a shared value', () => {
  it('should draw every ring and fully light only the one the shared value points at', () => {
    const tree = render({ activeKeySV: sharedKey('friends') });

    const opacities = animatedRingGroups(tree).map((n) => n.props.animatedProps.opacity);
    const widths = animatedRingOutlines(tree).map((n) => n.props.animatedProps.strokeWidth);

    expect(opacities).toEqual([
      LightRingEmphasis.inactive.opacity,
      LightRingEmphasis.active.opacity,
      LightRingEmphasis.inactive.opacity,
      LightRingEmphasis.inactive.opacity,
    ]);
    expect(widths).toEqual([
      LightRingEmphasis.inactive.strokeWidth,
      LightRingEmphasis.active.strokeWidth,
      LightRingEmphasis.inactive.strokeWidth,
      LightRingEmphasis.inactive.strokeWidth,
    ]);
  });

  it('should recess every ring when the shared value points at a page with no ring of its own', () => {
    const tree = render({ activeKeySV: sharedKey(null) });

    const opacities = animatedRingGroups(tree).map((n) => n.props.animatedProps.opacity);

    expect(opacities).toEqual(Array(rings.length).fill(LightRingEmphasis.inactive.opacity));
  });

  it('should keep the center node fully lit even when the shared value points at no ring', () => {
    const tree = render({ activeKeySV: sharedKey(null), centerLabel: '' });

    const center = centerNode(tree);

    expect(center.props.opacity).toBe(LightRingEmphasis.centerOpacity);
    expect(center.props.fill).toBe(BrightColors.accent);
  });

  // The reported bug: on "Friendz!" the bullseye lit TWO rings, and neither was
  // the active circle's. Measuring the arc radii in the screenshot against the
  // computed ring radii put the lit arcs at ring slots 1 and 3 while the active
  // circle sat at slot 4 — the signature of matching by POSITION across two
  // lists (the pager's pages and the diagram's rings) that don't share an order.
  // Matching by key makes the ring lit provably the active circle's own.
  it('should light the ring for the active KEY even when its slot differs from the page order', () => {
    // A ring list whose order/membership does not line up with the pager's pages:
    // an index-based match would light whatever sits at the active page's slot.
    const tree = render({ activeKeySV: sharedKey('close') });

    const lit = animatedRingGroups(tree)
      .map((n, i) => ({ key: rings[i]!.circleKey, opacity: n.props.animatedProps.opacity }))
      .filter((r) => r.opacity === LightRingEmphasis.active.opacity);

    expect(lit).toEqual([{ key: 'close', opacity: LightRingEmphasis.active.opacity }]);
  });

  it('should never light more than one ring at a time', () => {
    const tree = render({ activeKeySV: sharedKey('inner') });

    const litCount = animatedRingGroups(tree).filter(
      (n) => n.props.animatedProps.opacity === LightRingEmphasis.active.opacity,
    ).length;

    expect(litCount).toBe(1);
  });

  it('should recess a ring that carries no key, since nothing can match it', () => {
    const keyless = [{ label: 'Orphan', r: 0.5, color: '#e' }];

    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<CirclesDiagram rings={keyless} activeKeySV={sharedKey(null)} />);
    });
    const opacities = animatedRingGroups(tree).map((n) => n.props.animatedProps.opacity);

    expect(opacities).toEqual([LightRingEmphasis.inactive.opacity]);
  });
});
