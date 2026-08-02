/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { ContactsWritebackPrompt } from './ContactsWritebackPrompt';
import {
  CONTACTS_WRITEBACK_PROMPT_DONT_ASK_LABEL,
  CONTACTS_WRITEBACK_PROMPT_ENABLE_LABEL,
  CONTACTS_WRITEBACK_PROMPT_NOT_NOW_LABEL,
} from '@/lib/contacts-writeback-prompt';

// The modal reads theme-aware styles via `use-theme`, which transitively pulls in the SQLite-backed
// circle registry; stub the db to the no-db path so these tests don't need a native binding.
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

const checkbox = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((n) => n.props.accessibilityRole === 'checkbox');

describe('ContactsWritebackPrompt', () => {
  it('should render the Don\u2019t ask again checkbox unchecked by default', () => {
    const tree = render(
      <ContactsWritebackPrompt
        visible
        onEnable={jest.fn()}
        onNotNow={jest.fn()}
        onDontAskAgain={jest.fn()}
      />,
    );

    const box = checkbox(tree);

    expect(box.props.accessibilityRole).toBe('checkbox');
    expect(box.props.accessibilityLabel).toBe(CONTACTS_WRITEBACK_PROMPT_DONT_ASK_LABEL);
    expect(box.props.accessibilityState).toEqual({ checked: false });
  });

  it('should delegate to onEnable only when Enable is pressed (no seen-flag / dismiss side effects)', () => {
    const onEnable = jest.fn();
    const onNotNow = jest.fn();
    const onDontAskAgain = jest.fn();
    const tree = render(
      <ContactsWritebackPrompt
        visible
        onEnable={onEnable}
        onNotNow={onNotNow}
        onDontAskAgain={onDontAskAgain}
      />,
    );

    act(() => {
      button(tree, CONTACTS_WRITEBACK_PROMPT_ENABLE_LABEL).props.onPress();
    });

    expect(onEnable).toHaveBeenCalledTimes(1);
    expect(onNotNow).not.toHaveBeenCalled();
    expect(onDontAskAgain).not.toHaveBeenCalled();
  });

  it('should dismiss this instance when Not now is pressed with the checkbox unchecked', () => {
    const onEnable = jest.fn();
    const onNotNow = jest.fn();
    const onDontAskAgain = jest.fn();
    const tree = render(
      <ContactsWritebackPrompt
        visible
        onEnable={onEnable}
        onNotNow={onNotNow}
        onDontAskAgain={onDontAskAgain}
      />,
    );

    act(() => {
      button(tree, CONTACTS_WRITEBACK_PROMPT_NOT_NOW_LABEL).props.onPress();
    });

    expect(onNotNow).toHaveBeenCalledTimes(1);
    expect(onDontAskAgain).not.toHaveBeenCalled();
    expect(onEnable).not.toHaveBeenCalled();
  });

  it('should suppress future prompts when Not now is pressed with the checkbox checked', () => {
    const onEnable = jest.fn();
    const onNotNow = jest.fn();
    const onDontAskAgain = jest.fn();
    const tree = render(
      <ContactsWritebackPrompt
        visible
        onEnable={onEnable}
        onNotNow={onNotNow}
        onDontAskAgain={onDontAskAgain}
      />,
    );

    act(() => {
      checkbox(tree).props.onPress();
    });

    expect(checkbox(tree).props.accessibilityState).toEqual({ checked: true });

    act(() => {
      button(tree, CONTACTS_WRITEBACK_PROMPT_NOT_NOW_LABEL).props.onPress();
    });

    expect(onDontAskAgain).toHaveBeenCalledTimes(1);
    expect(onNotNow).not.toHaveBeenCalled();
    expect(onEnable).not.toHaveBeenCalled();
  });
});
