/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { CirclePicker } from './CirclePicker';
import { ConfirmDialog } from './ConfirmDialog';
import {
  circlePickerVisible,
  PersonCirclePicker,
  unshareConfirmMessage,
} from './PersonCirclePicker';

// The theme + circle-registry hooks reach through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path so the registry falls back to the
// module-provided defaults.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

const sharedLinks = [
  { sharedCircleId: 'sc-a', name: 'Book club', isMember: true },
  { sharedCircleId: 'sc-b', name: 'Soccer', isMember: false },
];

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

function renderPicker(
  overrides: Partial<React.ComponentProps<typeof PersonCirclePicker>> = {},
): TestRenderer.ReactTestRenderer {
  return render(
    <PersonCirclePicker
      visible
      name="Ada"
      current="inner"
      currentLabel="Inner"
      onSelect={jest.fn()}
      onCancel={jest.fn()}
      sharedCircles={sharedLinks}
      onToggleShared={jest.fn()}
      {...overrides}
    />,
  );
}

const picker = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findByType(CirclePicker);

// The stop-sharing confirmation, told apart from any other dialog by its confirm label.
const unshareDialog = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll((n) => n.type === ConfirmDialog && n.props.confirmLabel === 'Stop sharing')[0];

/** A shared row whose accessibility label contains `needle`. */
const rowMatching = (
  tree: TestRenderer.ReactTestRenderer,
  needle: string,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.includes(needle) &&
      typeof n.props.onPress === 'function',
  )[0];

// Contributing someone to a pool is a reversible COPY, but WITHDRAWING pulls them off every other
// member's device — so only that direction asks first. The guard lives here rather than in each
// screen so a surface can't offer the shared section without it (which is exactly how Today ended
// up with no shared circles at all).
describe('PersonCirclePicker', () => {
  it('should add to the pool straight away, with no confirmation', () => {
    const onToggleShared = jest.fn();
    const tree = renderPicker({ onToggleShared });

    act(() => {
      rowMatching(tree, 'Tap to add')!.props.onPress();
    });

    const confirm = unshareDialog(tree);

    expect(onToggleShared).toHaveBeenCalledWith('sc-b', true);
    expect(confirm.props.visible).toBe(false);
  });

  it('should confirm before withdrawing, naming the pool and promising the personal circle is kept', () => {
    const onToggleShared = jest.fn();
    const tree = renderPicker({ onToggleShared });

    act(() => {
      rowMatching(tree, 'Tap to remove them from it')!.props.onPress();
    });

    const confirm = unshareDialog(tree);

    expect(onToggleShared).not.toHaveBeenCalled();
    expect(confirm.props.visible).toBe(true);
    expect(confirm.props.message).toContain('Book club');
    expect(confirm.props.message).toMatch(/stays in your Inner circle/i);
  });

  it('should withdraw only once the removal is confirmed', () => {
    const onToggleShared = jest.fn();
    const tree = renderPicker({ onToggleShared });

    act(() => {
      rowMatching(tree, 'Tap to remove them from it')!.props.onPress();
    });
    act(() => {
      unshareDialog(tree).props.onConfirm();
    });

    expect(onToggleShared).toHaveBeenCalledWith('sc-a', false);
  });

  it('should withdraw nothing when the removal is cancelled', () => {
    const onToggleShared = jest.fn();
    const tree = renderPicker({ onToggleShared });

    act(() => {
      rowMatching(tree, 'Tap to remove them from it')!.props.onPress();
    });
    act(() => {
      unshareDialog(tree).props.onCancel();
    });

    const confirm = unshareDialog(tree);

    expect(onToggleShared).not.toHaveBeenCalled();
    expect(confirm.props.visible).toBe(false);
  });

  // Native regression: two sibling Modals can't present at once on iOS, so the picker steps aside
  // for the confirmation — but it must come straight back, never routing through its own dismiss.
  it('should yield the screen to the confirmation and return to the picker afterwards', () => {
    const onCancel = jest.fn();
    const tree = renderPicker({ onCancel });

    act(() => {
      rowMatching(tree, 'Tap to remove them from it')!.props.onPress();
    });

    const duringConfirm = picker(tree).props.visible;

    act(() => {
      unshareDialog(tree).props.onConfirm();
    });

    const afterConfirm = picker(tree).props.visible;

    expect(duringConfirm).toBe(false);
    expect(afterConfirm).toBe(true);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('should name a pool with no usable name in the confirmation rather than leaving a gap', () => {
    const tree = renderPicker({
      sharedCircles: [{ sharedCircleId: 'sc-d', name: '   ', isMember: true }],
    });

    act(() => {
      rowMatching(tree, 'Tap to remove them from it')!.props.onPress();
    });

    const confirm = unshareDialog(tree);

    expect(confirm.props.message).toContain('the Shared shared circle');
  });

  // A caller with no shared-circle support (no `onToggleShared`) must not have a toggle handler
  // wired in on its behalf — the picker then renders personal circles only.
  it('should leave the shared toggle unwired when the caller offers no shared support', () => {
    const tree = renderPicker({ sharedCircles: undefined, onToggleShared: undefined });

    const wired = picker(tree).props.onToggleShared;

    expect(wired).toBeUndefined();
  });

  it('should label every shared row for screen readers', () => {
    const tree = renderPicker();

    const labels = tree.root
      .findAll(
        (n) =>
          n.props.accessibilityRole === 'button' &&
          typeof n.props.accessibilityState?.selected === 'boolean',
      )
      .map((n) => n.props.accessibilityLabel as string);

    expect(labels.length).toBeGreaterThan(0);
    expect(labels.every((label) => typeof label === 'string' && label.length > 0)).toBe(true);
  });
});

describe('circlePickerVisible', () => {
  it('should leave the picker up under the confirmation on web, and only yield on native', () => {
    const onWeb = circlePickerVisible(true, true, false);
    const onNative = circlePickerVisible(true, true, true);
    const closed = circlePickerVisible(false, false, false);

    expect(onWeb).toBe(true);
    expect(onNative).toBe(false);
    expect(closed).toBe(false);
  });

  it('should stay up while no confirmation is pending', () => {
    const open = circlePickerVisible(true, false, true);

    expect(open).toBe(true);
  });
});

describe('unshareConfirmMessage', () => {
  it('should name the pool being left and the personal circle being kept', () => {
    const message = unshareConfirmMessage('Ada', 'Book club', 'Inner');

    expect(message).toBe(
      "They'll be removed from the Book club shared circle for everyone in it. Ada stays in your Inner circle and nothing on their card changes.",
    );
  });

  it('should fall back to the generic name for a pool with none', () => {
    const message = unshareConfirmMessage('Ada', '   ', 'Inner');

    expect(message).toContain('the Shared shared circle');
  });
});
