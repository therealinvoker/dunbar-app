/// <reference types="jest" />
import { Platform, StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import { ASSISTANT_INTRO_TITLE } from '@/lib/assistant-intro';
import { BIRTHDAY_ENABLED_SETTING } from '@/lib/birthdays';
import type { Person } from '@/data/types';
import { setThemePref } from '@/hooks/use-theme';

import Today from './today';

// The theme + repository reach through to the SQLite-backed db, which has no
// native binding under Jest. Stub it to the no-db path (built-in circles/theme).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The connect card pulls in the whole reach-out / contacts stack; the deck's
// ORDER (not the card internals) is what we assert here, so render a light stub
// that just exposes the person via a testID. It must also re-export the fade
// timing constants the deck imports alongside the component.
jest.mock('@/components/TodayConnectCard', () => {
  const React = require('react');
  const RN = require('react-native');
  const TodayConnectCard = ({
    person,
    birthdayToday,
    onReached,
    onSkip,
  }: {
    person: { id: string; name: string };
    birthdayToday?: boolean;
    onReached?: (channel: string) => void;
    onSkip?: () => void;
  }) => {
    // Capture the person id at MOUNT time. If React reuses this instance across
    // different people (a missing key), this ref keeps the ORIGINAL id while the
    // testID reflects the new person — how the web carousel's "stuck faded card"
    // reuse bug is detected. A proper key remounts the card, so it matches.
    const mountedId = React.useRef(person.id);
    return React.createElement(RN.View, {
      testID: `connect-card-${person.id}`,
      accessibilityLabel: person.name,
      // Surface the birthday-card flag so the deck test can assert a birthday
      // person renders as a leading birthday card (the real pill lives in the
      // component's own test).
      accessibilityState: birthdayToday ? { selected: true } : undefined,
      // The id this instance FIRST mounted with (see `mountedId`).
      accessibilityHint: mountedId.current,
      // Expose the deck's reach-out / skip callbacks so tests can simulate the
      // user handling the shown card (the real card wires these to buttons).
      onReached,
      onSkip,
    });
  };
  TodayConnectCard.displayName = 'TodayConnectCard';
  return { CELEBRATE_HOLD_MS: 1000, CELEBRATE_FADE_MS: 320, TodayConnectCard };
});

// The Assistant launcher opens a modal + records the intro; the deck only cares
// that the "Get started" promo card renders and that its launcher is wired.
const mockStartAssistant = jest.fn();
jest.mock('@/hooks/use-assistant', () => ({
  useAssistant: () => ({ startAssistant: mockStartAssistant, dialog: null }),
}));

jest.mock('@/data/repository', () => ({
  recordSkip: jest.fn(),
  // Consumed by use-theme when it resolves the active palette.
  getSettingSync: () => undefined,
  setSetting: jest.fn(),
}));

let mockNudges: Person[] = [];
let mockPeople: Person[] = [];
// Backing store for the reactive `useSetting` reads (the Settings ▸ Birthdays
// gate: enable flag + per-circle scope). Absent keys resolve to their defaults
// (birthday reminders default ON), matching the real settings behaviour.
let mockSettings: Record<string, string | undefined> = {};
jest.mock('@/hooks/use-dunbar-data', () => ({
  useTodayData: () => ({ nudges: mockNudges }),
  usePeople: () => mockPeople,
  useSetting: (key: string) => mockSettings[key],
}));

// Drive the deep-link focus param (`/(tabs)/today?focusPerson=<id>`) from tests.
let mockSearchParams: Record<string, string | undefined> = {};
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockSearchParams,
}));

// No worklets runtime under Jest — stub the reanimated surface the deck touches.
jest.mock('react-native-reanimated', () => {
  const React = require('react');
  const RN = require('react-native');
  const passthrough = (Comp: unknown, name: string) => {
    const C = ({ layout: _layout, ...props }: Record<string, unknown>) =>
      React.createElement(Comp, props);
    C.displayName = name;
    return C;
  };
  return {
    __esModule: true,
    default: {
      View: passthrough(RN.View, 'AnimatedView'),
      Text: passthrough(RN.Text, 'AnimatedText'),
      createAnimatedComponent: (C: unknown) => C,
    },
    useSharedValue: (v: unknown) => ({ value: v }),
    useAnimatedStyle: () => ({}),
    clamp: (v: number) => v,
    runOnJS: (fn: (...a: unknown[]) => unknown) => fn,
    withTiming: (v: unknown) => v,
  };
});

// Gesture handler has no native module under Jest — chainable no-op gestures and
// a passthrough detector keep the tree renderable.
jest.mock('react-native-gesture-handler', () => {
  const RN = require('react-native');
  let proxy: unknown;
  const makeGesture = () =>
    new Proxy(function () {} as unknown as Record<string, unknown>, {
      get() {
        return (..._args: unknown[]) => proxy;
      },
      apply() {
        return proxy;
      },
    });
  const gesture = () => {
    proxy = makeGesture();
    return proxy;
  };
  return {
    Gesture: new Proxy({}, { get: () => () => gesture() }),
    GestureDetector: function GestureDetector({ children }: { children: unknown }) {
      return children;
    },
    GestureHandlerRootView: RN.View,
  };
});

