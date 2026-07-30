/// <reference types="jest" />
import type { ReactElement } from 'react';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { BrightColors, BrightDarkColors, type Palette } from '@/constants/theme';
import type { Person } from '@/data/types';
import { overdueCardTint } from '@/lib/circles';

import { CirclesBoard as CirclesBoardNative } from './CirclesBoard';
import {
  CIRCLES_DRAG_DEMO_BODY,
  CIRCLES_DRAG_DEMO_CAPTION,
} from '../CirclesDragDemo/CirclesDragDemo.web';
import {
  BOARD_EYEBROW,
  BOARD_TITLE,
  CirclesBoard as CirclesBoardWeb,
  circleOptionsLabel,
  groupHandleLabel,
  reachOutFrequencyLabel,
  SAMPLE_COLUMN_MIN_WIDTH,
  SERIF_TITLE_FONT_FAMILY,
  youColumnSizingStyle,
  CIRCLES_BOARD_TESTID,
  CIRCLES_COLUMN_SCROLL_TESTID,
  MESSAGES_CLOSE_LABEL,
  MESSAGES_RESULTS_LABEL,
  RESULTS_CONTACTS_CAPTION,
  RESULTS_END_LABEL,
  RESULTS_LOADING_MORE_LABEL,
  RESULTS_MESSAGES_CAPTION,
  resolveSampleTravel,
  SAMPLE_ADD_CONTACTS_LABEL,
  SAMPLE_CARD_LABEL,
  SAMPLE_SUCCESS_HEADING,
  SAMPLE_TRAVEL_FALLBACK,
  SAMPLE_TRY_HEADING,
  sampleGlideKeyframes,
  sharedIndicatorLabel,
  sharedWithText,
  withAlpha,
  YOU_COLUMN_LABEL,
  YOU_SETUP_LABEL,
} from './CirclesBoard.web';
import type { MessagesSearchResult } from '@/lib/messages-bridge';
import { deleteCircle, renameCircle } from '@/data/repository';
import type { CirclesBoardProps } from './types';

// The header kebab's Rename / Delete actions call the REAL repository circle
// mutations (they sync — unlike the purely-visual grouping). Fully replace the
// repository module with spies so the board never pulls the SQLite-backed graph
// under Jest, and tests can assert the exact mutation calls.
jest.mock('@/data/repository', () => ({
  renameCircle: jest.fn(() => Promise.resolve()),
  deleteCircle: jest.fn(() => Promise.resolve()),
}));

const makePerson = (
  id: string,
  name: string,
  circle: string,
  extra: Partial<Person> = {},
): Person =>
  ({
    id,
    name,
    initials: name
      .split(' ')
      .map((t) => t[0])
      .join(''),
    circle,
    cadence: 'Monthly',
    channelLabel: 'usually texts',
    lastContactDays: 3,
    lastContactAt: Date.now(),
    hasRealContact: true,
    rhythmProgress: 0.5,
    intervalDays: 30,
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
    ...extra,
  }) as unknown as Person;

const circleColors = {
  inner: { key: 'inner', label: 'Inner', color: '#E23B3B', tint: '#F8D9D9' },
  close: { key: 'close', label: 'Close', color: '#E8842B', tint: '#FBE3CC' },
  network: { key: 'network', label: 'Network', color: '#2F6FE0', tint: '#D7E2F8' },
  new: { key: 'new', label: 'New', color: '#6E56C8', tint: '#E0D9F5' },
} as unknown as CirclesBoardProps['circleColors'];

function makeProps(overrides: Partial<CirclesBoardProps> = {}): CirclesBoardProps {
  return {
    order: ['new', 'inner', 'close', 'network'],
    byCircle: {
      new: [makePerson('n1', 'Newby Person', 'new')],
      inner: [makePerson('a', 'Ada Lovelace', 'inner')],
      close: [makePerson('b', 'Alan Turing', 'close')],
      network: [],
    },
    counts: { new: 1, inner: 1, close: 1, network: 0 },
    // Inner reaches out weekly (7d), Close monthly (30d); the intake inbox and
    // an empty Network have no rhythm.
    cadenceDays: { new: 0, inner: 7, close: 30, network: 0 },
    circleColors,
    // Intake "New" is NOT a move target (mirrors the swipe's reachable set).
    moveTargets: ['inner', 'close', 'network'],
    colors: BrightColors as Palette,
    isDark: false,
    displayName: (n) => n,
    sort: { field: 'name', direction: 'asc' },
    onSelectSortField: jest.fn(),
    onMove: jest.fn(),
    onOpen: jest.fn(),
    onMessage: jest.fn(),
    onDelete: jest.fn(),
    onOpenRhythm: jest.fn(),
    onMessageCircle: jest.fn(),
    onNewContact: jest.fn(),
    onNewCircle: jest.fn(),
    onAddContacts: jest.fn(),
    ...overrides,
  };
}

function renderWeb(props: CirclesBoardProps): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<CirclesBoardWeb {...props} />);
  });
  return tree;
}

const byAria = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props?.['aria-label'] === label);

const byText = (tree: TestRenderer.ReactTestRenderer, text: string): ReactTestInstance[] =>
  tree.root.findAll((n) => typeof n.props?.children === 'string' && n.props.children === text);

/** All rendered react-native-svg <Path> instances within a subtree (the bell). */
const svgPaths = (node: ReactTestInstance): ReactTestInstance[] =>
  node.findAll((n) => typeof n.type !== 'string' && n.props?.d !== undefined);

/** The string children of the inline label <span> inside a subtree. */
const spanText = (node: ReactTestInstance): string[] => {
  const span = node.find((n) => n.type === 'span');
  const kids = Array.isArray(span.props.children) ? span.props.children : [span.props.children];
  return kids.filter((k): k is string => typeof k === 'string');
};

/** Props for a completely empty board (every circle bucket empty → sample demo). */
const emptyBoardProps = (overrides: Partial<CirclesBoardProps> = {}): CirclesBoardProps =>
  makeProps({
    order: ['inner', 'close', 'network'],
    byCircle: { inner: [], close: [], network: [] },
    counts: { inner: 0, close: 0, network: 0 },
    ...overrides,
  });

const fakeDragEvent = () => ({
  preventDefault: jest.fn(),
  stopPropagation: jest.fn(),
  dataTransfer: { setData: jest.fn(), effectAllowed: '', dropEffect: '' },
});

describe('CirclesBoard (native stub)', () => {
  it('should render nothing on native — the swipe pager is the native path', () => {
    const tree = TestRenderer.create(<CirclesBoardNative {...makeProps()} />);

    expect(tree.toJSON()).toBeNull();
  });
});

describe('CirclesBoard (web) — synced contact photos', () => {
  const THUMB = 'data:image/jpeg;base64,AAAA';
  const imagesIn = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
    tree.root.findAll((n) => n.type === 'img');

  it('should show the real photo for a person carrying an inline thumbnail', () => {
    const props = makeProps({
      byCircle: {
        new: [],
        inner: [makePerson('a', 'Ada Lovelace', 'inner', { photoUri: THUMB })],
        close: [],
        network: [],
      },
      counts: { new: 0, inner: 1, close: 0, network: 0 },
    });

    const tree = renderWeb(props);

    const images = imagesIn(tree);

    // This is the desktop board that used to be a wall of empty discs: the
    // thumbnail travels inside the synced database, so it renders here.
    expect(images).toHaveLength(1);
    expect(images[0].props.src).toBe(THUMB);
  });

  it('should fall back to initials when a person has no thumbnail to show', () => {
    const props = makeProps({
      byCircle: {
        new: [],
        inner: [makePerson('a', 'Ada Lovelace', 'inner', { photoUri: undefined })],
        close: [],
        network: [],
      },
      counts: { new: 0, inner: 1, close: 0, network: 0 },
    });

    const tree = renderWeb(props);

    const images = imagesIn(tree);
    const initials = byText(tree, 'AL');

    // Most contacts have no photo at all, and a card must never render an empty
    // disc. (That a phone-only FILE path is likewise dropped on web — rather
    // than making Electron log "Not allowed to load local resource" — is
    // covered where the platform can be pinned, in `avatar-path.test.ts`.)
    expect(images).toHaveLength(0);
    expect(initials.length).toBeGreaterThan(0);
  });
});

