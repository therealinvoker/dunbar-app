/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { PrimaryEmailPicker } from './PrimaryEmailPicker';

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path so the component
// renders in isolation.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const EMAILS = ['ryanh@loi.vc', 'ryan@personal.com', 'ryan.holmes@work.io'];

function render(
  props: Partial<React.ComponentProps<typeof PrimaryEmailPicker>> = {},
): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <PrimaryEmailPicker
        visible={props.visible ?? true}
        emails={props.emails ?? EMAILS}
        current={props.current}
        onSelect={props.onSelect ?? jest.fn()}
        onCancel={props.onCancel ?? jest.fn()}
      />,
    );
  });
  return tree;
}

const byLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined =>
  tree.root.findAll((n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function')[0];

describe('PrimaryEmailPicker', () => {
  it('should render a row for every email', () => {
    const tree = render();

    const first = byLabel(tree, 'Use ryanh@loi.vc');
    const second = byLabel(tree, 'Use ryan@personal.com');
    const third = byLabel(tree, 'Use ryan.holmes@work.io');

    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(third).toBeDefined();
  });

  it('should mark only the current email as selected', () => {
    const tree = render({ current: 'ryan@personal.com' });

    const selected = byLabel(tree, 'Use ryan@personal.com');
    const other = byLabel(tree, 'Use ryanh@loi.vc');

    expect(selected?.props.accessibilityState.selected).toBe(true);
    expect(other?.props.accessibilityState.selected).toBe(false);
  });

  it('should call onSelect with the tapped email', () => {
    const onSelect = jest.fn();

    const tree = render({ onSelect });
    act(() => {
      byLabel(tree, 'Use ryan.holmes@work.io')!.props.onPress();
    });

    expect(onSelect).toHaveBeenCalledWith('ryan.holmes@work.io');
  });

  it('should call onCancel when the Cancel control is tapped', () => {
    const onCancel = jest.fn();

    const tree = render({ onCancel });
    act(() => {
      byLabel(tree, 'Cancel')!.props.onPress();
    });

    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
