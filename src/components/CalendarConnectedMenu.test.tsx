/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { CalendarConnectedMenu } from './CalendarConnectedMenu';

// The menu reads theme-aware styles via `use-theme`, which transitively pulls in
// the SQLite-backed circle registry; stub the db to the no-db path so these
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

const handlers = () => ({
  onAddAnother: jest.fn(),
  onRefresh: jest.fn(),
  onDisconnect: jest.fn(),
  onCancel: jest.fn(),
});

describe('CalendarConnectedMenu', () => {
  it('should invoke onAddAnother when the add action is pressed', () => {
    const h = handlers();
    const tree = render(<CalendarConnectedMenu visible {...h} />);

    act(() => {
      button(tree, 'Add another Google account').props.onPress();
    });

    expect(h.onAddAnother).toHaveBeenCalledTimes(1);
    expect(h.onCancel).not.toHaveBeenCalled();
  });

  it('should invoke onRefresh when the refresh action is pressed', () => {
    const h = handlers();
    const tree = render(<CalendarConnectedMenu visible {...h} />);

    act(() => {
      button(tree, 'Refresh, re-sync now').props.onPress();
    });

    expect(h.onRefresh).toHaveBeenCalledTimes(1);
  });

  it('should invoke onDisconnect when the disconnect action is pressed', () => {
    const h = handlers();
    const tree = render(<CalendarConnectedMenu visible {...h} />);

    act(() => {
      button(tree, 'Disconnect Google Calendar').props.onPress();
    });

    expect(h.onDisconnect).toHaveBeenCalledTimes(1);
  });

  it('should invoke onCancel when the cancel action is pressed', () => {
    const h = handlers();
    const tree = render(<CalendarConnectedMenu visible {...h} />);

    act(() => {
      button(tree, 'Cancel').props.onPress();
    });

    expect(h.onCancel).toHaveBeenCalledTimes(1);
    expect(h.onAddAnother).not.toHaveBeenCalled();
  });
});