describe('CirclesBoard (web)', () => {
  it('should render one full-width board root and a column per visible circle', () => {
    const tree = renderWeb(makeProps());

    const root = tree.root.findAll((n) => n.props?.['data-testid'] === CIRCLES_BOARD_TESTID);
    // Select the circle columns by their structural class (`dbc-col`) rather than
    // an aria-label suffix — the global "+ Circle" header button also carries a
    // circle-related label, so a suffix match would over-count.
    const columns = tree.root.findAll((n) => n.props?.className === 'dbc-col');

    expect(root).toHaveLength(1);
    // New, Inner, Close, Network → four columns.
    expect(columns).toHaveLength(4);
  });

  it('should render a draggable card per person with the native card meta', () => {
    const tree = renderWeb(makeProps());

    const card = byAria(tree, 'Open Ada Lovelace')[0];

    expect(card).toBeDefined();
    expect(card.props.draggable).toBe(true);
  });

  it('should commit a cross-circle drop through the SAME onMove the swipe uses', () => {
    const onMove = jest.fn();
    const tree = renderWeb(makeProps({ onMove }));

    const card = byAria(tree, 'Open Ada Lovelace')[0];
    const closeColumn = byAria(tree, 'Close circle')[0];

    act(() => {
      card.props.onDragStart(fakeDragEvent());
    });
    act(() => {
      closeColumn.props.onDrop(fakeDragEvent());
    });

    // Ada (id 'a') moves from 'inner' → 'close', source index 0.
    expect(onMove).toHaveBeenCalledWith('a', 'inner', 'Ada Lovelace', 'close', 0);
  });

  it('should render a dropped card in the TARGET circle immediately (optimistic), before the write resolves', () => {
    // A move commit whose repository write NEVER resolves: the ONLY way the card
    // can appear in the target column is the optimistic overlay, not a reload —
    // so this pins down that the card no longer snaps back to its origin while the
    // background write is in flight.
    const onMove = jest.fn(() => new Promise<void>(() => {}));
    const tree = renderWeb(makeProps({ onMove }));

    const card = byAria(tree, 'Open Ada Lovelace')[0];
    const closeColumn = byAria(tree, 'Close circle')[0];

    act(() => {
      card.props.onDragStart(fakeDragEvent());
    });
    act(() => {
      closeColumn.props.onDrop(fakeDragEvent());
    });

    const closeColumnAfter = byAria(tree, 'Close circle')[0];
    const innerColumnAfter = byAria(tree, 'Inner circle')[0];
    const inClose = closeColumnAfter.findAll((n) => n.props?.['aria-label'] === 'Open Ada Lovelace');
    const inInner = innerColumnAfter.findAll((n) => n.props?.['aria-label'] === 'Open Ada Lovelace');

    // The write fired, and the card is already rendered in the drop TARGET (Close)
    // and gone from its origin (Inner) — no snap-back — even though it is unresolved.
    expect(onMove).toHaveBeenCalledWith('a', 'inner', 'Ada Lovelace', 'close', 0);
    expect(inClose.length).toBeGreaterThan(0);
    expect(inInner).toHaveLength(0);
  });

  it('should roll a dropped card back to its origin circle when the background write fails', async () => {
    // Silence the surfaced-failure log (we assert it fired) so the suite stays clean.
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const onMove = jest.fn(() => Promise.reject(new Error('write failed')));
    const tree = renderWeb(makeProps({ onMove }));

    const card = byAria(tree, 'Open Ada Lovelace')[0];
    const closeColumn = byAria(tree, 'Close circle')[0];

    await act(async () => {
      card.props.onDragStart(fakeDragEvent());
    });
    await act(async () => {
      closeColumn.props.onDrop(fakeDragEvent());
    });

    const innerColumnAfter = byAria(tree, 'Inner circle')[0];
    const closeColumnAfter = byAria(tree, 'Close circle')[0];
    const inInner = innerColumnAfter.findAll((n) => n.props?.['aria-label'] === 'Open Ada Lovelace');
    const inClose = closeColumnAfter.findAll((n) => n.props?.['aria-label'] === 'Open Ada Lovelace');

    // The rejected write rolls the optimistic move back: Ada returns to her origin
    // (Inner), is gone from the drop target (Close), and the failure is surfaced.
    expect(inInner.length).toBeGreaterThan(0);
    expect(inClose).toHaveLength(0);
    expect(errorSpy).toHaveBeenCalled();

    errorSpy.mockRestore();
  });

  it('should NOT drop a person back into the same circle (no-op)', () => {
    const onMove = jest.fn();
    const tree = renderWeb(makeProps({ onMove }));

    const card = byAria(tree, 'Open Ada Lovelace')[0];
    const innerColumn = byAria(tree, 'Inner circle')[0];

    act(() => {
      card.props.onDragStart(fakeDragEvent());
    });
    act(() => {
      innerColumn.props.onDrop(fakeDragEvent());
    });

    expect(onMove).not.toHaveBeenCalled();
  });

  it('should never allow a drop INTO the intake "New" circle (matches swipe rules)', () => {
    const onMove = jest.fn();
    const tree = renderWeb(makeProps({ onMove }));

    const card = byAria(tree, 'Open Ada Lovelace')[0];
    const newColumn = byAria(tree, 'New circle')[0];

    act(() => {
      card.props.onDragStart(fakeDragEvent());
    });
    act(() => {
      newColumn.props.onDrop(fakeDragEvent());
    });

    expect(onMove).not.toHaveBeenCalled();
  });

  it('should NOT render inline message/kebab action buttons on cards', () => {
    const tree = renderWeb(makeProps());

    // The inline Message icon and "…" kebab are gone; person actions now live in
    // the right-click context menu only.
    const messageBtn = byAria(tree, 'Message Ada Lovelace');
    const kebab = byAria(tree, 'More actions for Ada Lovelace');

    expect(messageBtn).toHaveLength(0);
    expect(kebab).toHaveLength(0);
  });

  it('should render a vertical drag grabber affordance on each card', () => {
    const tree = renderWeb(makeProps());

    const grabbers = tree.root.findAll((n) => n.props?.className === 'dbc-grabber');

    // One grabber per rendered person card (new + inner + close = 3 people).
    expect(grabbers).toHaveLength(3);
  });

  it('should still let a person be messaged via the right-click context menu', () => {
    const onMessage = jest.fn();
    const tree = renderWeb(makeProps({ onMessage }));

    const card = byAria(tree, 'Open Ada Lovelace')[0];

    act(() => {
      card.props.onContextMenu({ preventDefault: jest.fn(), clientX: 10, clientY: 10 });
    });

    const messageItem = byAria(tree, 'Message Ada Lovelace')[0];

    act(() => {
      messageItem.props.onClick(fakeDragEvent());
    });

    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onMessage.mock.calls[0][0].id).toBe('a');
  });

  it('should open a right-click context menu exposing move-to-circle + delete actions', () => {
    const onMove = jest.fn();
    const onDelete = jest.fn();
    const tree = renderWeb(makeProps({ onMove, onDelete }));

    const card = byAria(tree, 'Open Ada Lovelace')[0];

    act(() => {
      card.props.onContextMenu({ preventDefault: jest.fn(), clientX: 10, clientY: 10 });
    });

    // The menu offers "Move to" every real circle EXCEPT the current one (inner).
    const moveToClose = byAria(tree, 'Move Ada Lovelace to Close')[0];
    const moveToInner = byAria(tree, 'Move Ada Lovelace to Inner');

    expect(moveToClose).toBeDefined();
    expect(moveToInner).toHaveLength(0);

    act(() => {
      moveToClose.props.onClick(fakeDragEvent());
    });
    expect(onMove).toHaveBeenCalledWith('a', 'inner', 'Ada Lovelace', 'close', 0);

    // Re-open and delete.
    act(() => {
      card.props.onContextMenu({ preventDefault: jest.fn(), clientX: 10, clientY: 10 });
    });
    act(() => {
      byAria(tree, 'Delete Ada Lovelace')[0].props.onClick(fakeDragEvent());
    });
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('should render a pastel-fill avatar with the ring color as initials in light mode', () => {
    const tree = renderWeb(makeProps({ isDark: false }));

    const avatar = tree.root.find(
      (n) => n.props?.['aria-hidden'] === 'true' && n.props?.children === 'AL',
    );
    const style = avatar.props.style as { background?: string; color?: string };

    // Light: pale circle tint fill + saturated ring color initials.
    expect(style.background).toBe(circleColors.inner.tint);
    expect(style.color).toBe(circleColors.inner.color);
  });

  it('should invert the avatar to a dark elevated fill with colored initials in dark mode', () => {
    const tree = renderWeb(makeProps({ isDark: true, colors: BrightDarkColors as Palette }));

    const avatar = tree.root.find(
      (n) => n.props?.['aria-hidden'] === 'true' && n.props?.children === 'AL',
    );
    const style = avatar.props.style as { background?: string; color?: string };

    // Dark: near-black elevated disc + the person's ring color as the initials.
    expect(style.background).toBe(BrightDarkColors.surfaceAlt);
    expect(style.color).toBe(circleColors.inner.color);
  });

  it('should inject themed dark-mode scrollbar CSS only when dark', () => {
    const darkTree = renderWeb(makeProps({ isDark: true, colors: BrightDarkColors as Palette }));
    const lightTree = renderWeb(makeProps({ isDark: false }));

    const darkCss = ([] as unknown[]).concat(darkTree.root.findByType('style').props.children).join('');
    const lightCss = ([] as unknown[]).concat(lightTree.root.findByType('style').props.children).join('');

    expect(darkCss).toContain('::-webkit-scrollbar');
    expect(darkCss).toContain(BrightDarkColors.borderStrong);
    expect(lightCss).not.toContain('::-webkit-scrollbar');
  });

  it('should theme both scroll axes in dark mode via the standard scrollbar-color property', () => {
    const darkTree = renderWeb(makeProps({ isDark: true, colors: BrightDarkColors as Palette }));
    const lightTree = renderWeb(makeProps({ isDark: false }));

    const darkCss = ([] as unknown[]).concat(darkTree.root.findByType('style').props.children).join('');
    const lightCss = ([] as unknown[]).concat(lightTree.root.findByType('style').props.children).join('');

    // The standard `scrollbar-width`/`scrollbar-color` properties are honored by
    // modern Chromium (the desktop shell) and apply to BOTH axes — so the
    // horizontal column-row bar is themed, not just the vertical member lists.
    // Token-driven (borderStrong thumb, transparent track), so it adapts.
    expect(darkCss).toContain('scrollbar-width: thin');
    expect(darkCss).toContain(`scrollbar-color: ${BrightDarkColors.borderStrong} transparent`);
    expect(lightCss).not.toContain('scrollbar-color');
  });

  it('should let a New-circle person be filed OUT to a real circle via the context menu', () => {
    const onMove = jest.fn();
    const tree = renderWeb(makeProps({ onMove }));

    const card = byAria(tree, 'Open Newby Person')[0];

    act(() => {
      card.props.onContextMenu({ preventDefault: jest.fn(), clientX: 20, clientY: 20 });
    });

    const moveToInner = byAria(tree, 'Move Newby Person to Inner')[0];

    act(() => {
      moveToInner.props.onClick(fakeDragEvent());
    });

    expect(onMove).toHaveBeenCalledWith('n1', 'new', 'Newby Person', 'inner', 0);
  });

  it('should NOT render a per-circle friend counter in the column header', () => {
    const tree = renderWeb(makeProps());

    // The old header showed the member count as a bare numeric text node. With
    // the counter removed, no node renders a raw number as its children.
    const numericNodes = tree.root.findAll((n) => typeof n.props?.children === 'number');

    expect(numericNodes).toHaveLength(0);
  });

  it('should render per-circle rhythm text (opening settings) and Message all on real circles', () => {
    const onOpenRhythm = jest.fn();
    const onMessageCircle = jest.fn();
    const tree = renderWeb(makeProps({ onOpenRhythm, onMessageCircle }));

    const rhythm = byAria(tree, 'Change reach-out rhythm for Inner, currently every 7 days')[0];
    const messageAll = byAria(tree, 'Message everyone in Inner')[0];
    const monthlyRhythm = byAria(tree, 'Change reach-out rhythm for Close, currently every 30 days')[0];

    // Rhythm control shows the circle's cadence as a themed vector bell (a
    // react-native-svg <Path>, tinted to the label's text color) followed by the
    // interval normalized to days (Inner = 7d → bell + "7 days"), never "Weekly".
    const innerBell = svgPaths(rhythm);
    const innerLabel = spanText(rhythm);
    expect(innerBell.length).toBeGreaterThan(0);
    expect(innerLabel).toContain('7 days');
    // A conceptually "monthly" circle (Close = 30d) reads uniformly as days too,
    // never "Monthly".
    const monthlyBell = svgPaths(monthlyRhythm);
    const monthlyLabel = spanText(monthlyRhythm);
    expect(monthlyBell.length).toBeGreaterThan(0);
    expect(monthlyLabel).toContain('30 days');
    expect(messageAll).toBeDefined();

    act(() => {
      rhythm.props.onClick(fakeDragEvent());
    });
    act(() => {
      messageAll.props.onClick(fakeDragEvent());
    });

    expect(onOpenRhythm).toHaveBeenCalledWith('inner');
    expect(onMessageCircle).toHaveBeenCalledWith('inner');
  });

  it('should suppress the pointer-open focus ring on the rhythm + Message all triggers while keeping them keyboard-activatable', () => {
    // Both header triggers open an Esc-dismissable overlay (the web Popover /
    // SidePanel) that does NOT move focus, so a mouse open → Esc-close would
    // otherwise leave the still-focused trigger painting Chromium's
    // `:focus-visible` ring. Preventing the mousedown default stops the button
    // from taking focus on a POINTER press (the click — and thus the overlay —
    // still fires), so no stray ring is left behind, while Tab/Enter keyboard
    // access is untouched.
    const onOpenRhythm = jest.fn();
    const onMessageCircle = jest.fn();
    const tree = renderWeb(makeProps({ onOpenRhythm, onMessageCircle }));

    const rhythm = byAria(tree, 'Change reach-out rhythm for Inner, currently every 7 days')[0];
    const messageAll = byAria(tree, 'Message everyone in Inner')[0];
    const rhythmMouseDown = fakeDragEvent();
    const messageMouseDown = fakeDragEvent();

    act(() => {
      rhythm.props.onMouseDown(rhythmMouseDown);
    });
    act(() => {
      messageAll.props.onMouseDown(messageMouseDown);
    });

    // A pointer press on either trigger is prevented from focusing the button
    // (so the Esc-close ring never appears)…
    expect(rhythmMouseDown.preventDefault).toHaveBeenCalledTimes(1);
    expect(messageMouseDown.preventDefault).toHaveBeenCalledTimes(1);

    act(() => {
      rhythm.props.onClick(fakeDragEvent());
    });
    act(() => {
      messageAll.props.onClick(fakeDragEvent());
    });

    // …yet the click still opens each overlay, so the interaction is unbroken.
    expect(onOpenRhythm).toHaveBeenCalledWith('inner');
    expect(onMessageCircle).toHaveBeenCalledWith('inner');
  });

  it('should render Message all as a quiet muted-text button, not a filled pill', () => {
    const tree = renderWeb(makeProps());

    const rhythm = byAria(tree, 'Change reach-out rhythm for Inner, currently every 7 days')[0];
    const messageAll = byAria(tree, 'Message everyone in Inner')[0];
    const messageAllStyle = messageAll.props.style as {
      background?: string;
      border?: string;
      borderRadius?: number;
      color?: string;
    };

    // Quiet text treatment matching the rhythm label: same class, transparent
    // fill, no border, muted ink — NOT the bordered/filled pill it used to be.
    expect(messageAll.props.className).toBe('dbc-hdrlink');
    expect(messageAll.props.className).toBe(rhythm.props.className);
    expect(messageAllStyle.background).toBe('transparent');
    expect(messageAllStyle.border).toBe('none');
    expect(messageAllStyle.color).toBe(BrightColors.muted);
    // The old standalone pill row is gone: no header control carries the filled
    // pill's 999 border-radius (only the global "+ New" pill, which lives beside
    // search — asserted separately — uses it).
    expect(messageAllStyle.borderRadius).not.toBe(999);
  });

  it('should stack the rhythm + Message all in a SECOND row below the name row (which keeps grip + name + kebab, vertically centered)', () => {
    const tree = renderWeb(makeProps());

    // The Inner circle's <header> stacks two rows vertically.
    const header = tree.root.find(
      (n) =>
        n.type === 'header' &&
        n.findAll((d) => d.props?.children === 'Inner').length > 0,
    );
    const headerStyle = header.props.style as { flexDirection?: string };
    const rows = header.children.filter(
      (c): c is ReactTestInstance => typeof c !== 'string',
    );
    const [nameRow, actionRow] = rows;

    const has = (row: ReactTestInstance, label: string): boolean =>
      row.findAll((n) => n.props?.['aria-label'] === label).length > 0;

    // Header is a column that stacks the two rows.
    expect(headerStyle.flexDirection).toBe('column');

    // Row 1 (name row): grip + color dot + name + kebab, all vertically centered
    // — but NOT the rhythm / Message all (those moved to row 2).
    const nameRowStyle = nameRow.props.style as { alignItems?: string };
    const nameNodes = nameRow.findAll((n) => n.props?.children === 'Inner');

    expect(nameRowStyle.alignItems).toBe('center');
    expect(has(nameRow, groupHandleLabel('Inner'))).toBe(true); // grabber/grip
    expect(has(nameRow, circleOptionsLabel('Inner'))).toBe(true); // kebab ⋮
    expect(nameNodes.length).toBeGreaterThan(0); // circle name
    expect(has(nameRow, 'Change reach-out rhythm for Inner, currently every 7 days')).toBe(false);
    expect(has(nameRow, 'Message everyone in Inner')).toBe(false);

    // Row 2 (below the name): rhythm first, then Message all.
    const actionChildren = (actionRow.props.children as { props?: Record<string, unknown> }[]).filter(
      Boolean,
    );
    const rhythmIndex = actionChildren.findIndex(
      (child) => child?.props?.['aria-label'] === 'Change reach-out rhythm for Inner, currently every 7 days',
    );
    const messageIndex = actionChildren.findIndex(
      (child) => child?.props?.['aria-label'] === 'Message everyone in Inner',
    );

    expect(rhythmIndex).toBeGreaterThanOrEqual(0);
    expect(messageIndex).toBeGreaterThan(rhythmIndex);

    // The rhythm does not push right; Message all is pinned to the far right of
    // its row via marginLeft:auto (unchanged handler/style, only relocated).
    const rhythm = byAria(tree, 'Change reach-out rhythm for Inner, currently every 7 days')[0];
    const messageAll = byAria(tree, 'Message everyone in Inner')[0];
    const rhythmStyle = rhythm.props.style as { marginLeft?: string };
    const messageStyle = messageAll.props.style as { marginLeft?: string };

    expect(rhythmStyle.marginLeft).toBeUndefined();
    expect(messageStyle.marginLeft).toBe('auto');
  });

  it('should suppress the pointer/blur focus ring on the group grip handle too (via the injected :focus:not(:focus-visible) rule)', () => {
    // The group drag GRIP is a native draggable handle, so — unlike the rhythm /
    // Message all / kebab controls — it relies on the injected CSS rule alone
    // (adding an onMouseDown preventDefault could interfere with the drag). Assert
    // the rule reaches `.dbc-grip` so a click / drag-end / blur never leaves a ring.
    const tree = renderWeb(makeProps());

    const styleNodes = tree.root.findAll((n) => n.type === 'style');
    const css = styleNodes
      .map((s) =>
        Array.isArray(s.props.children) ? s.props.children.join('') : String(s.props.children ?? ''),
      )
      .join('');

    expect(css).toContain('.dbc-grip:focus:not(:focus-visible)');
    // The previously-covered controls are still in the suppression rule.
    expect(css).toContain('.dbc-hdrbtn:focus:not(:focus-visible)');
    expect(css).toContain('.dbc-hdrlink:focus:not(:focus-visible)');
    expect(css).toContain('.dbc-menuitem:focus:not(:focus-visible)');
  });

  it('should NOT render a per-column "+ New contact" button in any circle header', () => {
    const tree = renderWeb(makeProps());

    // "+ New contact" is now a single global control (beside search), never per
    // column, so no circle header carries a scoped add-contact button.
    const perColumnAdd = tree.root.findAll(
      (n) =>
        typeof n.props?.['aria-label'] === 'string' &&
        /^Add a new contact to /.test(n.props['aria-label']),
    );

    expect(perColumnAdd).toHaveLength(0);
  });

  it('should render a single GLOBAL "+ Friend" button beside search that opens new-contact', () => {
    const onNewContact = jest.fn();
    const tree = renderWeb(makeProps({ onNewContact }));

    const addButtons = byAria(tree, 'New friend');
    const friendButton = addButtons[0];

    // Exactly one global button, labelled "+ Friend", opening new-contact with NO
    // circle arg (its handler/behavior is unchanged from the old "+ New contact").
    expect(addButtons).toHaveLength(1);
    expect(friendButton.props.children).toBe('+ Friend');

    act(() => {
      friendButton.props.onClick(fakeDragEvent());
    });

    expect(onNewContact).toHaveBeenCalledTimes(1);
    expect(onNewContact).toHaveBeenCalledWith();
  });

  it('should render a single GLOBAL "+ Circle" button beside search that opens the create-circle flow', () => {
    const onNewCircle = jest.fn();
    const tree = renderWeb(makeProps({ onNewCircle }));

    const addCircleButtons = byAria(tree, 'Add circle');
    const circleButton = addCircleButtons[0];

    // Exactly one global button, labelled "+ Circle", opening the shared
    // create-circle flow (`/new-circle`) with NO args.
    expect(addCircleButtons).toHaveLength(1);
    expect(circleButton.props.children).toBe('+ Circle');

    act(() => {
      circleButton.props.onClick(fakeDragEvent());
    });

    expect(onNewCircle).toHaveBeenCalledTimes(1);
    expect(onNewCircle).toHaveBeenCalledWith();
  });

  it('should show "No Rhythm" and hide Message all for a real circle with no members', () => {
    const tree = renderWeb(makeProps());

    // Network has 0 members and 0 cadence: rhythm reads "No Rhythm" but the
    // "Message all" broadcast is hidden (mirrors the native count>0 rule).
    const rhythm = byAria(tree, 'Change reach-out rhythm for Network')[0];
    const messageAll = byAria(tree, 'Message everyone in Network');

    // No-rhythm reads as plain text with no bell (the bell only prefixes an
    // actual cadence interval).
    expect(rhythm.props.children).toBe('No Rhythm');
    expect(svgPaths(rhythm)).toHaveLength(0);
    expect(messageAll).toHaveLength(0);
  });

  it('should render one illustrative SAMPLE card when the board has no real people', () => {
    // An empty board (e.g. after the user skips connecting every onboarding
    // source): every circle bucket is empty and the intake "New" inbox is hidden.
    const tree = renderWeb(
      makeProps({
        order: ['inner', 'close', 'network'],
        byCircle: { inner: [], close: [], network: [] },
        counts: { inner: 0, close: 0, network: 0 },
      }),
    );

    const sampleCards = byAria(tree, SAMPLE_CARD_LABEL);
    const sampleCard = sampleCards[0];

    // Exactly one sample card renders, and it is DRAGGABLE so the user can try
    // the demo — but its drop is non-persistent (asserted separately below).
    expect(sampleCards).toHaveLength(1);
    expect(sampleCard.props.draggable).toBe(true);
    expect(typeof sampleCard.props.onDragStart).toBe('function');
    expect(typeof sampleCard.props.onDragEnd).toBe('function');
  });

  it('should let the SAMPLE card be dragged between circles WITHOUT persisting (no onMove)', () => {
    const onMove = jest.fn();
    const tree = renderWeb(
      makeProps({
        order: ['inner', 'close', 'network'],
        byCircle: { inner: [], close: [], network: [] },
        counts: { inner: 0, close: 0, network: 0 },
        onMove,
      }),
    );

    const sampleCard = byAria(tree, SAMPLE_CARD_LABEL)[0];
    // The sample rests in "Close" (the preferred demo circle); drop it into a
    // DIFFERENT real circle so the move would be valid for a real card.
    const networkColumn = byAria(tree, 'Network circle')[0];

    act(() => {
      sampleCard.props.onDragStart(fakeDragEvent());
    });
    act(() => {
      networkColumn.props.onDrop(fakeDragEvent());
    });

    // It settles into the target column purely visually — it is NEVER written to
    // the DB, so the repository move (`onMove`) must not fire for the sample.
    expect(onMove).not.toHaveBeenCalled();
    // And it is still the single illustrative sample card afterward.
    expect(byAria(tree, SAMPLE_CARD_LABEL)).toHaveLength(1);
  });

  it('should render the single centered banner without the removed body helper line or a Got it button', () => {
    const tree = renderWeb(emptyBoardProps());

    const instructions = byAria(tree, 'How to move contacts between circles');
    const body = byText(tree, CIRCLES_DRAG_DEMO_BODY);
    const gotIt = byAria(tree, 'Got it');

    // One centered banner renders; the second (lower) helper line and the manual
    // "Got it" dismiss are gone — the banner self-advances.
    expect(instructions).toHaveLength(1);
    expect(body).toHaveLength(0);
    expect(gotIt).toHaveLength(0);
  });

  it('should show the gliding caption in the centered banner, then switch to "Try it now" once the glide completes', () => {
    // Give the sample overlay a WAAPI mock whose `onfinish` we can fire, so we can
    // drive the gliding → "Try it now" transition without a real animation clock.
    const fakeAnimation: { cancel: jest.Mock; onfinish: (() => void) | null } = {
      cancel: jest.fn(),
      onfinish: null,
    };
    const sampleNodeMock = { animate: jest.fn(() => fakeAnimation) };
    const createNodeMock = (el: ReactElement) =>
      (el.props as { className?: string }).className === 'dbc-sample' ? sampleNodeMock : null;

    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<CirclesBoardWeb {...emptyBoardProps()} />, { createNodeMock });
    });

    // Mid-glide: the centered banner shows the drag caption; the CTA is absent.
    expect(sampleNodeMock.animate).toHaveBeenCalledTimes(1);
    expect(byText(tree, CIRCLES_DRAG_DEMO_CAPTION).length).toBeGreaterThan(0);
    expect(byText(tree, SAMPLE_TRY_HEADING)).toHaveLength(0);

    // The 3 glide runs finish (WAAPI `onfinish`) → banner flips to "Try it now".
    act(() => {
      fakeAnimation.onfinish?.();
    });

    expect(byText(tree, SAMPLE_TRY_HEADING).length).toBeGreaterThan(0);
    expect(byText(tree, CIRCLES_DRAG_DEMO_CAPTION)).toHaveLength(0);
  });

  it('should show the success copy + "Next, add your contacts." button once the user drags the sample card', () => {
    const onMove = jest.fn();
    const tree = renderWeb(emptyBoardProps({ onMove }));

    const sampleCard = byAria(tree, SAMPLE_CARD_LABEL)[0];
    const networkColumn = byAria(tree, 'Network circle')[0];

    // Before trying, the success copy + button are absent.
    expect(byText(tree, SAMPLE_SUCCESS_HEADING)).toHaveLength(0);
    expect(byAria(tree, SAMPLE_ADD_CONTACTS_LABEL)).toHaveLength(0);

    act(() => {
      sampleCard.props.onDragStart(fakeDragEvent());
    });
    act(() => {
      networkColumn.props.onDrop(fakeDragEvent());
    });

    // After a sample drag/drop, the banner shows the success state + button.
    expect(byText(tree, SAMPLE_SUCCESS_HEADING).length).toBeGreaterThan(0);
    expect(byAria(tree, SAMPLE_ADD_CONTACTS_LABEL)).toHaveLength(1);
    // Still non-persistent — the drag never records a real move.
    expect(onMove).not.toHaveBeenCalled();
  });

  it('should navigate to connections when the success "Next, add your contacts." button is clicked', () => {
    const onAddContacts = jest.fn();
    const tree = renderWeb(emptyBoardProps({ onAddContacts }));

    const sampleCard = byAria(tree, SAMPLE_CARD_LABEL)[0];
    const networkColumn = byAria(tree, 'Network circle')[0];

    act(() => {
      sampleCard.props.onDragStart(fakeDragEvent());
    });
    act(() => {
      networkColumn.props.onDrop(fakeDragEvent());
    });

    const addContacts = byAria(tree, SAMPLE_ADD_CONTACTS_LABEL)[0];

    act(() => {
      addContacts.props.onClick();
    });

    // The board delegates connections navigation to the screen (which pushes
    // `/onboarding/connect-sources`), exactly like the other board CTAs.
    expect(onAddContacts).toHaveBeenCalledTimes(1);
  });

  it('should NOT render empty-board instructions when the board has real people', () => {
    const tree = renderWeb(makeProps());

    const instructions = byAria(tree, 'How to move contacts between circles');

    expect(instructions).toHaveLength(0);
  });

  it('should render Previous/Next circle chevrons that page the column row one circle at a time', () => {
    // Feed the column-scroll node a mock so it reports overflow (scrollWidth >
    // clientWidth) at the start (scrollLeft 0) — Next enabled, Previous disabled —
    // and can record the `scrollBy` paging call.
    const scrollMock = {
      scrollBy: jest.fn(),
      scrollLeft: 0,
      clientWidth: 500,
      scrollWidth: 1500,
      querySelector: () => ({ getBoundingClientRect: () => ({ width: 300 }) }),
    };
    const createNodeMock = (el: ReactElement) =>
      (el.props as { 'data-testid'?: string })['data-testid'] === CIRCLES_COLUMN_SCROLL_TESTID
        ? scrollMock
        : null;

    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<CirclesBoardWeb {...makeProps()} />, { createNodeMock });
    });

    const prev = byAria(tree, 'Previous circle')[0];
    const next = byAria(tree, 'Next circle')[0];

    // Both chevrons render with their a11y labels; at the start Next is active and
    // Previous is disabled (no wrap).
    expect(prev).toBeDefined();
    expect(next).toBeDefined();
    expect(next.props.disabled).toBe(false);
    expect(prev.props.disabled).toBe(true);

    act(() => {
      next.props.onClick();
    });

    // Advances exactly one column pitch: measured column width (300) + gap (14).
    expect(scrollMock.scrollBy).toHaveBeenCalledWith({ left: 314, behavior: 'smooth' });
  });

  it('should NOT render the SAMPLE card when the board has real people', () => {
    const tree = renderWeb(makeProps());

    const sampleCards = byAria(tree, SAMPLE_CARD_LABEL);

    expect(sampleCards).toHaveLength(0);
  });

  it('should wrap the empty-state SAMPLE card in an animated glide overlay so it switches circles', () => {
    const tree = renderWeb(
      makeProps({
        order: ['inner', 'close', 'network'],
        byCircle: { inner: [], close: [], network: [] },
        counts: { inner: 0, close: 0, network: 0 },
      }),
    );

    const sampleCard = byAria(tree, SAMPLE_CARD_LABEL)[0];
    // The card rides in an absolutely-positioned overlay carrying the glide
    // animation class, so it can travel between columns without being clipped by
    // any column's own overflow. Exactly one such overlay exists on an empty board.
    const glideOverlays = tree.root.findAll((n) => n.props?.className === 'dbc-sample');
    const glideStyle = glideOverlays[0].props.style as { position?: string; pointerEvents?: string };

    expect(sampleCard).toBeDefined();
    expect(glideOverlays).toHaveLength(1);
    expect(glideStyle.position).toBe('absolute');
    // The sample is now draggable (try-the-demo), so the overlay must receive
    // pointer events rather than ignore them.
    expect(glideStyle.pointerEvents).toBe('auto');
  });

  it('should resolve a POSITIVE glide distance even when the columns cannot be measured', () => {
    // On a freshly-mounted / DOM-less board the live measurement is unavailable
    // (or collapses to ~0). The card must still travel a full column pitch — it
    // can never animate 0 → 0 (the bug that left it "just sitting there").
    const fromZero = resolveSampleTravel(0);
    const fromTiny = resolveSampleTravel(0.4);
    const fromNaN = resolveSampleTravel(Number.NaN);

    expect(fromZero).toBe(SAMPLE_TRAVEL_FALLBACK);
    expect(fromZero).toBeGreaterThan(0);
    expect(fromTiny).toBe(SAMPLE_TRAVEL_FALLBACK);
    expect(fromNaN).toBe(SAMPLE_TRAVEL_FALLBACK);
  });

  it('should keep a real measured pitch (either direction) as the glide distance', () => {
    const rightward = resolveSampleTravel(302);
    const leftward = resolveSampleTravel(-302);

    // A genuine measurement is used verbatim, preserving its sign so the card
    // glides toward whichever adjacent column it actually sits beside.
    expect(rightward).toBe(302);
    expect(leftward).toBe(-302);
  });

  it('should build CONCRETE-px WAAPI keyframes with a non-zero translate (never a CSS var)', () => {
    // The glide is driven by the Web Animations API with baked pixel values, NOT
    // a `var()` inside `@keyframes` (which Chromium/Electron won't interpolate),
    // so the transform reliably animates in the desktop shell.
    const keyframes = sampleGlideKeyframes(302);
    const transforms = keyframes.map((k) => String(k.transform));
    const awayFrames = transforms.filter((t) => t === 'translateX(302px)');
    const usesCssVar = transforms.some((t) => t.includes('var('));

    expect(keyframes).toHaveLength(6);
    expect(awayFrames.length).toBeGreaterThan(0);
    expect(transforms[0]).toBe('translateX(0px)');
    expect(usesCssVar).toBe(false);
  });

  it('should NOT render rhythm or Message all on the intake "New" circle header', () => {
    const tree = renderWeb(makeProps());

    // The intake inbox is source-only: no reach-out rhythm and no broadcast.
    const rhythm = byAria(tree, 'Change reach-out rhythm for New');
    const messageAll = byAria(tree, 'Message everyone in New');

    expect(rhythm).toHaveLength(0);
    expect(messageAll).toHaveLength(0);
  });

  it('should render the A–Z / Last contacted sort control with the active field arrowed', () => {
    // Default sort is name-ascending → the "A–Z" chip is active and arrowed (↑),
    // "Last contacted" is inactive (no arrow).
    const tree = renderWeb(makeProps());

    const azChip = tree.root.find(
      (n) =>
        typeof n.props?.['aria-label'] === 'string' && /^Sort by A–Z/.test(n.props['aria-label']),
    );
    const recentChip = tree.root.find(
      (n) => n.props?.['aria-label'] === 'Sort by Last contacted',
    );

    expect(azChip.props['aria-pressed']).toBe(true);
    expect(azChip.props.children).toBe('A–Z ↑');
    expect(recentChip.props['aria-pressed']).toBe(false);
    expect(recentChip.props.children).toBe('Last contacted');
  });

  it('should show the descending arrow when the active sort is descending', () => {
    const tree = renderWeb(makeProps({ sort: { field: 'name', direction: 'desc' } }));

    const azChip = tree.root.find(
      (n) =>
        typeof n.props?.['aria-label'] === 'string' && /^Sort by A–Z/.test(n.props['aria-label']),
    );

    expect(azChip.props.children).toBe('A–Z ↓');
  });

  it('should call onSelectSortField with the tapped field (switch other, reverse active)', () => {
    const onSelectSortField = jest.fn();
    const tree = renderWeb(makeProps({ onSelectSortField }));

    const azChip = tree.root.find(
      (n) =>
        typeof n.props?.['aria-label'] === 'string' && /^Sort by A–Z/.test(n.props['aria-label']),
    );
    const recentChip = tree.root.find(
      (n) => n.props?.['aria-label'] === 'Sort by Last contacted',
    );

    act(() => {
      recentChip.props.onClick();
    });
    act(() => {
      azChip.props.onClick();
    });

    // The board just reports the tapped FIELD; the screen decides switch-vs-flip
    // + persistence (unit-tested in circle-member-sort).
    expect(onSelectSortField).toHaveBeenNthCalledWith(1, 'recent');
    expect(onSelectSortField).toHaveBeenNthCalledWith(2, 'name');
  });

  it('should fill an overdue person\u2019s card with a SOLID circle-color tint (not a wash)', () => {
    // Ada (inner) is overdue: 120 days since the anchor on a 90-day interval.
    // Alan (close), "added 26 days ago" on a 90-day interval, is in rhythm.
    const tree = renderWeb(
      makeProps({
        byCircle: {
          new: [],
          inner: [makePerson('a', 'Ada Lovelace', 'inner', { lastContactDays: 120, intervalDays: 90 })],
          close: [makePerson('b', 'Alan Turing', 'close', { lastContactDays: 26, intervalDays: 90 })],
          network: [],
        },
        counts: { new: 0, inner: 1, close: 1, network: 0 },
      }),
    );

    const overdueCard = byAria(tree, 'Open Ada Lovelace')[0];
    const healthyCard = byAria(tree, 'Open Alan Turing')[0];
    const overdueBg = (overdueCard.props.style as { background?: string }).background;
    const healthyBg = (healthyCard.props.style as { background?: string }).background;

    // Overdue → SOLID (opaque hex) light-mode blend of the inner ring color over
    // the surface; healthy → normal surface, untinted.
    const expectedTint = overdueCardTint(circleColors.inner.color, BrightColors.surface, false);
    expect(expectedTint.startsWith('#')).toBe(true);
    expect(overdueBg).toBe(expectedTint);
    expect(healthyBg).toBe(BrightColors.surface);
  });
});