const CAUGHT_UP_TITLE = "Great job, you're up to date.";

/** Primary CTA on the merged caught-up card: advances the pager into the feed. */
const SWIPE_CTA_LABEL = 'Swipe to find more friends to connect with';
/** Secondary CTA on the merged caught-up card: opens the info assistant. */
const ASSISTANT_CTA_LABEL = 'Use Dunbar Assistant';

/**
 * Find the first accessible button whose rendered output contains `label`, so a
 * test can invoke its `onPress`. Returns undefined when no such button mounts.
 */
function findButtonByLabel(
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): TestRenderer.ReactTestInstance | undefined {
  const containsLabel = (instance: TestRenderer.ReactTestInstance): boolean => {
    const stack: (TestRenderer.ReactTestInstance | string)[] = [...instance.children];
    while (stack.length > 0) {
      const node = stack.pop();
      if (typeof node === 'string') {
        if (node.includes(label)) return true;
        continue;
      }
      if (node) stack.push(...node.children);
    }
    return false;
  };
  const buttons = tree.root.findAll((node) => node.props.accessibilityRole === 'button');
  return buttons.find(containsLabel);
}

const DAY_MS = 24 * 60 * 60 * 1000;

const makePerson = (id: string, name: string, extra: Partial<Person> = {}): Person =>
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
    lastContactDays: 3,
    lastContactAt: Date.now() - 3 * DAY_MS,
    hasRealContact: true,
    rhythmProgress: 0.5,
    intervalDays: 30,
    score: 50,
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
    ...extra,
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
        <Today />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

type Marker = { type: 'person'; id: string; birthday: boolean } | { type: 'caughtUp' };

/**
 * Flatten the rendered tree into the ordered sequence of deck markers it
 * contains (person cards by id and the merged caught-up card), in render (DFS)
 * order — so we can assert their relative position in the deck. Only cards
 * within the deck's render window are mounted, which is why fixtures keep the
 * high-signal lead short.
 */
function collectMarkers(tree: TestRenderer.ReactTestRenderer): Marker[] {
  const markers: Marker[] = [];
  const CARD_PREFIX = 'connect-card-';
  const walk = (node: unknown): void => {
    if (node == null) return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (typeof node === 'string') {
      if (node === CAUGHT_UP_TITLE) markers.push({ type: 'caughtUp' });
      return;
    }
    if (typeof node === 'object') {
      const n = node as { props?: Record<string, unknown>; children?: unknown };
      const testID = n.props?.testID;
      if (typeof testID === 'string' && testID.startsWith(CARD_PREFIX)) {
        const state = n.props?.accessibilityState as { selected?: boolean } | undefined;
        markers.push({
          type: 'person',
          id: testID.slice(CARD_PREFIX.length),
          birthday: state?.selected === true,
        });
      }
      walk(n.children);
    }
  };
  walk(tree.toJSON());
  return markers;
}

/**
 * Collect the pager position dots in render order. Each dot carries a `testID`
 * of `pager-dot` (idle) or `pager-dot-active` (the one tracking the current
 * page), so a test can assert both how many dots render (bounded) and where the
 * active one sits (position within the whole deck, including the feed).
 */
function collectDots(tree: TestRenderer.ReactTestRenderer): { active: boolean }[] {
  const dots: { active: boolean }[] = [];
  const walk = (node: unknown): void => {
    if (node == null) return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (typeof node === 'object') {
      const n = node as { props?: Record<string, unknown>; children?: unknown };
      const testID = n.props?.testID;
      if (typeof testID === 'string' && testID.startsWith('pager-dot')) {
        dots.push({ active: testID === 'pager-dot-active' });
      }
      walk(n.children);
    }
  };
  walk(tree.toJSON());
  return dots;
}

