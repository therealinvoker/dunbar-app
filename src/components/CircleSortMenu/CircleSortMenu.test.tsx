/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { CIRCLE_SORT_OPTIONS, type CircleSort } from '@/lib/circle-member-sort';

import { CircleSortMenu } from './CircleSortMenu';

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path so the component
// renders in isolation (mirrors TextClientPicker's test).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(
  props: Partial<React.ComponentProps<typeof CircleSortMenu>> = {},
): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <CircleSortMenu
        visible={props.visible ?? true}
        sort={props.sort ?? ({ field: 'name', direction: 'asc' } satisfies CircleSort)}
        onSelect={props.onSelect ?? jest.fn()}
        onClose={props.onClose ?? jest.fn()}
      />,
    );
  });
  return tree;
}

const byLabelPrefix = (
  tree: TestRenderer.ReactTestRenderer,
  prefix: string,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) => typeof n.props.accessibilityLabel === 'string' && n.props.accessibilityLabel.startsWith(prefix),
  )[0];

describe('CircleSortMenu', () => {
  it('should render a row for every sort option', () => {
    const tree = render();

    CIRCLE_SORT_OPTIONS.forEach((option) => {
      const row = byLabelPrefix(tree, `Sort by ${option.label}`);

      expect(row).toBeDefined();
    });
  });

  it('should mark only the active field selected', () => {
    const tree = render({ sort: { field: 'photo', direction: 'asc' } });

    const photo = byLabelPrefix(tree, 'Sort by Has photo');
    const az = byLabelPrefix(tree, 'Sort by A\u2013Z');

    expect(photo?.props.accessibilityState.selected).toBe(true);
    expect(az?.props.accessibilityState.selected).toBe(false);
  });

  it('should surface the direction on the active row (tap to reverse)', () => {
    const tree = render({ sort: { field: 'recent', direction: 'desc' } });

    const recent = byLabelPrefix(tree, 'Sort by Last contacted');

    expect(recent?.props.accessibilityLabel).toContain('descending');
    expect(recent?.props.accessibilityLabel).toContain('tap to reverse');
  });

  it('should call onSelect with the tapped field', () => {
    const onSelect = jest.fn();
    const tree = render({ onSelect });

    const photo = byLabelPrefix(tree, 'Sort by Has photo');
    act(() => {
      photo!.props.onPress();
    });

    expect(onSelect).toHaveBeenCalledWith('photo');
  });

  it('should call onClose from the Done control and the backdrop', () => {
    const onClose = jest.fn();
    const tree = render({ onClose });

    act(() => {
      byLabelPrefix(tree, 'Cancel')!.props.onPress();
    });
    act(() => {
      byLabelPrefix(tree, 'Dismiss')!.props.onPress();
    });

    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