describe('CirclesBoard (web) — combined search results overlay', () => {
  const makeHit = (over: Partial<MessagesSearchResult['hits'][number]> = {}) => ({
    personId: 'a',
    personName: 'Ada Lovelace',
    handle: '+16045551234',
    chatId: 100,
    isGroup: false,
    chatName: null,
    snippet: 'grab coffee tomorrow',
    matchCount: 1,
    date: '2026-01-01T00:00:00Z',
    macSeconds: 1000,
    messageRowId: 1,
    ...over,
  });

  const typeQuery = (tree: TestRenderer.ReactTestRenderer, value: string) => {
    const input = byAria(tree, 'Search all contacts')[0];
    act(() => {
      input.props.onChange({ target: { value } });
    });
  };

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const flushSearch = async (tree: TestRenderer.ReactTestRenderer) => {
    await act(async () => {
      jest.advanceTimersByTime(300);
    });
    // Flush the resolved search promise + the resulting state update.
    await act(async () => {
      await Promise.resolve();
    });
    return tree;
  };

  /** The absolutely-positioned frosted backdrop layer that hosts the panel. */
  const overlayBackdrop = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance | undefined =>
    tree.root.findAll(
      (n) =>
        typeof n.props?.onClick === 'function' &&
        (n.props?.style as { position?: string; zIndex?: number })?.position === 'absolute' &&
        (n.props?.style as { zIndex?: number })?.zIndex === 30,
    )[0];

  it('should render a Messages section with a snippet hit that links to the friend and emphasizes the term', async () => {
    const onOpen = jest.fn();
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [makeHit()] }));
    const tree = renderWeb(makeProps({ onOpen, onSearchMessages }));

    typeQuery(tree, 'coffee');
    await flushSearch(tree);

    const section = byAria(tree, MESSAGES_RESULTS_LABEL)[0];
    const hitButton = byAria(tree, 'Open Ada Lovelace — message match')[0];
    const emphasized = tree.root.findAll((n) => n.type === 'strong' && n.props?.children === 'coffee');

    expect(section).toBeDefined();
    expect(onSearchMessages).toHaveBeenCalledWith('coffee');
    expect(emphasized.length).toBeGreaterThan(0);

    act(() => {
      hitButton.props.onClick();
    });

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0][0].id).toBe('a');
  });

  it('should float the results as a frosted OVERLAY over the columns (absolute, high z-index, blurred, does not reflow)', async () => {
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [makeHit()] }));
    const tree = renderWeb(makeProps({ onSearchMessages }));

    typeQuery(tree, 'coffee');
    await flushSearch(tree);

    const backdrop = overlayBackdrop(tree);
    const section = byAria(tree, MESSAGES_RESULTS_LABEL)[0];
    const backdropStyle = backdrop?.props.style as { position?: string; zIndex?: number };
    const panelStyle = section.props.style as {
      backdropFilter?: string;
      WebkitBackdropFilter?: string;
      background?: string;
      position?: string;
    };

    // The panel floats over the columns: its host layer is absolutely positioned
    // with a high z-index (it overlays, never reflows, the column row), and the
    // panel itself is frosted (translucent themed surface + both blur properties).
    expect(backdropStyle.position).toBe('absolute');
    expect(backdropStyle.zIndex).toBe(30);
    expect(panelStyle.backdropFilter).toContain('blur');
    expect(panelStyle.WebkitBackdropFilter).toContain('blur');
    // Semi-transparent (rgba) surface, not an opaque hex — so the columns show through.
    expect(panelStyle.background).toMatch(/^rgba\(/);
  });

  it('should theme the overlay for dark mode (dark translucent surface + dark color-scheme on the scroll list)', async () => {
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [makeHit()] }));
    const tree = renderWeb(
      makeProps({ isDark: true, colors: BrightDarkColors as Palette, onSearchMessages }),
    );

    typeQuery(tree, 'coffee');
    await flushSearch(tree);

    const section = byAria(tree, MESSAGES_RESULTS_LABEL)[0];
    const panelStyle = section.props.style as { background?: string };
    // The scrollable list under the panel header carries the shared dark-scrollbar
    // class AND a resolved `color-scheme`, so its scrollbar follows the app theme.
    const scrollList = section.findAll(
      (n) =>
        n.props?.className === 'dbc-scroll' &&
        (n.props?.style as { colorScheme?: string })?.colorScheme !== undefined,
    )[0];
    const scrollStyle = scrollList.props.style as { colorScheme?: string };

    // The frosted surface is derived from the DARK theme's `surface` token (not a
    // hardcoded palette / OS scheme), so the overlay follows the app's own theme.
    expect(panelStyle.background).toBe(withAlpha(BrightDarkColors.surface, 0.72));
    expect(scrollStyle.colorScheme).toBe('dark');
  });

  it('should use a light color-scheme + light-derived surface for the overlay in light mode', async () => {
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [makeHit()] }));
    const tree = renderWeb(makeProps({ isDark: false, onSearchMessages }));

    typeQuery(tree, 'coffee');
    await flushSearch(tree);

    const section = byAria(tree, MESSAGES_RESULTS_LABEL)[0];
    const panelStyle = section.props.style as { background?: string };
    const scrollList = section.findAll(
      (n) =>
        n.props?.className === 'dbc-scroll' &&
        (n.props?.style as { colorScheme?: string })?.colorScheme !== undefined,
    )[0];
    const scrollStyle = scrollList.props.style as { colorScheme?: string };

    expect(panelStyle.background).toBe(withAlpha(BrightColors.surface, 0.78));
    expect(scrollStyle.colorScheme).toBe('light');
  });

  it('should dismiss the overlay via its close (×) affordance WITHOUT clearing the query (columns keep full membership)', async () => {
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [makeHit()] }));
    const tree = renderWeb(makeProps({ onSearchMessages }));

    // "ada" drives the message overlay; the columns are NOT filtered by it.
    typeQuery(tree, 'ada');
    await flushSearch(tree);

    const closeButton = byAria(tree, MESSAGES_CLOSE_LABEL)[0];

    act(() => {
      closeButton.props.onClick(fakeDragEvent());
    });

    const overlayAfter = byAria(tree, MESSAGES_RESULTS_LABEL);
    const searchInput = byAria(tree, 'Search all contacts')[0];
    const adaCard = byAria(tree, 'Open Ada Lovelace');
    const alanCard = byAria(tree, 'Open Alan Turing');

    // Overlay is gone and the query is untouched (input still holds it). The
    // columns never filtered on the query, so BOTH people stay on the board.
    expect(overlayAfter).toHaveLength(0);
    expect(searchInput.props.value).toBe('ada');
    expect(adaCard.length).toBeGreaterThan(0);
    expect(alanCard.length).toBeGreaterThan(0);
  });

  it('should dismiss the overlay when clicking the backdrop OUTSIDE the panel', async () => {
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [makeHit()] }));
    const tree = renderWeb(makeProps({ onSearchMessages }));

    typeQuery(tree, 'coffee');
    await flushSearch(tree);

    const backdrop = overlayBackdrop(tree);

    act(() => {
      backdrop?.props.onClick(fakeDragEvent());
    });

    const overlayAfter = byAria(tree, MESSAGES_RESULTS_LABEL);

    expect(overlayAfter).toHaveLength(0);
  });

  it('should re-reveal a dismissed overlay once the query changes (typing again)', async () => {
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [makeHit()] }));
    const tree = renderWeb(makeProps({ onSearchMessages }));

    typeQuery(tree, 'coffee');
    await flushSearch(tree);
    act(() => {
      byAria(tree, MESSAGES_CLOSE_LABEL)[0].props.onClick(fakeDragEvent());
    });

    expect(byAria(tree, MESSAGES_RESULTS_LABEL)).toHaveLength(0);

    // A fresh keystroke resets the dismissed state and the search re-populates.
    typeQuery(tree, 'coffee time');
    await flushSearch(tree);

    expect(byAria(tree, MESSAGES_RESULTS_LABEL).length).toBeGreaterThan(0);
  });

  it('should convert a hex surface token to a translucent rgba and pass others through unchanged', () => {
    const fromWhite = withAlpha('#FFFFFF', 0.78);
    const fromShort = withAlpha('#000', 0.5);
    const passthrough = withAlpha('rgba(0,0,0,0.1)', 0.5);

    expect(fromWhite).toBe('rgba(255, 255, 255, 0.78)');
    expect(fromShort).toBe('rgba(0, 0, 0, 0.5)');
    expect(passthrough).toBe('rgba(0,0,0,0.1)');
  });

  it('should expose accessible labels on the overlay panel and its close affordance', async () => {
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [makeHit()] }));
    const tree = renderWeb(makeProps({ onSearchMessages }));

    typeQuery(tree, 'coffee');
    await flushSearch(tree);

    const section = byAria(tree, MESSAGES_RESULTS_LABEL);
    const closeButton = byAria(tree, MESSAGES_CLOSE_LABEL)[0];

    // A11y: the floating results region is a labelled section and the dismiss
    // control is an accessibly-labelled button (this suite renders via
    // react-test-renderer with no DOM container, so a jest-axe pass isn't
    // applicable here — labels are asserted structurally instead).
    expect(section).toHaveLength(1);
    expect(closeButton.props.type).toBe('button');
    expect(closeButton.props['aria-label']).toBe(MESSAGES_CLOSE_LABEL);
  });

  it('should mark a group-chat hit with a Group label carrying the chat name', async () => {
    const onSearchMessages = jest.fn(async () => ({
      available: true,
      hits: [makeHit({ isGroup: true, chatName: 'Weekend Trip', messageRowId: 2 })],
    }));
    const tree = renderWeb(makeProps({ onSearchMessages }));

    typeQuery(tree, 'coffee');
    await flushSearch(tree);

    const groupPill = byText(tree, 'Group · Weekend Trip');

    expect(groupPill.length).toBeGreaterThan(0);
  });

  it('should NOT render the Messages section when the query is empty', async () => {
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [makeHit()] }));
    const tree = renderWeb(makeProps({ onSearchMessages }));

    await flushSearch(tree);

    const section = byAria(tree, MESSAGES_RESULTS_LABEL);

    expect(section).toHaveLength(0);
    expect(onSearchMessages).not.toHaveBeenCalled();
  });

  it('should keep columns at FULL membership while a query is active, and still show the overlay', async () => {
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [makeHit()] }));
    const tree = renderWeb(makeProps({ onSearchMessages }));

    // "ada" drives the search overlay but must NOT filter the circle columns.
    typeQuery(tree, 'ada');
    await flushSearch(tree);

    const overlay = byAria(tree, MESSAGES_RESULTS_LABEL);
    const adaCard = byAria(tree, 'Open Ada Lovelace');
    const alanCard = byAria(tree, 'Open Alan Turing');

    // The overlay appears on query as before, and the columns keep their full
    // membership: BOTH the name-matching (Ada) and non-matching (Alan) cards
    // remain on the board — the query no longer filters the columns.
    expect(overlay.length).toBeGreaterThan(0);
    expect(adaCard.length).toBeGreaterThan(0);
    expect(alanCard.length).toBeGreaterThan(0);
  });

  it('should surface a name-matching CONTACT in the overlay and open the profile on activation', async () => {
    const onOpen = jest.fn();
    // No message hits come back — the overlay is driven purely by the contact match,
    // proving contacts alone are enough to float the panel (no bridge needed).
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [] }));
    const tree = renderWeb(makeProps({ onOpen, onSearchMessages }));

    typeQuery(tree, 'ada');
    await flushSearch(tree);

    const section = byAria(tree, MESSAGES_RESULTS_LABEL)[0];
    const contactRow = byAria(tree, 'Open Ada Lovelace — contact')[0];
    const alanContact = byAria(tree, 'Open Alan Turing — contact');

    // The overlay shows Ada as a matching contact; Alan (no name match) is absent.
    expect(section).toBeDefined();
    expect(contactRow).toBeDefined();
    expect(alanContact).toHaveLength(0);

    act(() => {
      contactRow.props.onClick();
    });

    // Activating the contact row opens the SAME profile the column cards / message
    // hits open (via `onOpen`).
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0][0].id).toBe('a');
  });

  it('should match a contact on phone / email values riding on the board props', async () => {
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [] }));
    const tree = renderWeb(
      makeProps({
        byCircle: {
          new: [],
          inner: [makePerson('a', 'Ada Lovelace', 'inner', { phone: '+1-604-555-0199' })],
          close: [makePerson('b', 'Alan Turing', 'close', { email: 'alan@bletchley.uk' })],
          network: [],
        },
        counts: { new: 0, inner: 1, close: 1, network: 0 },
        onSearchMessages,
      }),
    );

    // "0199" matches Ada's phone only (no name match), "bletchley" matches Alan's email.
    typeQuery(tree, '0199');
    await flushSearch(tree);

    const adaByPhone = byAria(tree, 'Open Ada Lovelace — contact');
    const alanByPhoneQuery = byAria(tree, 'Open Alan Turing — contact');

    expect(adaByPhone.length).toBeGreaterThan(0);
    expect(alanByPhoneQuery).toHaveLength(0);

    typeQuery(tree, 'bletchley');
    await flushSearch(tree);

    const alanByEmail = byAria(tree, 'Open Alan Turing — contact');

    expect(alanByEmail.length).toBeGreaterThan(0);
  });

  it('should match a contact on a family member name or relationship label via familyByPerson', async () => {
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [] }));
    const tree = renderWeb(
      makeProps({
        byCircle: {
          new: [],
          inner: [makePerson('a', 'Ada Lovelace', 'inner')],
          close: [makePerson('b', 'Alan Turing', 'close')],
          network: [],
        },
        counts: { new: 0, inner: 1, close: 1, network: 0 },
        // Ada's family: a kid "Byron" (Child) — neither string rides on her Person row.
        familyByPerson: new Map([['a', ['Byron', 'Child']]]),
        onSearchMessages,
      }),
    );

    // Searching the family member's NAME surfaces Ada (and not Alan, who has no such family).
    typeQuery(tree, 'byron');
    await flushSearch(tree);

    const adaByFamilyName = byAria(tree, 'Open Ada Lovelace — contact');
    const alanByFamilyName = byAria(tree, 'Open Alan Turing — contact');

    expect(adaByFamilyName.length).toBeGreaterThan(0);
    expect(alanByFamilyName).toHaveLength(0);

    // Searching the relationship LABEL likewise surfaces her.
    typeQuery(tree, 'child');
    await flushSearch(tree);

    const adaByRelationship = byAria(tree, 'Open Ada Lovelace — contact');

    expect(adaByRelationship.length).toBeGreaterThan(0);
  });

  it('should require EVERY query term to match a contact (token-aware AND — no bare person term)', async () => {
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [] }));
    const tree = renderWeb(
      makeProps({
        byCircle: {
          new: [],
          inner: [makePerson('j', 'Joel Ramirez', 'inner')],
          close: [makePerson('a', 'Ada Lovelace', 'close')],
          network: [],
        },
        counts: { new: 0, inner: 1, close: 1, network: 0 },
        onSearchMessages,
      }),
    );

    // A single term still lists Joel (his name contains it).
    typeQuery(tree, 'joel');
    await flushSearch(tree);

    const joelSingle = byAria(tree, 'Open Joel Ramirez — contact');

    expect(joelSingle.length).toBeGreaterThan(0);

    // "joel surf": "surf" appears in none of Joel's fields → the AND fails, so Joel is NOT listed as a
    // bare contact (the person term alone no longer surfaces him alongside an unrelated content term).
    typeQuery(tree, 'joel surf');
    await flushSearch(tree);

    const joelWithSurf = byAria(tree, 'Open Joel Ramirez — contact');

    expect(joelWithSurf).toHaveLength(0);
  });

  it('should match a contact when the terms span its name and phone (multi-field AND union)', async () => {
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [] }));
    const tree = renderWeb(
      makeProps({
        byCircle: {
          new: [],
          inner: [makePerson('a', 'Ada Lovelace', 'inner', { phone: '+1-604-555-0199' })],
          close: [],
          network: [],
        },
        counts: { new: 0, inner: 1, close: 0, network: 0 },
        onSearchMessages,
      }),
    );

    // "ada" hits her name, "0199" hits her phone — both terms land across the union of her fields.
    typeQuery(tree, 'ada 0199');
    await flushSearch(tree);

    const adaAcrossFields = byAria(tree, 'Open Ada Lovelace — contact');

    expect(adaAcrossFields.length).toBeGreaterThan(0);

    // A term present in NO field breaks the AND → no match.
    typeQuery(tree, 'ada 9999');
    await flushSearch(tree);

    const adaMissingTerm = byAria(tree, 'Open Ada Lovelace — contact');

    expect(adaMissingTerm).toHaveLength(0);
  });

  it('should emphasize each matched content term in a multi-term message snippet', async () => {
    const onSearchMessages = jest.fn(async () => ({
      available: true,
      hits: [makeHit({ snippet: 'surf trip to Canada' })],
    }));
    const tree = renderWeb(makeProps({ onSearchMessages }));

    typeQuery(tree, 'canada surf');
    await flushSearch(tree);

    const emphasized = tree.root
      .findAll((n) => n.type === 'strong')
      .map((n) => n.props?.children);

    // The whole multi-word query threads through to the bridge, and BOTH content terms are emphasized.
    expect(onSearchMessages).toHaveBeenCalledWith('canada surf');
    expect(emphasized).toEqual(expect.arrayContaining(['surf', 'Canada']));
  });

  it('should NOT render the removed big "Messages" header when only contacts match', async () => {
    // A contacts-only result (query matches a name, no message hits): there must be
    // NO "Messages" text at all — the always-present big header is gone, and the
    // Messages caption only renders when there ARE message hits.
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [] }));
    const tree = renderWeb(makeProps({ onSearchMessages }));

    typeQuery(tree, 'ada');
    await flushSearch(tree);

    const contactRow = byAria(tree, 'Open Ada Lovelace — contact');
    const messagesText = byText(tree, RESULTS_MESSAGES_CAPTION);
    const contactsCaption = byText(tree, RESULTS_CONTACTS_CAPTION);

    // The overlay is up (contact present) but carries no "Messages" title/caption;
    // the subtle "Contacts" caption is shown instead.
    expect(contactRow.length).toBeGreaterThan(0);
    expect(messagesText).toHaveLength(0);
    expect(contactsCaption.length).toBeGreaterThan(0);
  });

  it('should render matching contacts ABOVE message hits in the combined list', async () => {
    // "ada" matches Ada by name (contact) AND returns a message hit for Ada.
    const onSearchMessages = jest.fn(async () => ({ available: true, hits: [makeHit()] }));
    const tree = renderWeb(makeProps({ onSearchMessages }));

    typeQuery(tree, 'ada');
    await flushSearch(tree);

    const section = byAria(tree, MESSAGES_RESULTS_LABEL)[0];
    // `findAll` walks the tree in render (document) order, so the index of each
    // result row reflects its visual order in the panel.
    const rows = section.findAll(
      (n) =>
        typeof n.props?.['aria-label'] === 'string' &&
        /^Open .+ — (contact|message match)$/.test(n.props['aria-label']),
    );
    const contactIndex = rows.findIndex((r) =>
      (r.props['aria-label'] as string).endsWith('— contact'),
    );
    const messageIndex = rows.findIndex((r) =>
      (r.props['aria-label'] as string).endsWith('— message match'),
    );

    // Both groups render; the contact (most direct match) comes first.
    expect(contactIndex).toBeGreaterThanOrEqual(0);
    expect(messageIndex).toBeGreaterThan(contactIndex);
  });

  // --- lazy loading / infinite scroll -------------------------------------------------------------

  /** The absolutely-positioned, theme-scoped scrollable results list inside the overlay panel. */
  const resultsScrollList = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
    tree.root.findAll(
      (n) =>
        n.props?.className === 'dbc-scroll' &&
        (n.props?.style as { colorScheme?: string })?.colorScheme !== undefined,
    )[0];

  /** Drive the results list's scroll handler with synthetic geometry (near / far from the bottom). */
  const scrollResults = (
    tree: TestRenderer.ReactTestRenderer,
    metrics: { scrollTop: number; scrollHeight: number; clientHeight: number },
  ) => {
    const list = resultsScrollList(tree);
    act(() => {
      list.props.onScroll({ currentTarget: metrics });
    });
  };

  const NEAR_BOTTOM = { scrollTop: 900, scrollHeight: 1000, clientHeight: 100 };
  const FAR_FROM_BOTTOM = { scrollTop: 0, scrollHeight: 1000, clientHeight: 100 };

  /** Flush an in-flight (non-debounced) load-more promise + its resulting state update. */
  const flushLoadMore = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  /** All rendered message-hit rows (by their `— message match` aria-label suffix). */
  const messageRows = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
    tree.root.findAll(
      (n) =>
        typeof n.props?.['aria-label'] === 'string' &&
        /— message match$/.test(n.props['aria-label'] as string),
    );

  it('should append the next page of message hits when the user scrolls near the bottom', async () => {
    const onSearchMessages = jest
      .fn()
      .mockResolvedValueOnce({
        available: true,
        hits: [makeHit({ messageRowId: 1, personName: 'Ada Lovelace', personId: 'a' })],
        nextCursor: 700,
        hasMore: true,
      })
      .mockResolvedValueOnce({
        available: true,
        hits: [makeHit({ messageRowId: 2, personName: 'Alan Turing', personId: 'b' })],
        nextCursor: null,
        hasMore: false,
      });
    const tree = renderWeb(makeProps({ onSearchMessages }));

    typeQuery(tree, 'coffee');
    await flushSearch(tree);

    // First page: exactly one hit, and no next page has been requested yet.
    expect(messageRows(tree)).toHaveLength(1);
    expect(onSearchMessages).toHaveBeenCalledTimes(1);

    scrollResults(tree, NEAR_BOTTOM);
    await flushLoadMore();

    // The older page is fetched via the recency cursor and APPENDED below the first page (stable
    // recency order), so both hits now show.
    expect(onSearchMessages).toHaveBeenNthCalledWith(2, 'coffee', { beforeMacSeconds: 700 });
    expect(messageRows(tree)).toHaveLength(2);
    const labels = messageRows(tree).map((r) => r.props['aria-label']);
    expect(labels).toContain('Open Ada Lovelace — message match');
    expect(labels).toContain('Open Alan Turing — message match');
  });

  it('should show a themed loading row while an older page is being fetched', async () => {
    let resolveSecond: ((r: MessagesSearchResult) => void) | undefined;
    const onSearchMessages = jest
      .fn()
      .mockResolvedValueOnce({
        available: true,
        hits: [makeHit({ messageRowId: 1 })],
        nextCursor: 700,
        hasMore: true,
      })
      .mockImplementationOnce(
        () =>
          new Promise<MessagesSearchResult>((resolve) => {
            resolveSecond = resolve;
          }),
      );
    const tree = renderWeb(makeProps({ onSearchMessages }));

    typeQuery(tree, 'coffee');
    await flushSearch(tree);

    // No loading row before paging.
    expect(byAria(tree, RESULTS_LOADING_MORE_LABEL)).toHaveLength(0);

    scrollResults(tree, NEAR_BOTTOM);

    // The next-page fetch is in flight (pending promise) → the loading row is shown.
    const loadingRow = byAria(tree, RESULTS_LOADING_MORE_LABEL);
    expect(loadingRow.length).toBeGreaterThan(0);
    expect(loadingRow[0].props.role).toBe('status');

    // Resolve it to keep the test clean.
    await act(async () => {
      resolveSecond?.({ available: true, hits: [], nextCursor: null, hasMore: false });
    });
  });

  it('should stop paging (no fetch, end-cap shown) once hasMore is false', async () => {
    const onSearchMessages = jest.fn(async () => ({
      available: true,
      hits: [makeHit()],
      nextCursor: null,
      hasMore: false,
    }));
    const tree = renderWeb(makeProps({ onSearchMessages }));

    typeQuery(tree, 'coffee');
    await flushSearch(tree);

    // The exhausted end-cap is shown, and there is no loading row.
    const endCap = byText(tree, RESULTS_END_LABEL);
    expect(endCap.length).toBeGreaterThan(0);
    expect(byAria(tree, RESULTS_LOADING_MORE_LABEL)).toHaveLength(0);

    scrollResults(tree, NEAR_BOTTOM);
    await flushLoadMore();

    // Scrolling to the bottom never triggers another fetch when there's nothing more.
    expect(onSearchMessages).toHaveBeenCalledTimes(1);
    expect(messageRows(tree)).toHaveLength(1);
  });

  it('should NOT fetch a page while still far from the bottom of the list', async () => {
    const onSearchMessages = jest.fn(async () => ({
      available: true,
      hits: [makeHit()],
      nextCursor: 700,
      hasMore: true,
    }));
    const tree = renderWeb(makeProps({ onSearchMessages }));

    typeQuery(tree, 'coffee');
    await flushSearch(tree);

    scrollResults(tree, FAR_FROM_BOTTOM);
    await flushLoadMore();

    // A scroll that isn't near the bottom leaves the first page untouched (only the initial search ran).
    expect(onSearchMessages).toHaveBeenCalledTimes(1);
    expect(messageRows(tree)).toHaveLength(1);
  });

  it('should reset pagination (replace, not append) when the query changes', async () => {
    const onSearchMessages = jest
      .fn()
      .mockResolvedValueOnce({
        available: true,
        hits: [makeHit({ messageRowId: 1, personName: 'Ada Lovelace', personId: 'a' })],
        nextCursor: 700,
        hasMore: true,
      })
      .mockResolvedValueOnce({
        available: true,
        hits: [makeHit({ messageRowId: 2, personName: 'Alan Turing', personId: 'b' })],
        nextCursor: null,
        hasMore: false,
      })
      .mockResolvedValueOnce({
        available: true,
        hits: [makeHit({ messageRowId: 3, personName: 'Grace Hopper', personId: 'a' })],
        nextCursor: null,
        hasMore: false,
      });
    const tree = renderWeb(makeProps({ onSearchMessages }));

    // Page + append on the first query.
    typeQuery(tree, 'coffee');
    await flushSearch(tree);
    scrollResults(tree, NEAR_BOTTOM);
    await flushLoadMore();
    expect(messageRows(tree)).toHaveLength(2);

    // A new query resets the accumulated pages: the fresh first page REPLACES them (no leftover hits
    // from the previous query, no appending onto stale results).
    typeQuery(tree, 'coffee break');
    await flushSearch(tree);

    const labels = messageRows(tree).map((r) => r.props['aria-label']);
    expect(messageRows(tree)).toHaveLength(1);
    expect(labels).toEqual(['Open Grace Hopper — message match']);
  });
});

