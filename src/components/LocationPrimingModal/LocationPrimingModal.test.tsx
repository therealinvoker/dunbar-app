/// <reference types="jest" />
import { Modal } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { Button } from '@/components/Button';

import { LocationPrimingModal } from './LocationPrimingModal';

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
    tree = TestRenderer.create(<LocationPrimingModal {...props} />);
  });
  return tree;
}

const text = (tree: TestRenderer.ReactTestRenderer): string => JSON.stringify(tree.toJSON());

describe('LocationPrimingModal', () => {
  it('should explain the value in on-brand copy consistent with the permission reason', () => {
    const tree = render({ visible: true, onAllow: jest.fn(), onDismiss: jest.fn() });

    const rendered = text(tree);

    expect(rendered).toContain('Remember where you add people');
    // References the same reason as NSLocationWhenInUseUsageDescription.
    expect(rendered).toContain('Where tab');
    expect(rendered).toContain('never tracks you in the background');
    expect(rendered).toContain('about a hundred metres');
    // The captured position is NOT geocoded — only typed Where queries and calendar
    // venues are. Saying otherwise would over-disclose, which is its own inaccuracy.
    expect(rendered).toContain('never sent to a mapping or search service');
  });

  it('should not promise a map pin, because a stamp never produces one', () => {
    const tree = render({ visible: true, onAllow: jest.fn(), onDismiss: jest.fn() });

    const rendered = text(tree);

    // `searchDisplayMarkers` in (tabs)/where.tsx builds markers from meet-up places plus
    // the searched pin and never reads `locationResults.people`. A stamped person reaches
    // the avatar strip only. This assertion is the guard on that copy coming back.
    expect(rendered).not.toContain('Where map');
    expect(rendered).not.toContain('on the map');
  });

  it('should say the stamp records where you added them, not where you met', () => {
    const tree = render({ visible: true, onAllow: jest.fn(), onDismiss: jest.fn() });

    const rendered = text(tree);

    // The capture fires in the manual add flow, so the coordinate is wherever the user was
    // doing data entry. Without this caveat the feature reads as a meeting-place log, which
    // it is not, and the user has no way to learn the difference — the stamp has no UI.
    expect(rendered).toContain('not where you met');
  });

  it('should tell the user "Not now" is recoverable, which Settings now makes true', () => {
    const tree = render({ visible: true, onAllow: jest.fn(), onDismiss: jest.fn() });

    const rendered = text(tree);

    // Scoped to what Settings ▸ Privacy ▸ Location actually delivers: the decline path leaves the
    // OS prompt unspent, so turning the row on genuinely re-offers it. No claim beyond that.
    expect(rendered).toContain('you can turn this on later in Settings');
  });

  it('should call onAllow when the primary button is pressed', () => {
    const onAllow = jest.fn();
    const tree = render({ visible: true, onAllow, onDismiss: jest.fn() });

    const allow = tree.root.findAllByType(Button).find((b) => b.props.label === 'Allow location');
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
