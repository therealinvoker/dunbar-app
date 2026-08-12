/// <reference types="jest" />
import { Dimensions, Modal, Platform, ScrollView, StyleSheet } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { getUndoDebugEvents, notePickerPress } from '@/lib/undo-debug';

import {
  CirclePicker,
  nextPickerPresented,
  personalCircleExcludeKeys,
  pickerListMaxHeight,
  pickerOptionCount,
  pickerTitle,
  sharedCircleDisplayName,
  sharedRowAccessibilityLabel,
  sharedRowActionLabel,
} from './CirclePicker';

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

/** True when any node in this subtree renders `needle` as literal text. */
const hasChildText = (node: ReactTestInstance, needle: string): boolean =>
  node.findAll((n) => n.children.some((c) => typeof c === 'string' && c.includes(needle)), {
    deep: true,
  }).length > 0;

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
  // The exact wording each direction announces (asserted verbatim in the wording tests below).
  const REMOVE_LABEL = 'Ada is in the Book club shared circle. Tap to remove them from it.';
  const COPY_LABEL =
    "Soccer shared circle. Tap to add Ada to it. Their own circle won't change.";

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

  /** A node rendering EXACTLY this string — the badge check, which `hasText` would match on
   *  the "Shared circles" heading too. */
  const hasExactText = (tree: TestRenderer.ReactTestRenderer, needle: string): boolean =>
    tree.root.findAll((n) => n.children.some((c) => c === needle)).length > 0;

  /** Rows offering to copy someone into a pool (the add direction). */
  const copyRows = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
    tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.includes('Tap to add'),
    );

  it('should render a row per shared circle, under the section heading alone', () => {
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

    const sharedOn = byLabel(tree, REMOVE_LABEL);
    const sharedOff = byLabel(tree, COPY_LABEL);

    expect(sharedOn).toBeDefined();
    expect(sharedOff).toBeDefined();
    // The heading carries the "shared" framing; a per-row badge repeating it under a heading that
    // already says so was just crowding the row out from under its own action.
    expect(hasText(tree, 'Shared circles')).toBe(true);
    expect(hasExactText(tree, 'Shared')).toBe(false);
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
      byLabel(tree, COPY_LABEL)!.props.onPress();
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
      byLabel(tree, REMOVE_LABEL)!.props.onPress();
    });

    expect(onToggleShared).toHaveBeenCalledWith('sc-a', false);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('should render no shared rows when the device belongs to no shared circles', () => {
    const tree = render(
      <CirclePicker visible name="Ada" current="inner" onSelect={jest.fn()} onCancel={jest.fn()} />,
    );

    const sharedRows = copyRows(tree);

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
    const sharedRows = copyRows(tree);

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

    const bookClub = byLabel(tree, REMOVE_LABEL);
    const soccer = byLabel(tree, 'Ada is in the Soccer shared circle. Tap to remove them from it.');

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

  // The add direction was always wired, but a non-member row rendered no trailing text at all — so
  // a row you could copy someone into looked like a plain label. Both directions now name their
  // action, in the same slot, so the two states differ at a glance.
  it('should offer a named Add action on a pool the person is not in', () => {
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

    const offersCopy = hasText(tree, '+ Add');
    const offersRemove = hasText(tree, '✓ Remove');

    expect(offersCopy).toBe(true);
    expect(offersRemove).toBe(true);
  });

  it('should mark only the pools the person is in as selected', () => {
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

    const member = byLabel(tree, REMOVE_LABEL);
    const notMember = byLabel(tree, COPY_LABEL);

    expect(member!.props.accessibilityState.selected).toBe(true);
    expect(notMember!.props.accessibilityState.selected).toBe(false);
  });

  it('should never offer a copy into a pool this device has not joined', () => {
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
        onToggleShared={jest.fn()}
      />,
    );

    // No key to publish under means the copy could never leave the device, so the row offers
    // nothing — and says why rather than sitting there mutely.
    expect(copyRows(tree)).toHaveLength(0);
    expect(hasText(tree, '+ Add')).toBe(false);
    expect(
      tree.root.findAll(
        (n) =>
          typeof n.props.accessibilityLabel === 'string' &&
          n.props.accessibilityLabel.includes('Cabin crew'),
      )[0].props.accessibilityLabel,
    ).toBe(
      'Cabin crew. Shared, but not on this device yet — join it before you can add anyone in.',
    );
  });

  // The picker's title used to read "Move Ada to…", which is true of the personal list above and
  // flatly wrong about the shared section: tapping there copies someone into a pool and moves
  // nobody. Users have been burned by exactly that confusion before (see `77a87b9`). The explicit
  // caption that once said so has been dropped as clutter, so the scoped "Move to" label doing the
  // disambiguating on its own is now load-bearing.
  it('should scope the MOVE verb to the personal list only', () => {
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

    const titlesTheSubject = hasText(tree, 'Ada’s circles');
    const scopesTheMoveVerb = hasText(tree, 'Move to');

    expect(titlesTheSubject).toBe(true);
    expect(scopesTheMoveVerb).toBe(true);
    expect(hasText(tree, 'Move Ada to')).toBe(false);
    // The shared section says nothing move-flavoured — its rows offer "+ Add" instead.
    expect(hasText(tree, 'Copies them into the pool')).toBe(false);
  });
});

