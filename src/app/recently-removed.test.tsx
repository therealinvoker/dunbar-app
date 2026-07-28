/// <reference types="jest" />
import { FlatList } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { RemovedPerson } from '@/data/repository';

import RecentlyRemoved, { blockedLabel, removedWhenLabel, restoreSummary } from './recently-removed';

let mockRemoved: RemovedPerson[] = [];
let mockLoading = false;
jest.mock('@/hooks/use-dunbar-data', () => ({
  useRemovedPeople: () => ({ value: mockRemoved, loading: mockLoading }),
}));

const mockRestore = jest.fn((_id: string) => Promise.resolve(true));
jest.mock('@/data/repository', () => ({
  restoreRemovedPerson: (id: string) => mockRestore(id),
  getSettingSync: () => undefined,
}));

const mockShowSuccessToast = jest.fn((_message: string) => {});
jest.mock('@/hooks/use-success-toast', () => ({
  showSuccessToast: (message: string) => mockShowSuccessToast(message),
}));

// The theme + name-order hooks reach the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
}));

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

const makeRemoved = (over: Partial<RemovedPerson> = {}): RemovedPerson => ({
  id: 'p1',
  name: 'Jane Doe',
  initials: 'JD',
  circle: 'close',
  photoUri: null,
  hiddenAt: 1_700_000_000_000,
  lastContactAt: null,
  touchpointCount: 0,
  hasNote: false,
  hasBirthday: false,
  blockedBy: [],
  ...over,
});

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <RecentlyRemoved />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const restoreButton = (
  tree: TestRenderer.ReactTestRenderer,
  name: string,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityLabel === `Restore ${name}` && typeof n.props.onPress === 'function',
  )[0];

const searchInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll((n) => n.props.accessibilityLabel === 'Search removed people')[0];

// Every string the tree renders, joined. `toJSON()` isn't usable here: FlatList
// puts a React context object in its props, which makes the tree circular.
const renderedText = (tree: TestRenderer.ReactTestRenderer): string =>
  tree.root
    .findAll(() => true)
    .flatMap((n) => n.children.filter((child): child is string => typeof child === 'string'))
    .join(' | ');

describe('restoreSummary', () => {
  it('should say what comes back, pluralized', () => {
    const many = restoreSummary(makeRemoved({ touchpointCount: 12 }));
    const one = restoreSummary(makeRemoved({ touchpointCount: 1 }));

    expect(many).toBe('Brings back 12 touchpoints');
    expect(one).toBe('Brings back 1 touchpoint');
  });

  it('should list the note and birthday alongside the touchpoints', () => {
    const summary = restoreSummary(
      makeRemoved({ touchpointCount: 3, hasNote: true, hasBirthday: true }),
    );

    expect(summary).toBe('Brings back 3 touchpoints, a note, their birthday');
  });

  it('should be honest when there is nothing to bring back', () => {
    const summary = restoreSummary(makeRemoved());

    expect(summary).toBe('No saved history');
  });
});

describe('removedWhenLabel', () => {
  const now = 1_700_000_000_000;
  const day = 24 * 60 * 60 * 1000;

  it('should date the removal relative to now', () => {
    const label = removedWhenLabel(now - 3 * day, now);

    expect(label).toBe('Removed 3d ago');
  });

  it('should not invent a date for a row hidden before we stamped it', () => {
    const label = removedWhenLabel(null, now);

    expect(label).toBe('Removed a while ago');
  });
});

describe('blockedLabel', () => {
  it('should name the blocking identity kinds', () => {
    const label = blockedLabel(['phone', 'email']);

    expect(label).toBe('Imports blocked by phone + email');
  });

  it('should present a source-scoped name key as a plain name and dedupe', () => {
    const label = blockedLabel(['namesrc', 'name']);

    expect(label).toBe('Imports blocked by name');
  });

  it('should say nothing when no tombstone is held', () => {
    const label = blockedLabel([]);

    expect(label).toBe('');
  });
});