describe('Today ▸ deck assembly', () => {
  afterEach(() => {
    mockStartAssistant.mockClear();
    mockNudges = [];
    mockPeople = [];
    mockSettings = {};
    mockSearchParams = {};
  });

  describe('when the daily deck is empty ("all caught up")', () => {
    beforeEach(() => {
      mockNudges = [];
      mockPeople = [
        // Tier 1 (needs attention): well overdue on a weekly cadence → high signal.
        makePerson('high', 'High Signal', {
          circle: 'inner',
          intervalDays: 7,
          lastContactDays: 60,
          lastContactAt: Date.now() - 60 * DAY_MS,
          rhythmProgress: 1,
          score: 80,
        }),
        // Tier 3 (cadence-satisfied): reached out yesterday, comfortably in rhythm.
        makePerson('satisfied', 'Recently Contacted', {
          circle: 'friends',
          intervalDays: 90,
          lastContactDays: 1,
          lastContactAt: Date.now() - 1 * DAY_MS,
          rhythmProgress: 0.01,
          score: 55,
        }),
      ];
    });

    it('should lead with the merged caught-up card at the first page', () => {
      const tree = render();

      const markers = collectMarkers(tree);

      expect(markers[0]).toEqual({ type: 'caughtUp' });
    });

    it('should surface the reconnect person right after the merged caught-up card', () => {
      const tree = render();

      const markers = collectMarkers(tree);
      const caughtUpIndex = markers.findIndex((m) => m.type === 'caughtUp');
      const highSignalIndex = markers.findIndex((m) => m.type === 'person' && m.id === 'high');

      expect(caughtUpIndex).toBe(0);
      expect(highSignalIndex).toBeGreaterThan(caughtUpIndex);
    });

    it('should render the merged card with BOTH CTAs as accessible buttons', () => {
      const tree = render();

      const swipeButton = findButtonByLabel(tree, SWIPE_CTA_LABEL);
      const assistantButton = findButtonByLabel(tree, ASSISTANT_CTA_LABEL);

      expect(swipeButton).toBeDefined();
      expect(assistantButton).toBeDefined();
    });

    it('should trigger the assistant launcher from CTA 2, matching the old promo action', () => {
      const tree = render();

      const assistantButton = findButtonByLabel(tree, ASSISTANT_CTA_LABEL);
      act(() => {
        assistantButton?.props.onPress();
      });

      expect(mockStartAssistant).toHaveBeenCalledWith({ skipIntro: true });
    });

    it('should no longer render the standalone assistant promo card', () => {
      const tree = render();

      const text = JSON.stringify(tree.toJSON());

      expect(text).not.toContain(ASSISTANT_INTRO_TITLE);
      expect(text).not.toContain('Get started');
    });

    it('should represent the reconnect feed pages, not just the caught-up dot', () => {
      const tree = render();

      const dots = collectDots(tree);
      const activeIndex = dots.findIndex((d) => d.active);

      // Empty-daily: caught-up leads (page 0), reconnect feed follows. The strip
      // must cover those feed pages too — under the old `slice(0, caughtUpIndex+1)`
      // there was a single, permanently-lit dot and no feed position feedback.
      expect(dots.length).toBeGreaterThan(1);
      expect(activeIndex).toBe(0);
    });

    it('should move the active dot into the feed when paging past the caught-up card', () => {
      const tree = render();

      const swipeButton = findButtonByLabel(tree, SWIPE_CTA_LABEL);
      act(() => {
        swipeButton?.props.onPress();
      });

      const dots = collectDots(tree);
      const activeIndex = dots.findIndex((d) => d.active);

      // The primary CTA jumps to the first reconnect card (index 1). The active
      // dot must now track that feed page rather than staying on the caught-up dot.
      expect(activeIndex).toBeGreaterThan(0);
    });
  });

  describe('when the daily deck is NON-empty (nudges present)', () => {
    beforeEach(() => {
      const nudge = makePerson('nudge', 'Daily Nudge', {
        circle: 'inner',
        intervalDays: 7,
        lastContactDays: 20,
        lastContactAt: Date.now() - 20 * DAY_MS,
        rhythmProgress: 1,
      });
      mockNudges = [nudge];
      mockPeople = [nudge];
    });

    it('should keep the daily card first, then the merged caught-up card (no separate promo)', () => {
      const tree = render();

      const markers = collectMarkers(tree);
      const nudgeIndex = markers.findIndex((m) => m.type === 'person' && m.id === 'nudge');
      const caughtUpIndex = markers.findIndex((m) => m.type === 'caughtUp');
      const text = JSON.stringify(tree.toJSON());

      expect(nudgeIndex).toBe(0);
      expect(nudgeIndex).toBeLessThan(caughtUpIndex);
      expect(text).not.toContain(ASSISTANT_INTRO_TITLE);
    });

    it('should carry both merged-card CTAs alongside the daily nudge', () => {
      const tree = render();

      const swipeButton = findButtonByLabel(tree, SWIPE_CTA_LABEL);
      const assistantButton = findButtonByLabel(tree, ASSISTANT_CTA_LABEL);

      expect(swipeButton).toBeDefined();
      expect(assistantButton).toBeDefined();
    });
  });

  describe('pager position indicator ▸ large feed', () => {
    // A big deck: a handful of daily nudges plus a large reconnect feed. The
    // feed can lazily grow to hundreds of cards, so the indicator must NOT
    // render one dot per page — it stays capped and windows instead.
    const MAX_DOTS = 7;

    beforeEach(() => {
      const nudges = Array.from({ length: 4 }, (_, i) =>
        makePerson(`nudge-${i}`, `Daily Nudge ${i}`, {
          circle: 'inner',
          intervalDays: 7,
          lastContactDays: 20,
          lastContactAt: Date.now() - 20 * DAY_MS,
          rhythmProgress: 1,
        }),
      );
      const feed = Array.from({ length: 40 }, (_, i) =>
        makePerson(`feed-${i}`, `Feed Person ${i}`, {
          circle: 'friends',
          intervalDays: 14,
          lastContactDays: 30 + i,
          lastContactAt: Date.now() - (30 + i) * DAY_MS,
          rhythmProgress: 1,
        }),
      );
      mockNudges = nudges;
      mockPeople = [...nudges, ...feed];
    });

    it('should cap the dot strip rather than render one dot per feed item', () => {
      const tree = render();

      const dots = collectDots(tree);

      // 4 daily + caught-up + a lazily-loaded feed batch already exceeds the cap,
      // and the eligible feed is far larger still — the strip must stay bounded.
      expect(dots.length).toBeGreaterThan(1);
      expect(dots.length).toBeLessThanOrEqual(MAX_DOTS);
      expect(dots.length).toBeLessThan(mockPeople.length);
    });

    it('should keep exactly one active dot in the bounded strip', () => {
      const tree = render();

      const dots = collectDots(tree);
      const activeCount = dots.filter((d) => d.active).length;

      expect(activeCount).toBe(1);
    });
  });

  describe("today's birthdays ▸ leading rhythm-deck cards", () => {
    const now = new Date();
    const bMonth = now.getMonth() + 1;
    const bDay = now.getDate();

    /** A person whose birthday is TODAY (in the device-local calendar). */
    const birthdayPerson = (id: string, name: string, extra: Partial<Person> = {}): Person =>
      makePerson(id, name, {
        circle: 'friends',
        birthday: { month: bMonth, day: bDay, year: null },
        ...extra,
      });

    /** Index of the merged caught-up card in the flattened marker list. */
    const caughtUpAt = (markers: Marker[]) => markers.findIndex((m) => m.type === 'caughtUp');

    it('should surface a matching birthday-today person as a leading card LEFT of caught-up', () => {
      mockNudges = [];
      mockPeople = [birthdayPerson('bday', 'Birthday Friend')];

      const tree = render();

      const markers = collectMarkers(tree);
      const bdayIndex = markers.findIndex((m) => m.type === 'person' && m.id === 'bday');
      const bdayMarker = markers.find((m) => m.type === 'person' && m.id === 'bday');

      expect(bdayIndex).toBeGreaterThanOrEqual(0);
      expect(bdayIndex).toBeLessThan(caughtUpAt(markers));
      expect(bdayMarker).toEqual({ type: 'person', id: 'bday', birthday: true });
    });

    it('should NOT surface the birthday card when Settings ▸ Birthdays is turned off', () => {
      mockSettings[BIRTHDAY_ENABLED_SETTING] = '0';
      mockNudges = [];
      mockPeople = [birthdayPerson('bday', 'Birthday Friend')];

      const tree = render();

      const markers = collectMarkers(tree);
      const leadingBirthday = markers.find((m) => m.type === 'person' && m.birthday);
      const caughtUpIndex = caughtUpAt(markers);

      expect(leadingBirthday).toBeUndefined();
      // With no daily run, the caught-up card must lead (page 0).
      expect(caughtUpIndex).toBe(0);
    });

    it('should surface a Network-circle birthday (matching Insights), NOT gated by per-circle scope', () => {
      // Regression for the reported mismatch: a today-birthday person on the
      // Network circle (default-excluded from the notification scope) shows in
      // the Insights birthdays card and must now also lead the Today deck.
      mockNudges = [];
      mockPeople = [birthdayPerson('netbday', 'Network Friend', { circle: 'network' })];

      const tree = render();

      const markers = collectMarkers(tree);
      const bdayIndex = markers.findIndex((m) => m.type === 'person' && m.id === 'netbday');
      const bdayMarker = markers.find((m) => m.type === 'person' && m.id === 'netbday');

      expect(bdayIndex).toBeGreaterThanOrEqual(0);
      expect(bdayIndex).toBeLessThan(caughtUpAt(markers));
      expect(bdayMarker).toEqual({ type: 'person', id: 'netbday', birthday: true });
    });

    it('should dedupe a birthday-today person who is ALSO a normal nudge (one leading birthday card)', () => {
      const dual = birthdayPerson('dual', 'Dual Nudge', {
        circle: 'inner',
        intervalDays: 7,
        lastContactDays: 20,
        lastContactAt: Date.now() - 20 * DAY_MS,
        rhythmProgress: 1,
      });
      mockNudges = [dual];
      mockPeople = [dual];

      const tree = render();

      const markers = collectMarkers(tree);
      const dualMarkers = markers.filter((m) => m.type === 'person' && m.id === 'dual');
      const dualIndex = markers.findIndex((m) => m.type === 'person' && m.id === 'dual');

      expect(dualMarkers).toHaveLength(1);
      expect(dualMarkers[0]).toEqual({ type: 'person', id: 'dual', birthday: true });
      expect(dualIndex).toBeLessThan(caughtUpAt(markers));
    });

    it('should order birthday cards ahead of normal nudges, then the caught-up card', () => {
      const nudge = makePerson('nudge', 'Daily Nudge', {
        circle: 'inner',
        intervalDays: 7,
        lastContactDays: 20,
        lastContactAt: Date.now() - 20 * DAY_MS,
        rhythmProgress: 1,
      });
      mockNudges = [nudge];
      mockPeople = [birthdayPerson('bday', 'Birthday Friend'), nudge];

      const tree = render();

      const markers = collectMarkers(tree);
      const bdayIndex = markers.findIndex((m) => m.type === 'person' && m.id === 'bday');
      const nudgeIndex = markers.findIndex((m) => m.type === 'person' && m.id === 'nudge');
      const nudgeMarker = markers.find((m) => m.type === 'person' && m.id === 'nudge');

      expect(bdayIndex).toBe(0);
      expect(bdayIndex).toBeLessThan(nudgeIndex);
      expect(nudgeIndex).toBeLessThan(caughtUpAt(markers));
      expect(nudgeMarker).toEqual({ type: 'person', id: 'nudge', birthday: false });
    });
  });

  it('should expose both merged-card CTAs as accessible buttons', () => {
    mockNudges = [];
    mockPeople = [
      makePerson('high', 'High Signal', {
        circle: 'inner',
        intervalDays: 7,
        lastContactDays: 60,
        lastContactAt: Date.now() - 60 * DAY_MS,
        rhythmProgress: 1,
      }),
    ];

    const tree = render();

    const swipeButton = findButtonByLabel(tree, SWIPE_CTA_LABEL);
    const assistantButton = findButtonByLabel(tree, ASSISTANT_CTA_LABEL);

    expect(swipeButton).toBeDefined();
    expect(assistantButton).toBeDefined();
  });

  describe('deep-link focus (?focusPerson=<id>)', () => {
    /** Empty daily run so the deck is [caught-up, ...reconnect feed]. */
    const seedFeed = () => {
      mockNudges = [];
      mockPeople = [
        makePerson('high', 'High Signal', {
          circle: 'inner',
          intervalDays: 7,
          lastContactDays: 60,
          lastContactAt: Date.now() - 60 * DAY_MS,
          rhythmProgress: 1,
          score: 80,
        }),
        makePerson('satisfied', 'Recently Contacted', {
          circle: 'friends',
          intervalDays: 90,
          lastContactDays: 1,
          lastContactAt: Date.now() - 1 * DAY_MS,
          rhythmProgress: 0.01,
          score: 55,
        }),
      ];
    };

    it('should position the pager on the focused feed card, off the leading caught-up page', () => {
      seedFeed();
      mockSearchParams = { focusPerson: 'high' };

      const tree = render();

      const dots = collectDots(tree);
      const activeIndex = dots.findIndex((d) => d.active);
      const markers = collectMarkers(tree);
      const highMarker = markers.find((m) => m.type === 'person' && m.id === 'high');

      // 'high' is the first reconnect card (deck index 1); focusing must move the
      // active dot off the caught-up page (0) and mount that person's card.
      expect(activeIndex).toBe(1);
      expect(highMarker).toBeDefined();
    });

    it('should fall back to the default page when the focused person no longer exists', () => {
      seedFeed();
      mockSearchParams = { focusPerson: 'ghost-does-not-exist' };

      const tree = render();

      const dots = collectDots(tree);
      const activeIndex = dots.findIndex((d) => d.active);

      // Missing target → no jump; the deck stays on its default leading page.
      expect(activeIndex).toBe(0);
    });

    it('should grow the lazy feed to focus a person beyond the initially loaded slice', () => {
      // A large feed (well past the initial batch) with a deep target near the end.
      const feed = Array.from({ length: 20 }, (_, i) =>
        makePerson(`feed-${i}`, `Feed Person ${i}`, {
          circle: 'friends',
          intervalDays: 14,
          lastContactDays: 60 - i, // descending so index order is deterministic
          lastContactAt: Date.now() - (60 - i) * DAY_MS,
          rhythmProgress: 1,
        }),
      );
      mockNudges = [];
      mockPeople = feed;
      mockSearchParams = { focusPerson: 'feed-15' };

      const tree = render();

      const markers = collectMarkers(tree);
      const target = markers.find((m) => m.type === 'person' && m.id === 'feed-15');
      const dots = collectDots(tree);
      const activeIndex = dots.findIndex((d) => d.active);

      // The target sits past the first lazy batch; the focus effect must extend
      // the feed and jump so the card mounts and the active dot leaves page 0.
      expect(target).toBeDefined();
      expect(activeIndex).toBeGreaterThan(0);
    });
  });
});

