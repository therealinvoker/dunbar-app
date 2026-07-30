/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { TEXT_CHANNELS, TextClientPicker } from './TextClientPicker';

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path so the component
// renders in isolation.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(
  props: Partial<React.ComponentProps<typeof TextClientPicker>> = {},
): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <TextClientPicker
        visible={props.visible ?? true}
        selectedId={props.selectedId}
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
  tree.root.findAll((n) => n.props.accessibilityLabel === label)[0];

describe('TextClientPicker', () => {
  it('should render a row for every text channel', () => {
    const tree = render();

    TEXT_CHANNELS.forEach((channel) => {
      const row = byLabel(tree, `Use ${channel.name}`);

      expect(row).toBeDefined();
    });
  });

  it('should mark only the selected channel as selected', () => {
    const tree = render({ selectedId: 'whatsapp' });

    const whatsapp = byLabel(tree, 'Use WhatsApp');
    const messages = byLabel(tree, 'Use Apple Messages');

    expect(whatsapp?.props.accessibilityState.selected).toBe(true);
    expect(messages?.props.accessibilityState.selected).toBe(false);
  });

  it('should not mark any channel selected on the first-run ask', () => {
    const tree = render({ selectedId: undefined });

    const whatsapp = byLabel(tree, 'Use WhatsApp');
    const messages = byLabel(tree, 'Use Apple Messages');

    expect(whatsapp?.props.accessibilityState.selected).toBe(false);
    expect(messages?.props.accessibilityState.selected).toBe(false);
  });

  it('should call onSelect with the tapped channel id', () => {
    const onSelect = jest.fn();
    const tree = render({ onSelect });

    const whatsapp = byLabel(tree, 'Use WhatsApp');
    act(() => {
      whatsapp!.props.onPress();
    });

    expect(onSelect).toHaveBeenCalledWith('whatsapp');
  });

  it('should call onCancel when the Cancel control is tapped', () => {
    const onCancel = jest.fn();
    const tree = render({ onCancel });

    const cancel = byLabel(tree, 'Cancel');
    act(() => {
      cancel!.props.onPress();
    });

    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('should call onCancel when the backdrop is tapped', () => {
    const onCancel = jest.fn();
    const tree = render({ onCancel });

    const backdrop = byLabel(tree, 'Dismiss');
    act(() => {
      backdrop!.props.onPress();
    });

    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
