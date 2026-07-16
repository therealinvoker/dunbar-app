/// <reference types="jest" />
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { setCircleQuiet } from '@/data/repository';
import type { CircleKey } from '@/constants/theme';
import type { UpcomingBirthdayContact } from '@/lib/birthdays';

import { UpcomingBirthdays, type InsightsSelection } from './UpcomingBirthdays';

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
// hook is covered by its own co-located test; here we verify the wiring: a move
// commit writes the destination circle and swaps in the Undo strip, and Undo
// reverses it. Capture the row's `onMove` so a test can invoke it.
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

const birthday = (over: Partial<UpcomingBirthdayContact> = {}): UpcomingBirthdayContact => ({
  id: 'p1',
  name: 'Jane Doe',
  circle: 'friends',
  month: 3,
  day: 5,
  occurrenceMs: 0,
  daysUntil: 5,
  ...over,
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

const pressableByLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  );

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

const treeText = (tree: TestRenderer.ReactTestRenderer): string => JSON.stringify(tree.toJSON());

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

describe('UpcomingBirthdays', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    // Unmount so the move lifecycle's dissolve/spinner timers are cleared before
    // they can fire outside `act`, then restore real timers.
    act(() => {
      for (const tree of trees) tree.unmount();
    });
    trees = [];
    jest.clearAllTimers();
    jest.useRealTimers();
    capturedOnMove = null;
    mockedSetCircleQuiet.mockClear();
  });

  it('should render a labelled, tappable row for each upcoming birthday', () => {
    const tree = render(
      <UpcomingBirthdays
        birthdays={[
          birthday({ id: 'a', name: 'Alice Adams', month: 3, day: 5, daysUntil: 5 }),
          birthday({ id: 'b', name: 'Bob Brown', month: 3, day: 20, daysUntil: 20 }),
        ]}
      />,
    );

    const rows = tree.root.findAll(
      (n) =>
        typeof n.type === 'string' &&
        n.props.accessibilityRole === 'button' &&
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.includes('birthday'),
    );

    expect(rows).toHaveLength(2);
  });

  it('should show the date and countdown copy for each contact', () => {
    const tree = render(
      <UpcomingBirthdays
        birthdays={[
          birthday({ id: 'today', name: 'Tina Today', month: 3, day: 5, daysUntil: 0 }),
          birthday({ id: 'tom', name: 'Tom Tomorrow', month: 3, day: 6, daysUntil: 1 }),
          birthday({ id: 'later', name: 'Lena Later', month: 3, day: 10, daysUntil: 5 }),
        ]}
      />,
    );

    const text = treeText(tree);

    expect(text).toContain('Today');
    expect(text).toContain('Tomorrow');
    expect(text).toContain('in 5 days');
    expect(text).toContain('Mar 5');
  });

  it('should route to a person when their row is tapped', () => {
    const onSelectFriend = jest.fn();
    const tree = render(
      <UpcomingBirthdays
        birthdays={[birthday({ id: 'a', name: 'Alice Adams', daysUntil: 5 })]}
        onSelectFriend={onSelectFriend}
      />,
    );

    act(() => {
      pressableByLabel(tree, "Alice Adams's birthday in 5 days, Mar 5").props.onPress();
    });

    expect(onSelectFriend).toHaveBeenCalledWith('a');
  });

  it('should commit a circle move on the swipe gesture, writing the destination circle and swapping in an Undo strip', () => {
    const tree = render(
      <UpcomingBirthdays
        birthdays={[birthday({ id: 'a', name: 'Alice Adams', circle: 'close', daysUntil: 5 })]}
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
      <UpcomingBirthdays
        birthdays={[birthday({ id: 'a', name: 'Alice Adams', circle: 'close', daysUntil: 5 })]}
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

  it('should enter multi-select when a row is long-pressed', () => {
    const onEnterSelection = jest.fn();
    const tree = render(
      <UpcomingBirthdays
        birthdays={[birthday({ id: 'a', name: 'Alice Adams', daysUntil: 5 })]}
        selection={makeSelection({ onEnterSelection })}
      />,
    );

    act(() => {
      pressableByLabel(tree, "Alice Adams's birthday in 5 days, Mar 5").props.onLongPress();
    });

    expect(onEnterSelection).toHaveBeenCalledWith('a');
  });

  it('should render rows as selectable checkboxes while multi-select is active', () => {
    const tree = render(
      <UpcomingBirthdays
        birthdays={[birthday({ id: 'a', name: 'Alice Adams', daysUntil: 5 })]}
        selection={makeSelection({ selectionMode: true, selected: new Set(['a']) })}
      />,
    );

    const selectedRow = tree.root.find(
      (n) =>
        n.props.accessibilityRole === 'checkbox' &&
        n.props.accessibilityLabel === 'Deselect Alice Adams',
    );

    expect(selectedRow.props.accessibilityState).toEqual({ selected: true });
  });

  it('should show a graceful empty state when nobody has an upcoming birthday', () => {
    const tree = render(<UpcomingBirthdays birthdays={[]} />);

    const text = treeText(tree);

    expect(text).toContain('No birthdays in the next month');
  });

  it('should label every interactive element for assistive technologies', () => {
    const tree = render(
      <UpcomingBirthdays birthdays={[birthday({ id: 'a', name: 'Alice Adams' })]} />,
    );

    const buttons = tree.root.findAll((n) => n.props.accessibilityRole === 'button');
    const unlabeled = buttons.filter(
      (b) => !b.props.accessibilityLabel || String(b.props.accessibilityLabel).length === 0,
    );

    expect(buttons.length).toBeGreaterThan(0);
    expect(unlabeled).toEqual([]);
  });
});
