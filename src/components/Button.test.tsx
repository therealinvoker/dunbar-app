/// <reference types="jest" />
import { Platform, StyleSheet, type ViewStyle } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { Button, WEB_MAX_WIDTH } from './Button';

// The theme hooks reach through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

/** Resolve the Pressable's function style into a single flattened object. */
function flattenedButtonStyle(tree: TestRenderer.ReactTestRenderer): ViewStyle {
  // The Button's Pressable is the node whose `style` prop is a function
  // (`({ pressed }) => [...]`); resolve it in the not-pressed state and flatten.
  const pressable = tree.root.find((node) => typeof node.props.style === 'function');
  const style = (pressable.props.style as (s: { pressed: boolean }) => ViewStyle[])({
    pressed: false,
  });
  return StyleSheet.flatten(style) as ViewStyle;
}

describe('Button web width constraint', () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should cap width and center the button on desktop web', () => {
    Platform.OS = 'web';

    const tree = render(<Button label="Continue" />);
    const style = flattenedButtonStyle(tree);

    expect(style.maxWidth).toBe(WEB_MAX_WIDTH);
    expect(style.alignSelf).toBe('center');
    expect(style.width).toBe('100%');
  });

  it('should leave the button full-width (no web cap) on native', () => {
    Platform.OS = 'ios';

    const tree = render(<Button label="Continue" />);
    const style = flattenedButtonStyle(tree);

    expect(style.maxWidth).toBeUndefined();
    expect(style.alignSelf).toBeUndefined();
  });
});
