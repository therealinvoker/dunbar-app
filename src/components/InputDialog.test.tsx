/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { InputDialog } from './InputDialog';

// InputDialog reads theme-aware styles via `use-theme`, which transitively pulls
// in the SQLite-backed registry; stub the db to the no-db path so these tests
// don't need a native binding. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

function render(ui: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(ui);
  });
  return tree;
}

const hasText = (tree: TestRenderer.ReactTestRenderer, text: string): boolean =>
  tree.root.findAll((n) => n.props.children === text).length > 0;

const buttonLabelled = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  )[0];

const textInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((n) => typeof n.props.onChangeText === 'function');

// The save button is the only Pressable that carries a boolean `disabled` prop.
const saveButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find(
    (n) => typeof n.props.disabled === 'boolean' && typeof n.props.onPress === 'function',
  );

// Mirrors how `use-reach-out` renders the redesigned no-phone modal for a
// phone-less friend who DOES have an email on file.
const noPhoneWithEmailProps = {
  visible: true,
  title: "You don't have a phone number for Jane Doe.",
  placeholder: 'Add a phone number',
  submitLabel: 'Save & open',
  topOptionLabel: 'Try Messages with email',
  dividerLabel: 'otherwise,',
} as const;

describe('InputDialog (no-phone modal)', () => {
  it('should lead with the email option, the "otherwise," divider, and the phone input', () => {
    const tree = render(
      <InputDialog
        {...noPhoneWithEmailProps}
        onTopOption={jest.fn()}
        onCancel={jest.fn()}
        onSubmit={jest.fn()}
      />,
    );

    const heading = hasText(tree, "You don't have a phone number for Jane Doe.");
    const tryEmail = buttonLabelled(tree, 'Try Messages with email');
    const divider = hasText(tree, 'otherwise,');
    const placeholder = textInput(tree).props.placeholder;
    const saveAndOpen = hasText(tree, 'Save & open');
    const cancel = hasText(tree, 'Cancel');

    expect(heading).toBe(true);
    expect(tryEmail).toBeDefined();
    expect(divider).toBe(true);
    expect(placeholder).toBe('Add a phone number');
    expect(saveAndOpen).toBe(true);
    expect(cancel).toBe(true);
  });

  it('should not render a Request action', () => {
    const tree = render(
      <InputDialog
        {...noPhoneWithEmailProps}
        onTopOption={jest.fn()}
        onCancel={jest.fn()}
        onSubmit={jest.fn()}
      />,
    );

    const request = buttonLabelled(tree, 'Request');

    expect(request).toBeUndefined();
  });

  it('should fire the email option handler when the top option is pressed', () => {
    const onTopOption = jest.fn();
    const tree = render(
      <InputDialog
        {...noPhoneWithEmailProps}
        onTopOption={onTopOption}
        onCancel={jest.fn()}
        onSubmit={jest.fn()}
      />,
    );

    act(() => {
      buttonLabelled(tree, 'Try Messages with email')!.props.onPress();
    });

    expect(onTopOption).toHaveBeenCalledTimes(1);
  });

  it('should omit the email option and divider when the friend has no email', () => {
    const tree = render(
      <InputDialog
        visible
        title="You don't have a phone number for Jane Doe."
        placeholder="Add a phone number"
        submitLabel="Save & open"
        onCancel={jest.fn()}
        onSubmit={jest.fn()}
      />,
    );

    const tryEmail = buttonLabelled(tree, 'Try Messages with email');
    const divider = hasText(tree, 'otherwise,');

    expect(tryEmail).toBeUndefined();
    expect(divider).toBe(false);
  });

  it('should enable "Save & open" only once the input has a value, then submit the trimmed value', () => {
    const onSubmit = jest.fn();
    const tree = render(
      <InputDialog
        {...noPhoneWithEmailProps}
        onTopOption={jest.fn()}
        onCancel={jest.fn()}
        onSubmit={onSubmit}
      />,
    );

    const disabledWhileEmpty = saveButton(tree).props.disabled;

    act(() => {
      textInput(tree).props.onChangeText('  5559998888  ');
    });

    const enabledAfterInput = saveButton(tree).props.disabled;
    act(() => {
      saveButton(tree).props.onPress();
    });

    expect(disabledWhileEmpty).toBe(true);
    expect(enabledAfterInput).toBe(false);
    expect(onSubmit).toHaveBeenCalledWith('5559998888');
  });

  it('should call onCancel when Cancel is pressed', () => {
    const onCancel = jest.fn();
    const tree = render(
      <InputDialog
        {...noPhoneWithEmailProps}
        onTopOption={jest.fn()}
        onCancel={onCancel}
        onSubmit={jest.fn()}
      />,
    );

    act(() => {
      tree.root.find((n) => n.props.onPress === onCancel).props.onPress();
    });

    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