describe('CirclesBoard (web) — column grouping (visual, web-only)', () => {
  const STORAGE_KEY = 'dunbar.circles.columnGroups';

  // A minimal in-memory localStorage stand-in installed on `window` for these
  // tests (the RN test env has no DOM storage). The grouping preference is
  // web-only and lives here — never in the synced DB — so mocking it is enough.
  let store: Map<string, string>;
  let originalWindow: unknown;

  const makeStorage = (s: Map<string, string>) => ({
    getItem: (key: string): string | null => (s.has(key) ? (s.get(key) as string) : null),
    setItem: (key: string, value: string): void => {
      s.set(key, String(value));
    },
    removeItem: (key: string): void => {
      s.delete(key);
    },
    clear: (): void => s.clear(),
    key: (): string | null => null,
    length: 0,
  });

  beforeEach(() => {
    store = new Map();
    originalWindow = (globalThis as { window?: unknown }).window;
    const win = (originalWindow as Record<string, unknown> | undefined) ?? {};
    (win as Record<string, unknown>).localStorage = makeStorage(store);
    (globalThis as { window?: unknown }).window = win;
    (renameCircle as jest.Mock).mockClear();
    (deleteCircle as jest.Mock).mockClear();
  });

  afterEach(() => {
    const win = originalWindow as Record<string, unknown> | undefined;
    if (win && 'localStorage' in win) delete win.localStorage;
    (globalThis as { window?: unknown }).window = originalWindow;
  });

  // All slot wrappers (one per column position); a grouped slot's wrapper holds
  // more than one circle <section>.
  const colWrappers = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
    tree.root.findAll((n) => n.props?.className === 'dbc-col');

  // The slot wrapper whose subtree contains every one of the given circle labels.
  const wrapperWith = (
    tree: TestRenderer.ReactTestRenderer,
    ...labels: string[]
  ): ReactTestInstance | undefined =>
    colWrappers(tree).find((w) =>
      labels.every((l) => w.findAll((n) => n.props?.['aria-label'] === `${l} circle`).length > 0),
    );

  const openCardsIn = (wrapper: ReactTestInstance): string[] =>
    wrapper
      .findAll((n) => typeof n.props?.['aria-label'] === 'string' && n.props['aria-label'].startsWith('Open '))
      .map((n) => n.props['aria-label'] as string);

  // Drag `sourceLabel`'s header group-handle and drop it onto `targetLabel`'s
  // column slot — the GROUP gesture (distinct from a person-card drag).
  const groupInto = (
    tree: TestRenderer.ReactTestRenderer,
    sourceLabel: string,
    targetLabel: string,
  ): void => {
    const grip = byAria(tree, `Group ${sourceLabel} column with another`)[0];
    const targetWrapper = wrapperWith(tree, targetLabel);

    act(() => {
      grip.props.onDragStart(fakeDragEvent());
    });
    act(() => {
      targetWrapper?.props.onDrop(fakeDragEvent());
    });
  };

  // The horizontal scroll row — the row-background fallback that catches a header
  // drop landing OUTSIDE any column (the implicit undock target).
  const scrollRow = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
    tree.root.findAll((n) => n.props?.['data-testid'] === CIRCLES_COLUMN_SCROLL_TESTID)[0];

  // Start a header (group) drag, then drop it on the scroll-row background (NOT a
  // column) — the implicit "drop anywhere else = undock" gesture.
  const dropHeaderOutside = (tree: TestRenderer.ReactTestRenderer, sourceLabel: string): void => {
    const grip = byAria(tree, `Group ${sourceLabel} column with another`)[0];
    act(() => {
      grip.props.onDragStart(fakeDragEvent());
    });
    act(() => {
      scrollRow(tree).props.onDrop(fakeDragEvent());
    });
  };

  // Open a circle's header KEBAB (⋮) menu and return its rendered menu items.
  const openKebab = (tree: TestRenderer.ReactTestRenderer, label: string): void => {
    const kebab = byAria(tree, circleOptionsLabel(label))[0];
    act(() => {
      kebab.props.onClick(fakeDragEvent());
    });
  };

  // Click a menu item (by aria-label) inside an already-open kebab menu.
  const clickMenuItem = (tree: TestRenderer.ReactTestRenderer, ariaLabel: string): void => {
    act(() => {
      byAria(tree, ariaLabel)[0].props.onClick(fakeDragEvent());
    });
  };

  it('should stack two circles into one column slot — each keeping its header + people', () => {
    const onMove = jest.fn();
    const tree = renderWeb(makeProps({ onMove }));

    // Four standalone columns to start.
    expect(colWrappers(tree)).toHaveLength(4);

    groupInto(tree, 'Inner', 'Close');

    // One fewer slot: Inner + Close now SHARE a single column slot…
    const wrappers = colWrappers(tree);
    const shared = wrapperWith(tree, 'Inner', 'Close');
    expect(wrappers).toHaveLength(3);
    expect(shared).toBeDefined();

    // …with BOTH circles' headers and BOTH circles' people inside that one slot.
    const headersInShared = shared!.findAll(
      (n) => n.props?.['aria-label'] === 'Inner circle' || n.props?.['aria-label'] === 'Close circle',
    );
    const cards = openCardsIn(shared!);
    expect(headersInShared).toHaveLength(2);
    expect(cards).toContain('Open Ada Lovelace');
    expect(cards).toContain('Open Alan Turing');

    // Grouping is layout ONLY — it never fires the person-move commit.
    expect(onMove).not.toHaveBeenCalled();
  });

  it('should split a grouped column back into two standalone columns via the header kebab', () => {
    const tree = renderWeb(makeProps());

    groupInto(tree, 'Inner', 'Close');
    expect(colWrappers(tree)).toHaveLength(3);

    // Split now lives in the header kebab (⋮) menu, shown only while grouped.
    openKebab(tree, 'Inner');
    clickMenuItem(tree, 'Split Inner into its own column');

    // Back to four standalone slots; no slot holds both circles anymore.
    expect(colWrappers(tree)).toHaveLength(4);
    expect(wrapperWith(tree, 'Inner', 'Close')).toBeUndefined();
  });

  it('should keep each person in their ORIGINAL circle section after grouping (no reassignment)', () => {
    const onMove = jest.fn();
    const tree = renderWeb(makeProps({ onMove }));

    groupInto(tree, 'Inner', 'Close');

    // Ada stays inside the Inner section; Alan inside the Close section — the
    // stack is purely visual, so nobody changed circles.
    const innerSection = byAria(tree, 'Inner circle')[0];
    const closeSection = byAria(tree, 'Close circle')[0];
    const adaInInner = innerSection.findAll((n) => n.props?.['aria-label'] === 'Open Ada Lovelace');
    const alanInClose = closeSection.findAll((n) => n.props?.['aria-label'] === 'Open Alan Turing');
    const adaInClose = closeSection.findAll((n) => n.props?.['aria-label'] === 'Open Ada Lovelace');

    expect(adaInInner.length).toBeGreaterThan(0);
    expect(alanInClose.length).toBeGreaterThan(0);
    expect(adaInClose).toHaveLength(0);
    expect(onMove).not.toHaveBeenCalled();
  });

  it('should persist the grouping to localStorage and restore it on remount', () => {
    const tree = renderWeb(makeProps());

    groupInto(tree, 'Inner', 'Close');

    // Written to the web-only localStorage key (and to NO synced store).
    const raw = store.get(STORAGE_KEY);
    expect(raw).toBeDefined();
    const parsed = JSON.parse(raw as string) as string[][];
    expect(parsed).toHaveLength(1);
    expect(parsed[0].sort()).toEqual(['close', 'inner']);

    // A fresh mount (same persisted store) restores the grouping from localStorage.
    const remounted = renderWeb(makeProps());
    expect(wrapperWith(remounted, 'Inner', 'Close')).toBeDefined();
    expect(colWrappers(remounted)).toHaveLength(3);
  });

  it('should restore a saved grouping while IGNORING stale keys for deleted circles', () => {
    // A saved grouping referencing a circle key that no longer exists ("ghost").
    store.set(STORAGE_KEY, JSON.stringify([['inner', 'close', 'ghost']]));

    const tree = renderWeb(makeProps());

    // Inner + Close are restored together; the stale "ghost" key is dropped, so
    // the board still renders cleanly (New + [Inner/Close] + Network = 3 slots).
    expect(wrapperWith(tree, 'Inner', 'Close')).toBeDefined();
    expect(colWrappers(tree)).toHaveLength(3);
  });

  it('should ignore a saved group that has too few valid keys to survive', () => {
    // Only one valid key remains after pruning "ghost" → the group dissolves.
    store.set(STORAGE_KEY, JSON.stringify([['inner', 'ghost']]));

    const tree = renderWeb(makeProps());

    expect(wrapperWith(tree, 'Inner', 'Close')).toBeUndefined();
    expect(colWrappers(tree)).toHaveLength(4);
  });

  it('should STILL reassign a person via card drag between two grouped sections (gesture stays distinct)', () => {
    const onMove = jest.fn();
    const tree = renderWeb(makeProps({ onMove }));

    // Group Inner + Close into one slot, then drag Ada's CARD (not a header) onto
    // the Close section — the person-card reassignment must work exactly as before.
    groupInto(tree, 'Inner', 'Close');

    const adaCard = byAria(tree, 'Open Ada Lovelace')[0];
    const closeSection = byAria(tree, 'Close circle')[0];

    act(() => {
      adaCard.props.onDragStart(fakeDragEvent());
    });
    act(() => {
      closeSection.props.onDrop(fakeDragEvent());
    });

    // The card drag changed Ada's circle (inner → close) via the SAME onMove…
    expect(onMove).toHaveBeenCalledWith('a', 'inner', 'Ada Lovelace', 'close', 0);
    // …and the visual grouping is untouched by that person move.
    expect(wrapperWith(tree, 'Inner', 'Close')).toBeDefined();
  });

  it('should NOT persist anything to localStorage from an ordinary person-card drag', () => {
    const tree = renderWeb(makeProps({ onMove: jest.fn() }));

    // The board seeds the default You-dock grouping on mount, so the key already
    // exists; a person-card reassignment (synced data) must leave that web-only
    // grouping value UNCHANGED — it never writes the grouping key itself.
    const before = store.get(STORAGE_KEY);
    const adaCard = byAria(tree, 'Open Ada Lovelace')[0];
    const closeSection = byAria(tree, 'Close circle')[0];

    act(() => {
      adaCard.props.onDragStart(fakeDragEvent());
    });
    act(() => {
      closeSection.props.onDrop(fakeDragEvent());
    });

    expect(store.get(STORAGE_KEY)).toBe(before);
  });

  it('should UNDOCK a grouped circle when its header is dropped OUTSIDE any column (implicit)', () => {
    const onMove = jest.fn();
    const tree = renderWeb(makeProps({ onMove }));

    // Group Inner + Close, then drop Inner's header on the empty row background —
    // "drop on a column = group; drop anywhere else = undock", no dedicated zone.
    groupInto(tree, 'Inner', 'Close');
    expect(colWrappers(tree)).toHaveLength(3);

    dropHeaderOutside(tree, 'Inner');

    // Inner splits back into its own standalone column — purely visual, no move.
    expect(colWrappers(tree)).toHaveLength(4);
    expect(wrapperWith(tree, 'Inner', 'Close')).toBeUndefined();
    expect(onMove).not.toHaveBeenCalled();
  });

  it('should persist the implicit undock (drop outside) to localStorage', () => {
    const tree = renderWeb(makeProps());

    groupInto(tree, 'Inner', 'Close');
    expect(JSON.parse(store.get(STORAGE_KEY) as string)).toHaveLength(1);

    dropHeaderOutside(tree, 'Inner');

    // The grouping is now empty and written through — a fresh mount restores none.
    expect(JSON.parse(store.get(STORAGE_KEY) as string)).toEqual([]);
    const remounted = renderWeb(makeProps());
    expect(colWrappers(remounted)).toHaveLength(4);
    expect(wrapperWith(remounted, 'Inner', 'Close')).toBeUndefined();
  });

  it('should still RE-GROUP (not undock) when a header is dropped onto another column', () => {
    const tree = renderWeb(makeProps());

    // Dropping Inner's header onto Network groups them — the merge gesture stays
    // intact alongside the implicit drop-outside undock.
    groupInto(tree, 'Inner', 'Network');

    expect(wrapperWith(tree, 'Inner', 'Network')).toBeDefined();
    expect(colWrappers(tree)).toHaveLength(3);
  });

  it('should dim OTHER columns (drag-mode opacity) only while a header drag is in flight', () => {
    const tree = renderWeb(makeProps());

    // Before any drag: every slot is fully opaque.
    const beforeOpacities = colWrappers(tree).map((w) => w.props.style.opacity);
    expect(beforeOpacities.every((o) => o === 1)).toBe(true);

    // Start dragging Inner's header.
    const grip = byAria(tree, 'Group Inner column with another')[0];
    act(() => {
      grip.props.onDragStart(fakeDragEvent());
    });

    // The dragged column stays fully opaque; every OTHER column dims below 1.
    const draggedSlot = wrapperWith(tree, 'Inner')!;
    const otherSlot = wrapperWith(tree, 'Close')!;
    expect(draggedSlot.props.style.opacity).toBe(1);
    expect(otherSlot.props.style.opacity).toBeLessThan(1);

    // Ending the drag restores full opacity everywhere.
    act(() => {
      grip.props.onDragEnd(fakeDragEvent());
    });
    const afterOpacities = colWrappers(tree).map((w) => w.props.style.opacity);
    expect(afterOpacities.every((o) => o === 1)).toBe(true);
  });

  it('should expose a kebab (⋮) options menu on each real circle header (not the intake inbox)', () => {
    const tree = renderWeb(makeProps());

    // Every real circle gets a kebab; the intake "New" inbox does not.
    const innerKebab = byAria(tree, circleOptionsLabel('Inner'));
    const closeKebab = byAria(tree, circleOptionsLabel('Close'));
    const networkKebab = byAria(tree, circleOptionsLabel('Network'));
    const intakeKebab = byAria(tree, circleOptionsLabel('New'));

    expect(innerKebab).toHaveLength(1);
    expect(closeKebab).toHaveLength(1);
    expect(networkKebab).toHaveLength(1);
    expect(intakeKebab).toHaveLength(0);
  });

  it('should offer Rename + Reach-out frequency + Delete (but NOT Split) on an ungrouped circle kebab', () => {
    const tree = renderWeb(makeProps());

    // Inner is docked with "You" by default (the seed), so use Close — a circle
    // that starts ungrouped — to assert the ungrouped kebab has no Split.
    openKebab(tree, 'Close');

    const rename = byAria(tree, 'Rename Close');
    const rhythm = byAria(tree, reachOutFrequencyLabel('Close'));
    const del = byAria(tree, 'Delete Close');
    const split = byAria(tree, 'Split Close into its own column');

    expect(rename).toHaveLength(1);
    expect(rhythm).toHaveLength(1);
    expect(del).toHaveLength(1);
    // Split is only meaningful when the circle currently shares a column.
    expect(split).toHaveLength(0);
  });

  it('should open the circle rhythm editor from the kebab "Reach-out frequency" item and close the menu', () => {
    const onOpenRhythm = jest.fn();
    const tree = renderWeb(makeProps({ onOpenRhythm }));

    openKebab(tree, 'Inner');
    clickMenuItem(tree, reachOutFrequencyLabel('Inner'));

    // Opens the SAME rhythm editor the header rhythm label opens (by circle key)…
    expect(onOpenRhythm).toHaveBeenCalledWith('inner');
    // …and the menu closes after the action (item no longer rendered).
    const afterClick = byAria(tree, reachOutFrequencyLabel('Inner'));
    expect(afterClick).toHaveLength(0);
  });

  it('should offer Split in the kebab only once a circle is grouped', () => {
    const tree = renderWeb(makeProps());

    groupInto(tree, 'Inner', 'Close');
    openKebab(tree, 'Inner');

    const split = byAria(tree, 'Split Inner into its own column');

    expect(split).toHaveLength(1);
  });

  it('should undock a grouped circle from its kebab Split action', () => {
    const tree = renderWeb(makeProps());

    groupInto(tree, 'Inner', 'Close');
    expect(colWrappers(tree)).toHaveLength(3);

    openKebab(tree, 'Inner');
    clickMenuItem(tree, 'Split Inner into its own column');

    expect(colWrappers(tree)).toHaveLength(4);
    expect(wrapperWith(tree, 'Inner', 'Close')).toBeUndefined();
  });

  it('should open the rename dialog from the kebab and commit via renameCircle', () => {
    const tree = renderWeb(makeProps());
    const seededGroups = store.get(STORAGE_KEY);

    openKebab(tree, 'Inner');
    clickMenuItem(tree, 'Rename Inner');

    // The rename dialog opens prefilled with the current label…
    const input = byAria(tree, 'Circle name')[0];
    expect(input).toBeDefined();
    expect(input.props.value).toBe('Inner');

    // …editing + Save wires the trimmed value to the REAL repository mutation.
    act(() => {
      input.props.onChange({ target: { value: 'Best Friends' } });
    });
    act(() => {
      byAria(tree, 'Save circle name')[0].props.onClick(fakeDragEvent());
    });

    expect(renameCircle).toHaveBeenCalledWith('inner', 'Best Friends');
    // Rename is a synced mutation — it never CHANGES the visual grouping value
    // (which the default You-dock seed already wrote on mount).
    expect(store.get(STORAGE_KEY)).toBe(seededGroups);
  });

  it('should open the delete + reassign dialog from the kebab and delete via deleteCircle with a reassignment target', () => {
    const tree = renderWeb(makeProps());

    openKebab(tree, 'Inner');
    clickMenuItem(tree, 'Delete Inner');

    // Inner has a member, so the dialog asks where to reassign — real circles
    // (Close, Network) but never the intake inbox.
    const toClose = byAria(tree, 'Move contacts to Close and delete');
    const toNetwork = byAria(tree, 'Move contacts to Network and delete');
    const toIntake = byAria(tree, 'Move contacts to New and delete');
    expect(toClose).toHaveLength(1);
    expect(toNetwork).toHaveLength(1);
    expect(toIntake).toHaveLength(0);

    act(() => {
      toClose[0].props.onClick(fakeDragEvent());
    });

    // Delete reassigns the members to the picked circle — never a silent delete.
    expect(deleteCircle).toHaveBeenCalledWith('inner', 'close');
  });

  it('should let an EMPTY circle be deleted from the kebab without a reassignment picker', () => {
    const tree = renderWeb(makeProps());

    // Network has no members in the fixture.
    openKebab(tree, 'Network');
    clickMenuItem(tree, 'Delete Network');

    // No reassignment list — just a confirm (its members list is empty).
    const confirm = byAria(tree, 'Delete Network circle');
    expect(confirm).toHaveLength(1);

    act(() => {
      confirm[0].props.onClick(fakeDragEvent());
    });

    // Still reassigns to a valid (real) circle so the repository guard is satisfied.
    expect(deleteCircle).toHaveBeenCalledTimes(1);
    const [victimKey, reassignKey] = (deleteCircle as jest.Mock).mock.calls[0];
    expect(victimKey).toBe('network');
    expect(reassignKey).not.toBe('network');
    expect(reassignKey).not.toBe('new');
  });
});