// The list used to be capped at a flat 380px — exactly six circle rows — so the whole "Shared
// circles" section sat below the fold and shared circles were undiscoverable. It's sized against
// the viewport now, but must stay a modal (not a full-screen sheet) and must stay scrollable.
describe('pickerTitle', () => {
  it('should keep the move wording when every row really is a move', () => {
    const personalOnly = pickerTitle('Ada', false);

    expect(personalOnly).toBe('Move Ada to…');
  });

  it('should drop the move wording once a shared section can only be copied into', () => {
    const withShared = pickerTitle('Ada', true);

    expect(withShared).not.toMatch(/move/i);
    expect(withShared).toContain('Ada');
  });

  it('should fall back to a plain heading with no name', () => {
    const unnamed = pickerTitle(undefined, true);

    expect(unnamed).toBe('Circles');
  });
});

describe('pickerListMaxHeight', () => {
  it('should give a typical phone or desktop viewport more room than the old flat cap', () => {
    const onPhone = pickerListMaxHeight(812);
    const onDesktop = pickerListMaxHeight(900);

    expect(onPhone).toBeGreaterThan(380);
    expect(onDesktop).toBeGreaterThan(380);
  });

  it('should grow with the viewport', () => {
    const short = pickerListMaxHeight(700);
    const tall = pickerListMaxHeight(1100);

    expect(tall).toBeGreaterThan(short);
  });

  it('should leave room around the modal rather than filling the viewport', () => {
    const viewportHeight = 900;

    const listHeight = pickerListMaxHeight(viewportHeight);

    // Even before the header and the pinned Cancel are added, the list alone stays well clear of
    // the full height — so the surface behind it still shows and this reads as a modal.
    expect(listHeight).toBeLessThan(viewportHeight * 0.8);
  });

  it('should never collapse the list on a very short viewport', () => {
    const tiny = pickerListMaxHeight(200);

    // Roughly three rows: a cramped list still beats an empty one.
    expect(tiny).toBeGreaterThanOrEqual(200);
  });
});

