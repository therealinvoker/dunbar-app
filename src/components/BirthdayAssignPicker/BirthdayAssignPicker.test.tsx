/// <reference types="jest" />
import type { ReactNode } from 'react';
import { Modal, Platform } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { setBirthday } from '@/data/repository';
import type { Person } from '@/data/types';

import { BirthdayAssignPicker } from './BirthdayAssignPicker';

// The theme + name-order hooks reach through the repository to the SQLite-backed
// db, which has no native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The picker writes through the repository gateway; assert on that call and keep
// the real module's other exports (the theme hooks read them).
jest.mock('@/data/repository', () => ({
  ...jest.requireActual('@/data/repository'),
  setBirthday: jest.fn(() => Promise.resolve()),
}));

jest.mock('@/hooks/use-name-order', () => ({ useDisplayName: () => (name: string) => name }));

// SidePanel is the desktop-web presentation shell; Jest resolves its NATIVE stub,
// which renders nothing. Pass children through so the web-branch tests can drive
// the same content the desktop bundle shows. Harmless for the native tests, which
// go through `Modal` instead.
jest.mock('@/components/SidePanel', () => ({
  SidePanel: ({ children }: { children: ReactNode }) => children,
}));

let mockPeople: Person[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({ usePeople: () => mockPeople }));

const mockedSetBirthday = setBirthday as jest.MockedFunction<typeof setBirthday>;

const person = (over: Partial<Person> & Pick<Person, 'id' | 'name'>): Person =>
  ({
    initials: over.name.slice(0, 1),
    circle: 'friends',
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

let trees: TestRenderer.ReactTestRenderer[] = [];

function render(onClose: () => void = jest.fn()): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <BirthdayAssignPicker visible onClose={onClose} />
      </SafeAreaProvider>,
    );
  });
  trees.push(tree);
  return tree;
}

const buttonByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.find(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  );

const findButton = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  )[0];

const inputByLabel = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance =>
  tree.root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onChangeText === 'function',
  )[0];

const treeText = (tree: TestRenderer.ReactTestRenderer): string => JSON.stringify(tree.toJSON());

/** Type into the search field and let the deferred filter settle. */
function search(tree: TestRenderer.ReactTestRenderer, text: string): void {
  act(() => {
    inputByLabel(tree, 'Search your friends').props.onChangeText(text);
  });
}

/** Walk the who → date steps for `name`, picking `month` (1-12) and `day`. */
function pickDate(tree: TestRenderer.ReactTestRenderer, month: string, day: number): void {
  act(() => {
    buttonByLabel(tree, month).props.onPress();
  });
  act(() => {
    buttonByLabel(tree, `Day ${day}`).props.onPress();
  });
}

