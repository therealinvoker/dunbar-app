/// <reference types="jest" />
import { StyleSheet } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { CircleKey } from '@/constants/theme';
import { setCircleQuiet } from '@/data/repository';
import { setThemePref } from '@/hooks/use-theme';
import type { YearInteractions } from '@/lib/top-interactions';

import type { InsightsSelection } from '@/components/UpcomingBirthdays';

import { TopInteractions } from './TopInteractions';

// The theme + name-order hooks reach through the repository to the SQLite-backed
// db, which has no native binding under Jest. Stub it to the no-db path so the
// component renders in isolation. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The move lifecycle writes the new circle through the repository + bumps the
// reactive store; assert on the writer and keep the store bump inert. Spread the
// real modules so the theme/circle-registry hooks keep their other exports.
jest.mock('@/data/repository', () => ({
  ...jest.requireActual('@/data/repository'),
  setCircleQuiet: jest.fn(() => Promise.resolve()),
}));
jest.mock('@/data/store', () => ({
  ...jest.requireActual('@/data/store'),
  bumpVersionSoon: jest.fn(),
}));

// Reanimated / gesture-handler have no worklets or native module under Jest.
// Animated.View is a transparent passthrough; GestureDetector just renders its
// child so the row (and its Pressable) stays in the tree.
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

// Stub the shared swipe-move gesture so the test can drive a "move committed"
// deterministically (the real worklet gesture can't fire under Jest). The real
// hook is covered by its own co-located test; here we verify the wiring: a swipe
// commit writes the destination circle and swaps in the inline Undo strip, and
// Undo reverses it. Capture the row's `onMove` so a test can invoke it.
let capturedOnMove: ((id: string, from: CircleKey, name: string, target: CircleKey) => void) | null =
  null;