describe('CirclesBoard (web) — fixed leading "You" column', () => {
  // Every circle column section (real circles AND the synthetic "You" column)
  // renders as a `dbc-colsection` carrying an `${label} circle` aria-label;
  // walking them in document order gives their left→right visual order. Scoping
  // to the section class avoids matching unrelated " circle" labels (e.g. the
  // global "Add circle" button).
  const circleSections = (tree: TestRenderer.ReactTestRenderer): string[] =>
    tree.root
      .findAll((n) => n.props?.className === 'dbc-colsection')
      .map((n) => n.props['aria-label'] as string);

  const youColumn = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance | undefined =>
    tree.root.findAll((n) => n.props?.['aria-label'] === `${YOU_COLUMN_LABEL} circle`)[0];

  it('should render the "You" column as the leading (leftmost) column, ahead of intake + every real circle', () => {
    const self = makePerson('me', 'Ada Self', 'network');
    const tree = renderWeb(makeProps({ selfPerson: self }));

    const order = circleSections(tree);
    const youIndex = order.indexOf(`${YOU_COLUMN_LABEL} circle`);
    const innerIndex = order.indexOf('Inner circle');
    const newIndex = order.indexOf('New circle');

    // "You" leads: it sits at index 0, before the intake "New" inbox AND before
    // the Inner ring (and thus every real circle).
    expect(youIndex).toBe(0);
    expect(youIndex).toBeLessThan(newIndex);
    expect(youIndex).toBeLessThan(innerIndex);
  });

  it('should render standalone in its own fixed lane (dbc-you-col), not an equal-width circle slot', () => {
    const self = makePerson('me', 'Ada Self', 'network');
    const tree = renderWeb(makeProps({ selfPerson: self }));

    // With no stored preference in THIS describe (no localStorage installed) the
    // seed can't run, so "You" is undocked: it renders in its own compact fixed
    // lane (`dbc-you-col`), never as one of the equal-width circle slots
    // (`dbc-col`), so the circle-slot count is unchanged (New, Inner, Close,
    // Network = 4).
    const realSlots = tree.root.findAll((n) => n.props?.className === 'dbc-col');
    const youLane = tree.root.findAll((n) => n.props?.className === 'dbc-you-col');

    expect(realSlots).toHaveLength(4);
    expect(youLane).toHaveLength(1);
  });

  it('should expose a header GROUP grip so "You" can be docked/split like any other column', () => {
    const self = makePerson('me', 'Ada Self', 'network');
    const tree = renderWeb(makeProps({ selfPerson: self }));

    // The "You" column is now a first-class groupable column: its header carries
    // the SAME group grip every circle header has, so it can be dragged onto a
    // circle to dock (and dragged out / split back to its own column).
    const youGrip = youColumn(tree)!.findAll(
      (n) => n.props?.['aria-label'] === groupHandleLabel(YOU_COLUMN_LABEL),
    );

    expect(youGrip.length).toBeGreaterThan(0);
  });

  it('should hold exactly ONE profile and open it via the SAME onOpen every other card uses', () => {
    const onOpen = jest.fn();
    const self = makePerson('me', 'Ada Self', 'network');
    const tree = renderWeb(makeProps({ selfPerson: self, onOpen }));

    const you = youColumn(tree)!;
    const cards = you.findAll(
      (n) => typeof n.props?.['aria-label'] === 'string' && n.props['aria-label'].startsWith('Open '),
    );
    const selfCard = byAria(tree, 'Open Ada Self')[0];

    // Exactly one card lives in the You column: the designated self person, whose
    // aria-label matches the ordinary card pattern (`Open <name>`).
    expect(cards).toHaveLength(1);

    act(() => {
      selfCard.props.onClick();
    });

    // Tapping fires the SAME `onOpen(person)` the circle cards fire — which the
    // screen wires to `router.push('/person/[id]')`.
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0][0].id).toBe('me');
  });

  it('should PIN the self card — it is not draggable and never leaves the column', () => {
    const self = makePerson('me', 'Ada Self', 'network');
    const tree = renderWeb(makeProps({ selfPerson: self }));

    const selfCard = byAria(tree, 'Open Ada Self')[0];

    // Unlike a normal BoardCard (draggable === true), the self card has no drag
    // affordance, so it can never be dragged out into another circle.
    expect(selfCard.props.draggable).not.toBe(true);
    expect(selfCard.props.onDragStart).toBeUndefined();
  });

  it('should NOT accept a person dropped into it (no drop target, never fires onMove)', () => {
    const onMove = jest.fn();
    const self = makePerson('me', 'Ada Self', 'network');
    const tree = renderWeb(makeProps({ selfPerson: self, onMove }));

    const you = youColumn(tree)!;
    const card = byAria(tree, 'Open Ada Lovelace')[0];

    // The You section wires NO card-drop handler (it isn't a move target), so a
    // real card drag has nowhere to land here — dragging Ada and "dropping" on
    // the column can never commit a move.
    expect(you.props.onDrop).toBeUndefined();

    act(() => {
      card.props.onDragStart(fakeDragEvent());
    });

    expect(onMove).not.toHaveBeenCalled();
  });

  it('should show the self person ONLY in the You column, never duplicated in their real circle', () => {
    const self = makePerson('me', 'Ada Self', 'network');
    const tree = renderWeb(
      makeProps({
        selfPerson: self,
        // The self person ALSO appears in the authoritative Network bucket (their
        // imported row lives there) — the board must fold them out of it.
        byCircle: {
          new: [],
          inner: [makePerson('a', 'Ada Lovelace', 'inner')],
          close: [],
          network: [self],
        },
        counts: { new: 0, inner: 1, close: 0, network: 1 },
      }),
    );

    const you = youColumn(tree)!;
    const networkSection = byAria(tree, 'Network circle')[0];
    const selfCards = byAria(tree, 'Open Ada Self');
    const selfInYou = you.findAll((n) => n.props?.['aria-label'] === 'Open Ada Self');
    const selfInNetwork = networkSection.findAll((n) => n.props?.['aria-label'] === 'Open Ada Self');

    // The card renders exactly once (in You), never a second time in Network.
    expect(selfCards).toHaveLength(1);
    expect(selfInYou).toHaveLength(1);
    expect(selfInNetwork).toHaveLength(0);
  });

  it('should show a "Set up your card" affordance (opening the designate flow) when no self person is designated', () => {
    const onOpenSelfSetup = jest.fn();
    const tree = renderWeb(makeProps({ selfPerson: null, onOpenSelfSetup }));

    const you = youColumn(tree)!;
    const setup = byAria(tree, YOU_SETUP_LABEL)[0];
    const cards = you.findAll(
      (n) => typeof n.props?.['aria-label'] === 'string' && n.props['aria-label'].startsWith('Open '),
    );

    // No card without a designated self; instead a setup affordance is shown.
    expect(cards).toHaveLength(0);
    expect(setup).toBeDefined();

    act(() => {
      setup.props.onClick();
    });

    expect(onOpenSelfSetup).toHaveBeenCalledTimes(1);
  });

  it('should still render the leading You column (in its setup state) even with no self designated', () => {
    const tree = renderWeb(makeProps());

    const order = circleSections(tree);

    // The column is FIXED: present and leftmost regardless of whether a self
    // person is set (default makeProps carries no selfPerson).
    expect(order[0]).toBe(`${YOU_COLUMN_LABEL} circle`);
  });
});

