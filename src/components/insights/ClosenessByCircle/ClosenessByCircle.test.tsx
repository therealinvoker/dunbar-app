/// <reference types="jest" />
import { StyleSheet } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { CircleKey } from '@/constants/theme';
import { setCircleQuiet } from '@/data/repository';
import type { Person } from '@/data/types';
import { setThemePref } from '@/hooks/use-theme';

import type { InsightsSelection } from '@/components/UpcomingBirthdays';

import { ClosenessByCircle } from './ClosenessByCircle';

// The theme + name-order hooks reach through the repository to the SQLite-backed
// db, which has no native binding under Jest. Stub it to the no-db path so the
// component renders against the built-in circle registry.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The move lifecycle writes the new circle through the repository + bumps the
// reactive store; assert on the writer and keep the store bump inert.
jest.mock('@/data/repository', () => ({
  ...jest.requireActual('@/data/repository'),
  setCircleQuiet: jest.fn(() => Promise.resolve()),
}));
jest.mock('@/data/store', () => ({
  ...jest.requireActual('@/data/store'),
  bumpVersionSoon: jest.fn(),
}));

// Reanimated / gesture-handler have no worklets or native module under Jest.
jest.mock('react-native-reanimated', () => {
  const React = require('react');
  const RN = require('react-native');
  return {
    __esModule: true,
    default: {
      View: ({ children, ...props }: Record<string, unknown>) =>
        React.createElement(RN.View, props, children as React.ReactNode),
    },
  };
});
jest.mock('react-native-gesture-handler', () => ({
  GestureDetector: ({ children }: { children: React.ReactNode }) => children,
}));

// Stub the shared swipe-move gesture so a "move committed" can be driven
// deterministically (the real worklet gesture can't fire under Jest). The real
// hook has its own co-located test; here we only verify the wiring is present.
// Capture each row's `onMove` keyed by person id.
let mockCapturedOnMove: Record<
  string,
  (id: string, from: CircleKey, name: string, target: CircleKey) => void
> = {};
jest.mock('@/hooks/use-circle-swipe-move', () => ({
  useCircleSwipeMove: (params: {
    id: string;
    onMove: (id: string, from: CircleKey, name: string, target: CircleKey) => void;
    closerKey: CircleKey | null;
    distantKey: CircleKey | null;
  }) => {
    mockCapturedOnMove[params.id] = params.onMove;
    return {
      pan: {},
      isTerminal: false,
      distantRevealKey: params.distantKey,
      closerRevealKey: params.closerKey,
      cardStyle: {},
      distantHintStyle: {},
      closerHintStyle: {},
    };
  },
}));

const mockedSetCircleQuiet = setCircleQuiet as jest.MockedFunction<typeof setCircleQuiet>;

const makePerson = (id: string, name: string, circle: string, score: number): Person => ({
  id,
  name,
  initials: name.slice(0, 2).toUpperCase(),
  circle,
  cadence: 'Monthly',
  channelLabel: 'usually texts',
  lastContactDays: 3,
  lastContactAt: Date.now(),
  hasRealContact: true,
  rhythmProgress: 0.2,
  touchpoints: [],
  reps: { texts: 0, calls: 0, inPerson: 0 },
  score,
});

let trees: TestRenderer.ReactTestRenderer[] = [];

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  trees.push(tree);
  return tree;
}

const makeSelection = (over: Partial<InsightsSelection> = {}): InsightsSelection => ({
  selectionMode: false,
  selected: new Set<string>(),
  removedIds: new Set<string>(),
  pendingDeletes: new Map(),
  onEnterSelection: jest.fn(),
  onToggleSelect: jest.fn(),
  onCancelDelete: jest.fn(),
  ...over,
});

const buttonsMatching = (
  tree: TestRenderer.ReactTestRenderer,
  predicate: (label: string) => boolean,
): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      // Match the composite Pressable (it carries the `onPress`/`onLongPress`
      // handlers) so each control is counted once and stays pressable — the host
      // View it renders shares the accessibility props but has no press handlers.
      typeof n.props.onPress === 'function' &&
      n.props.accessibilityRole === 'button' &&
      typeof n.props.accessibilityLabel === 'string' &&
      predicate(n.props.accessibilityLabel),
  );

const findButton = (
  tree: TestRenderer.ReactTestRenderer,
  predicate: (label: string) => boolean,
): ReactTestInstance | undefined => buttonsMatching(tree, predicate)[0];

const folderHeaders = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  buttonsMatching(tree, (l) => l.endsWith('collapse') || l.endsWith('expand'));