describe('CirclePicker layout', () => {
  const sharedLinks = [{ sharedCircleId: 'sc-a', name: 'Book club', isMember: false }];

  it('should cap the scrolling list against the viewport, not a fixed height', () => {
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

    const scroll = tree.root.findByType(ScrollView);
    const { maxHeight } = StyleSheet.flatten(scroll.props.style) as { maxHeight?: number };

    expect(maxHeight).toBe(pickerListMaxHeight(Dimensions.get('window').height));
  });

  it('should scroll the shared section into the same list as the personal circles', () => {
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

    const scroll = tree.root.findByType(ScrollView);
    const sharedRowsInList = scroll.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.includes('Book club'),
    );

    // Reachable by scrolling rather than clipped away entirely.
    expect(sharedRowsInList.length).toBeGreaterThan(0);
  });

  it('should keep Cancel outside the scroll area so it is always reachable', () => {
    const onCancel = jest.fn();
    const tree = render(
      <CirclePicker
        visible
        name="Ada"
        current="inner"
        onSelect={jest.fn()}
        onCancel={onCancel}
        sharedCircles={sharedLinks}
        onToggleShared={jest.fn()}
      />,
    );

    const scroll = tree.root.findByType(ScrollView);
    const cancels = tree.root.findAll(
      (n) => typeof n.props.onPress === 'function' && hasChildText(n, 'Cancel'),
    );

    expect(cancels.length).toBeGreaterThan(0);
    // However tall the list gets, Cancel can never be scrolled out of view.
    expect(scroll.findAll((n) => hasChildText(n, 'Cancel'))).toHaveLength(0);

    act(() => {
      cancels[0].props.onPress();
    });

    expect(onCancel).toHaveBeenCalled();
  });
});

// A registry row can carry a blank name (a relay row that arrived before its metadata). The person
// card's Circle-row pills already degrade those to the generic word; the picker rendered an empty
// title and an accessibility label opening on the separator.
describe('sharedCircleDisplayName', () => {
  it('should keep a real name as-is', () => {
    const named = sharedCircleDisplayName('Book club');

    expect(named).toBe('Book club');
  });

  it('should fall back to the generic name for a blank or whitespace-only one', () => {
    const blank = sharedCircleDisplayName('');
    const whitespace = sharedCircleDisplayName('   ');
    const absent = sharedCircleDisplayName(undefined);

    // The same fallback `sharedCirclePills` makes, so a nameless pool reads identically wherever
    // it surfaces.
    expect(blank).toBe('Shared');
    expect(whitespace).toBe('Shared');
    expect(absent).toBe('Shared');
  });

  it('should trim a padded name rather than rendering the padding', () => {
    const padded = sharedCircleDisplayName('  Book club  ');

    expect(padded).toBe('Book club');
  });
});

describe('CirclePicker nameless shared circles', () => {
  it('should name a blank-named pool in the row and its accessibility label', () => {
    const tree = render(
      <CirclePicker
        visible
        name="Ada"
        current="inner"
        onSelect={jest.fn()}
        onCancel={jest.fn()}
        sharedCircles={[{ sharedCircleId: 'sc-d', name: '   ', isMember: false }]}
        onToggleShared={jest.fn()}
      />,
    );

    const row = tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.includes('Tap to add'),
    )[0];

    expect(row.props.accessibilityLabel).toBe(
      "Shared shared circle. Tap to add Ada to it. Their own circle won't change.",
    );
    expect(hasChildText(row, 'Shared')).toBe(true);
  });

  it('should name a blank-named pool that is not on this device', () => {
    const tree = render(
      <CirclePicker
        visible
        name="Ada"
        current="inner"
        onSelect={jest.fn()}
        onCancel={jest.fn()}
        sharedCircles={[
          { sharedCircleId: 'sc-d', name: '', isMember: false, onThisDevice: false },
        ]}
        onToggleShared={jest.fn()}
      />,
    );

    const row = tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.includes('not on this device yet'),
    )[0];

    expect(row.props.accessibilityLabel).toBe(
      'Shared. Shared, but not on this device yet — join it before you can add anyone in.',
    );
  });
});

describe('sharedRowActionLabel', () => {
  it('should name the action in both directions', () => {
    const forMember = sharedRowActionLabel(true);
    const forNonMember = sharedRowActionLabel(false);

    // Never "Move": a pooled contribution leaves the personal circle alone.
    expect(forNonMember).toBe('+ Add');
    expect(forMember).toBe('✓ Remove');
  });
});

describe('sharedRowAccessibilityLabel', () => {
  it('should state the membership and the removal a tap performs', () => {
    const label = sharedRowAccessibilityLabel('Ada', 'Book club', true, true);

    expect(label).toBe('Ada is in the Book club shared circle. Tap to remove them from it.');
  });

  it('should promise the copy will not move the person', () => {
    const label = sharedRowAccessibilityLabel('Ada', 'Soccer', false, true);

    expect(label).toBe(
      "Soccer shared circle. Tap to add Ada to it. Their own circle won't change.",
    );
  });

  it('should explain the blocker for a pool that is not on this device', () => {
    const label = sharedRowAccessibilityLabel('Ada', 'Cabin crew', false, false);

    expect(label).toBe(
      'Cabin crew. Shared, but not on this device yet — join it before you can add anyone in.',
    );
  });
});

