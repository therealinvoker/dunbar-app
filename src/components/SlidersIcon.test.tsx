/// <reference types="jest" />
import TestRenderer, { act } from 'react-test-renderer';

import { LightColors } from '@/constants/theme';

import { SlidersIcon } from './SlidersIcon';

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

/** The rendered <Line> instances (react-native-svg) — the fader tracks. */
function tracks(tree: TestRenderer.ReactTestRenderer) {
  return tree.root.findAll((node) => node.props.x1 !== undefined, { deep: false });
}

/** The rendered <Circle> instances — the knobs riding the tracks. */
function knobs(tree: TestRenderer.ReactTestRenderer) {
  return tree.root.findAll((node) => node.props.r !== undefined, { deep: false });
}

function svg(tree: TestRenderer.ReactTestRenderer) {
  return tree.root.find((node) => node.props.viewBox !== undefined);
}

describe('SlidersIcon', () => {
  it('should draw three faders, each carrying a knob', () => {
    const tree = render(<SlidersIcon />);

    expect(tracks(tree)).toHaveLength(3);
    expect(knobs(tree)).toHaveLength(3);
  });

  it('should offset the knobs so it reads as sliders rather than a stack of rules', () => {
    const tree = render(<SlidersIcon />);

    const xs = knobs(tree).map((knob) => knob.props.cx);

    expect(new Set(xs).size).toBe(xs.length);
  });

  it('should default the tint to the muted token', () => {
    const tree = render(<SlidersIcon />);

    expect(tracks(tree)[0]?.props.stroke).toBe(LightColors.muted);
    expect(knobs(tree)[0]?.props.stroke).toBe(LightColors.muted);
  });

  it('should apply a custom size and color', () => {
    const tree = render(<SlidersIcon size={24} color="#123456" />);

    expect(svg(tree).props.width).toBe(24);
    expect(svg(tree).props.height).toBe(24);
    expect(tracks(tree)[0]?.props.stroke).toBe('#123456');
  });

  it('should punch the knobs with the surface it sits on, not the page behind it', () => {
    const tree = render(<SlidersIcon background="#abcdef" />);

    expect(knobs(tree).every((knob) => knob.props.fill === '#abcdef')).toBe(true);
  });

  it('should be decorative — no accessibility label on the icon', () => {
    const tree = render(<SlidersIcon />);

    expect(svg(tree).props.accessibilityLabel).toBeUndefined();
  });
});
