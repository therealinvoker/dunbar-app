/// <reference types="jest" />
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import { ASSISTANT_INTRO_TITLE } from '@/lib/assistant-intro';
import type { Person } from '@/data/types';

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
  const TodayConnectCard = ({ person }: { person: { id: string; name: string } }) =>
    React.createElement(RN.View, {
      testID: `connect-card-${person.id}`,
      accessibilityLabel: person.name,
    });
  TodayConnectCard.displayName = 'TodayConnectCard';
  return { CELEBRATE_HOLD_MS: 1000, CELEBRATE_FADE_MS: 320, TodayConnectCard };
});

// The temporary always-on diagnostic banner reaches into more hooks than the
// deck ordering needs; render nothing so this stays focused on deck assembly.
jest.mock('@/components/TodayDiagnostics', () => ({ TodayDiagnostics: () => null }));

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
jest.mock('@/hooks/use-dunbar-data', () => ({
  useTodayData: () => ({ nudges: mockNudges }),
  usePeople: () => mockPeople,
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

const CAUGHT_UP_TITLE = "Great job, you're all caught up!";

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

type Marker =
  | { type: 'person'; id: string }
  | { type: 'assistant' }
  | { type: 'caughtUp' };

/**
 * Flatten the rendered tree into the ordered sequence of deck markers it
 * contains (person cards by id, the assistant "Get started" promo, and the
 * caught-up card), in render (DFS) order — so we can assert their relative
 * position in the deck. Only cards within the deck's render window are mounted,
 * which is why fixtures keep the high-signal lead short.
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
      if (node === 'Get started') markers.push({ type: 'assistant' });
      else if (node === CAUGHT_UP_TITLE) markers.push({ type: 'caughtUp' });
      return;
    }
    if (typeof node === 'object') {
      const n = node as { props?: Record<string, unknown>; children?: unknown };
      const testID = n.props?.testID;
      if (typeof testID === 'string' && testID.startsWith(CARD_PREFIX)) {
        markers.push({ type: 'person', id: testID.slice(CARD_PREFIX.length) });
      }
      walk(n.children);
    }
  };
  walk(tree.toJSON());
  return markers;
}

describe('Today ▸ deck assembly', () => {
  afterEach(() => {
    mockStartAssistant.mockClear();
    mockNudges = [];
    mockPeople = [];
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

    it('should lead with the caught-up card at the first page', () => {
      const tree = render();

      const markers = collectMarkers(tree);

      expect(markers[0]).toEqual({ type: 'caughtUp' });
    });

    it('should surface the high-signal reconnect person BEFORE the assistant promo', () => {
      const tree = render();

      const markers = collectMarkers(tree);
      const highSignalIndex = markers.findIndex((m) => m.type === 'person' && m.id === 'high');
      const assistantIndex = markers.findIndex((m) => m.type === 'assistant');

      expect(highSignalIndex).toBeGreaterThanOrEqual(0);
      expect(assistantIndex).toBeGreaterThanOrEqual(0);
      expect(highSignalIndex).toBeLessThan(assistantIndex);
    });

    it('should keep the assistant promo present (just demoted) with its "Get started" action', () => {
      const tree = render();

      const markers = collectMarkers(tree);
      const assistant = markers.find((m) => m.type === 'assistant');
      const text = JSON.stringify(tree.toJSON());

      expect(assistant).toBeDefined();
      expect(text).toContain('Get started');
    });

    it('should still render the assistant intro title so the promo copy is intact', () => {
      const tree = render();

      const text = JSON.stringify(tree.toJSON());

      expect(text).toContain(ASSISTANT_INTRO_TITLE);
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

    it('should keep the existing shape: daily card, then assistant promo, then caught-up', () => {
      const tree = render();

      const markers = collectMarkers(tree);
      const nudgeIndex = markers.findIndex((m) => m.type === 'person' && m.id === 'nudge');
      const assistantIndex = markers.findIndex((m) => m.type === 'assistant');
      const caughtUpIndex = markers.findIndex((m) => m.type === 'caughtUp');

      expect(nudgeIndex).toBe(0);
      expect(nudgeIndex).toBeLessThan(assistantIndex);
      expect(assistantIndex).toBeLessThan(caughtUpIndex);
    });
  });

  it('should expose the assistant promo as an accessible button', () => {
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

    const buttons = tree.root.findAll((node) => node.props.accessibilityRole === 'button');

    expect(buttons.length).toBeGreaterThan(0);
  });
});