describe('CirclesBoard (web) — "You" docked into Inner by default (visual, web-only)', () => {
  const STORAGE_KEY = 'dunbar.circles.columnGroups';
  const INIT_KEY = 'dunbar.circles.youDockInitialized';
  const MIGRATION_V2_KEY = 'dunbar.circles.youDockMigratedV2';

  // A minimal in-memory localStorage stand-in on `window` (the RN test env has
  // no DOM storage). The You-dock preference is web-only and lives here — never
  // in the synced DB — so mocking it is enough.
  let store: Map<string, string>;
  let originalWindow: unknown;

  const makeStorage = (s: Map<string, string>) => ({
    getItem: (key: string): string | null => (s.has(key) ? (s.get(key) as string) : null),
    setItem: (key: string, value: string): void => {
      s.set(key, String(value));
    },
    removeItem: (key: string): void => {
      s.delete(key);
    },
    clear: (): void => s.clear(),
    key: (): string | null => null,
    length: 0,
  });

  beforeEach(() => {
    store = new Map();
    originalWindow = (globalThis as { window?: unknown }).window;
    const win = (originalWindow as Record<string, unknown> | undefined) ?? {};
    (win as Record<string, unknown>).localStorage = makeStorage(store);
    (globalThis as { window?: unknown }).window = win;
  });

  afterEach(() => {
    const win = originalWindow as Record<string, unknown> | undefined;
    if (win && 'localStorage' in win) delete win.localStorage;
    (globalThis as { window?: unknown }).window = originalWindow;
  });

  const colWrappers = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
    tree.root.findAll((n) => n.props?.className === 'dbc-col');

  const youLane = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
    tree.root.findAll((n) => n.props?.className === 'dbc-you-col');

  // The single slot wrapper whose subtree contains every one of the given labels.
  const wrapperWith = (
    tree: TestRenderer.ReactTestRenderer,
    ...labels: string[]
  ): ReactTestInstance | undefined =>
    colWrappers(tree).find((w) =>
      labels.every((l) => w.findAll((n) => n.props?.['aria-label'] === `${l} circle`).length > 0),
    );

  // The ordered `${label} circle` section labels within a wrapper (document order).
  const sectionOrderIn = (wrapper: ReactTestInstance): string[] =>
    wrapper
      .findAll((n) => n.props?.className === 'dbc-colsection')
      .map((n) => n.props['aria-label'] as string);

  it('should DOCK the You column into Inner by default with You pinned on top', () => {
    const self = makePerson('me', 'Ada Self', 'network');
    const tree = renderWeb(makeProps({ selfPerson: self }));

    // With no prior preference, the one-time seed docks You into the Inner slot:
    // there is NO standalone You lane, and one shared slot holds both sections…
    const shared = wrapperWith(tree, YOU_COLUMN_LABEL, 'Inner');

    expect(youLane(tree)).toHaveLength(0);
    expect(shared).toBeDefined();
    // …with the You section pinned FIRST (top) above Inner.
    expect(sectionOrderIn(shared!)).toEqual([`${YOU_COLUMN_LABEL} circle`, 'Inner circle']);
  });

  it('should resolve Inner by its stable key and write the one-time init marker', () => {
    renderWeb(makeProps());

    // Inner is resolved by key ('inner'), not label; the seeded group is [you, inner].
    const parsed = JSON.parse(store.get(STORAGE_KEY) as string) as string[][];
    expect(parsed).toEqual([['you', 'inner']]);
    // The init marker is written so the seed only ever runs once.
    expect(store.get(INIT_KEY)).toBe('1');
  });

  it('should split the You column back out via its kebab Split control, and persist the split', () => {
    const self = makePerson('me', 'Ada Self', 'network');
    const tree = renderWeb(makeProps({ selfPerson: self }));

    // Docked to start.
    expect(wrapperWith(tree, YOU_COLUMN_LABEL, 'Inner')).toBeDefined();

    // Split via the You header kebab (⋮ → Split), exactly like a grouped circle.
    act(() => {
      byAria(tree, circleOptionsLabel(YOU_COLUMN_LABEL))[0].props.onClick(fakeDragEvent());
    });
    act(() => {
      byAria(tree, `Split ${YOU_COLUMN_LABEL} into its own column`)[0].props.onClick(fakeDragEvent());
    });

    // You is back in its own standalone lane; Inner no longer shares its slot.
    expect(youLane(tree)).toHaveLength(1);
    expect(wrapperWith(tree, YOU_COLUMN_LABEL, 'Inner')).toBeUndefined();
    // The split is persisted (no you-dock remains) and does NOT re-dock on remount.
    expect(JSON.parse(store.get(STORAGE_KEY) as string)).toEqual([]);
    const remounted = renderWeb(makeProps({ selfPerson: self }));
    expect(youLane(remounted)).toHaveLength(1);
    expect(wrapperWith(remounted, YOU_COLUMN_LABEL, 'Inner')).toBeUndefined();
  });

  it('should split the You column back out by dragging its header OUT of the column (implicit undock)', () => {
    const self = makePerson('me', 'Ada Self', 'network');
    const tree = renderWeb(makeProps({ selfPerson: self }));

    expect(wrapperWith(tree, YOU_COLUMN_LABEL, 'Inner')).toBeDefined();

    // Drag the You header grip and drop it on the empty scroll-row background.
    const grip = byAria(tree, `Group ${YOU_COLUMN_LABEL} column with another`)[0];
    const scrollRow = tree.root.findAll(
      (n) => n.props?.['data-testid'] === CIRCLES_COLUMN_SCROLL_TESTID,
    )[0];
    act(() => {
      grip.props.onDragStart(fakeDragEvent());
    });
    act(() => {
      scrollRow.props.onDrop(fakeDragEvent());
    });

    expect(youLane(tree)).toHaveLength(1);
    expect(wrapperWith(tree, YOU_COLUMN_LABEL, 'Inner')).toBeUndefined();
  });

  it('should dock You into the existing Inner group on first init for users with stored groupings', () => {
    // Existing user who has been merging/splitting circles (Inner+Close grouped)
    // but predates the You-dock default: the one-time migration docks You into
    // whatever slot holds Inner, WITHOUT disturbing the existing grouping.
    const self = makePerson('me', 'Ada Self', 'network');
    store.set(STORAGE_KEY, JSON.stringify([['inner', 'close']]));

    const tree = renderWeb(makeProps({ selfPerson: self }));

    // You is no longer standalone — it joined the Inner+Close slot, pinned first.
    const shared = wrapperWith(tree, YOU_COLUMN_LABEL, 'Inner', 'Close');
    expect(youLane(tree)).toHaveLength(0);
    expect(shared).toBeDefined();
    expect(sectionOrderIn(shared!)).toEqual([`${YOU_COLUMN_LABEL} circle`, 'Inner circle', 'Close circle']);
    // The migration is persisted and the one-time marker is written so it runs once.
    expect(JSON.parse(store.get(STORAGE_KEY) as string)).toEqual([['you', 'inner', 'close']]);
    expect(store.get(INIT_KEY)).toBe('1');
  });

  it('should leave You standalone (graceful) when there is no Inner circle to dock into', () => {
    const tree = renderWeb(
      makeProps({
        order: ['new', 'close', 'network'],
        byCircle: { new: [], close: [], network: [] },
        counts: { new: 0, close: 0, network: 0 },
        cadenceDays: { new: 0, close: 30, network: 0 },
        moveTargets: ['close', 'network'],
      }),
    );

    // No Inner → nothing to dock into: You stays in its own leading lane, and no
    // grouping value is written (only the one-time marker), so nothing crashes.
    expect(youLane(tree)).toHaveLength(1);
    expect(store.has(STORAGE_KEY)).toBe(false);
    expect(store.get(INIT_KEY)).toBe('1');
  });

  // The v2 migration runs INDEPENDENT of the legacy init marker, which an earlier
  // build may have already consumed (set to '1') without ever docking You.
  it('should dock You even when the LEGACY init marker was already consumed (v2 migration runs once)', () => {
    // Legacy marker set by an earlier build; saved groups exist without You; the
    // fresh v2 marker is ABSENT — so the migration must still run this once.
    const self = makePerson('me', 'Ada Self', 'network');
    store.set(INIT_KEY, '1');
    store.set(STORAGE_KEY, JSON.stringify([['inner', 'close']]));

    const tree = renderWeb(makeProps({ selfPerson: self }));

    const shared = wrapperWith(tree, YOU_COLUMN_LABEL, 'Inner', 'Close');
    expect(youLane(tree)).toHaveLength(0);
    expect(shared).toBeDefined();
    expect(sectionOrderIn(shared!)).toEqual([`${YOU_COLUMN_LABEL} circle`, 'Inner circle', 'Close circle']);
    // Docked grouping persisted and the v2 marker written so it runs exactly once.
    expect(JSON.parse(store.get(STORAGE_KEY) as string)).toEqual([['you', 'inner', 'close']]);
    expect(store.get(MIGRATION_V2_KEY)).toBe('1');
  });

  it('should respect a stored split verbatim once the v2 marker is set (never re-docks)', () => {
    // v2 migration already ran (marker set) and the user then SPLIT You back out
    // (stored grouping has no you-dock) — that split must persist across reloads.
    const self = makePerson('me', 'Ada Self', 'network');
    store.set(MIGRATION_V2_KEY, '1');
    store.set(INIT_KEY, '1');
    store.set(STORAGE_KEY, JSON.stringify([['inner', 'close']]));

    const tree = renderWeb(makeProps({ selfPerson: self }));

    // You stays standalone; Inner+Close stay grouped exactly as stored.
    expect(youLane(tree)).toHaveLength(1);
    expect(wrapperWith(tree, YOU_COLUMN_LABEL, 'Inner')).toBeUndefined();
    expect(wrapperWith(tree, 'Inner', 'Close')).toBeDefined();
    // Stored grouping is untouched — no re-dock was written.
    expect(JSON.parse(store.get(STORAGE_KEY) as string)).toEqual([['inner', 'close']]);
  });

  it('should seed You docked and set BOTH markers on a brand-new device (no saved groups, no markers)', () => {
    const self = makePerson('me', 'Ada Self', 'network');

    const tree = renderWeb(makeProps({ selfPerson: self }));

    // You docks into Inner (default seed) and both markers are written.
    const shared = wrapperWith(tree, YOU_COLUMN_LABEL, 'Inner');
    expect(youLane(tree)).toHaveLength(0);
    expect(shared).toBeDefined();
    expect(JSON.parse(store.get(STORAGE_KEY) as string)).toEqual([['you', 'inner']]);
    expect(store.get(MIGRATION_V2_KEY)).toBe('1');
    expect(store.get(INIT_KEY)).toBe('1');
  });
});

