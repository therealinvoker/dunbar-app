/// <reference types="jest" />
import type { ReactElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { BrightColors } from '@/constants/theme';

import { BullseyeGlyph } from './BullseyeGlyph';

// The theme reaches through to the SQLite-backed db, which has no native binding
// under Jest. Stub it to the no-db path so `useColors` resolves the default (Bright) palette.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(element: ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

// Query the COMPOSITE react-native-svg component instances, not the host RNSVG*
// nodes: only the composites retain the original STRING `stroke`/`fill`/`viewBox`
// props (the host transforms colors into numeric payloads). We tell them apart by
// that string color prop / the `viewBox` string (the same reason BellIcon's test
// reads the composite Path).

/** Every <Circle> component instance (rings + center dot), with string colors. */
function circles(tree: TestRenderer.ReactTestRenderer) {
  return tree.root.findAll(
    (n) =>
      n.props.cx !== undefined &&
      (typeof n.props.stroke === 'string' || typeof n.props.fill === 'string'),
  );
}

/** The <Svg> component instance (carries the string `viewBox`). */
function svg(tree: TestRenderer.ReactTestRenderer) {
  return tree.root.find((n) => n.props.viewBox !== undefined);
}

describe('BullseyeGlyph', () => {
  it('should render four concentric rings plus a filled center dot', () => {
    const tree = render(<BullseyeGlyph />);
    const all = circles(tree);
    const rings = all.filter((n) => n.props.fill === 'none');
    const dot = all.filter((n) => n.props.fill !== 'none');

    expect(rings).toHaveLength(4);
    expect(dot).toHaveLength(1);
  });

  it('should default the tint to the muted faint subtitle token', () => {
    const tree = render(<BullseyeGlyph />);
    const all = circles(tree);

    // Rings stroke + dot fill both read the default faint token.
    expect(all.every((n) => (n.props.stroke ?? n.props.fill) === BrightColors.faint)).toBe(true);
  });

  it('should apply a custom size and color', () => {
    const tree = render(<BullseyeGlyph size={20} color="#123456" />);

    expect(svg(tree).props.width).toBe(20);
    expect(svg(tree).props.height).toBe(20);
    expect(circles(tree).every((n) => (n.props.stroke ?? n.props.fill) === '#123456')).toBe(true);
  });

  it('should be decorative — no accessibility label, hidden from the a11y tree', () => {
    const tree = render(<BullseyeGlyph testID="bullseye-glyph" />);
    const host = svg(tree);

    expect(host.props.accessibilityLabel).toBeUndefined();
    expect(host.props.accessibilityElementsHidden).toBe(true);
    expect(host.props.importantForAccessibility).toBe('no');
    expect(host.props.pointerEvents).toBe('none');
  });

  it('should forward a testID for query hooks', () => {
    const tree = render(<BullseyeGlyph testID="bullseye-glyph" />);

    expect(svg(tree).props.testID).toBe('bullseye-glyph');
  });
});