jest.mock('@/hooks/use-circle-swipe-move', () => ({
  useCircleSwipeMove: (params: {
    onMove: (id: string, from: CircleKey, name: string, target: CircleKey) => void;
    closerKey: CircleKey | null;
    distantKey: CircleKey | null;
  }) => {
    capturedOnMove = params.onMove;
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

const person = (id: string, name: string, circle = 'friends') => ({
  id,
  name,
  initials: name.slice(0, 2).toUpperCase(),
  circle,
});

const YEARS: YearInteractions[] = [
  {
    year: 2024,
    friends: [
      { person: person('a', 'Alice Adams'), count: 12 },
      { person: person('b', 'Bob Brown'), count: 5 },
    ],
  },
  {
    year: 2023,
    friends: [{ person: person('c', 'Carol Clark'), count: 3 }],
  },
];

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

const findButton = (
  tree: TestRenderer.ReactTestRenderer,
  predicate: (label: string) => boolean,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      typeof n.props.accessibilityLabel === 'string' &&
      predicate(n.props.accessibilityLabel),
  )[0];

const pressableByLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  );

const treeText = (tree: TestRenderer.ReactTestRenderer): string => JSON.stringify(tree.toJSON());

describe('TopInteractions', () => {
  it('should render a selectable chip for every year with data', () => {
    const tree = render(<TopInteractions years={YEARS} />);

    const chips = tree.root.findAll(
      (n) =>
        typeof n.type === 'string' &&
        n.props.accessibilityRole === 'button' &&
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Show top friends for'),
    );

    expect(chips).toHaveLength(2);
  });

  it('should default to the most recent year and show its ranked friends', () => {
    const tree = render(<TopInteractions years={YEARS} />);

    const text = treeText(tree);

    expect(text).toContain('Alice Adams');
    expect(text).toContain('Bob Brown');
    expect(text).not.toContain('Carol Clark');
  });

  it('should mark the active year chip as selected', () => {
    const tree = render(<TopInteractions years={YEARS} />);

    const active = pressableByLabel(tree, 'Show top friends for 2024');

    expect(active.props.accessibilityState).toEqual({ selected: true });
  });

  it('should swap the friend list when another year is selected', () => {
    const tree = render(<TopInteractions years={YEARS} />);

    act(() => {
      pressableByLabel(tree, 'Show top friends for 2023').props.onPress();
    });
    const text = treeText(tree);

    expect(text).toContain('Carol Clark');
    expect(text).not.toContain('Alice Adams');
  });

  it('should navigate to a friend when their row is tapped', () => {
    const onSelectFriend = jest.fn();
    const tree = render(<TopInteractions years={YEARS} onSelectFriend={onSelectFriend} />);

    act(() => {
      pressableByLabel(tree, 'Alice Adams, 12 interactions in 2024').props.onPress();
    });

    expect(onSelectFriend).toHaveBeenCalledWith('a');
  });

  it('should show a loading placeholder while the data is still computing', () => {
    const tree = render(<TopInteractions years={[]} loading />);

    const skeleton = tree.root.findAll(
      (n) => typeof n.type === 'string' && n.props.accessibilityLabel === 'Loading top friends',
    );
    const text = treeText(tree);

    expect(skeleton).toHaveLength(1);
    expect(text).not.toContain('to see who you spent the most time with');
  });

  it('should show the real content once the data resolves and loading clears', () => {
    const tree = render(<TopInteractions years={YEARS} loading={false} />);

    const skeleton = tree.root.findAll(
      (n) => typeof n.type === 'string' && n.props.accessibilityLabel === 'Loading top friends',
    );
    const text = treeText(tree);

    expect(skeleton).toHaveLength(0);
    expect(text).toContain('Alice Adams');
  });

  it('should show a graceful empty message when there is no dated interaction data', () => {
    const tree = render(<TopInteractions years={[]} />);

    const text = treeText(tree);

    expect(text).toContain('to see who you spent the most time with');
  });

  it('should label every interactive element for assistive technologies', () => {
    const tree = render(<TopInteractions years={YEARS} />);

    const buttons = tree.root.findAll((n) => n.props.accessibilityRole === 'button');
    const unlabeled = buttons.filter(
      (b) => !b.props.accessibilityLabel || String(b.props.accessibilityLabel).length === 0,
    );

    expect(buttons.length).toBeGreaterThan(0);
    expect(unlabeled).toEqual([]);
  });

  it('should enter multi-select when a row is long-pressed', () => {
    const onEnterSelection = jest.fn();
    const tree = render(
      <TopInteractions years={YEARS} selection={makeSelection({ onEnterSelection })} />,
    );

    act(() => {
      pressableByLabel(tree, 'Alice Adams, 12 interactions in 2024').props.onLongPress();
    });

    expect(onEnterSelection).toHaveBeenCalledWith('a');
  });

  it('should render rows as selectable checkboxes while multi-select is active', () => {
    const tree = render(
      <TopInteractions
        years={YEARS}
        selection={makeSelection({ selectionMode: true, selected: new Set(['a']) })}
      />,
    );

    const selectedRow = tree.root.find(
      (n) => n.props.accessibilityRole === 'checkbox' && n.props.accessibilityLabel === 'Deselect Alice Adams',
    );

    expect(selectedRow.props.accessibilityState).toEqual({ selected: true });
  });
});

describe('TopInteractions swipe-to-move', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    // Unmount so the move lifecycle's dissolve/spinner timers are cleared before
    // they fire outside `act`, then restore real timers.
    act(() => {
      for (const tree of trees) tree.unmount();
    });
    trees = [];
    jest.clearAllTimers();
    jest.useRealTimers();
    capturedOnMove = null;
    mockedSetCircleQuiet.mockClear();
  });

  it('should commit a circle move on the swipe gesture, writing the destination circle and swapping in an Undo strip', () => {
    const tree = render(
      <TopInteractions
        years={[
          { year: 2024, friends: [{ person: person('a', 'Alice Adams', 'close'), count: 12 }] },
        ]}
      />,
    );

    act(() => {
      capturedOnMove?.('a', 'close', 'Alice Adams', 'friends');
    });

    const undo = findButton(tree, (l) => l.startsWith('Undo move to'));

    expect(mockedSetCircleQuiet).toHaveBeenCalledWith('a', 'friends');
    expect(undo).toBeDefined();
  });

  it('should reverse the move when Undo is tapped, writing the original circle back', () => {
    const tree = render(
      <TopInteractions
        years={[
          { year: 2024, friends: [{ person: person('a', 'Alice Adams', 'close'), count: 12 }] },
        ]}
      />,
    );

    act(() => {
      capturedOnMove?.('a', 'close', 'Alice Adams', 'friends');
    });
    mockedSetCircleQuiet.mockClear();

    act(() => {
      findButton(tree, (l) => l.startsWith('Undo move to'))!.props.onPress();
    });

    expect(mockedSetCircleQuiet).toHaveBeenCalledWith('a', 'close');
  });
});

/**
 * Count the surfaces wearing the shared light-mode "card lift" (see
 * `lightCardLift`): its `shadowOpacity: 0.06` uniquely identifies a lifted
 * ranked-friend card once the style array is flattened.
 */
const liftedSurfaceCount = (tree: TestRenderer.ReactTestRenderer): number =>
  tree.root.findAll((n) => {
    const flat = StyleSheet.flatten(n.props.style) as { shadowOpacity?: number } | undefined;
    return !!flat && flat.shadowOpacity === 0.06;
  }).length;

describe('TopInteractions ▸ light-mode card contrast', () => {
  afterEach(() => {
    // Wrapped in act() since the emit re-renders any still-mounted tree.
    act(() => setThemePref('system'));
  });

  it('should lift each ranked friend card in light mode', () => {
    act(() => setThemePref('light'));

    const tree = render(<TopInteractions years={YEARS} />);

    expect(liftedSurfaceCount(tree)).toBeGreaterThan(0);
  });

  it('should leave ranked friend cards flat (no lift) in dark mode', () => {
    act(() => setThemePref('dark'));

    const tree = render(<TopInteractions years={YEARS} />);

    expect(liftedSurfaceCount(tree)).toBe(0);
  });
});