describe('sharedWithText (pure copy)', () => {
  it('should read as waiting when no one else has joined yet', () => {
    const text = sharedWithText([]);

    expect(text).toBe('Shared · waiting for others to join');
  });

  it('should name a single other member', () => {
    const text = sharedWithText(['Ada']);

    expect(text).toBe('Shared with Ada');
  });

  it('should join two members with an ampersand', () => {
    const text = sharedWithText(['Ada', 'Kai']);

    expect(text).toBe('Shared with Ada & Kai');
  });

  it('should summarise three or more members with an "others" tail', () => {
    const text = sharedWithText(['Ada', 'Kai', 'Sam', 'Lee']);

    expect(text).toBe('Shared with Ada, Kai & 2 others');
  });

  it('should ignore blank names', () => {
    const text = sharedWithText(['Ada', '   ', '']);

    expect(text).toBe('Shared with Ada');
  });
});

describe('CirclesBoard shared-circle indicator', () => {
  it('should NOT render a shared indicator for an unshared circle', () => {
    const tree = renderWeb(makeProps());

    const badges = tree.root.findAll(
      (n) => typeof n.props?.['aria-label'] === 'string' && n.props['aria-label'].includes('Shared with'),
    );

    expect(badges).toHaveLength(0);
  });

  it('should render a "Shared with …" indicator naming the other member when a circle is shared', () => {
    const tree = renderWeb(
      makeProps({
        sharedByCircle: { inner: { sharedCircleId: 'sc-1', withNames: ['Ada'] } },
      }),
    );

    const badge = byAria(tree, sharedIndicatorLabel('Inner', ['Ada']));

    expect(badge.length).toBeGreaterThan(0);
  });

  it('should open the pooled detail view when the indicator is tapped', () => {
    const onOpenSharedCircle = jest.fn();
    const tree = renderWeb(
      makeProps({
        sharedByCircle: { inner: { sharedCircleId: 'sc-1', withNames: ['Ada'] } },
        onOpenSharedCircle,
      }),
    );

    act(() => {
      byAria(tree, sharedIndicatorLabel('Inner', ['Ada']))[0].props.onClick();
    });

    expect(onOpenSharedCircle).toHaveBeenCalledWith('sc-1');
  });
});

