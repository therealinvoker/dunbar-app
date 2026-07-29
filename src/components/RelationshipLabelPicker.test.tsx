/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { RelationshipLabelPicker } from './RelationshipLabelPicker';

// use-theme reaches through to the SQLite-backed db, which has no native binding under Jest.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(ui: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(ui);
  });
  return tree;
}

const option = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
  )[0];

describe('RelationshipLabelPicker', () => {
  it('should render every gender-neutral relationship option', () => {
    const tree = render(
      <RelationshipLabelPicker visible onSelect={jest.fn()} onCancel={jest.fn()} />,
    );

    const parent = option(tree, 'Parent');
    const nieceNephew = option(tree, 'Niece/Nephew');
    const other = option(tree, 'Other');

    expect(parent).toBeDefined();
    expect(nieceNephew).toBeDefined();
    expect(other).toBeDefined();
  });

  it('should call onSelect with the tapped label', () => {
    const onSelect = jest.fn();

    const tree = render(
      <RelationshipLabelPicker visible onSelect={onSelect} onCancel={jest.fn()} />,
    );
    act(() => {
      option(tree, 'Grandparent')!.props.onPress();
    });

    expect(onSelect).toHaveBeenCalledWith('Grandparent');
  });

  it('should mark the current label as selected', () => {
    const tree = render(
      <RelationshipLabelPicker visible current="Sibling" onSelect={jest.fn()} onCancel={jest.fn()} />,
    );

    const sibling = option(tree, 'Sibling');
    const cousin = option(tree, 'Cousin');

    expect(sibling?.props.accessibilityState).toEqual({ selected: true });
    expect(cousin?.props.accessibilityState).toEqual({ selected: false });
  });
});
