/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import type { Person } from '@/data/types';

import MessagePerson from './message-person';

// The theme hook (via the repository) imports the SQLite-backed db at load
// time, which has no native binding under Jest. Stub it to the no-db path so
// the screen can render in isolation. `jest.mock` is hoisted above the imports.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Control the route param + navigation without a router root.
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: 'p1' }),
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));

// `mock`-prefixed names are allowed inside a jest.mock factory; drive the person
// the screen loads (undefined exercises the "not found" fallback).
let mockPerson: Person | undefined;
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePerson: () => mockPerson,
}));

const person: Person = {
  id: 'p1',
  name: 'Jane Doe',
  initials: 'JD',
  circle: 'inner',
  cadence: 'Monthly',
  channelLabel: 'usually texts',
  phone: '5551234567',
  lastContactDays: 3,
  lastContactAt: Date.now(),
  hasRealContact: true,
  rhythmProgress: 0.5,
  touchpoints: [],
  reps: { texts: 0, calls: 0, inPerson: 0 },
};

// Provide synchronous safe-area metrics so `Screen` (which reads
// `useSafeAreaInsets`) can render without a live native provider.
const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>{element}</SafeAreaProvider>,
    );
  });
  return tree;
}

describe('MessagePerson', () => {
  it('should render the compose sheet with the recipient name and an Add photo control', () => {
    mockPerson = person;

    const tree = render(<MessagePerson />);
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Jane Doe');
    expect(json).toContain('Add photo');
  });

  it('should render a Send control for a contact with a phone number', () => {
    mockPerson = person;

    const tree = render(<MessagePerson />);
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Send');
  });

  it('should show a not-found fallback when the person is missing', () => {
    mockPerson = undefined;

    const tree = render(<MessagePerson />);
    const json = JSON.stringify(tree.toJSON());

    expect(json).toContain('Person not found.');
  });
});