// A local circle mapped to a shared circle (`shared_circle_for:<key>`) is ONE circle wearing two
// hats, and the picker used to list it under both — "VCs" in the personal list AND "VCs" under
// Shared circles, with different dots because the two sections coloured it differently. The shared
// row is the richer one, so it wins and the personal duplicate is dropped.
describe('personalCircleExcludeKeys', () => {
  it('should always drop the intake circle', () => {
    const excluded = personalCircleExcludeKeys(undefined, 'inner');

    expect(excluded).toContain('new');
  });

  it('should drop a personal circle that is also a shared pool', () => {
    const excluded = personalCircleExcludeKeys(
      [{ sharedCircleId: 'sc-a', name: 'VCs', isMember: true, localCircleKey: 'circle_vcs' }],
      'friends',
    );

    expect(excluded).toContain('circle_vcs');
  });

  it('should keep a shared circle that has no local circle behind it', () => {
    const excluded = personalCircleExcludeKeys(
      [{ sharedCircleId: 'sc-a', name: 'Book club', isMember: true }],
      'friends',
    );

    expect(excluded).toEqual(['new']);
  });

  it('should keep the person’s own circle listed even when it is a shared pool', () => {
    const excluded = personalCircleExcludeKeys(
      [{ sharedCircleId: 'sc-a', name: 'VCs', isMember: true, localCircleKey: 'circle_vcs' }],
      'circle_vcs',
    );

    expect(excluded).not.toContain('circle_vcs');
  });

  it('should drop every mapped circle when several are shared at once', () => {
    const excluded = personalCircleExcludeKeys(
      [
        { sharedCircleId: 'sc-a', name: 'VCs', isMember: true, localCircleKey: 'circle_vcs' },
        { sharedCircleId: 'sc-b', name: 'Cabin crew', isMember: false, localCircleKey: 'circle_cc' },
      ],
      'friends',
    );

    expect(excluded).toContain('circle_vcs');
    expect(excluded).toContain('circle_cc');
  });
});

describe('CirclePicker dedupe of mapped circles', () => {
  const labels = (tree: TestRenderer.ReactTestRenderer): string[] =>
    rows(tree).map((r) => r.props.accessibilityLabel as string);

  it('should list a mapped circle only under Shared circles, not twice', () => {
    const tree = render(
      <CirclePicker
        visible
        name="Ada"
        current="friends"
        onSelect={jest.fn()}
        onCancel={jest.fn()}
        sharedCircles={[
          { sharedCircleId: 'sc-a', name: 'Close', isMember: true, localCircleKey: 'close' },
        ]}
        onToggleShared={jest.fn()}
      />,
    );

    // The personal list no longer offers it as a move destination…
    const personal = labels(tree).filter((label) => label.startsWith('Close'));
    // …but the shared row still does everything it did.
    const shared = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Ada is in the Close shared circle. Tap to remove them from it.',
    );

    expect(personal).toHaveLength(0);
    expect(shared.length).toBeGreaterThan(0);
  });

  it('should keep listing the mapped circle the person is actually in', () => {
    const tree = render(
      <CirclePicker
        visible
        name="Ada"
        current="close"
        onSelect={jest.fn()}
        onCancel={jest.fn()}
        sharedCircles={[
          { sharedCircleId: 'sc-a', name: 'Close', isMember: true, localCircleKey: 'close' },
        ]}
        onToggleShared={jest.fn()}
      />,
    );

    const personal = labels(tree).filter((label) => label.startsWith('Close'));

    expect(personal.length).toBeGreaterThan(0);
  });
});

