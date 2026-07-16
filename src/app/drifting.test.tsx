/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { CircleKey } from '@/constants/theme';
import { setCircleQuiet } from '@/data/repository';
import type { Person } from '@/data/types';

import Drifting from './drifting';

let mockPeople: Person[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({
  useDrifting: () => mockPeople,
}));

jest.mock('@/data/repository', () => ({
  getSettingSync: () => undefined,
  setSetting: jest.fn(),
  setCircleQuiet: jest.fn(() => Promise.resolve()),
  hideContactWithUndo: jest.fn(() => Promise.resolve(undefined)),
  mergePeopleWithUndo: jest.fn(() => Promise.resolve(undefined)),
  undoHide: jest.fn(),
  undoMerge: jest.fn(),
}));

jest.mock('@/data/store', () => ({
  ...jest.requireActual('@/data/store'),
  bumpVersionSoon: jest.fn(),
}));

// The theme + repository reach the SQLite-backed db, which has no native binding
// under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), navigate: jest.fn(), back: jest.fn(), replace: jest.fn() }),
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

const makePerson = (id: string, name: string): Person =>
  ({
    id,
    name,
    initials: name
      .split(' ')
      .map((t) => t[0])
      .join(''),
    circle: 'friends',
    cadence: 'Monthly',
    channelLabel: 'usually texts',
    phone: '5551234567',
    email: `${id}@example.com`,
    photoUri: undefined,
    lastContactDays: 90,
    lastContactAt: Date.now(),
    hasRealContact: true,
    rhythmProgress: 0.5,
    intervalDays: 30,
    contactNote: undefined,
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
  }) as unknown as Person;

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

let trees: TestRenderer.ReactTestRenderer[] = [];

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <Drifting />
      </SafeAreaProvider>,
    );
  });
  trees.push(tree);
  return tree;
}

const rowLongPress = (
  tree: TestRenderer.ReactTestRenderer,
  name: string,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityLabel === `Open ${name}` && typeof n.props.onLongPress === 'function',
  )[0];

const selectRow = (
  tree: TestRenderer.ReactTestRenderer,
  name: string,
): ReactTestInstance | undefined =>
  tree.root.findAll((n) => n.props.accessibilityLabel === `Select ${name}`)[0];

const byLabelPrefix = (
  tree: TestRenderer.ReactTestRenderer,
  prefix: string,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith(prefix),
  )[0];

describe('Drifting multi-select', () => {
  afterEach(() => {
    mockPeople = [];
  });

  it('should keep rows as tappable buttons that open the person by default', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace')];

    const tree = render();
    const row = rowLongPress(tree, 'Ada Lovelace');

    expect(row?.props.accessibilityRole).toBe('button');
    expect(row?.props.accessibilityHint).toContain('Swipe to move between circles');
  });

  it('should enter selection mode with a bottom action bar when a row is long-pressed', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace')];

    const tree = render();
    const row = rowLongPress(tree, 'Ada Lovelace');

    expect(row).toBeDefined();

    act(() => {
      row!.props.onLongPress();
    });

    const cancel = byLabelPrefix(tree, 'Cancel selection');
    const del = byLabelPrefix(tree, 'Delete ');
    const merge = byLabelPrefix(tree, 'Merge ');

    expect(cancel).toBeDefined();
    expect(del?.props.accessibilityLabel).toBe('Delete 1 selected contact');
    expect(merge?.props.accessibilityLabel).toBe('Merge 1 selected contacts');
  });

  it('should keep Merge disabled at one selected and enable it at two', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace'), makePerson('p2', 'Alan Turing')];

    const tree = render();

    act(() => {
      rowLongPress(tree, 'Ada Lovelace')!.props.onLongPress();
    });

    const mergeAtOne = byLabelPrefix(tree, 'Merge ');

    expect(mergeAtOne?.props.accessibilityState).toEqual({ disabled: true });

    act(() => {
      selectRow(tree, 'Alan Turing')!.props.onPress();
    });

    const mergeAtTwo = byLabelPrefix(tree, 'Merge ');

    expect(mergeAtTwo?.props.accessibilityLabel).toBe('Merge 2 selected contacts');
    expect(mergeAtTwo?.props.accessibilityState).toEqual({ disabled: false });
  });

  it('should trigger the pending-delete Undo strip when Delete is pressed with one selected', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace')];

    const tree = render();

    act(() => {
      rowLongPress(tree, 'Ada Lovelace')!.props.onLongPress();
    });
    act(() => {
      byLabelPrefix(tree, 'Delete ')!.props.onPress();
    });

    // Selection bar is gone (exited selection) and the row is replaced by the
    // inline "Deleted · Undo" strip.
    const undo = byLabelPrefix(tree, 'Undo delete');
    const cancel = byLabelPrefix(tree, 'Cancel selection');

    expect(undo).toBeDefined();
    expect(cancel).toBeUndefined();
  });

  it('should exit selection mode when Cancel is pressed', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace')];

    const tree = render();

    act(() => {
      rowLongPress(tree, 'Ada Lovelace')!.props.onLongPress();
    });
    act(() => {
      byLabelPrefix(tree, 'Cancel selection')!.props.onPress();
    });

    const del = byLabelPrefix(tree, 'Delete ');

    expect(del).toBeUndefined();
  });
});

describe('Drifting swipe-to-move', () => {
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
    mockPeople = [];
    capturedOnMove = null;
    mockedSetCircleQuiet.mockClear();
  });

  it('should commit a circle move on the swipe gesture, writing the destination circle and swapping in an Undo strip', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace')];

    const tree = render();

    act(() => {
      capturedOnMove?.('p1', 'friends', 'Ada Lovelace', 'network');
    });

    const undo = byLabelPrefix(tree, 'Undo move to');

    expect(mockedSetCircleQuiet).toHaveBeenCalledWith('p1', 'network');
    expect(undo).toBeDefined();
  });

  it('should reverse the move when Undo is tapped, writing the original circle back', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace')];

    const tree = render();

    act(() => {
      capturedOnMove?.('p1', 'friends', 'Ada Lovelace', 'network');
    });
    mockedSetCircleQuiet.mockClear();

    act(() => {
      byLabelPrefix(tree, 'Undo move to')!.props.onPress();
    });

    expect(mockedSetCircleQuiet).toHaveBeenCalledWith('p1', 'friends');
  });
});
