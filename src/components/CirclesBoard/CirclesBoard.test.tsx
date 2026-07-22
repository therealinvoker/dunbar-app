/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { BrightColors, BrightDarkColors, type Palette } from '@/constants/theme';
import type { Person } from '@/data/types';

import { CirclesBoard as CirclesBoardNative } from './CirclesBoard';
import { CirclesBoard as CirclesBoardWeb, CIRCLES_BOARD_TESTID } from './CirclesBoard.web';
import type { CirclesBoardProps } from './types';

const makePerson = (id: string, name: string, circle: string): Person =>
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
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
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
    circleColors,
    // Intake "New" is NOT a move target (mirrors the swipe's reachable set).
    moveTargets: ['inner', 'close', 'network'],
    colors: BrightColors as Palette,
    isDark: false,
    displayName: (n) => n,
    onMove: jest.fn(),
    onOpen: jest.fn(),
    onMessage: jest.fn(),
    onDelete: jest.fn(),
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

describe('CirclesBoard (web)', () => {
  it('should render one full-width board root and a column per visible circle', () => {
    const tree = renderWeb(makeProps());

    const root = tree.root.findAll((n) => n.props?.['data-testid'] === CIRCLES_BOARD_TESTID);
    const columns = tree.root.findAll((n) => typeof n.props?.['aria-label'] === 'string' && /circle$/.test(n.props['aria-label']));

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
});
