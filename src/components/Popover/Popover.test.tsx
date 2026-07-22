/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';
import { View } from 'react-native';

import { Popover as PopoverNative } from './Popover';
import { Popover as PopoverWeb } from './Popover.web';

// The theme hook reaches through to the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path (same as the picker tests).
// (babel-jest hoists this above the imports above.)
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const child = <View accessibilityLabel="popover-child" />;

function renderWeb(node: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(node);
  });
  return tree;
}

const byRole = (tree: TestRenderer.ReactTestRenderer, role: string): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props?.role === role);

const byAria = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props?.['aria-label'] === label || n.props?.accessibilityLabel === label);

describe('Popover (native stub)', () => {
  it('renders nothing on native so the existing Modal sheet is used instead', () => {
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <PopoverNative visible onClose={jest.fn()}>
          {child}
        </PopoverNative>,
      );
    });

    const json = tree.toJSON();

    expect(json).toBeNull();
  });
});

describe('Popover (web)', () => {
  it('renders nothing when not visible', () => {
    const tree = renderWeb(
      <PopoverWeb visible={false} onClose={jest.fn()}>
        {child}
      </PopoverWeb>,
    );

    const json = tree.toJSON();

    expect(json).toBeNull();
  });

  it('renders a dialog with its children when visible', () => {
    const tree = renderWeb(
      <PopoverWeb visible onClose={jest.fn()}>
        {child}
      </PopoverWeb>,
    );

    const dialog = byRole(tree, 'dialog');
    const rendered = byAria(tree, 'popover-child');

    expect(dialog.length).toBe(1);
    expect(rendered.length).toBeGreaterThanOrEqual(1);
  });

  it('calls onClose when the backdrop is pressed', () => {
    const onClose = jest.fn();
    const tree = renderWeb(
      <PopoverWeb visible onClose={onClose}>
        {child}
      </PopoverWeb>,
    );

    const backdrop = tree.root.findAll((n) => n.props?.['aria-hidden'] === true)[0];
    act(() => {
      backdrop.props.onMouseDown();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