const personRows = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  buttonsMatching(tree, (l) => l.includes('closeness score'));

// The folder chevron ("›") that trails a circle name. Read the styled Text node
// under a given circle's header so its rotation (open state) can be asserted.
const chevronFor = (
  tree: TestRenderer.ReactTestRenderer,
  labelPrefix: string,
): ReactTestInstance => {
  const header = folderHeaders(tree).find((h) =>
    String(h.props.accessibilityLabel).startsWith(labelPrefix),
  )!;
  return header.findAll(
    (n) => typeof n.props.children === 'string' && n.props.children === '›' && n.props.style != null,
  )[0];
};

const isChevronRotated = (chevron: ReactTestInstance): boolean =>
  Boolean(StyleSheet.flatten(chevron.props.style)?.transform);

afterEach(() => {
  mockCapturedOnMove = {};
  mockedSetCircleQuiet.mockClear();
});

describe('ClosenessByCircle', () => {
  it('should render the circles in registry order with the Network circle LAST', () => {
    const people = [
      makePerson('a', 'Alice', 'inner', 90),
      makePerson('n1', 'Nate', 'network', 10),
      makePerson('n2', 'Nora', 'network', 20),
      makePerson('f', 'Fred', 'friends', 40),
    ];

    const tree = render(<ClosenessByCircle people={people} />);
    const headerLabels = folderHeaders(tree).map((h) => String(h.props.accessibilityLabel));

    // Inner leads (closest), Network trails (last), Friends sits between them.
    expect(headerLabels[0].startsWith('Inner')).toBe(true);
    expect(headerLabels[headerLabels.length - 1].startsWith('Network')).toBe(true);
    expect(headerLabels.findIndex((l) => l.startsWith('Friends'))).toBeGreaterThan(0);
    expect(headerLabels.findIndex((l) => l.startsWith('Friends'))).toBeLessThan(
      headerLabels.length - 1,
    );
  });

  it('should expand the Inner folder by default and collapse every other circle (incl. Network)', () => {
    const people = [
      makePerson('i', 'Ida Inner', 'inner', 80),
      makePerson('n', 'Nate Network', 'network', 30),
    ];

    const tree = render(<ClosenessByCircle people={people} />);
    const initialLabels = personRows(tree).map((r) => String(r.props.accessibilityLabel));

    // Inner is expanded (its row is visible); the Network folder is collapsed.
    expect(initialLabels.some((l) => l.includes('Ida Inner'))).toBe(true);
    expect(initialLabels.some((l) => l.includes('Nate Network'))).toBe(false);

    // The Network header still marks itself collapsed for assistive tech.
    const networkHeader = folderHeaders(tree).find((h) =>
      String(h.props.accessibilityLabel).startsWith('Network'),
    )!;

    expect(networkHeader.props.accessibilityState).toEqual({ expanded: false });

    // Tapping the collapsed Network header expands it and reveals its row.
    act(() => {
      networkHeader.props.onPress();
    });
    const afterLabels = personRows(tree).map((r) => String(r.props.accessibilityLabel));

    expect(afterLabels.some((l) => l.includes('Nate Network'))).toBe(true);
  });

  it('should rank a circle by closeness score, highest first', () => {
    // Use the Inner circle so the folder is expanded by default and its rows render.
    const people = [
      makePerson('low', 'Low Score', 'inner', 5),
      makePerson('high', 'High Score', 'inner', 95),
      makePerson('mid', 'Mid Score', 'inner', 50),
    ];

    const tree = render(<ClosenessByCircle people={people} />);
    const order = personRows(tree).map((r) => String(r.props.accessibilityLabel));

    expect(order[0]).toContain('High Score');
    expect(order[1]).toContain('Mid Score');
    expect(order[2]).toContain('Low Score');
  });

  it('should show only the top 10 of a circle by default and reveal the rest with Show more', () => {
    const people = Array.from({ length: 13 }, (_, i) =>
      // Higher index → higher score, so ranks are deterministic and distinct.
      // Use the Inner circle so the folder is expanded by default.
      makePerson(`p${i}`, `Person ${String(i).padStart(2, '0')}`, 'inner', i + 1),
    );

    const tree = render(<ClosenessByCircle people={people} />);
    const initialRows = personRows(tree);

    expect(initialRows).toHaveLength(10);

    act(() => {
      findButton(tree, (l) => l.startsWith('Show more people in Inner'))!.props.onPress();
    });
    const afterRows = personRows(tree);

    expect(afterRows).toHaveLength(13);
    expect(findButton(tree, (l) => l.startsWith('Show more people in'))).toBeUndefined();
  });

  it('should collapse and expand a folder interactively when its header is tapped', () => {
    // Inner starts expanded, so a first tap collapses it and a second re-expands.
    const people = [makePerson('a', 'Alice', 'inner', 50)];

    const tree = render(<ClosenessByCircle people={people} />);

    expect(personRows(tree)).toHaveLength(1);

    act(() => {
      folderHeaders(tree)[0].props.onPress();
    });

    expect(personRows(tree)).toHaveLength(0);

    act(() => {
      folderHeaders(tree)[0].props.onPress();
    });

    expect(personRows(tree)).toHaveLength(1);
  });

  it('should open a person when their row is tapped', () => {
    const onSelectFriend = jest.fn();
    const people = [makePerson('a', 'Alice', 'inner', 50)];

    const tree = render(<ClosenessByCircle people={people} onSelectFriend={onSelectFriend} />);

    act(() => {
      personRows(tree)[0].props.onPress();
    });

    expect(onSelectFriend).toHaveBeenCalledWith('a');
  });

  it('should enter multi-select when a row is long-pressed (shared long-press wiring)', () => {
    const onEnterSelection = jest.fn();
    const people = [makePerson('a', 'Alice', 'inner', 50)];

    const tree = render(
      <ClosenessByCircle people={people} selection={makeSelection({ onEnterSelection })} />,
    );

    act(() => {
      personRows(tree)[0].props.onLongPress();
    });

    expect(onEnterSelection).toHaveBeenCalledWith('a');
  });

  it('should render rows as selectable checkboxes while multi-select is active', () => {
    const people = [makePerson('a', 'Alice', 'inner', 50)];

    const tree = render(
      <ClosenessByCircle
        people={people}
        selection={makeSelection({ selectionMode: true, selected: new Set(['a']) })}
      />,
    );

    const selectedRow = tree.root.find(
      (n) =>
        typeof n.props.onPress === 'function' &&
        n.props.accessibilityRole === 'checkbox' &&
        n.props.accessibilityLabel === 'Deselect Alice',
    );

    expect(selectedRow.props.accessibilityState).toEqual({ selected: true });
  });

  it('should title the section "Interactions by circle"', () => {
    const people = [makePerson('a', 'Alice', 'network', 50)];

    const tree = render(<ClosenessByCircle people={people} />);
    const heading = tree.root.findAll(
      (n) => typeof n.props.children === 'string' && n.props.children === 'Interactions by circle',
    );

    expect(heading.length).toBeGreaterThan(0);
  });

  it('should not render a "Closeness" subtitle under a person name', () => {
    const people = [makePerson('a', 'Alice', 'network', 50)];

    const tree = render(<ClosenessByCircle people={people} />);
    // The visible subtitle is gone; only the trailing numeric score remains. (The
    // row's a11y label still says "closeness score" in lowercase — a different
    // string — so search for the capitalized visible label that was removed.)
    const labels = tree.root.findAll(
      (n) => typeof n.props.children === 'string' && n.props.children === 'Closeness',
    );

    expect(labels).toEqual([]);
  });

  it('should not show a per-circle people count in the folder header', () => {
    const people = [
      makePerson('n1', 'Nate', 'network', 30),
      makePerson('n2', 'Nora', 'network', 20),
    ];

    const tree = render(<ClosenessByCircle people={people} />);
    const [networkHeader] = folderHeaders(tree);
    const label = String(networkHeader.props.accessibilityLabel);

    // Network is collapsed by default now, so its header reads "expand"; the point of this test is
    // that no numeric count / "people" word leaks into the header label.
    expect(label).toBe('Network, expand');
    expect(label).not.toMatch(/\d/);
    expect(label).not.toMatch(/people|person/);
  });

  it('should not render a leading color-dot bullet before a circle name', () => {
    const people = [makePerson('n', 'Nate', 'network', 30)];

    const tree = render(<ClosenessByCircle people={people} />);
    const bullets = tree.root.findAll((n) => {
      const flat = n.props.style ? StyleSheet.flatten(n.props.style) : null;
      return Boolean(flat && flat.width === 10 && flat.height === 10 && flat.borderRadius === 5);
    });

    expect(bullets).toEqual([]);
  });

  it('should trail each circle name with a chevron that reflects collapsed vs expanded state', () => {
    const people = [
      makePerson('i', 'Ida Inner', 'inner', 80),
      makePerson('f', 'Fred Friend', 'friends', 40),
    ];

    const tree = render(<ClosenessByCircle people={people} />);
    const innerExpanded = isChevronRotated(chevronFor(tree, 'Inner'));
    const friendsCollapsed = isChevronRotated(chevronFor(tree, 'Friends'));

    // Inner is expanded by default → chevron rotated down; Friends collapsed → right.
    expect(innerExpanded).toBe(true);
    expect(friendsCollapsed).toBe(false);

    act(() => {
      folderHeaders(tree)
        .find((h) => String(h.props.accessibilityLabel).startsWith('Friends'))!
        .props.onPress();
    });
    const friendsAfterToggle = isChevronRotated(chevronFor(tree, 'Friends'));

    expect(friendsAfterToggle).toBe(true);
  });

  it('should show a graceful empty message when there are no people', () => {
    const tree = render(<ClosenessByCircle people={[]} />);
    const text = JSON.stringify(tree.toJSON());

    expect(text).toContain("who you're closest to");
  });

  it('should label every interactive element for assistive technologies', () => {
    const people = [makePerson('a', 'Alice', 'inner', 50), makePerson('b', 'Bob', 'network', 10)];

    const tree = render(<ClosenessByCircle people={people} />);

    const buttons = tree.root.findAll((n) => n.props.accessibilityRole === 'button');
    const unlabeled = buttons.filter(
      (b) => !b.props.accessibilityLabel || String(b.props.accessibilityLabel).length === 0,
    );

    expect(buttons.length).toBeGreaterThan(0);
    expect(unlabeled).toEqual([]);
  });
});

