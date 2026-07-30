/// <reference types="jest" />
import TestRenderer, { act } from 'react-test-renderer';

import { LightColors } from '@/constants/theme';

import { BellIcon } from './BellIcon';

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

describe('BellIcon', () => {
  it('should render a single bell path', () => {
    const tree = render(<BellIcon />);
    const p = path(tree);

    expect(typeof p.props.d).toBe('string');
  });

  it('should default the tint to the muted cadence-label token', () => {
    const tree = render(<BellIcon />);
    const p = path(tree);

    expect(p.props.fill).toBe(LightColors.muted);
  });

  it('should apply a custom size and color', () => {
    const tree = render(<BellIcon size={20} color="#123456" />);
    const svg = tree.root.find((node) => node.props.viewBox !== undefined);
    const p = path(tree);

    expect(svg.props.width).toBe(20);
    expect(svg.props.height).toBe(20);
    expect(p.props.fill).toBe('#123456');
  });

  it('should be decorative — no accessibility label on the icon', () => {
    const tree = render(<BellIcon />);
    const svg = tree.root.find((node) => node.props.viewBox !== undefined);

    expect(svg.props.accessibilityLabel).toBeUndefined();
  });
});
