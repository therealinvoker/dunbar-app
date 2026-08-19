/// <reference types="jest" />
import type { ReactElement } from 'react';
import { Platform, StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import { TODAY_CAROUSEL_SCROLL_TESTID } from '@/components/TodayCarousel/TodayCarousel.web';
import { TODAY_CARD_HEIGHT } from '@/components/TodayConnectCard';
import { Spacing } from '@/constants/theme';
import { ASSISTANT_INTRO_TITLE } from '@/lib/assistant-intro';
import { BIRTHDAY_ENABLED_SETTING, BIRTHDAY_SCOPE_SETTING } from '@/lib/birthdays';
import {
  CHANGE_NOTIFICATIONS_LABEL,
  REACH_OUT_RHYTHM_DESCRIPTION,
} from '@/lib/reach-out-rhythm';
import { RHYTHM_NUDGE_LABEL } from '@/lib/rhythm-nudge';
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
  // Mirror the real module's exported fixed card height (see TodayConnectCard.tsx:
  // `TODAY_CARD_HEIGHT`) so the deck's message cards can match it under test.
  return { CELEBRATE_HOLD_MS: 1000, CELEBRATE_FADE_MS: 320, TODAY_CARD_HEIGHT: 460, TodayConnectCard };
});

// The Assistant launcher opens a modal + records the intro; the deck only cares
// that the "Get started" promo card renders and that its launcher is wired.
const mockStartAssistant = jest.fn();
jest.mock('@/hooks/use-assistant', () => ({
  useAssistant: () => ({ startAssistant: mockStartAssistant, dialog: null }),
}));

// Persisting settings / cadence is I/O; capture the writes so the caught-up
// card's reminders dialog can be shown to write the SAME stored `paused` flag and
// the SAME circle registry Settings does.
const mockSetSetting = jest.fn();
const mockSetCadenceDaysForCircle = jest.fn();
jest.mock('@/data/repository', () => ({
  recordSkip: jest.fn(),
  // Consumed by use-theme when it resolves the active palette.
  getSettingSync: () => undefined,
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
  setCadenceDaysForCircle: (...args: unknown[]) => mockSetCadenceDaysForCircle(...args),
}));

// Rescheduling the daily nudge after a mute is native I/O; keep it a no-op so
// the dialog's write path doesn't reach expo-notifications.
jest.mock('@/lib/notifications', () => ({ syncDailyNudgeFromSettings: jest.fn() }));