describe('ClosenessByCircle swipe-to-move (shared swipe wiring)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    act(() => {
      for (const tree of trees) tree.unmount();
    });
    trees = [];
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('should commit a circle move on the swipe gesture, writing the destination and swapping in an Undo strip', () => {
    // Inner starts expanded, so the row (and its captured swipe handler) render.
    const people = [makePerson('a', 'Alice', 'inner', 60)];
    const tree = render(<ClosenessByCircle people={people} />);

    act(() => {
      mockCapturedOnMove.a?.('a', 'inner', 'Alice', 'friends');
    });
    const undo = findButton(tree, (l) => l.startsWith('Undo move to'));

    expect(mockedSetCircleQuiet).toHaveBeenCalledWith('a', 'friends');
    expect(undo).toBeDefined();
  });

  it('should reverse the move when Undo is tapped, writing the original circle back', () => {
    const people = [makePerson('a', 'Alice', 'inner', 60)];
    const tree = render(<ClosenessByCircle people={people} />);

    act(() => {
      mockCapturedOnMove.a?.('a', 'inner', 'Alice', 'friends');
    });
    mockedSetCircleQuiet.mockClear();

    act(() => {
      findButton(tree, (l) => l.startsWith('Undo move to'))!.props.onPress();
    });

    expect(mockedSetCircleQuiet).toHaveBeenCalledWith('a', 'inner');
  });
});

