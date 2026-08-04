/// <reference types="jest" />
import { StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { Radius } from '@/constants/theme';
import type { InsightsData } from '@/data/repository';
import { setThemePref } from '@/hooks/use-theme';

import Insights from './insights';

// Theme + repository reach through to the SQLite-backed db, which has no native
// binding under Jest. Stub it to the no-db path (built-in circles/theme).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, navigate: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

// The two contact lists pull in reanimated/gesture-handler; they're covered by
// their own co-located tests, so render nothing here to keep this focused on the
// "new friends" stat card's interactivity.
jest.mock('@/components/UpcomingBirthdays', () => ({ UpcomingBirthdays: () => null }));
jest.mock('@/components/TopInteractions', () => ({ TopInteractions: () => null }));
jest.mock('@/components/insights/ClosenessByCircle', () => ({ ClosenessByCircle: () => null }));
jest.mock('@/components/insights/CoverageByField', () => ({ CoverageByField: () => null }));
jest.mock('@/components/ConnectionVenn', () => ({ ConnectionVenn: () => null }));

const EMPTY_OVERLAP = {
  contactsTotal: 0,
  calendarTotal: 0,
  messagesTotal: 0,
  contactsCalendar: 0,
  contactsMessages: 0,
  calendarMessages: 0,
  all: 0,
};

let mockInsights: InsightsData;
jest.mock('@/hooks/use-dunbar-data', () => ({
  useInsights: () => mockInsights,
  useConnectionOverlap: () => EMPTY_OVERLAP,
  useTopInteractionsByYear: () => ({ value: [], loading: false }),
  useUpcomingBirthdays: () => [],
  usePeople: () => [],
}));

const baseInsights = (newFriendsCurrent: number): InsightsData => ({
  total: 20,
  reachOutsThisWeek: 3,
  drifting: 2,
  newFriendsGoal: { current: newFriendsCurrent, target: 5 },
  inPersonMeetings: 4,
  split: [],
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
        <Insights />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const buttonsMatching = (
  tree: TestRenderer.ReactTestRenderer,
  predicate: (label: string) => boolean,
): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'button' &&
      typeof n.props.accessibilityLabel === 'string' &&
      predicate(n.props.accessibilityLabel),
  );

const treeText = (tree: TestRenderer.ReactTestRenderer): string => JSON.stringify(tree.toJSON());

const joinChildren = (children: unknown): string =>
  (Array.isArray(children) ? children : [children]).map(String).join('');

const textNodes = (tree: TestRenderer.ReactTestRenderer, value: string): ReactTestInstance[] =>
  tree.root.findAll((n) => typeof n.type === 'string' && joinChildren(n.props.children) === value);

/** True when `node` or any of its ancestors is a base `Card` surface. */
const isInsideCard = (node: ReactTestInstance): boolean => {
  for (let cur: ReactTestInstance | null = node; cur; cur = cur.parent) {
    const flat = StyleSheet.flatten(cur.props.style) as
      | { borderRadius?: number; borderWidth?: number }
      | undefined;
    if (flat && flat.borderRadius === Radius.xl && flat.borderWidth === 1) return true;
  }
  return false;
};

describe('Insights ▸ new friends card', () => {
  afterEach(() => {
    mockPush.mockClear();
  });

  it('should render the new-friends card as a tap-to-sort button when people are waiting', () => {
    mockInsights = baseInsights(2);

    const tree = render();
    const [card] = buttonsMatching(tree, (l) => l.includes('new friends'));

    expect(card).toBeDefined();
    expect(card.props.accessibilityLabel).toContain('tap to sort');

    act(() => {
      card.props.onPress();
    });

    expect(mockPush).toHaveBeenCalledWith('/new-friends');
  });

  it('should render the new-friends card as static, non-interactive text when the count is zero', () => {
    mockInsights = baseInsights(0);

    const tree = render();
    const cards = buttonsMatching(tree, (l) => l.includes('new friends'));
    const text = treeText(tree);

    expect(cards).toHaveLength(0);
    expect(text).toContain('all sorted');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('should label every interactive element for assistive technologies', () => {
    mockInsights = baseInsights(2);

    const tree = render();

    const buttons = tree.root.findAll((n) => n.props.accessibilityRole === 'button');
    const unlabeled = buttons.filter(
      (b) => !b.props.accessibilityLabel || String(b.props.accessibilityLabel).length === 0,
    );

    expect(buttons.length).toBeGreaterThan(0);
    expect(unlabeled).toEqual([]);
  });
});

describe('Insights ▸ where your friends come from', () => {
  it('should title the connections section "Where your friends come from" (not "people")', () => {
    mockInsights = baseInsights(2);

    const tree = render();
    const friendsHeading = textNodes(tree, 'Where your friends come from');
    const peopleHeading = textNodes(tree, 'Where your people come from');

    expect(friendsHeading).toHaveLength(1);
    expect(peopleHeading).toHaveLength(0);
  });

  it('should render the Venn section heading inside a card', () => {
    mockInsights = baseInsights(2);

    const tree = render();
    const [heading] = textNodes(tree, 'Where your friends come from');

    expect(heading).toBeDefined();
    expect(isInsideCard(heading)).toBe(true);
  });
});

/**
 * Count the surfaces wearing the shared light-mode "card lift" (see
 * `lightCardLift`): its `shadowOpacity: 0.14` + `elevation: 4` uniquely
 * identify a lifted stat card once the style array is flattened.
 */
function liftedSurfaceCount(tree: TestRenderer.ReactTestRenderer): number {
  return tree.root.findAll((node) => {
    const flat = StyleSheet.flatten(node.props.style) as { shadowOpacity?: number; elevation?: number } | undefined;
    return !!flat && flat.shadowOpacity === 0.14 && flat.elevation === 4;
  }).length;
}

describe('Insights ▸ light-mode card contrast', () => {
  afterEach(() => {
    // Wrapped in act() since the emit re-renders any still-mounted tree.
    act(() => setThemePref('system'));
  });

  it('should lift the stat cards in light mode', () => {
    mockInsights = baseInsights(2);
    act(() => setThemePref('light'));

    const tree = render();

    // Four stat tiles, each a lifted surface on the Insights background.
    expect(liftedSurfaceCount(tree)).toBeGreaterThanOrEqual(4);
  });

  it('should leave the stat cards flat (no lift) in dark mode', () => {
    mockInsights = baseInsights(2);
    act(() => setThemePref('dark'));

    const tree = render();

    expect(liftedSurfaceCount(tree)).toBe(0);
  });
});