let mockNudges: Person[] = [];
let mockPeople: Person[] = [];
// Backing store for the reactive `useSetting` reads (the Settings ▸ Birthdays
// gate: enable flag + per-circle scope). Absent keys resolve to their defaults
// (birthday reminders default ON), matching the real settings behaviour.
let mockSettings: Record<string, string | undefined> = {};
// Per-circle cadence for the reminders dialog's circle rows (the circle registry,
// not the settings table).
let mockCadenceDays: Record<string, number> = {};
jest.mock('@/hooks/use-dunbar-data', () => ({
  useTodayData: () => ({ nudges: mockNudges }),
  usePeople: () => mockPeople,
  useSetting: (key: string) => mockSettings[key],
  useCadenceDays: () => mockCadenceDays,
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

// Under Jest the extension-less `@/components/TodayCarousel` resolves to the
// NATIVE stub (renders null). The desktop-web deck tests below flip
// `Platform.OS = 'web'` and exercise the real DOM carousel, so force the module
// to its `.web` implementation (the same way the Circles board tests import
// `CirclesBoard.web` directly). Native-branch tests never render it, so this is
// inert there.
jest.mock('@/components/TodayCarousel', () =>
  require('@/components/TodayCarousel/TodayCarousel.web'),
);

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

/**
 * Rendered height of the caught-up card's content stack at the narrowest phone
 * width we support (375pt — iPhone SE), where the title, the swipe CTA, and the
 * assistant paragraph all wrap to their most lines.
 *
 * MEASURED, not derived: taken with `getBoundingClientRect()` in headless Chrome
 * against a real `expo export --platform web` build, viewport 375x667. Its parts
 * were 72 (2-line title) + 64 (2-line CTA) + 140 (7-line assistant paragraph) +
 * 46 (assistant button) + 52 of margins + 36 of gaps.
 *
 * Re-measure if that stack's copy or spacing changes.
 */
const MEASURED_CAUGHT_UP_CONTENT_HEIGHT = 410;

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

/**
 * Every accessible button under `scope` whose accessible NAME is `label`.
 *
 * Scoped, unlike {@link buttonNamed}, so a test can ask where on the screen a
 * button is — inside the deck's card or outside it. `deep: false` stops at the
 * outermost match so a Pressable and the host View it renders (inheriting the
 * same props) count once, not twice.
 */
function buttonsNamed(
  scope: TestRenderer.ReactTestInstance,
  label: string,
): TestRenderer.ReactTestInstance[] {
  return scope.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label,
    { deep: false },
  );
}

/**
 * The button whose accessible NAME is exactly `label` (an unambiguous match).
 * `deep: false` stops at the outermost match, so a Pressable and the host View it
 * renders (which inherits the same accessibility props) count once, not twice.
 */
function buttonNamed(
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): TestRenderer.ReactTestInstance | undefined {
  return tree.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label,
    { deep: false },
  )[0];
}

/**
 * Every button's name in render order — its accessible name when it has one, else
 * its visible label. Lets a test assert where a button sits in the card's stack.
 */
function buttonNames(tree: TestRenderer.ReactTestRenderer): (string | undefined)[] {
  return tree.root
    .findAll((node) => node.props.accessibilityRole === 'button', { deep: false })
    .map(
      (node) =>
        node.props.accessibilityLabel ??
        node.findAll((child) => typeof child.props.children === 'string')[0]?.props.children,
    );
}

/**
 * The caught-up card's surface: the node that both flattens to the deck's fixed
 * card height AND wraps the caught-up title. Lets a test ask what is (and isn't)
 * inside the card as opposed to elsewhere on the screen.
 */
function caughtUpCard(tree: TestRenderer.ReactTestRenderer): TestRenderer.ReactTestInstance {
  return tree.root.find((node) => {
    const flat = StyleSheet.flatten(node.props.style) as { height?: number } | undefined;
    return (
      !!flat &&
      flat.height === TODAY_CARD_HEIGHT &&
      node.findAll((d) => d.props.children === CAUGHT_UP_TITLE).length > 0
    );
  });
}

/**
 * A button's resolved style as one flat object. `Pressable` takes its style as a
 * function of press state, so it has to be called before the array can be merged.
 */
function flatStyle(button: TestRenderer.ReactTestInstance | undefined): Record<string, unknown> {
  const style = button?.props.style;
  const resolved = typeof style === 'function' ? style({ pressed: false }) : style;
  return Object.assign({}, ...[resolved].flat(Infinity).filter(Boolean)) as Record<string, unknown>;
}

/** The switch whose accessible NAME is exactly `label`. */
function switchNamed(
  tree: TestRenderer.ReactTestRenderer,
  label: string,
): TestRenderer.ReactTestInstance | undefined {
  return tree.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'switch' && node.props.accessibilityLabel === label,
    { deep: false },
  )[0];
}

