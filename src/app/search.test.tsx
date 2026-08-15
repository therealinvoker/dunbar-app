/// <reference types="jest" />
import { InteractionManager } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { CircleKey } from '@/constants/theme';
import { setCircleQuiet } from '@/data/repository';
import type { Person } from '@/data/types';

import Search from './search';

// The overlay defers its heavy results panel behind `InteractionManager` so the
// open transition stays light. Run interactions synchronously by default so the
// existing behavioral assertions (type → results) see the panel immediately; the
// deferred-open test below overrides this once to capture the pending task.
beforeAll(() => {
  jest.spyOn(InteractionManager, 'runAfterInteractions').mockImplementation((task) => {
    if (typeof task === 'function') (task as () => void)();
    return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
  });
});

let mockPeople: Person[] = [];
let mockAllTags: { personId: string; tag: string }[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePeople: () => mockPeople,
  useAllRelationships: () => [],
  useAllTags: () => mockAllTags,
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

jest.mock('@/hooks/use-name-order', () => ({ useDisplayName: () => (name: string) => name }));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, navigate: jest.fn(), back: jest.fn(), replace: jest.fn() }),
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

// Stub the shared swipe-move gesture so a test can drive a "move committed"
// deterministically (the real worklet gesture can't fire under Jest). The hook is
// covered by its own co-located test; here we verify the wiring is preserved.
let capturedOnMove:
  | ((id: string, from: CircleKey, name: string, target: CircleKey, fromIndex: number) => void)
  | null = null;
jest.mock('@/hooks/use-circle-swipe-move', () => ({
  useCircleSwipeMove: (params: {
    onMove: (id: string, from: CircleKey, name: string, target: CircleKey, fromIndex: number) => void;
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
        <Search />
      </SafeAreaProvider>,
    );
  });
  trees.push(tree);
  return tree;
}

const typeQuery = (tree: TestRenderer.ReactTestRenderer, text: string): void => {
  const input = tree.root.findAll(
    (n) =>
      n.props.accessibilityLabel === 'Search all contacts' && typeof n.props.onChangeText === 'function',
  )[0];
  act(() => input.props.onChangeText(text));
};

const rowByOpen = (
  tree: TestRenderer.ReactTestRenderer,
  name: string,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) => n.props.accessibilityLabel === `Open ${name}` && typeof n.props.onLongPress === 'function',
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
    (n) => typeof n.props.accessibilityLabel === 'string' && n.props.accessibilityLabel.startsWith(prefix),
  )[0];

describe('Search overlay — results + navigation', () => {
  afterEach(() => {
    mockPeople = [];
    mockAllTags = [];
    mockPush.mockClear();
  });

  it('should list only the people matching the typed query', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace'), makePerson('p2', 'Grace Hopper')];

    const tree = render();
    typeQuery(tree, 'grace');

    const grace = rowByOpen(tree, 'Grace Hopper');
    const ada = rowByOpen(tree, 'Ada Lovelace');

    expect(grace?.props.accessibilityRole).toBe('button');
    expect(grace?.props.accessibilityHint).toContain('Swipe to move between circles');
    expect(ada).toBeUndefined();
  });

  it('should match a person when query tokens span the name and the mailing address', () => {
    mockPeople = [
      { ...makePerson('p1', 'David Levine'), mailingAddress: 'Whistler, BC' } as Person,
      makePerson('p2', 'Grace Hopper'),
    ];

    const tree = render();
    typeQuery(tree, 'david whistler');

    const david = rowByOpen(tree, 'David Levine');
    const grace = rowByOpen(tree, 'Grace Hopper');

    expect(david).toBeDefined();
    expect(grace).toBeUndefined();
  });

  it('should match regardless of token order (whistler david)', () => {
    mockPeople = [{ ...makePerson('p1', 'David Levine'), mailingAddress: 'Whistler, BC' } as Person];

    const tree = render();
    typeQuery(tree, 'whistler david');

    const david = rowByOpen(tree, 'David Levine');

    expect(david).toBeDefined();
  });

  it('should NOT match when one token lands in no field', () => {
    mockPeople = [{ ...makePerson('p1', 'David Levine'), mailingAddress: 'Whistler, BC' } as Person];

    const tree = render();
    typeQuery(tree, 'david surfing');

    const david = rowByOpen(tree, 'David Levine');

    expect(david).toBeUndefined();
  });

  it('should match a person by one of their tags', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace'), makePerson('p2', 'Grace Hopper')];
    mockAllTags = [
      { personId: 'p1', tag: 'Mathematician' },
      { personId: 'p1', tag: 'climbing' },
    ];

    const tree = render();
    typeQuery(tree, 'climbing');

    const ada = rowByOpen(tree, 'Ada Lovelace');
    const grace = rowByOpen(tree, 'Grace Hopper');

    expect(ada).toBeDefined();
    expect(grace).toBeUndefined();
  });

  it('should AND-match a tag token alongside a name token', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace')];
    mockAllTags = [{ personId: 'p1', tag: 'Product Manager' }];

    const tree = render();
    typeQuery(tree, 'ada "product manager"');

    const ada = rowByOpen(tree, 'Ada Lovelace');

    expect(ada).toBeDefined();
  });

  it('should open the person detail when a result is tapped', () => {
    mockPeople = [makePerson('p42', 'Grace Hopper')];

    const tree = render();
    typeQuery(tree, 'grace');
    act(() => rowByOpen(tree, 'Grace Hopper')!.props.onPress());

    expect(mockPush).toHaveBeenCalledWith('/person/p42');
  });

  it('should show an empty message when nothing matches', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace')];

    const tree = render();
    typeQuery(tree, 'zzzznope');

    const empty = tree.root.findAll(
      (n) => typeof n.props.children === 'string' && n.props.children.startsWith('No matches for'),
    );

    expect(empty.length).toBeGreaterThan(0);
  });
});

