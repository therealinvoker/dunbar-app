/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { setCircle, setSetting } from '@/data/repository';
import type { Person } from '@/data/types';

import NewPeople from './new-friends';

let mockPeople: Person[] = [];
let mockAutoRequestSetting: string | undefined;
jest.mock('@/hooks/use-dunbar-data', () => ({
  useNewPeople: () => mockPeople,
  useSetting: () => mockAutoRequestSetting,
}));

jest.mock('@/data/repository', () => ({
  setCircle: jest.fn(() => Promise.resolve()),
  setSetting: jest.fn(() => Promise.resolve()),
}));

// Theme + repository reach the SQLite-backed db, which has no native binding
// under Jest. Stub it to the no-db path (built-in circles/theme).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), navigate: jest.fn(), back: jest.fn(), replace: jest.fn() }),
}));

const mockedSetCircle = setCircle as jest.MockedFunction<typeof setCircle>;
const mockedSetSetting = setSetting as jest.MockedFunction<typeof setSetting>;

const switchByLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) => n.props.accessibilityRole === 'switch' && n.props.accessibilityLabel === label,
  )[0];

const makePerson = (id: string, name: string): Person =>
  ({
    id,
    name,
    initials: name
      .split(' ')
      .map((t) => t[0])
      .join(''),
    circle: 'new',
    cadence: 'Yearly',
    channelLabel: 'from Contacts',
    phone: '5551234567',
    email: `${id}@example.com`,
    photoUri: undefined,
    lastContactDays: 0,
    lastContactAt: Date.now(),
    hasRealContact: false,
    rhythmProgress: 0,
    intervalDays: 0,
    contactNote: undefined,
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
  }) as unknown as Person;

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <NewPeople />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const byLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  )[0];

describe('NewPeople triage', () => {
  afterEach(() => {
    mockPeople = [];
    mockAutoRequestSetting = undefined;
    mockedSetCircle.mockClear();
    mockedSetSetting.mockClear();
  });

  it('should offer a real ring (not the New circle) as an assign target and file the person on tap', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace')];

    const tree = render();
    const addToClose = byLabel(tree, 'Add Ada Lovelace to Close');
    const addToNew = byLabel(tree, 'Add Ada Lovelace to New');

    expect(addToClose).toBeDefined();
    // The intake ("New") circle must NOT be offered as a destination here.
    expect(addToNew).toBeUndefined();

    act(() => {
      addToClose!.props.onPress();
    });

    expect(mockedSetCircle).toHaveBeenCalledWith('p1', 'close');
  });

  it('should return the person to the New circle when Undo is tapped', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace')];

    const tree = render();

    act(() => {
      byLabel(tree, 'Add Ada Lovelace to Close')!.props.onPress();
    });

    const undo = byLabel(tree, 'Undo');

    expect(undo).toBeDefined();

    act(() => {
      undo!.props.onPress();
    });

    expect(mockedSetCircle).toHaveBeenLastCalledWith('p1', 'new');
  });

  it('should show the empty state when there is no one left to sort', () => {
    mockPeople = [];

    const tree = render();
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('No one left to');
  });

  it('auto-request switch is OFF by default and turns the feature on when tapped', () => {
    mockAutoRequestSetting = undefined; // never set ⇒ opt-in OFF

    const tree = render();
    const toggle = switchByLabel(tree, 'Automatic Assistant requests');

    expect(toggle).toBeDefined();
    expect(toggle!.props.accessibilityState.checked).toBe(false);

    act(() => {
      toggle!.props.onPress();
    });

    expect(mockedSetSetting).toHaveBeenCalledWith('assistant_auto_request_enabled', 'true');
  });
});