// PERF. A hidden `Modal` renders nothing, so the sheet's contents were built and
// thrown away — and rebuilt on EVERY store-version bump, since the content
// memoizes on the circle colours and the shared-circle links and both mint a
// fresh identity per bump. With one picker mounted per person card and one per
// card in the Today deck, that was steady background work on the JS thread the
// launcher tap has to share. The tree handed to the Modal is the observable:
// `findByType(Modal)` sees the element even though it renders null.
/** The unrendered element tree the Modal was handed. */
const sheetTree = (tree: TestRenderer.ReactTestRenderer): unknown =>
  tree.root.findByType(Modal).props.children;

/** Whether an UNRENDERED element tree contains an element of `type` anywhere. */
const treeHasType = (node: unknown, type: unknown): boolean => {
  if (Array.isArray(node)) return node.some((child) => treeHasType(child, type));
  if (!node || typeof node !== 'object') return false;
  const element = node as { type?: unknown; props?: { children?: unknown } };
  if (element.type === type) return true;
  return treeHasType(element.props?.children, type);
};

describe('CirclePicker while closed', () => {
  const props = {
    name: 'Ada',
    current: 'inner',
    onSelect: jest.fn(),
    onCancel: jest.fn(),
    onToggleShared: jest.fn(),
    sharedCircles: [
      { sharedCircleId: 'sc-a', name: 'Book club', isMember: true, localCircleKey: 'cabin' },
    ],
  };

  it('should build no sheet content at all', () => {
    const tree = render(<CirclePicker visible={false} {...props} />);

    // The option list is the bulk of the sheet — header, rows, shared rows all
    // live inside it, so its absence stands in for the whole tree.
    expect(treeHasType(sheetTree(tree), ScrollView)).toBe(false);
  });

  it('should build the sheet content once it opens', () => {
    const tree = render(<CirclePicker visible {...props} />);

    expect(treeHasType(sheetTree(tree), ScrollView)).toBe(true);
  });
});