describe('Search overlay — preserved multi-select', () => {
  afterEach(() => {
    mockPeople = [];
    mockPush.mockClear();
  });

  it('should enter selection mode with a bottom action bar when a result is long-pressed', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace')];

    const tree = render();
    typeQuery(tree, 'ada');
    act(() => rowByOpen(tree, 'Ada Lovelace')!.props.onLongPress());

    const cancel = byLabelPrefix(tree, 'Cancel selection');
    const del = byLabelPrefix(tree, 'Delete ');
    const merge = byLabelPrefix(tree, 'Merge ');

    expect(cancel).toBeDefined();
    expect(del?.props.accessibilityLabel).toBe('Delete 1 selected contact');
    expect(merge?.props.accessibilityLabel).toBe('Merge 1 selected contacts');
  });

  it('should enable Merge once a second result is selected', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace'), makePerson('p2', 'Alan Turing')];

    const tree = render();
    typeQuery(tree, 'a'); // matches both names
    act(() => rowByOpen(tree, 'Ada Lovelace')!.props.onLongPress());

    const mergeAtOne = byLabelPrefix(tree, 'Merge ');

    expect(mergeAtOne?.props.accessibilityState).toEqual({ disabled: true });

    act(() => selectRow(tree, 'Alan Turing')!.props.onPress());

    const mergeAtTwo = byLabelPrefix(tree, 'Merge ');

    expect(mergeAtTwo?.props.accessibilityLabel).toBe('Merge 2 selected contacts');
    expect(mergeAtTwo?.props.accessibilityState).toEqual({ disabled: false });
  });

  it('should swap in the pending-delete Undo strip when Delete is pressed', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace')];

    const tree = render();
    typeQuery(tree, 'ada');
    act(() => rowByOpen(tree, 'Ada Lovelace')!.props.onLongPress());
    act(() => byLabelPrefix(tree, 'Delete ')!.props.onPress());

    const undo = byLabelPrefix(tree, 'Undo delete');
    const cancel = byLabelPrefix(tree, 'Cancel selection');

    expect(undo).toBeDefined();
    expect(cancel).toBeUndefined();
  });
});

describe('Search overlay — deferred open (perf)', () => {
  afterEach(() => {
    mockPeople = [];
    mockPush.mockClear();
  });

  it('should defer the heavy results panel until interactions settle, then populate', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace')];
    // Capture (don't run) the first deferred task so we can observe the pre-ready
    // shell, then release it and confirm results mount.
    let deferred: (() => void) | null = null;
    (InteractionManager.runAfterInteractions as jest.Mock).mockImplementationOnce((task) => {
      deferred = task as () => void;
      return { then: () => undefined, done: () => undefined, cancel: () => undefined };
    });

    const tree = render();
    typeQuery(tree, 'ada');

    // Before interactions settle, the results machinery hasn't mounted — no rows.
    expect(rowByOpen(tree, 'Ada Lovelace')).toBeUndefined();

    act(() => deferred?.());

    // Once settled, the results populate exactly as before.
    expect(rowByOpen(tree, 'Ada Lovelace')).toBeDefined();
  });
});

describe('Search overlay — swipe-to-move', () => {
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
    mockPeople = [];
    capturedOnMove = null;
    mockedSetCircleQuiet.mockClear();
    mockPush.mockClear();
  });

  it('should commit a circle move from a result, writing the destination and swapping in an Undo strip', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace')];

    const tree = render();
    typeQuery(tree, 'ada');

    act(() => {
      capturedOnMove?.('p1', 'friends', 'Ada Lovelace', 'network', 0);
    });

    const undo = byLabelPrefix(tree, 'Undo move to');

    expect(mockedSetCircleQuiet).toHaveBeenCalledWith('p1', 'network');
    expect(undo).toBeDefined();
  });
});
