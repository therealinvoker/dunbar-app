/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';

import Share from './share';

// The theme/circle hooks (via the repository) import the SQLite-backed db at
// load time, which has no native binding under Jest. Stub it to the no-db path
// so `useCircles` falls back to the built-in five and the screen renders alone.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// Control the shared payload (route params) and capture navigation.
let mockParams: { imageUri?: string; text?: string; webUrl?: string } = {};
const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ replace: mockReplace, back: jest.fn(), push: jest.fn() }),
}));

// Drive the circle membership the picker buckets and counts.
let mockPeople: Person[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({ usePeople: () => mockPeople }));

const makePerson = (id: string, name: string, circle: string): Person => ({
  id,
  name,
  initials: name.slice(0, 2).toUpperCase(),
  circle,
  cadence: 'Monthly',
  channelLabel: 'usually texts',
  phone: '5551234567',
  email: `${id}@example.com`,
  lastContactDays: 3,
  lastContactAt: Date.now(),
  hasRealContact: true,
  rhythmProgress: 0.5,
  touchpoints: [],
  reps: { texts: 0, calls: 0, inPerson: 0 },
});

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <Share />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const byLabel = (
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): ReactTestInstance | undefined =>
  tree.root.findAll((n) => n.props.accessibilityLabel === label)[0];

const searchInput = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance =>
  tree.root.find((n) => n.props.placeholder === 'Search circles');

describe('Share', () => {
  beforeEach(() => {
    mockParams = {};
    mockPeople = [
      makePerson('a', 'Alice', 'inner'),
      makePerson('b', 'Bob', 'inner'),
      makePerson('c', 'Cara', 'friends'),
    ];
    jest.clearAllMocks();
  });

  it('should render the search field and only circles that have members', () => {
    const tree = render();

    const search = searchInput(tree);
    const inner = byLabel(tree, 'Share to Inner');
    const friends = byLabel(tree, 'Share to Friends');
    const close = byLabel(tree, 'Share to Close');

    expect(search).toBeDefined();
    expect(inner).toBeDefined();
    expect(friends).toBeDefined();
    expect(close).toBeUndefined();
  });

  it('should narrow the circle list as the search query changes', () => {
    const tree = render();

    act(() => {
      searchInput(tree).props.onChangeText('inn');
    });

    const inner = byLabel(tree, 'Share to Inner');
    const friends = byLabel(tree, 'Share to Friends');

    expect(inner).toBeDefined();
    expect(friends).toBeUndefined();
  });

  it('should open Message-all for the picked circle with the shared payload params', () => {
    mockParams = { text: 'Read this: https://x.com', webUrl: 'https://x.com', imageUri: 'file:///p.jpg' };

    const tree = render();

    const inner = byLabel(tree, 'Share to Inner');
    act(() => {
      inner!.props.onPress();
    });

    expect(mockReplace).toHaveBeenCalledWith({
      pathname: '/message-circle',
      params: { circle: 'inner', body: 'Read this: https://x.com', imageUri: 'file:///p.jpg' },
    });
  });

  it('should not have any accessibility violations', () => {
    const tree = render();

    const buttons = tree.root.findAll((n) => n.props.accessibilityRole === 'button');

    expect(buttons.length).toBeGreaterThan(0);
    buttons.forEach((button) => {
      expect(typeof button.props.accessibilityLabel).toBe('string');
      expect(button.props.accessibilityLabel.length).toBeGreaterThan(0);
    });
  });
});