/**
 * Count the surfaces wearing the shared light-mode "card lift" (see
 * `lightCardLift`): its `shadowOpacity: 0.14` uniquely identifies a lifted
 * person card once the style array is flattened. (The `rowWrap` clips the soft
 * shadow at paint time, but the style is still applied to the Card, and the
 * stronger `borderStrong` carries the visible separation.)
 */
const liftedSurfaceCount = (tree: TestRenderer.ReactTestRenderer): number =>
  tree.root.findAll((node) => {
    const flat = StyleSheet.flatten(node.props.style) as { shadowOpacity?: number } | undefined;
    return !!flat && flat.shadowOpacity === 0.14;
  }).length;

describe('ClosenessByCircle ▸ light-mode card contrast', () => {
  afterEach(() => {
    // Wrapped in act() since the emit re-renders any still-mounted tree.
    act(() => setThemePref('system'));
  });

  it('should lift each person card in light mode', () => {
    // Inner starts expanded, so its rows (and their Card surfaces) render.
    const people = [makePerson('a', 'Alice', 'inner', 60)];
    act(() => setThemePref('light'));

    const tree = render(<ClosenessByCircle people={people} />);

    expect(liftedSurfaceCount(tree)).toBeGreaterThan(0);
  });

  it('should leave person cards flat (no lift) in dark mode', () => {
    const people = [makePerson('a', 'Alice', 'inner', 60)];
    act(() => setThemePref('dark'));

    const tree = render(<ClosenessByCircle people={people} />);

    expect(liftedSurfaceCount(tree)).toBe(0);
  });
});
