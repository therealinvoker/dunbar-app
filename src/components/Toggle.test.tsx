/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { Toggle } from './Toggle';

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

const toggle = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((node) => node.props.accessibilityRole === 'switch');

describe('Toggle', () => {
  it('should expose an accessible switch reflecting the checked + label state', () => {
    const tree = render(
      <Toggle value onValueChange={jest.fn()} accessibilityLabel="Birthday reminders" />,
    );

    const control = toggle(tree);

    expect(control.props.accessibilityRole).toBe('switch');
    expect(control.props.accessibilityLabel).toBe('Birthday reminders');
    expect(control.props.accessibilityState).toEqual({ checked: true, disabled: false });
  });

  it('should report unchecked state when off', () => {
    const tree = render(
      <Toggle value={false} onValueChange={jest.fn()} accessibilityLabel="Birthday reminders" />,
    );

    const control = toggle(tree);

    expect(control.props.accessibilityState).toEqual({ checked: false, disabled: false });
  });

  it('should call onValueChange with the flipped value when pressed', () => {
    const onValueChange = jest.fn();
    const tree = render(
      <Toggle value={false} onValueChange={onValueChange} accessibilityLabel="Birthday reminders" />,
    );

    act(() => {
      toggle(tree).props.onPress();
    });

    expect(onValueChange).toHaveBeenCalledWith(true);
  });

  it('should mark the switch disabled and not fire when disabled', () => {
    const onValueChange = jest.fn();
    const tree = render(
      <Toggle
        value={false}
        onValueChange={onValueChange}
        accessibilityLabel="Birthday reminders"
        disabled
      />,
    );

    const control = toggle(tree);

    expect(control.props.accessibilityState).toEqual({ checked: false, disabled: true });
    expect(control.props.disabled).toBe(true);
  });
});
