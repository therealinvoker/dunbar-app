/// <reference types="jest" />
import { Modal, Platform } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { CirclePicker } from './CirclePicker';

// The theme + circle-registry hooks reach through the repository to the
// SQLite-backed db, which has no native binding under Jest. Stub it to the
// no-db path so the registry falls back to the module-provided defaults.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

// Force the live registry to include the intake ("New Friends") circle so
// the test proves the picker actively DROPS it — not that it merely happens to
// be absent under the no-db fallback.
jest.mock('@/data/circles', () => {
  const { BUILTIN_CIRCLES, INTAKE_CIRCLE } = jest.requireActual('@/lib/circles');
  return {
    getCirclesSync: () => [...BUILTIN_CIRCLES, INTAKE_CIRCLE],
  };
});

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

// Circle rows are the buttons carrying an `accessibilityState.selected` boolean.
const rows = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      typeof n.props.onPress === 'function' &&
      typeof n.props.accessibilityState?.selected === 'boolean',
  );

describe('CirclePicker', () => {
  it('should never offer the intake "New Friends" circle as a move destination', () => {
    const tree = render(
      <CirclePicker visible name="Ada" current="inner" onSelect={jest.fn()} onCancel={jest.fn()} />,
    );

    const labels = rows(tree).map((r) => r.props.accessibilityLabel as string);

    expect(labels.some((label) => label.includes('New Friends'))).toBe(false);
  });

  it('should still offer the real ring circles as destinations', () => {
    const tree = render(
      <CirclePicker visible name="Ada" current="inner" onSelect={jest.fn()} onCancel={jest.fn()} />,
    );

    const labels = rows(tree).map((r) => r.props.accessibilityLabel as string);

    expect(labels.some((label) => label.startsWith('Inner'))).toBe(true);
    expect(labels.some((label) => label.startsWith('Network'))).toBe(true);
  });

  // Native regression: the web-only Popover branch must NOT replace the native
  // bottom-sheet. On native (`Platform.OS !== 'web'`) the picker still renders a
  // React Native `<Modal>` and never the web Popover's `role="dialog"` card.
  it('keeps the native Modal sheet on native (no web Popover)', () => {
    expect(Platform.OS).not.toBe('web');

    const tree = render(
      <CirclePicker visible name="Ada" current="inner" onSelect={jest.fn()} onCancel={jest.fn()} />,
    );

    const modals = tree.root.findAllByType(Modal);
    const webDialogs = tree.root.findAll((n) => n.props?.role === 'dialog');

    expect(modals.length).toBeGreaterThanOrEqual(1);
    expect(webDialogs.length).toBe(0);
  });
});