describe('CirclesBoard desktop header', () => {
  it('should render an Eyebrow "Friend" kicker above the title', () => {
    const tree = renderWeb(makeProps());

    const eyebrow = byText(tree, BOARD_EYEBROW);

    expect(eyebrow.length).toBeGreaterThan(0);
  });

  it('should render the "Circles" title in the app serif family (matching Display/Today)', () => {
    const tree = renderWeb(makeProps());

    const title = tree.root.findAll((n) => n.type === 'h1' && n.props?.children === BOARD_TITLE);

    expect(title).toHaveLength(1);
    expect(title[0].props.style.fontFamily).toBe(SERIF_TITLE_FONT_FAMILY);
  });

  it('should point the title family at the Newsreader serif with a serif fallback', () => {
    expect(SERIF_TITLE_FONT_FAMILY).toContain('Newsreader');
    expect(SERIF_TITLE_FONT_FAMILY).toContain('serif');
  });
});

describe('youColumnSizingStyle (You column keeps column width, collapses vertically)', () => {
  it('should keep the standalone lane at a full circle-column width, only collapsing vertically', () => {
    const style = youColumnSizingStyle('lane');

    expect(style.flex).toBe('1 1 0');
    expect(style.minWidth).toBe(SAMPLE_COLUMN_MIN_WIDTH);
    expect(style.alignSelf).toBe('flex-start'); // content height only, never the tallest column's
    expect(style.width).toBeUndefined(); // no horizontal shrink-wrap
    expect(style.maxWidth).toBeUndefined();
  });

  it('should let the docked section fill the column width and take only its content height', () => {
    const style = youColumnSizingStyle('section');

    expect(style.flex).toBe('0 0 auto'); // content height, never the slot's full height
    expect(style.alignSelf).toBe('stretch'); // fill the column width
    expect(style.width).toBeUndefined(); // no fit-content shrink-wrap
    expect(style.maxWidth).toBeUndefined();
  });

  it('should render the You section filling the column width, not shrink-wrapped', () => {
    const self = makePerson('me', 'Ada Self', 'network');
    const tree = renderWeb(makeProps({ selfPerson: self }));

    const youSection = tree.root.findAll(
      (n) =>
        n.props?.['aria-label'] === `${YOU_COLUMN_LABEL} circle` &&
        n.props?.className === 'dbc-colsection',
    )[0];

    expect(youSection.props.style.width).toBeUndefined();
    expect(youSection.props.style.flex).toBe('0 0 auto');
    expect(youSection.props.style.alignSelf).toBe('stretch');
  });
});

describe('CirclesBoard kebab menu focus', () => {
  it('should open with a focusable, ring-suppressed container so no menuitem gets a pointer-induced ring', () => {
    const tree = renderWeb(makeProps());

    act(() => {
      byAria(tree, circleOptionsLabel('Inner'))[0].props.onClick(fakeDragEvent());
    });

    const menu = tree.root.findAll((n) => n.props?.role === 'menu')[0];

    expect(menu.props.tabIndex).toBe(-1);
    expect(menu.props.style.outline).toBe('none');
  });

  it('should keep pointer focus off the menu items (they suppress the pointer ring via onMouseDown)', () => {
    const tree = renderWeb(makeProps());

    act(() => {
      byAria(tree, circleOptionsLabel('Inner'))[0].props.onClick(fakeDragEvent());
    });

    const rename = byAria(tree, 'Rename Inner')[0];

    expect(typeof rename.props.onMouseDown).toBe('function');
  });
});