/**
 * Count the surfaces wearing the shared light-mode "card lift" (see
 * `lightCardLift`): its `shadowOpacity: 0.14` + `elevation: 4` uniquely
 * identify a lifted card once the style array is flattened.
 */
function liftedSurfaceCount(tree: TestRenderer.ReactTestRenderer): number {
  return tree.root.findAll((node) => {
    const flat = StyleSheet.flatten(node.props.style) as { shadowOpacity?: number; elevation?: number } | undefined;
    return !!flat && flat.shadowOpacity === 0.14 && flat.elevation === 4;
  }).length;
}

/** Web analogue of the caught-up card's primary CTA (no "swipe"). */
const WEB_ADVANCE_CTA_LABEL = 'Find more friends to connect with';

/**
 * Collect the WEB carousel's clickable position dots (testID `web-pager-dot` /
 * `web-pager-dot-active`) in render order, exposing each dot's instance so a test
 * can click it. These are distinct from the NATIVE `PagerDot` component's
 * `pager-dot*` testIDs, which must NOT appear on web.
 */
function collectWebDots(
  tree: TestRenderer.ReactTestRenderer,
): { active: boolean; node: TestRenderer.ReactTestInstance }[] {
  return tree.root
    .findAll(
      (n) =>
        typeof n.props.testID === 'string' &&
        n.props.testID.startsWith('web-pager-dot') &&
        // The Pressable forwards its testID to the underlying host View too, so
        // match only the composite (the one carrying the `onPress`) to avoid
        // double-counting each dot.
        typeof n.props.onPress === 'function',
    )
    .map((node) => ({ active: node.props.testID === 'web-pager-dot-active', node }));
}