/** Whether any rendered node's text content is exactly `text`. */
function hasText(tree: TestRenderer.ReactTestRenderer, text: string): boolean {
  return tree.root.findAll((node) => node.props.children === text).length > 0;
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

    it('should lay out BOTH CTAs content-width and centered (not full-bleed)', () => {
      const tree = render();

      const swipeButton = findButtonByLabel(tree, SWIPE_CTA_LABEL);
      const assistantButton = findButtonByLabel(tree, ASSISTANT_CTA_LABEL);
      const swipeStyle = StyleSheet.flatten(swipeButton?.props.style({ pressed: false }));
      const assistantStyle = StyleSheet.flatten(assistantButton?.props.style({ pressed: false }));

      expect(swipeStyle.alignSelf).toBe('center');
      expect(swipeStyle.width).toBe('auto');
      expect(assistantStyle.alignSelf).toBe('center');
      expect(assistantStyle.width).toBe('auto');
    });

    it('should size the caught-up card to the friend-card height so carousel cards match', () => {
      const tree = render();

      // The caught-up Card must carry the SAME fixed height the friend cards use
      // (TODAY_CARD_HEIGHT), so neighbours render equal-height in the peek
      // carousel rather than the message card being shorter/taller than a friend
      // card. Find the card surface that both flattens to that height AND wraps
      // the caught-up title.
      const matchedHeightCards = tree.root.findAll((node) => {
        const flat = StyleSheet.flatten(node.props.style) as { height?: number } | undefined;
        return (
          !!flat &&
          flat.height === TODAY_CARD_HEIGHT &&
          node.findAll((d) => d.props.children === CAUGHT_UP_TITLE).length > 0
        );
      });

      expect(matchedHeightCards.length).toBeGreaterThan(0);
    });

    it('should leave the caught-up stack room to fit inside that fixed height', () => {
      const tree = render();

      // react-test-renderer performs no layout, so the content height can't be
      // read here — it was measured in headless Chrome against a real
      // `expo export --platform web` build at 375x667 (see the constant). What
      // this guards is the half that IS knowable from the tree: the card's own
      // vertical padding eats into that budget, and pushing it back up (it was
      // 40 once) silently clips the stack.
      const flat = StyleSheet.flatten(caughtUpCard(tree).props.style) as {
        paddingVertical?: number;
      };
      const budget = TODAY_CARD_HEIGHT - 2 * (flat.paddingVertical ?? 0);

      expect(budget).toBeGreaterThanOrEqual(MEASURED_CAUGHT_UP_CONTENT_HEIGHT);
    });

    it('should mark the assistant CTA with the ✦ sparkle glyph', () => {
      const tree = render();

      // The ✦ prefix is rendered inline in the button label (the app's shared
      // Assistant-CTA glyph treatment), so a button whose label carries the
      // sparkle-prefixed text must mount.
      const sparkledAssistant = findButtonByLabel(tree, `✦ ${ASSISTANT_CTA_LABEL}`);

      expect(sparkledAssistant).toBeDefined();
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

    // The Today header's sliders button is a SECOND entry point to the Reach-out
    // rhythm editor in Settings, not a second set of settings: it opens the same
    // master toggle (the stored `paused` flag) and the same per-circle cadence
    // rows (the circle registry).
    describe('Change notifications button', () => {
      beforeEach(() => {
        mockSetSetting.mockClear();
        mockSetCadenceDaysForCircle.mockClear();
        mockCadenceDays = {};
      });

      const openDialog = (tree: TestRenderer.ReactTestRenderer): void => {
        act(() => {
          buttonNamed(tree, CHANGE_NOTIFICATIONS_LABEL)?.props.onPress();
        });
      };

      it('should offer the rhythm editor from the Today header', () => {
        const tree = render();

        const button = buttonNamed(tree, CHANGE_NOTIFICATIONS_LABEL);

        expect(button).toBeDefined();
      });

      it('should live outside the fixed-height card, not within it', () => {
        const tree = render();

        const inside = buttonsNamed(caughtUpCard(tree), CHANGE_NOTIFICATIONS_LABEL);

        // Guard against a vacuous pass: it must be absent from the card while
        // still present on the screen, not absent from both.
        expect(buttonsNamed(tree.root, CHANGE_NOTIFICATIONS_LABEL)).toHaveLength(1);
        expect(inside).toHaveLength(0);
      });

      it('should sit under the header subtitle, above the deck', () => {
        const tree = render();

        const names = buttonNames(tree);

        // First button on the screen: the header is the first thing rendered, and
        // this hangs off the end of it, so every card control comes after it.
        expect(names).toContain('✦ Use Dunbar Assistant');
        expect(names[0]).toBe(CHANGE_NOTIFICATIONS_LABEL);
      });

      it('should follow the subtitle line rather than floating elsewhere in the header', () => {
        const tree = render();

        // Everything that carries wording, plus the button, in render order.
        const flow = tree.root
          .findAll(
            (node) =>
              typeof node.props.children === 'string' ||
              node.props.accessibilityLabel === CHANGE_NOTIFICATIONS_LABEL,
            { deep: false },
          )
          .map((node) => node.props.accessibilityLabel ?? String(node.props.children));
        const at = flow.indexOf(CHANGE_NOTIFICATIONS_LABEL);

        // With no layout to measure, "under the subtitle" means the subtitle is
        // the very last thing rendered before it.
        expect(at).toBeGreaterThan(0);
        expect(flow[at - 1]).toContain('caught up — swipe');
      });

      it('should render once for the screen, not once per mounted card', () => {
        // A day with someone actually due, so the deck opens on a person card and
        // mounts several more behind it. Were the button still card content it
        // would multiply with the deck; as screen chrome there is exactly one.
        mockNudges = [makePerson('due', 'Due Friend', { circle: 'inner' })];
        mockPeople = [...mockNudges];

        const tree = render();

        const found = buttonsNamed(tree.root, CHANGE_NOTIFICATIONS_LABEL);

        expect(collectMarkers(tree).length).toBeGreaterThan(1);
        expect(found).toHaveLength(1);
      });

      it('should hug the leading edge as a square chip rather than stretching', () => {
        const tree = render();

        const flat = flatStyle(buttonNamed(tree, CHANGE_NOTIFICATIONS_LABEL));

        expect(flat.alignSelf).toBe('flex-start');
        expect(flat.width).toBe(flat.height);
      });

      it('should read as quiet chrome, not as the card own primary CTA', () => {
        const tree = render();

        const flat = flatStyle(buttonNamed(tree, CHANGE_NOTIFICATIONS_LABEL));
        const primaryCta = flatStyle(
          buttonNamed(tree, 'Swipe to find more friends to connect with'),
        );

        // A bordered surface chip, NOT the accent the deck's own CTA wears —
        // compared against that button's resolved token, never a literal.
        expect(typeof flat.backgroundColor).toBe('string');
        expect(flat.backgroundColor).not.toBe(primaryCta.backgroundColor);
        expect(flat.borderWidth).toBe(1);
      });

      it('should keep the dialog closed until the button is tapped', () => {
        const tree = render();

        const nudge = switchNamed(tree, RHYTHM_NUDGE_LABEL);

        expect(nudge).toBeUndefined();
      });

      it('should open the editor with the master toggle and the same description Settings shows', () => {
        const tree = render();

        openDialog(tree);

        expect(switchNamed(tree, RHYTHM_NUDGE_LABEL)).toBeDefined();
        expect(hasText(tree, REACH_OUT_RHYTHM_DESCRIPTION)).toBe(true);
      });

      it('should mute by writing the same stored paused flag Settings writes', async () => {
        const tree = render();
        openDialog(tree);

        await act(async () => {
          switchNamed(tree, RHYTHM_NUDGE_LABEL)?.props.onPress();
        });

        expect(mockSetSetting).toHaveBeenCalledWith('paused', '1');
      });

      it('should open showing Off for a user already muted from Settings', () => {
        mockSettings.paused = '1';
        const tree = render();

        openDialog(tree);

        expect(switchNamed(tree, RHYTHM_NUDGE_LABEL)?.props.accessibilityState.checked).toBe(
          false,
        );
      });

      it('should carry the per-circle cadence rows, writing to the shared registry', () => {
        const tree = render();
        openDialog(tree);

        act(() => {
          buttonNamed(tree, 'Inner: every 14 days')?.props.onPress();
        });

        expect(mockSetCadenceDaysForCircle).toHaveBeenCalledWith('inner', 14);
      });

      it('should open showing the cadence a circle already has in Settings', () => {
        mockCadenceDays = { inner: 90 };
        const tree = render();

        openDialog(tree);

        expect(
          buttonNamed(tree, 'Inner: every 90 days')?.props.accessibilityState.selected,
        ).toBe(true);
      });

      it('should dismiss the dialog when Done is pressed', () => {
        const tree = render();
        openDialog(tree);

        act(() => {
          buttonNamed(tree, 'Done')?.props.onPress();
        });

        expect(switchNamed(tree, RHYTHM_NUDGE_LABEL)).toBeUndefined();
      });

      // A11y: this repo has no jest-axe (react-test-renderer produces no DOM), so
      // the accessibility contract is asserted structurally. The button is
      // icon-only now, which is the whole risk of the change: it renders no text
      // at all, so an explicit name is the ONLY thing standing between a screen
      // reader user and an unlabelled button. The editor it opens exposes a named
      // switch and named cadence chips that report their own state.
      it('should expose the button and the editor controls with accessible roles + labels', () => {
        const tree = render();

        const button = buttonNamed(tree, CHANGE_NOTIFICATIONS_LABEL);
        const ownText = button
          ?.findAll((child) => typeof child.props.children === 'string')
          .map((child) => String(child.props.children));
        openDialog(tree);
        const nudge = switchNamed(tree, RHYTHM_NUDGE_LABEL);
        const chip = buttonNamed(tree, 'Inner: never');

        expect(button?.props.accessibilityRole).toBe('button');
        expect(button?.props.accessibilityLabel).toBe(CHANGE_NOTIFICATIONS_LABEL);
        expect(ownText).toEqual([]);
        expect(nudge?.props.accessibilityRole).toBe('switch');
        expect(nudge?.props.accessibilityState).toEqual({ checked: true, disabled: false });
        expect(chip?.props.accessibilityRole).toBe('button');
      });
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

  describe('native pager ▸ forward look-ahead', () => {
    /** A reconnect feed that fits in the first lazy batch (exhausted deck). */
    const seedShortFeed = (length: number) => {
      mockNudges = [];
      mockPeople = Array.from({ length }, (_, i) =>
        makePerson(`feed-${i}`, `Feed Person ${i}`, {
          circle: 'friends',
          intervalDays: 14,
          lastContactDays: 60 - i, // descending → deterministic feed order
          lastContactAt: Date.now() - (60 - i) * DAY_MS,
          rhythmProgress: 1,
        }),
      );
    };

    it('should pre-mount trailing cards several pages ahead of the resting page', () => {
      // Deck [caught-up(0), feed-0(1) … feed-5(6), end(7)]. Resting on page 0,
      // the widened forward window (RENDER_AHEAD = 4) mounts deck indices 0..4 —
      // so feed-3 (deck index 4) is ready EARLY. Under the old ±2 window this
      // card was virtualized out and popped in only as the user swiped to it.
      seedShortFeed(6);

      const tree = render();
      const ids = collectMarkers(tree).flatMap((m) => (m.type === 'person' ? [m.id] : []));

      expect(ids).toContain('feed-3');
      // A card past the forward window stays virtualized so the feed stays light.
      expect(ids).not.toContain('feed-5');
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

    it('should NOT surface a Network-circle birthday by default (Network scope off by default)', () => {
      // Regression for the reported bug: a today-birthday person on the Network
      // circle (birthdays off by default) must be gated OUT of the Today deck.
      mockNudges = [];
      mockPeople = [birthdayPerson('netbday', 'Network Friend', { circle: 'network' })];

      const tree = render();

      const markers = collectMarkers(tree);
      const leadingBirthday = markers.find((m) => m.type === 'person' && m.birthday);
      const caughtUpIndex = caughtUpAt(markers);

      // No in-scope birthday ⇒ no leading birthday card, and with no daily run
      // the caught-up card leads (page 0).
      expect(leadingBirthday).toBeUndefined();
      expect(caughtUpIndex).toBe(0);
    });

    it('should surface a Network-circle birthday when its scope is explicitly turned on', () => {
      mockSettings[BIRTHDAY_SCOPE_SETTING] = JSON.stringify({ network: true });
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

    it('should NOT surface a birthday whose home circle has its scope turned off', () => {
      // The default `birthdayPerson` sits in `friends` (on by default); turning
      // that circle's birthday scope off must gate the card out of Today.
      mockSettings[BIRTHDAY_SCOPE_SETTING] = JSON.stringify({ friends: false });
      mockNudges = [];
      mockPeople = [birthdayPerson('bday', 'Birthday Friend')];

      const tree = render();

      const markers = collectMarkers(tree);
      const leadingBirthday = markers.find((m) => m.type === 'person' && m.birthday);
      const caughtUpIndex = caughtUpAt(markers);

      expect(leadingBirthday).toBeUndefined();
      expect(caughtUpIndex).toBe(0);
    });

    it('should reactively surface the birthday when a circle scope flips on (no remount)', () => {
      // Reactivity: `setSetting` bumps the store so `useSetting(BIRTHDAY_SCOPE_SETTING)`
      // re-reads live. Model that here by mutating the backing settings map and
      // re-rendering the SAME tree — the gated-out card must appear once the
      // circle's scope flips on, without unmounting/remounting Today.
      mockSettings[BIRTHDAY_SCOPE_SETTING] = JSON.stringify({ friends: false });
      mockNudges = [];
      mockPeople = [birthdayPerson('bday', 'Birthday Friend')];

      let tree!: TestRenderer.ReactTestRenderer;
      act(() => {
        tree = TestRenderer.create(
          <SafeAreaProvider initialMetrics={metrics}>
            <Today />
          </SafeAreaProvider>,
        );
      });

      // A scoped-off friend may still surface as a normal reconnect-feed card;
      // the bug is about the BIRTHDAY-leading card, so assert on that flag.
      const before = collectMarkers(tree).find((m) => m.type === 'person' && m.birthday);

      mockSettings[BIRTHDAY_SCOPE_SETTING] = JSON.stringify({ friends: true });
      act(() => {
        tree.update(
          <SafeAreaProvider initialMetrics={metrics}>
            <Today />
          </SafeAreaProvider>,
        );
      });

      const after = collectMarkers(tree).find((m) => m.type === 'person' && m.id === 'bday' && m.birthday);

      expect(before).toBeUndefined();
      expect(after).toEqual({ type: 'person', id: 'bday', birthday: true });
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
 * Collect the WEB carousel's clickable position dots (the DOM `TodayCarousel`
 * marks them with `data-testid` `web-pager-dot` / `web-pager-dot-active`), in
 * render order, exposing each dot's instance so a test can click it. These are
 * distinct from the NATIVE `PagerDot` component's `pager-dot*` testIDs, which
 * must NOT appear on web.
 */
function collectWebDots(
  tree: TestRenderer.ReactTestRenderer,
): { active: boolean; node: TestRenderer.ReactTestInstance }[] {
  return tree.root
    .findAll(
      (n) =>
        typeof n.props['data-testid'] === 'string' &&
        (n.props['data-testid'] as string).startsWith('web-pager-dot'),
    )
    .map((node) => ({ active: node.props['data-testid'] === 'web-pager-dot-active', node }));
}

/** The single DOM control matching `data-testid` (the ‹ / › chevrons). */
function findByTestID(
  tree: TestRenderer.ReactTestRenderer,
  testID: string,
): TestRenderer.ReactTestInstance | undefined {
  return tree.root.findAll((n) => n.props['data-testid'] === testID)[0];
}

/** Invoke a DOM node's `onClick` inside `act` (chevrons / dots are `<button>`s). */
function press(node: TestRenderer.ReactTestInstance | undefined): void {
  act(() => {
    node?.props.onClick?.();
  });
}

/**
 * The RESTING (aria-current) card's identity: a person id, `'caughtUp'`, or
 * `'end'`. The carousel virtualizes a small window around the active card, so
 * neighbors also mount — this reads the single card marked current rather than
 * "the first person marker", which a mounted neighbor would shadow.
 */
function activeCardId(tree: TestRenderer.ReactTestRenderer): string | undefined {
  const box = tree.root.findAll((n) => n.props['aria-current'] === true)[0];
  if (!box) return undefined;
  const card = box.findAll(
    (n) => typeof n.props.testID === 'string' && n.props.testID.startsWith('connect-card-'),
  )[0];
  if (card) return (card.props.testID as string).slice('connect-card-'.length);
  if (box.findAll((n) => n.props.children === CAUGHT_UP_TITLE).length > 0) return 'caughtUp';
  if (box.findAll((n) => n.props.children === "That's everyone for now.").length > 0) return 'end';
  return undefined;
}

describe('Today ▸ desktop web (rail carousel)', () => {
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

  it('should left-justify the header to the content column, not center it on the card', () => {
    seedFeed();

    const tree = render();

    const header = tree.root.findAll((n) => n.props.testID === 'today-web-header')[0];
    const headerStyle = StyleSheet.flatten(header?.props.style) as { paddingLeft?: number };

    // Matches the other tab pages' content gutter (`railInset + Spacing.xl`, see
    // where.tsx `contentLeftInset` / Screen.tsx `railInsetStyle`). The desktop rail
    // inset is 0 under test, so the header rests at the normal `Spacing.xl` left
    // gutter — left-aligned to the content column rather than centred on the card.
    expect(header).toBeDefined();
    expect(headerStyle.paddingLeft).toBe(Spacing.xl);
  });

  it('should rest on the caught-up card while pre-mounting the trailing cards within the wider look-ahead', () => {
    seedFeed();

    const tree = render();

    const active = activeCardId(tree);
    const markers = collectMarkers(tree);
    const satisfied = markers.find((m) => m.type === 'person' && m.id === 'satisfied');
    const treeJson = JSON.stringify(tree.toJSON());

    // Starting position preserved: the resting card is the caught-up card (deck
    // index 0), NOT the up-to-date card being scrolled onto. The wider forward
    // look-ahead (RENDER_AHEAD = 4) now pre-mounts the whole short tail of this
    // exhausted deck [caught-up(0), high(1), satisfied(2), end(3)] — including
    // the trailing terminal "That's everyone for now." card at deck index 3 —
    // so it is ready well BEFORE the user reaches it (the late-load fix). A far
    // card beyond the window is covered by the large-feed virtualization test.
    expect(active).toBe('caughtUp');
    expect(satisfied).toBeDefined();
    expect(treeJson).toContain("That's everyone for now.");
  });

  it('should still virtualize cards far beyond the look-ahead so a huge feed stays light', () => {
    // A large reconnect feed (well past the initial lazy batch) so the deck does
    // NOT fit within the forward look-ahead — the window must stay bounded.
    const feed = Array.from({ length: 20 }, (_, i) =>
      makePerson(`feed-${i}`, `Feed Person ${i}`, {
        circle: 'friends',
        intervalDays: 14,
        lastContactDays: 60 - i, // descending → deterministic feed order
        lastContactAt: Date.now() - (60 - i) * DAY_MS,
        rhythmProgress: 1,
      }),
    );
    mockNudges = [];
    mockPeople = feed;

    const tree = render();

    const ids = collectMarkers(tree).flatMap((m) => (m.type === 'person' ? [m.id] : []));

    // Deck is [caught-up(0), feed-0(1), … feed-5(6), …] (first lazy batch of 6).
    // Resting at index 0, the RENDER_AHEAD (4) forward window mounts deck indices
    // 0..4 → caught-up + feed-0..feed-3, so feed-3 is pre-mounted early…
    expect(ids).toContain('feed-3');
    // …but a card past the window (feed-5, deck index 6, distance 6) stays
    // virtualized out, so the deck never eagerly mounts a huge feed.
    expect(ids).not.toContain('feed-5');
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

  // The same source ships as the desktop app's Expo Web export, so the header
  // control has to survive the carousel branch too (the editor it opens swaps
  // the native Modal for the web `Dialog` primitive there). Jest resolves the
  // button's NATIVE implementation here, as it does for every module without an
  // explicit `.web` mock; the web sibling's own tooltip and markup are covered
  // in `RhythmEditorButton.test.tsx`.
  it('should carry the rhythm editor button in the carousel branch too', () => {
    seedFeed();

    const tree = render();

    const button = buttonNamed(tree, CHANGE_NOTIFICATIONS_LABEL);

    expect(button?.props.accessibilityRole).toBe('button');
  });

  it('should disable Prev on the first item and enable Next', () => {
    seedFeed();

    const tree = render();

    const prev = findByTestID(tree, 'today-prev');
    const next = findByTestID(tree, 'today-next');

    expect(prev?.props.disabled).toBe(true);
    expect(next?.props.disabled).toBe(false);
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

    expect(next?.props.disabled).toBe(true);
    expect(prev?.props.disabled).toBe(false);
  });

  it('should advance into the reconnect feed via the Next button', () => {
    seedFeed();

    const tree = render();

    press(findByTestID(tree, 'today-next'));

    // Next moves the resting card off the caught-up card to the first reconnect card.
    expect(activeCardId(tree)).toBe('high');
  });

  it('should jump to an item when its dot is clicked', () => {
    seedFeed();

    const tree = render();

    // Dots map 1:1 here (small deck); slot 1 represents the first reconnect card.
    const webDots = collectWebDots(tree);
    press(webDots[1]?.node);

    expect(activeCardId(tree)).toBe('high');
  });

  it('should navigate with the Right arrow key', () => {
    seedFeed();

    const tree = render();

    // The web branch registered a keydown handler on the stubbed document.
    expect(keydownHandler).toBeDefined();
    act(() => {
      keydownHandler?.({ key: 'ArrowRight', preventDefault: () => {}, target: null });
    });

    expect(activeCardId(tree)).toBe('high');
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

    // Typing in an input must not hijack the carousel: still resting on caught-up.
    expect(activeCardId(tree)).toBe('caughtUp');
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

  it('should advance to the next person when the shown card is skipped', () => {
    seedTwoNudges();

    const tree = render();

    expect(activeCardId(tree)).toBe('a');

    act(() => {
      cardFor(tree, 'a')?.props.onSkip();
    });

    // Skipping A removes it from the deck; the carousel must backfill to B, not
    // strand on the now-removed A.
    expect(activeCardId(tree)).toBe('b');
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

      expect(activeCardId(tree)).toBe('a');

      act(() => {
        cardFor(tree, 'a')?.props.onReached('text');
      });
      // Let the "Reached out ✓" hold + fade elapse; the deck then retires A.
      act(() => {
        jest.advanceTimersByTime(1000 + 320 + 20);
      });

      // The carousel must move to B rather than sitting on the faded/removed A.
      expect(activeCardId(tree)).toBe('b');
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

    expect(activeCardId(tree)).toBe('a');

    // Advance to the caught-up card, then into the first reconnect card, then
    // handle it — the carousel must roll on to the next reconnect person.
    press(findByTestID(tree, 'today-next'));
    press(findByTestID(tree, 'today-next'));
    const firstFeedId = activeCardId(tree);

    act(() => {
      cardFor(tree, firstFeedId!)?.props.onSkip();
    });

    const nextFeedId = activeCardId(tree);

    expect(firstFeedId).toBeDefined();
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

    // 'feed-15' sits past the first lazy batch; the focus effect must extend the
    // feed and jump the carousel so that card becomes the resting (active) one.
    expect(activeCardId(tree)).toBe('feed-15');
  });

  it('should grow the tail EARLY so trailing feed cards mount before the user reaches the end', () => {
    // Seven eligible reconnect people: the first lazy batch loads six
    // (feed-0..feed-5), leaving feed-6 unloaded, so the deck opens as
    // [caught-up(0), feed-0(1) … feed-5(6)] (not yet exhausted, no end card).
    mockNudges = [];
    mockPeople = Array.from({ length: 7 }, (_, i) =>
      makePerson(`feed-${i}`, `Feed Person ${i}`, {
        circle: 'friends',
        intervalDays: 14,
        lastContactDays: 60 - i, // descending → deterministic feed order
        lastContactAt: Date.now() - (60 - i) * DAY_MS,
        rhythmProgress: 1,
      }),
    );

    const tree = render();

    // The seventh feed card is not loaded yet (only the batch of six).
    const before = collectMarkers(tree).flatMap((m) => (m.type === 'person' ? [m.id] : []));
    expect(before).not.toContain('feed-6');

    // Advance a few cards with the › chevron — landing on deck index 3 (feed-2),
    // still several cards from the loaded end. The widened FEED_LOOKAHEAD (4)
    // grows the feed EARLY (well before the last card), and the widened forward
    // window (RENDER_AHEAD = 4) mounts the freshly loaded feed-6 (deck index 7)
    // ahead of the user rather than popping it in only at the very end.
    press(findByTestID(tree, 'today-next'));
    press(findByTestID(tree, 'today-next'));
    press(findByTestID(tree, 'today-next'));

    const after = collectMarkers(tree).flatMap((m) => (m.type === 'person' ? [m.id] : []));
    const treeJson = JSON.stringify(tree.toJSON());

    // Resting on feed-2 — comfortably before the end — yet feed-6 is already
    // materialized and mounted, while the terminal card is still virtualized out
    // (proof the growth fired ahead of time, not at the last card).
    expect(activeCardId(tree)).toBe('feed-2');
    expect(after).toContain('feed-6');
    expect(treeJson).not.toContain("That's everyone for now.");
  });

  it('should open on the leading card (deck index 0), not the caught-up card, after the async data load', () => {
    jest.useFakeTimers();
    try {
      // A scroll-row node mock so the real DOM carousel's scroll/settle path runs
      // (the shared `render()` leaves the ref null, which short-circuits it).
      const scrollMock = {
        scrollTo: jest.fn(),
        scrollLeft: 0,
        querySelector: () => ({ getBoundingClientRect: () => ({ width: 300 }) }),
      };
      const createNodeMock = (el: ReactElement) => {
        const props = el.props as Record<string, unknown>;
        return props['data-testid'] === TODAY_CAROUSEL_SCROLL_TESTID ? scrollMock : null;
      };

      // 1. Fresh open BEFORE the async people/nudges load resolves: the deck is
      //    only the caught-up card (legitimately index 0 while empty).
      mockNudges = [];
      mockPeople = [];
      let tree!: TestRenderer.ReactTestRenderer;
      act(() => {
        tree = TestRenderer.create(
          <SafeAreaProvider initialMetrics={metrics}>
            <Today />
          </SafeAreaProvider>,
          { createNodeMock },
        );
      });

      expect(activeCardId(tree)).toBe('caughtUp');

      // 2. Data loads: a birthday-today person arrives and is PREPENDED as the new
      //    deck index 0, shifting the caught-up card to index 1.
      const now = new Date();
      mockPeople = [
        makePerson('bday', 'Birthday Friend', {
          circle: 'friends',
          birthday: { month: now.getMonth() + 1, day: now.getDate(), year: null },
        }),
      ];
      act(() => {
        tree.update(
          <SafeAreaProvider initialMetrics={metrics}>
            <Today />
          </SafeAreaProvider>,
        );
      });

      // 3. Simulate the browser's scroll-anchoring keeping the caught-up card in
      //    view: scrollLeft jumps to its NEW pitch position (index 1) and fires a
      //    NON-user scroll settle (pitch = 300 width + 16 gap).
      scrollMock.scrollLeft = 1 * (300 + 16);
      act(() => {
        const scrollRow = tree.root.findAll(
          (n) => n.props['data-testid'] === TODAY_CAROUSEL_SCROLL_TESTID,
        )[0];
        scrollRow?.props.onScroll();
      });
      act(() => {
        jest.advanceTimersByTime(120);
      });

      // The deck must stay centred on the leading birthday card (index 0), NOT
      // follow the anchored scroll onto the caught-up card.
      expect(activeCardId(tree)).toBe('bday');
    } finally {
      jest.useRealTimers();
    }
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