// Shared (pooled) circles are folded into the picker alongside the personal
// circles — one place to manage all membership. They render as multi-select
// TOGGLES set apart by a "Shared" badge, and tapping one runs the COPY-TO-POOL
// contribution handler (never the personal-circle `onSelect`).
describe('CirclePicker shared circles', () => {
  const sharedLinks = [
    { sharedCircleId: 'sc-a', name: 'Book club', isMember: true },
    { sharedCircleId: 'sc-b', name: 'Soccer', isMember: false },
  ];

  const byLabel = (
    tree: TestRenderer.ReactTestRenderer,
    label: string,
  ): ReactTestInstance | undefined =>
    tree.root.findAll(
      (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
    )[0];

  const hasText = (tree: TestRenderer.ReactTestRenderer, needle: string): boolean =>
    tree.root.findAll((n) => n.children.some((c) => typeof c === 'string' && c.includes(needle)))
      .length > 0;

  it('should render a distinct, Shared-badged row per shared circle', () => {
    const tree = render(
      <CirclePicker
        visible
        name="Ada"
        current="inner"
        onSelect={jest.fn()}
        onCancel={jest.fn()}
        sharedCircles={sharedLinks}
        onToggleShared={jest.fn()}
      />,
    );

    const sharedOn = byLabel(tree, 'Sharing Ada with Book club. Tap to stop.');
    const sharedOff = byLabel(tree, 'Tap to share Ada with Soccer.');

    // Reuses the app's existing "Shared" badge language to set them apart.
    expect(sharedOn).toBeDefined();
    expect(sharedOff).toBeDefined();
    expect(hasText(tree, 'Shared')).toBe(true);
  });

  it('should run the copy-to-pool toggle (not onSelect) when a shared circle is tapped', () => {
    const onToggleShared = jest.fn();
    const onSelect = jest.fn();
    const tree = render(
      <CirclePicker
        visible
        name="Ada"
        current="inner"
        onSelect={onSelect}
        onCancel={jest.fn()}
        sharedCircles={sharedLinks}
        onToggleShared={onToggleShared}
      />,
    );

    act(() => {
      byLabel(tree, 'Tap to share Ada with Soccer.')!.props.onPress();
    });

    expect(onToggleShared).toHaveBeenCalledWith('sc-b', true);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('should withdraw (toggle off) an already-shared circle without touching onSelect', () => {
    const onToggleShared = jest.fn();
    const onSelect = jest.fn();
    const tree = render(
      <CirclePicker
        visible
        name="Ada"
        current="inner"
        onSelect={onSelect}
        onCancel={jest.fn()}
        sharedCircles={sharedLinks}
        onToggleShared={onToggleShared}
      />,
    );

    act(() => {
      byLabel(tree, 'Sharing Ada with Book club. Tap to stop.')!.props.onPress();
    });

    expect(onToggleShared).toHaveBeenCalledWith('sc-a', false);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('should render no shared rows when the device belongs to no shared circles', () => {
    const tree = render(
      <CirclePicker visible name="Ada" current="inner" onSelect={jest.fn()} onCancel={jest.fn()} />,
    );

    const sharedRows = tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Tap to share'),
    );

    expect(sharedRows).toHaveLength(0);
  });

  it('should name the withdraw action on a row the person is already shared into', () => {
    const tree = render(
      <CirclePicker
        visible
        name="Ada"
        current="inner"
        onSelect={jest.fn()}
        onCancel={jest.fn()}
        sharedCircles={sharedLinks}
        onToggleShared={jest.fn()}
      />,
    );

    const namesTheAction = hasText(tree, 'Remove');

    expect(namesTheAction).toBe(true);
  });

  it('should explain the empty state when the person is in no shared circles', () => {
    const tree = render(
      <CirclePicker
        visible
        name="Ada"
        current="inner"
        onSelect={jest.fn()}
        onCancel={jest.fn()}
        sharedCircles={[]}
        onToggleShared={jest.fn()}
      />,
    );

    const explains = hasText(tree, 'not in any shared circles yet');
    const sharedRows = tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Tap to share'),
    );

    expect(explains).toBe(true);
    expect(sharedRows).toHaveLength(0);
  });

  it('should render every shared circle when the person belongs to several at once', () => {
    const tree = render(
      <CirclePicker
        visible
        name="Ada"
        current="inner"
        onSelect={jest.fn()}
        onCancel={jest.fn()}
        sharedCircles={[
          { sharedCircleId: 'sc-a', name: 'Book club', isMember: true },
          { sharedCircleId: 'sc-b', name: 'Soccer', isMember: true },
        ]}
        onToggleShared={jest.fn()}
      />,
    );

    const bookClub = byLabel(tree, 'Sharing Ada with Book club. Tap to stop.');
    const soccer = byLabel(tree, 'Sharing Ada with Soccer. Tap to stop.');

    expect(bookClub).toBeDefined();
    expect(soccer).toBeDefined();
  });

  // A circle that is genuinely shared but never JOINED here has no registry row (so no content
  // key) — it degrades to the same "Not on this device yet" explanation the shared-circle detail
  // screen shows, rather than vanishing or offering a toggle that could never publish.
  it('should render a shared-but-unjoined circle as an inert "Not on this device yet" row', () => {
    const onToggleShared = jest.fn();
    const tree = render(
      <CirclePicker
        visible
        name="Ada"
        current="inner"
        onSelect={jest.fn()}
        onCancel={jest.fn()}
        sharedCircles={[
          { sharedCircleId: 'sc-c', name: 'Cabin crew', isMember: false, onThisDevice: false },
        ]}
        onToggleShared={onToggleShared}
      />,
    );

    const explains = hasText(tree, 'Not on this device yet');
    const toggles = tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.includes('Cabin crew') &&
        typeof n.props.onPress === 'function',
    );

    expect(explains).toBe(true);
    expect(toggles).toHaveLength(0);
    expect(onToggleShared).not.toHaveBeenCalled();
  });
});