describe('RecentlyRemoved', () => {
  beforeEach(() => {
    mockRemoved = [];
    mockLoading = false;
    mockRestore.mockClear();
    mockShowSuccessToast.mockClear();
  });

  it('should explain that removal is recoverable rather than destructive', () => {
    const tree = render();

    const text = renderedText(tree);

    expect(text).toContain('it never deletes anything');
  });

  it('should invite the user back when nobody has been removed', () => {
    const tree = render();

    const text = renderedText(tree);

    expect(text).toContain("You haven't removed anyone");
  });

  it('should show a removed person with when they went and what comes back', () => {
    mockRemoved = [makeRemoved({ touchpointCount: 12, hasNote: true })];

    const tree = render();
    const text = renderedText(tree);

    expect(text).toContain('Jane Doe');
    expect(text).toContain('Brings back 12 touchpoints, a note');
  });

  it('should name the tombstone blocking their re-import', () => {
    mockRemoved = [makeRemoved({ blockedBy: ['phone'] })];

    const tree = render();
    const text = renderedText(tree);

    expect(text).toContain('Imports blocked by phone');
  });

  it('should restore the person and confirm it when Restore is pressed', async () => {
    mockRemoved = [makeRemoved()];

    const tree = render();
    await act(async () => {
      restoreButton(tree, 'Jane Doe')?.props.onPress();
    });

    const restoreCalls = mockRestore.mock.calls;
    const toastCalls = mockShowSuccessToast.mock.calls;

    expect(restoreCalls).toEqual([['p1']]);
    expect(toastCalls).toEqual([['Restored Jane Doe']]);
  });

  it('should not claim a restore that the repository refused', async () => {
    mockRemoved = [makeRemoved()];
    mockRestore.mockResolvedValueOnce(false);

    const tree = render();
    await act(async () => {
      restoreButton(tree, 'Jane Doe')?.props.onPress();
    });

    const toastCalls = mockShowSuccessToast.mock.calls;

    expect(toastCalls).toEqual([]);
  });

  it('should tell assistive tech what restoring will do', () => {
    mockRemoved = [makeRemoved({ touchpointCount: 4 })];

    const tree = render();
    const hint = restoreButton(tree, 'Jane Doe')?.props.accessibilityHint;

    expect(hint).toBe('Brings back 4 touchpoints. Also clears the block on future imports.');
  });

  it('should filter the list by name', () => {
    mockRemoved = [makeRemoved(), makeRemoved({ id: 'p2', name: 'Ron Lake', initials: 'RL' })];

    const tree = render();
    act(() => {
      searchInput(tree).props.onChangeText('ron');
    });
    const text = renderedText(tree);

    expect(text).toContain('Ron Lake');
    expect(text).not.toContain('Jane Doe');
  });

  it('should say so when a search matches nobody', () => {
    mockRemoved = [makeRemoved()];

    const tree = render();
    act(() => {
      searchInput(tree).props.onChangeText('nobody');
    });
    const text = renderedText(tree);

    expect(text).toContain('No removed people match');
  });

  it('should virtualize the list so hundreds of removed people do not all mount', () => {
    // A real removed list runs to hundreds of people; rendering them all would
    // stall the screen on open, so the list needs a fixed-height fast path.
    mockRemoved = Array.from({ length: 200 }, (_, i) =>
      makeRemoved({ id: `p${i}`, name: `Person ${i}` }),
    );

    const tree = render();
    const list = tree.root.findByType(FlatList);
    const { getItemLayout, initialNumToRender, windowSize, removeClippedSubviews } = list.props;
    const mountedRows = tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Restore Person '),
    );

    expect(getItemLayout).toBeInstanceOf(Function);
    expect(initialNumToRender).toBe(10);
    expect(windowSize).toBe(9);
    expect(removeClippedSubviews).toBe(true);
    expect(mountedRows.length).toBeLessThan(mockRemoved.length);
  });

  it('should show a loader instead of flashing the empty state while scanning', () => {
    mockLoading = true;

    const tree = render();
    const lists = tree.root.findAllByType(FlatList);
    const text = renderedText(tree);

    expect(lists).toHaveLength(0);
    expect(text).not.toContain("You haven't removed anyone");
  });
});
