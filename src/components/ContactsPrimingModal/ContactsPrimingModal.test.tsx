/// <reference types="jest" />
import { Modal } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { Button } from '@/components/Button';

import { ContactsPrimingModal } from './ContactsPrimingModal';

// Theme reaches through to SQLite (no native binding under Jest). Stub the db to
// the no-db path and the settings reads it makes, so the themed styles resolve.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));
jest.mock('@/data/repository', () => ({
  getSettingSync: () => undefined,
  setSetting: jest.fn(),
}));

function render(props: {
  visible: boolean;
  onAllow: () => void;
  onDismiss: () => void;
}): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<ContactsPrimingModal {...props} />);
  });
  return tree;
}

const text = (tree: TestRenderer.ReactTestRenderer): string => JSON.stringify(tree.toJSON());

describe('ContactsPrimingModal', () => {
  it('should explain the value in on-brand copy consistent with the permission reason', () => {
    const tree = render({ visible: true, onAllow: jest.fn(), onDismiss: jest.fn() });

    const rendered = text(tree);

    expect(rendered).toContain('Find your people from Contacts');
    // Mirrors NSContactsUsageDescription: contacts map the people in your circles.
    expect(rendered).toContain('circles');
    // Stays on device (syncs only to a paired Mac) — the same claim as the native reason.
    expect(rendered).toContain('stays on your device');
  });

  it('should promise it never reads message content, only who is in your contacts', () => {
    const tree = render({ visible: true, onAllow: jest.fn(), onDismiss: jest.fn() });

    const rendered = text(tree);

    // The whole product claim is frequency + last contact, never content. The soft-ask must not
    // over-promise the opposite; this assertion guards that wording coming back.
    expect(rendered).toContain('never reads your messages');
  });

  it('should tell the user "Not now" is recoverable via tapping Sync again', () => {
    const tree = render({ visible: true, onAllow: jest.fn(), onDismiss: jest.fn() });

    const rendered = text(tree);

    // "Not now" returns before the OS prompt, so it is genuinely re-offerable on the next tap.
    expect(rendered).toContain('tap Sync again anytime');
  });

  it('should call onAllow when the primary button is pressed', () => {
    const onAllow = jest.fn();
    const tree = render({ visible: true, onAllow, onDismiss: jest.fn() });

    const allow = tree.root.findAllByType(Button).find((b) => b.props.label === 'Allow contacts');
    act(() => {
      allow?.props.onPress();
    });

    expect(onAllow).toHaveBeenCalledTimes(1);
  });

  it('should call onDismiss when the "Not now" button is pressed', () => {
    const onDismiss = jest.fn();
    const tree = render({ visible: true, onAllow: jest.fn(), onDismiss });

    const notNow = tree.root.findAllByType(Button).find((b) => b.props.label === 'Not now');
    act(() => {
      notNow?.props.onPress();
    });

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('should treat a hardware-back request as a dismissal', () => {
    const onDismiss = jest.fn();
    const tree = render({ visible: true, onAllow: jest.fn(), onDismiss });

    const modal = tree.root.findByType(Modal);
    act(() => {
      modal.props.onRequestClose();
    });

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('should keep the modal hidden when not visible', () => {
    const tree = render({ visible: false, onAllow: jest.fn(), onDismiss: jest.fn() });

    const modal = tree.root.findByType(Modal);

    expect(modal.props.visible).toBe(false);
  });
});
