/// <reference types="jest" />
import TestRenderer, { act } from 'react-test-renderer';

import { LightColors } from '@/constants/theme';

import { AssistantSparkle } from './AssistantSparkle';

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

/** The four-point star <Path> instance (react-native-svg). */
function starPath(tree: TestRenderer.ReactTestRenderer) {
  return tree.root.find((node) => typeof node.type !== 'string' && node.props.d !== undefined);
}

const svg = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root.find((node) => node.props.viewBox !== undefined);

describe('AssistantSparkle', () => {
  it('should render the four-point sparkle path', () => {
    const tree = render(<AssistantSparkle />);
    const p = starPath(tree);

    expect(typeof p.props.d).toBe('string');
  });

  it('should default the tint to the accent token', () => {
    const tree = render(<AssistantSparkle />);
    const p = starPath(tree);

    expect(p.props.stroke).toBe(LightColors.accent);
  });

  it('should apply a custom size and color', () => {
    const tree = render(<AssistantSparkle size={22} color="#123456" />);
    const mark = svg(tree);
    const p = starPath(tree);

    expect(mark.props.width).toBe(22);
    expect(mark.props.height).toBe(22);
    expect(p.props.stroke).toBe('#123456');
  });

  it('should be decorative — no accessibility label on the icon', () => {
    const tree = render(<AssistantSparkle />);
    const mark = svg(tree);

    expect(mark.props.accessibilityLabel).toBeUndefined();
  });
});
