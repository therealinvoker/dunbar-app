/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { SheetHeader } from './SheetHeader';

// The theme hook (via the repository) imports the SQLite-backed db at load time,
// which has no native binding under Jest. Stub it to the no-db path so the
// component renders in isolation. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

const closeButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find(
    (node) => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'Close',
  );

describe('SheetHeader', () => {
  it('should expose an accessible Close button', () => {
    const tree = render(<SheetHeader onClose={jest.fn()} />);

    const close = closeButton(tree);

    expect(close.props.accessibilityRole).toBe('button');
    expect(close.props.accessibilityLabel).toBe('Close');
  });

  it('should call onClose when the Close button is pressed', () => {
    const onClose = jest.fn();
    const tree = render(<SheetHeader onClose={onClose} />);

    act(() => {
      closeButton(tree).props.onPress();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
