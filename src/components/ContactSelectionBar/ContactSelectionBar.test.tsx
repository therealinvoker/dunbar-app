/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { ContactSelectionBar } from './ContactSelectionBar';

// The theme hook (via the repository) imports the SQLite-backed db at load time,
// which has no native binding under Jest. Stub it to the no-db path so the
// component renders in isolation. a11y is asserted on the rendered accessibility
// props (react-test-renderer, no jest-axe).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

const byLabelPrefix = (
  tree: TestRenderer.ReactTestRenderer,
  prefix: string,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith(prefix),
  )[0];

const noop = () => {};

describe('ContactSelectionBar', () => {
  it('should disable Merge and enable Delete with one contact selected', () => {
    const tree = render(
      <ContactSelectionBar count={1} onCancel={noop} onDelete={noop} onMerge={noop} bottom={0} />,
    );

    const merge = byLabelPrefix(tree, 'Merge ');
    const del = byLabelPrefix(tree, 'Delete ');

    expect(merge?.props.accessibilityLabel).toBe('Merge 1 selected contacts');
    expect(merge?.props.accessibilityState).toEqual({ disabled: true });
    expect(del?.props.accessibilityLabel).toBe('Delete 1 selected contact');
    expect(del?.props.accessibilityState).toEqual({ disabled: false });
  });

  it('should enable Merge once two or more contacts are selected', () => {
    const tree = render(
      <ContactSelectionBar count={2} onCancel={noop} onDelete={noop} onMerge={noop} bottom={0} />,
    );

    const merge = byLabelPrefix(tree, 'Merge ');
    const del = byLabelPrefix(tree, 'Delete ');

    expect(merge?.props.accessibilityLabel).toBe('Merge 2 selected contacts');
    expect(merge?.props.accessibilityState).toEqual({ disabled: false });
    expect(del?.props.accessibilityLabel).toBe('Delete 2 selected contacts');
  });

  it('should invoke the action callbacks when tapped', () => {
    const onCancel = jest.fn();
    const onDelete = jest.fn();
    const onMerge = jest.fn();
    const tree = render(
      <ContactSelectionBar
        count={2}
        onCancel={onCancel}
        onDelete={onDelete}
        onMerge={onMerge}
        bottom={0}
      />,
    );

    act(() => {
      byLabelPrefix(tree, 'Cancel selection')!.props.onPress();
    });
    act(() => {
      byLabelPrefix(tree, 'Delete ')!.props.onPress();
    });
    act(() => {
      byLabelPrefix(tree, 'Merge ')!.props.onPress();
    });

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onMerge).toHaveBeenCalledTimes(1);
  });
});