describe('BirthdayAssignPicker', () => {
  beforeEach(() => {
    mockPeople = [];
  });

  afterEach(() => {
    act(() => {
      for (const tree of trees) tree.unmount();
    });
    trees = [];
    mockedSetBirthday.mockClear();
  });

  it('should list the friends still missing a birthday before anything is typed', () => {
    mockPeople = [
      person({ id: 'a', name: 'Ada Lovelace' }),
      person({ id: 'g', name: 'Grace Hopper', birthday: { month: 12, day: 9, year: null } }),
    ];
    const tree = render();

    const missing = findButton(tree, 'Add a birthday for Ada Lovelace');
    const known = findButton(tree, 'Add a birthday for Grace Hopper');

    expect(missing).toBeDefined();
    expect(known).toBeUndefined();
  });

  it('should narrow the list to the typed query', () => {
    mockPeople = [person({ id: 'a', name: 'Ada Lovelace' }), person({ id: 'b', name: 'Bob Brown' })];
    const tree = render();

    search(tree, 'ada');

    const match = findButton(tree, 'Add a birthday for Ada Lovelace');
    const other = findButton(tree, 'Add a birthday for Bob Brown');
    expect(match).toBeDefined();
    expect(other).toBeUndefined();
  });

  it('should distinguish two friends who share a name by their handle', () => {
    mockPeople = [
      person({ id: '1', name: 'Jane Doe', phone: '+15551234567' }),
      person({ id: '2', name: 'Jane Doe', email: 'jane@example.com' }),
    ];
    const tree = render();

    search(tree, 'jane');

    const byPhone = findButton(tree, 'Add a birthday for Jane Doe, +15551234567');
    const byEmail = findButton(tree, 'Add a birthday for Jane Doe, jane@example.com');
    expect(byPhone).toBeDefined();
    expect(byEmail).toBeDefined();
  });

  it('should tell the user when nothing matches the query', () => {
    mockPeople = [person({ id: 'a', name: 'Ada Lovelace' })];
    const tree = render();

    search(tree, 'zzzz');

    const text = treeText(tree);
    expect(text).toContain('No friends match');
  });

  it('should save the picked month and day with no year', () => {
    mockPeople = [person({ id: 'a', name: 'Ada Lovelace' })];
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Add a birthday for Ada Lovelace').props.onPress();
    });
    pickDate(tree, 'March', 14);
    act(() => {
      buttonByLabel(tree, 'Save birthday').props.onPress();
    });

    expect(mockedSetBirthday).toHaveBeenCalledWith('a', { month: 3, day: 14, year: null });
  });

  it('should save the optional year when one is entered', () => {
    mockPeople = [person({ id: 'a', name: 'Ada Lovelace' })];
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Add a birthday for Ada Lovelace').props.onPress();
    });
    pickDate(tree, 'December', 10);
    act(() => {
      inputByLabel(tree, 'Birth year (optional)').props.onChangeText('1990');
    });
    act(() => {
      buttonByLabel(tree, 'Save birthday').props.onPress();
    });

    expect(mockedSetBirthday).toHaveBeenCalledWith('a', { month: 12, day: 10, year: 1990 });
  });

  it('should close after a successful save', () => {
    mockPeople = [person({ id: 'a', name: 'Ada Lovelace' })];
    const onClose = jest.fn();
    const tree = render(onClose);

    act(() => {
      buttonByLabel(tree, 'Add a birthday for Ada Lovelace').props.onPress();
    });
    pickDate(tree, 'March', 14);
    act(() => {
      buttonByLabel(tree, 'Save birthday').props.onPress();
    });

    expect(onClose).toHaveBeenCalled();
  });

  it('should present a friend who already has a birthday as an edit, prefilled', () => {
    mockPeople = [
      person({ id: 'g', name: 'Grace Hopper', birthday: { month: 12, day: 9, year: 1906 } }),
    ];
    const tree = render();

    search(tree, 'grace');
    act(() => {
      buttonByLabel(tree, 'Edit Grace Hopper’s birthday, 🎂 December 9, 1906').props.onPress();
    });

    const text = treeText(tree);
    const update = findButton(tree, 'Update birthday');
    const save = findButton(tree, 'Save birthday');
    expect(text).toContain('Currently December 9, 1906');
    expect(update).toBeDefined();
    expect(save).toBeUndefined();
  });

  it('should not write when the prefilled date is submitted unchanged', () => {
    mockPeople = [
      person({ id: 'g', name: 'Grace Hopper', birthday: { month: 12, day: 9, year: 1906 } }),
    ];
    const tree = render();

    search(tree, 'grace');
    act(() => {
      buttonByLabel(tree, 'Edit Grace Hopper’s birthday, 🎂 December 9, 1906').props.onPress();
    });
    act(() => {
      buttonByLabel(tree, 'Update birthday').props.onPress();
    });

    expect(mockedSetBirthday).not.toHaveBeenCalled();
  });

  it('should clear a stored birthday through the repository', () => {
    mockPeople = [
      person({ id: 'g', name: 'Grace Hopper', birthday: { month: 12, day: 9, year: null } }),
    ];
    const tree = render();

    search(tree, 'grace');
    act(() => {
      buttonByLabel(tree, 'Edit Grace Hopper’s birthday, 🎂 December 9').props.onPress();
    });
    act(() => {
      buttonByLabel(tree, 'Remove Grace Hopper’s birthday').props.onPress();
    });

    expect(mockedSetBirthday).toHaveBeenCalledWith('g', null);
  });

  it('should offer no Remove control for a friend with no birthday yet', () => {
    mockPeople = [person({ id: 'a', name: 'Ada Lovelace' })];
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Add a birthday for Ada Lovelace').props.onPress();
    });

    const remove = findButton(tree, 'Remove Ada Lovelace’s birthday');
    expect(remove).toBeUndefined();
  });

  it('should reject an implausible year instead of writing it', () => {
    mockPeople = [person({ id: 'a', name: 'Ada Lovelace' })];
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Add a birthday for Ada Lovelace').props.onPress();
    });
    pickDate(tree, 'March', 14);
    act(() => {
      inputByLabel(tree, 'Birth year (optional)').props.onChangeText('90');
    });
    act(() => {
      buttonByLabel(tree, 'Save birthday').props.onPress();
    });

    const text = treeText(tree);
    expect(mockedSetBirthday).not.toHaveBeenCalled();
    expect(text).toContain('four-digit birth year');
  });

  it('should drop a day the newly picked month does not have', () => {
    mockPeople = [person({ id: 'a', name: 'Ada Lovelace' })];
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Add a birthday for Ada Lovelace').props.onPress();
    });
    pickDate(tree, 'January', 31);
    act(() => {
      buttonByLabel(tree, 'February').props.onPress();
    });
    act(() => {
      buttonByLabel(tree, 'Save birthday').props.onPress();
    });

    const text = treeText(tree);
    expect(mockedSetBirthday).not.toHaveBeenCalled();
    expect(text).toContain('Pick a month and a day.');
  });

  it('should return to the search step from the date step', () => {
    mockPeople = [person({ id: 'a', name: 'Ada Lovelace' })];
    const tree = render();

    act(() => {
      buttonByLabel(tree, 'Add a birthday for Ada Lovelace').props.onPress();
    });
    act(() => {
      buttonByLabel(tree, 'Back to search').props.onPress();
    });

    const row = findButton(tree, 'Add a birthday for Ada Lovelace');
    expect(row).toBeDefined();
  });
});

