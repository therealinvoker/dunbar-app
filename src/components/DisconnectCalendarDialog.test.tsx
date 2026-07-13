/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { DisconnectCalendarDialog } from './DisconnectCalendarDialog';

// The dialog reads theme-aware styles via `use-theme`, which transitively pulls
// in the SQLite-backed circle registry; stub the db to the no-db path so these
// tests don't need a native binding. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

const button = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  );

describe('DisconnectCalendarDialog', () => {
  it('should disconnect and keep meetings when the keep action is pressed', () => {
    const onDisconnect = jest.fn();
    const onCancel = jest.fn();
    const tree = render(
      <DisconnectCalendarDialog visible onDisconnect={onDisconnect} onCancel={onCancel} />,
    );

    act(() => {
      button(tree, 'Disconnect, keep imported meetings').props.onPress();
    });

    expect(onDisconnect).toHaveBeenCalledWith(false);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('should disconnect and remove meetings when the remove action is pressed', () => {
    const onDisconnect = jest.fn();
    const onCancel = jest.fn();
    const tree = render(
      <DisconnectCalendarDialog visible onDisconnect={onDisconnect} onCancel={onCancel} />,
    );

    act(() => {
      button(tree, 'Disconnect and remove imported meetings').props.onPress();
    });

    expect(onDisconnect).toHaveBeenCalledWith(true);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('should cancel without disconnecting when the cancel action is pressed', () => {
    const onDisconnect = jest.fn();
    const onCancel = jest.fn();
    const tree = render(
      <DisconnectCalendarDialog visible onDisconnect={onDisconnect} onCancel={onCancel} />,
    );

    act(() => {
      button(tree, 'Cancel').props.onPress();
    });

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onDisconnect).not.toHaveBeenCalled();
  });
});
