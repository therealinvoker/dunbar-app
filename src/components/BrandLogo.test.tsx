/// <reference types="jest" />
import TestRenderer, { act } from 'react-test-renderer';

import { BRAND_MARKS } from '@/constants/brand-logos';

import { BrandLogo } from './BrandLogo';

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

/** Find the rendered <Path> instance (react-native-svg). */
function path(tree: TestRenderer.ReactTestRenderer) {
  return tree.root.find((node) => typeof node.type !== 'string' && node.props.d !== undefined);
}

describe('BrandLogo', () => {
  it('should render the mark path for the requested name', () => {
    const tree = render(<BrandLogo name="whatsapp" />);
    const p = path(tree);

    expect(p.props.d).toBe(BRAND_MARKS.whatsapp.path);
  });

  it('should tint the mark white by default for the colored badge treatment', () => {
    const tree = render(<BrandLogo name="instagram" />);
    const p = path(tree);

    expect(p.props.fill).toBe('#fff');
  });

  it('should apply a custom size and color', () => {
    const tree = render(<BrandLogo name="facebook" size={28} color="#123456" />);
    const svg = tree.root.find((node) => node.props.viewBox !== undefined);
    const p = path(tree);

    expect(svg.props.width).toBe(28);
    expect(svg.props.height).toBe(28);
    expect(p.props.fill).toBe('#123456');
  });

  it('should default the accessibility label to the mark name for screen readers', () => {
    const tree = render(<BrandLogo name="email" />);
    const svg = tree.root.find((node) => node.props.viewBox !== undefined);

    expect(svg.props.accessibilityRole).toBe('image');
    expect(svg.props.accessibilityLabel).toBe(BRAND_MARKS.email.label);
  });

  it('should allow an explicit accessibility label to override the default', () => {
    const tree = render(<BrandLogo name="x" accessibilityLabel="X (Twitter)" />);
    const svg = tree.root.find((node) => node.props.viewBox !== undefined);

    expect(svg.props.accessibilityLabel).toBe('X (Twitter)');
  });

  it('should render the laptop system glyph for the desktop-app mark', () => {
    const tree = render(<BrandLogo name="laptop" color="#2A2521" />);
    const p = path(tree);

    expect(p.props.d).toBe(BRAND_MARKS.laptop.path);
    expect(p.props.fill).toBe('#2A2521');
  });
});