/** The single control matching `testID` (Prev/Next nav buttons). */
function findByTestID(
  tree: TestRenderer.ReactTestRenderer,
  testID: string,
): TestRenderer.ReactTestInstance | undefined {
  return tree.root.findAll((n) => n.props.testID === testID)[0];
}

/** Invoke a node's `onPress` inside `act` (no-op when disabled → onPress absent). */
function press(node: TestRenderer.ReactTestInstance | undefined): void {
  act(() => {
    node?.props.onPress?.();
  });
}

describe('Today ▸ desktop web (Prev/Next carousel)', () => {
  // The web branch is guarded by `Platform.OS === 'web'` and the component reads
  // it at render time, so flip the singleton for this block and restore after.
  // The arrow-key effect binds to `document`, absent in the node test env, so
  // stub a minimal one that captures the keydown handler for the arrow-key test.
  const originalOS = Platform.OS;
  let keydownHandler: ((e: { key: string; preventDefault: () => void; target: unknown }) => void) | undefined;
  beforeAll(() => {
    Platform.OS = 'web';
    (globalThis as { document?: unknown }).document = {
      addEventListener: (type: string, cb: typeof keydownHandler) => {
        if (type === 'keydown') keydownHandler = cb;
      },
      removeEventListener: () => {
        keydownHandler = undefined;
      },
    };
  });
  afterAll(() => {
    Platform.OS = originalOS;
    delete (globalThis as { document?: unknown }).document;
  });
  afterEach(() => {
    mockStartAssistant.mockClear();
    mockNudges = [];
    mockPeople = [];
    mockSettings = {};
    mockSearchParams = {};
    keydownHandler = undefined;
  });

  /**
   * Empty daily run + two eligible reconnect people. The eligible feed (2) is
   * below the initial batch, so the feed is exhausted and the deck is
   * [caught-up, high, satisfied, end] — a bounded carousel to page through.
   */
  const seedFeed = () => {
    mockNudges = [];
    mockPeople = [
      makePerson('high', 'High Signal', {
        circle: 'inner',
        intervalDays: 7,
        lastContactDays: 60,
        lastContactAt: Date.now() - 60 * DAY_MS,
        rhythmProgress: 1,
        score: 80,
      }),
      makePerson('satisfied', 'Recently Contacted', {
        circle: 'friends',
        intervalDays: 90,
        lastContactDays: 1,
        lastContactAt: Date.now() - 1 * DAY_MS,
        rhythmProgress: 0.01,
        score: 55,
      }),
    ];
  };

  it('should NOT render the native PagerDot strip on web', () => {
    seedFeed();

    const tree = render();

    const nativeDots = collectDots(tree);

    expect(nativeDots).toHaveLength(0);
  });

  it('should render a clickable web dots strip with exactly one active dot', () => {
    seedFeed();

    const tree = render();

    const webDots = collectWebDots(tree);
    const activeCount = webDots.filter((d) => d.active).length;

    expect(webDots.length).toBeGreaterThan(1);
    expect(activeCount).toBe(1);
  });

  it('should show ONE deck item at a time, starting on the caught-up card', () => {
    seedFeed();

    const tree = render();

    const markers = collectMarkers(tree);
    const caughtUp = markers.find((m) => m.type === 'caughtUp');
    const high = markers.find((m) => m.type === 'person' && m.id === 'high');

    // Only the current (first) item mounts — the caught-up card — not the whole
    // deck (unlike the rejected vertical-scroll stream).
    expect(caughtUp).toBeDefined();
    expect(high).toBeUndefined();
    expect(markers).toHaveLength(1);
  });

  it('should render the carousel (not swipe) primary CTA plus the assistant CTA', () => {
    seedFeed();

    const tree = render();

    const advanceButton = findButtonByLabel(tree, WEB_ADVANCE_CTA_LABEL);
    const swipeButton = findButtonByLabel(tree, SWIPE_CTA_LABEL);
    const assistantButton = findButtonByLabel(tree, ASSISTANT_CTA_LABEL);

    expect(advanceButton).toBeDefined();
    expect(swipeButton).toBeUndefined();
    expect(assistantButton).toBeDefined();
  });

  it('should disable Prev on the first item and enable Next', () => {
    seedFeed();

    const tree = render();

    const prev = findByTestID(tree, 'today-prev');
    const next = findByTestID(tree, 'today-next');

    expect(prev?.props.accessibilityState.disabled).toBe(true);
    expect(next?.props.accessibilityState.disabled).toBe(false);
  });

  it('should disable Next on the last item (feed exhausted)', () => {
    seedFeed();

    const tree = render();

    // Deck is [caught-up, high, satisfied, end]: advance to the end card.
    press(findByTestID(tree, 'today-next'));
    press(findByTestID(tree, 'today-next'));
    press(findByTestID(tree, 'today-next'));

    const prev = findByTestID(tree, 'today-prev');
    const next = findByTestID(tree, 'today-next');

    expect(next?.props.accessibilityState.disabled).toBe(true);
    expect(prev?.props.accessibilityState.disabled).toBe(false);
  });

  it('should advance into the reconnect feed via the Next button', () => {
    seedFeed();

    const tree = render();

    press(findByTestID(tree, 'today-next'));

    const markers = collectMarkers(tree);
    const high = markers.find((m) => m.type === 'person' && m.id === 'high');
    const caughtUp = markers.find((m) => m.type === 'caughtUp');

    // Next moves off the caught-up card to the first reconnect card.
    expect(high).toBeDefined();
    expect(caughtUp).toBeUndefined();
  });

  it('should jump to an item when its dot is clicked', () => {
    seedFeed();

    const tree = render();

    // Dots map 1:1 here (small deck); slot 1 represents the first reconnect card.
    const webDots = collectWebDots(tree);
    press(webDots[1]?.node);

    const markers = collectMarkers(tree);
    const high = markers.find((m) => m.type === 'person' && m.id === 'high');

    expect(high).toBeDefined();
  });

  it('should navigate with the Right arrow key', () => {
    seedFeed();

    const tree = render();

    // The web branch registered a keydown handler on the stubbed document.
    expect(keydownHandler).toBeDefined();
    act(() => {
      keydownHandler?.({ key: 'ArrowRight', preventDefault: () => {}, target: null });
    });

    const markers = collectMarkers(tree);
    const high = markers.find((m) => m.type === 'person' && m.id === 'high');
    const caughtUp = markers.find((m) => m.type === 'caughtUp');

    expect(high).toBeDefined();
    expect(caughtUp).toBeUndefined();
  });

  it('should NOT navigate on arrow keys while focus is in a text input', () => {
    seedFeed();

    const tree = render();

    act(() => {
      keydownHandler?.({
        key: 'ArrowRight',
        preventDefault: () => {},
        target: { tagName: 'INPUT' },
      });
    });

    const markers = collectMarkers(tree);
    const caughtUp = markers.find((m) => m.type === 'caughtUp');

    // Typing in an input must not hijack the carousel: still on the caught-up card.
    expect(caughtUp).toBeDefined();
  });

  /** Two overdue daily nudges A, B → deck [A, B, caught-up, …]. */
  const seedTwoNudges = () => {
    const a = makePerson('a', 'Alpha', {
      circle: 'inner',
      intervalDays: 7,
      lastContactDays: 20,
      lastContactAt: Date.now() - 20 * DAY_MS,
      rhythmProgress: 1,
    });
    const b = makePerson('b', 'Bravo', {
      circle: 'inner',
      intervalDays: 7,
      lastContactDays: 20,
      lastContactAt: Date.now() - 20 * DAY_MS,
      rhythmProgress: 1,
    });
    mockNudges = [a, b];
    mockPeople = [a, b];
  };

  /** The mocked card exposing the deck's reach-out/skip handlers for id. */
  const cardFor = (tree: TestRenderer.ReactTestRenderer, id: string) =>
    tree.root
      .findAll((n) => n.props.testID === `connect-card-${id}`)
      .find((n) => typeof n.props.onSkip === 'function' || typeof n.props.onReached === 'function');

  const shownPersonId = (tree: TestRenderer.ReactTestRenderer): string | undefined =>
    collectMarkers(tree).find((m) => m.type === 'person')?.id;

  it('should advance to the next person when the shown card is skipped', () => {
    seedTwoNudges();

    const tree = render();

    expect(shownPersonId(tree)).toBe('a');

    act(() => {
      cardFor(tree, 'a')?.props.onSkip();
    });

    // Skipping A removes it from the deck; the carousel must backfill to B, not
    // strand on the now-removed A.
    expect(shownPersonId(tree)).toBe('b');
  });

  it('should REMOUNT a fresh card when it backfills the next person (no stuck fade)', () => {
    seedTwoNudges();

    const tree = render();

    act(() => {
      cardFor(tree, 'a')?.props.onSkip();
    });

    // The backfilled card must be a freshly mounted instance for B — not the
    // reused A instance (which would keep A's faded-out celebrate opacity and
    // render the "backfilled" person invisible). The mock records the id it
    // mounted with in `accessibilityHint`; a reused instance would still read 'a'.
    const cardB = tree.root.findAll((n) => n.props.testID === 'connect-card-b')[0];

    expect(cardB?.props.accessibilityHint).toBe('b');
  });

  it('should advance to the next person after the shown card is reached out to (fade completes)', () => {
    jest.useFakeTimers();
    try {
      seedTwoNudges();

      const tree = render();

      expect(shownPersonId(tree)).toBe('a');

      act(() => {
        cardFor(tree, 'a')?.props.onReached('text');
      });
      // Let the "Reached out ✓" hold + fade elapse; the deck then retires A.
      act(() => {
        jest.advanceTimersByTime(1000 + 320 + 20);
      });

      // The carousel must move to B rather than sitting on the faded/removed A.
      expect(shownPersonId(tree)).toBe('b');
    } finally {
      jest.useRealTimers();
    }
  });

  it('should backfill from the reconnect feed when the last daily card is handled', () => {
    const a = makePerson('a', 'Alpha', {
      circle: 'inner',
      intervalDays: 7,
      lastContactDays: 20,
      lastContactAt: Date.now() - 20 * DAY_MS,
      rhythmProgress: 1,
    });
    const feed = Array.from({ length: 3 }, (_, i) =>
      makePerson(`feed-${i}`, `Feed ${i}`, {
        circle: 'friends',
        intervalDays: 14,
        lastContactDays: 40 + i,
        lastContactAt: Date.now() - (40 + i) * DAY_MS,
        rhythmProgress: 1,
      }),
    );
    mockNudges = [a];
    mockPeople = [a, ...feed];

    const tree = render();

    expect(shownPersonId(tree)).toBe('a');

    // Advance to the caught-up card, then into the first reconnect card, then
    // handle it — the carousel must roll on to the next reconnect person.
    press(findByTestID(tree, 'today-next'));
    press(findByTestID(tree, 'today-next'));
    const firstFeedId = shownPersonId(tree);

    act(() => {
      cardFor(tree, firstFeedId!)?.props.onSkip();
    });

    const nextFeedId = shownPersonId(tree);

    expect(nextFeedId).toBeDefined();
    expect(nextFeedId).not.toBe(firstFeedId);
  });

  it('should jump the carousel to a deep-linked feed person, growing the lazy feed', () => {
    const feed = Array.from({ length: 20 }, (_, i) =>
      makePerson(`feed-${i}`, `Feed Person ${i}`, {
        circle: 'friends',
        intervalDays: 14,
        lastContactDays: 60 - i,
        lastContactAt: Date.now() - (60 - i) * DAY_MS,
        rhythmProgress: 1,
      }),
    );
    mockNudges = [];
    mockPeople = feed;
    mockSearchParams = { focusPerson: 'feed-15' };

    const tree = render();

    const markers = collectMarkers(tree);
    const target = markers.find((m) => m.type === 'person' && m.id === 'feed-15');

    // 'feed-15' sits past the first lazy batch; the focus effect must extend the
    // feed and jump the carousel so that single card is the one on screen.
    expect(target).toBeDefined();
    expect(markers).toHaveLength(1);
  });
});

describe('Today ▸ light-mode card contrast', () => {
  afterEach(() => {
    mockNudges = [];
    mockPeople = [];
    mockSettings = {};
    mockSearchParams = {};
    // Reset the module-level theme store so later tests render in their default.
    // Wrapped in act() since the emit re-renders any still-mounted tree.
    act(() => setThemePref('system'));
  });

  it('should lift the caught-up card in light mode', () => {
    act(() => setThemePref('light'));
    mockNudges = [];
    mockPeople = [];

    const tree = render();

    expect(liftedSurfaceCount(tree)).toBeGreaterThan(0);
  });

  it('should leave the caught-up card flat (no lift) in dark mode', () => {
    act(() => setThemePref('dark'));
    mockNudges = [];
    mockPeople = [];

    const tree = render();

    expect(liftedSurfaceCount(tree)).toBe(0);
  });
});