// The desktop app renders this same source as an Expo Web export, where the
// picker swaps its native Modal for the right-hand SidePanel. The month/day grid
// is plain Pressables (no platform date picker), so the whole flow must behave
// identically on that branch.
describe('BirthdayAssignPicker on desktop web', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    mockPeople = [];
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalOS, configurable: true });
    act(() => {
      for (const tree of trees) tree.unmount();
    });
    trees = [];
    mockedSetBirthday.mockClear();
  });

  it('should present in a side panel rather than a native modal', () => {
    mockPeople = [person({ id: 'a', name: 'Ada Lovelace' })];
    const tree = render();

    const modals = tree.root.findAllByType(Modal);

    expect(modals).toHaveLength(0);
  });

  it('should search, pick a date, and save through the same flow as native', () => {
    mockPeople = [person({ id: 'a', name: 'Ada Lovelace' }), person({ id: 'b', name: 'Bob Brown' })];
    const tree = render();

    search(tree, 'ada');
    act(() => {
      buttonByLabel(tree, 'Add a birthday for Ada Lovelace').props.onPress();
    });
    pickDate(tree, 'July', 4);
    act(() => {
      buttonByLabel(tree, 'Save birthday').props.onPress();
    });

    expect(mockedSetBirthday).toHaveBeenCalledWith('a', { month: 7, day: 4, year: null });
  });
});