// The reopen bug. On iOS a `<Modal>` keeps its children mounted from the moment
// `visible` goes false until the OS finishes dismissing it (RN's
// `Modal._shouldShowModal` is `visible || isRendered`), and Jest's RN preset
// reports `Platform.OS === 'ios'`, so the renderer reproduces that window exactly:
// the sheet below is still rendered after it has been told to close. Everything
// here is about behaving correctly INSIDE that window — it is where a launcher tap
// used to be eaten by the outgoing backdrop, which is why reopening took two taps.
describe('CirclePicker while the sheet is dismissing', () => {
  const props = {
    name: 'Ada',
    current: 'inner' as const,
    onSelect: jest.fn(),
    onToggleShared: jest.fn(),
  };

  /** Open the picker, then tell it to close — leaving it mid-dismissal. */
  function renderClosing(onCancel: () => void): TestRenderer.ReactTestRenderer {
    const tree = render(<CirclePicker visible {...props} onCancel={onCancel} />);
    act(() => {
      tree.update(<CirclePicker visible={false} {...props} onCancel={onCancel} />);
    });
    return tree;
  }

  const modal = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
    tree.root.findByType(Modal);
  /** The full-screen backdrop element the Modal was handed. */
  const backdrop = (tree: TestRenderer.ReactTestRenderer) => modal(tree).props.children;

  it('should keep its contents for the whole dismissal', () => {
    const tree = renderClosing(jest.fn());

    // Emptying the sheet the instant `visible` flipped left the user watching a
    // blank card animate away — which read as the pick hanging.
    expect(treeHasType(sheetTree(tree), ScrollView)).toBe(true);
  });

  it('should drop its contents once the modal reports it has been dismissed', () => {
    const tree = renderClosing(jest.fn());

    act(() => {
      modal(tree).props.onDismiss();
    });

    // Off screen for real now, so the closed picker goes back to costing nothing.
    expect(treeHasType(sheetTree(tree), ScrollView)).toBe(false);
  });

  it('should tear down without an animation, so nothing outlives the close', () => {
    const tree = renderClosing(jest.fn());

    // Every frame of a dismissal animation is a frame in which this Modal's
    // backdrop sits over the launcher the user is reaching for.
    expect(modal(tree).props.animationType).toBe('none');
  });

  it('should still animate on the way IN', () => {
    const tree = render(<CirclePicker visible {...props} onCancel={jest.fn()} />);

    expect(modal(tree).props.animationType).toBe('fade');
  });

  it('should make the outgoing backdrop non-interactive', () => {
    const tree = renderClosing(jest.fn());

    expect(backdrop(tree).props.pointerEvents).toBe('none');
  });

  it('should leave the backdrop interactive while the sheet is genuinely open', () => {
    const tree = render(<CirclePicker visible {...props} onCancel={jest.fn()} />);

    expect(backdrop(tree).props.pointerEvents).toBe('auto');
  });

  it('should not cancel again when a tap lands on the outgoing backdrop', () => {
    const onCancel = jest.fn();
    const tree = renderClosing(onCancel);
    onCancel.mockClear();

    act(() => {
      backdrop(tree).props.onPress();
    });

    // This touch was aimed at whatever is underneath — nearly always the launcher.
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('should record the swallowed tap so the double-tap is visible in the log', () => {
    const tree = renderClosing(jest.fn());

    act(() => {
      backdrop(tree).props.onPress();
    });

    const ghost = getUndoDebugEvents()
      .map((e) => e.line)
      .filter((line) => line.startsWith('PICKER ghost tap'));

    expect(ghost.at(-1)).toMatch(/^PICKER ghost tap \+\d+ms after close$/);
  });
});

describe('nextPickerPresented', () => {
  it('should report presented as soon as the sheet is visible', () => {
    expect(nextPickerPresented(true, false, true)).toBe(true);
  });

  it('should stay presented on iOS after visible goes false, until the dismissal lands', () => {
    expect(nextPickerPresented(false, true, true)).toBe(true);
  });

  it('should drop immediately anywhere the modal renders null on the same commit', () => {
    expect(nextPickerPresented(false, true, false)).toBe(false);
  });
});

// TEMPORARY (picker-latency diagnostic). Delete with the probes themselves.
describe('pickerOptionCount', () => {
  it('should count the circles on offer plus every shared row', () => {
    expect(
      pickerOptionCount(['inner', 'close', 'contact', 'new'], ['new'], [
        { sharedCircleId: 'sc-a', name: 'Book club', isMember: true },
      ]),
    ).toBe(4);
  });

  it('should count the offered circles alone when there is no shared section', () => {
    expect(pickerOptionCount(['inner', 'close', 'new'], ['new'])).toBe(2);
  });
});

describe('CirclePicker latency probes', () => {
  // The probes share one process-wide ring buffer, and every render in this file
  // logs an open — so a probe assertion reads the LAST matching line, not the first.
  const linesStartingWith = (prefix: string): string[] =>
    getUndoDebugEvents()
      .map((e) => e.line)
      .filter((line) => line.startsWith(prefix));

  it('should report the open as a delta from the launcher press, with the option count', () => {
    notePickerPress();

    const tree = render(
      <CirclePicker visible name="Ada" current="inner" onSelect={jest.fn()} onCancel={jest.fn()} />,
    );

    const open = linesStartingWith('PICKER open').at(-1);

    expect(open).toMatch(/^PICKER open \+\d+ms n=\d+$/);
    // The count is the rows actually offered, so a slow open can be read against
    // the size of the thing being built.
    expect(open).toContain(`n=${rows(tree).length}`);
  });

  it('should report ready when the option list first lays out, and only then', () => {
    notePickerPress();
    const tree = render(
      <CirclePicker visible name="Ada" current="inner" onSelect={jest.fn()} onCancel={jest.fn()} />,
    );

    const beforeLayout = linesStartingWith('PICKER ready');
    act(() => {
      // Two layouts — a rotation or a resize re-fires this; only the first counts.
      tree.root.findByType(ScrollView).props.onLayout();
      tree.root.findByType(ScrollView).props.onLayout();
    });
    const afterLayout = linesStartingWith('PICKER ready');

    expect(beforeLayout).toHaveLength(0);
    expect(afterLayout).toHaveLength(1);
    expect(afterLayout[0]).toMatch(/^PICKER ready \+\d+ms n=\d+$/);
  });
});
