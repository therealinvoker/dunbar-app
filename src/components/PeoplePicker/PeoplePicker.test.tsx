/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';

import { PeoplePicker } from './PeoplePicker';

// The theme hook reaches through the repository to the SQLite-backed db, which
// has no native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('@/hooks/use-name-order', () => ({ useDisplayName: () => (name: string) => name }));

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

function render(props: {
  visible?: boolean;
  onClose?: () => void;
  onSelect?: (p: Person) => void;
}): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <PeoplePicker
          visible={props.visible ?? true}
          onClose={props.onClose ?? jest.fn()}
          onSelect={props.onSelect ?? jest.fn()}
          emptyText="No imported people to link."
        />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const rowByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  );

beforeEach(() => {
  mockPeopleList.length = 0;
});

describe('PeoplePicker', () => {
  it('should render a selectable row for each person', () => {
    mockPeopleList.push(person({ id: '1', name: 'Ada Lovelace' }));
    const tree = render({});

    const row = rowByLabel(tree, 'Select Ada Lovelace');

    expect(row.props.accessibilityRole).toBe('button');
  });

  it('should hand the tapped person to onSelect', () => {
    const chosen = person({ id: '2', name: 'Grace Hopper', email: 'grace@example.com' });
    mockPeopleList.push(chosen);
    const onSelect = jest.fn();
    const tree = render({ onSelect });

    act(() => {
      rowByLabel(tree, 'Select Grace Hopper').props.onPress();
    });

    expect(onSelect).toHaveBeenCalledWith(chosen);
  });

  it('should show the empty message when there are no people', () => {
    const tree = render({});

    const empty = tree.root.findAll(
      (n) => typeof n.props.children === 'string' && n.props.children === 'No imported people to link.',
    );

    expect(empty.length).toBeGreaterThan(0);
  });

  // The search field owns its focus affordance via the CONTAINER's borderColor
  // (the input's UA outline is stripped on web). The container style is
  // `[styles.search, searchFocused && styles.searchFocused]`, so the optional
  // second entry is falsey when unfocused and the focused style when focused.
  it('should apply the focused container style on focus and clear it on blur', () => {
    const tree = render({});
    const input = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Search your people' && typeof n.props.onFocus === 'function',
    )[0];
    // The search icon sits directly inside the search container View, so its
    // parent is that container. The container style is
    // `[styles.search, searchFocused && styles.searchFocused]` — the [1] entry is
    // falsey when unfocused and the focused style once the input gains focus.
    const icon = tree.root.findAll(
      (n) => typeof n.props.children === 'string' && n.props.children === '⌕',
    )[0];
    const focusEntry = (): unknown => (icon.parent!.props.style as unknown[])[1];

    expect(focusEntry()).toBeFalsy();

    act(() => input.props.onFocus());

    expect(focusEntry()).toBeTruthy();

    act(() => input.props.onBlur());

    expect(focusEntry()).toBeFalsy();
  });
});
