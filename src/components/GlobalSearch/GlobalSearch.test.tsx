/// <reference types="jest" />
import { Platform } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';

import { GlobalSearch } from './GlobalSearch';

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('@/hooks/use-name-order', () => ({ useDisplayName: () => (name: string) => name }));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));

const mockPeopleList: Person[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({ usePeople: () => mockPeopleList }));

const person = (over: Partial<Person> & Pick<Person, 'id' | 'name'>): Person =>
  ({
    initials: over.name.slice(0, 1),
    circle: 'inner',
    cadence: 'monthly',
    channelLabel: '',
    lastContactDays: 0,
    lastContactAt: 0,
    hasRealContact: false,
    rhythmProgress: 0,
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
    ...over,
  }) as Person;

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <GlobalSearch />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const byLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props.accessibilityLabel === label);

const searchInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.findAll(
    (n) => n.props.accessibilityLabel === 'Search your people' && typeof n.props.onChangeText === 'function',
  )[0];

beforeEach(() => {
  mockPeopleList.length = 0;
  mockPush.mockClear();
});

describe('GlobalSearch (native)', () => {
  it('should render a search icon button that opens the /search overlay', () => {
    const tree = render();

    const button = byLabel(tree, 'Search your people')[0];
    act(() => button.props.onPress());

    expect(button.props.accessibilityRole).toBe('button');
    expect(mockPush).toHaveBeenCalledWith('/search');
  });
});

describe('GlobalSearch (web)', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    Platform.OS = 'web';
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should filter people by the typed query and show matching results', () => {
    mockPeopleList.push(person({ id: '1', name: 'Ada Lovelace' }));
    mockPeopleList.push(person({ id: '2', name: 'Grace Hopper' }));
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('grace'));

    const graceRow = byLabel(tree, 'Open Grace Hopper');
    const adaRow = byLabel(tree, 'Open Ada Lovelace');

    expect(graceRow.length).toBeGreaterThan(0);
    expect(adaRow.length).toBe(0);
  });

  it('should navigate to the person detail when a result is selected', () => {
    mockPeopleList.push(person({ id: '42', name: 'Grace Hopper' }));
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('grace'));
    act(() => byLabel(tree, 'Open Grace Hopper')[0].props.onPress());

    expect(mockPush).toHaveBeenCalledWith('/person/42');
  });

  it('should show an empty message when nothing matches the query', () => {
    mockPeopleList.push(person({ id: '1', name: 'Ada Lovelace' }));
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('zzzznomatch'));

    const empty = tree.root.findAll(
      (n) => typeof n.props.children === 'string' && n.props.children.startsWith('No matches for'),
    );

    expect(empty.length).toBeGreaterThan(0);
  });

  it('should clear the query when the clear affordance is pressed', () => {
    mockPeopleList.push(person({ id: '1', name: 'Ada Lovelace' }));
    const tree = render();

    act(() => searchInput(tree).props.onChangeText('ada'));
    act(() => byLabel(tree, 'Clear search')[0].props.onPress());

    const input = searchInput(tree);

    expect(input.props.value).toBe('');
  });
});
