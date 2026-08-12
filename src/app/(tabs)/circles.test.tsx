/// <reference types="jest" />
import AsyncStorage from '@react-native-async-storage/async-storage';
import { FlatList, InteractionManager, Platform, StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { BrightCircleColors, BrightColors } from '@/constants/theme';
import { setCircleQuiet, setSetting } from '@/data/repository';
import type { RelationshipRow } from '@/data/schema';
import type { Person } from '@/data/types';
import { ACTIVE_CIRCLE_STORAGE_KEY } from '@/lib/active-circle-memory';
import { INTAKE_CIRCLE, overdueCardTint, withAlpha } from '@/lib/circles';
import { setUserDisplayName } from '@/hooks/use-user-display-name';
import { clearSelfPersonId, setSelfPersonId } from '@/hooks/use-self-person';

import { SwipeGrabber } from '@/components/SwipeGrabber';
import { requestOpenConnectSync } from '@/components/DesktopNavBridge';
import { CirclesDiagram } from '@/components/CirclesDiagram';

import Circles, { openAddContacts } from './circles';

let mockPeople: Person[] = [];
// Family/relationship rows backing the mocked `useAllRelationships`. Empty for
// the existing assertions (which don't search on family); a family-search test
// below sets it explicitly.
let mockRelationships: RelationshipRow[] = [];
// Per-circle reach-out cadence in days. Empty by default so the header reads
// "No Rhythm" for the existing layout assertions; a bell + "N days" test below
// sets it explicitly.
let mockCadenceDays: Record<string, number> = {};
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePeople: () => mockPeople,
  useCadenceDays: () => mockCadenceDays,
  useAllRelationships: () => mockRelationships,
}));

// Key-aware settings so the first-run guided-tour trigger stays inert for these
// "normal use" assertions (no `onboarding_complete` ⇒ `shouldRunCirclesTour` is
// false ⇒ no tour overlay).
let mockSettings: Record<string, string | undefined> = {};
jest.mock('@/data/repository', () => ({
  getSettingSync: (key: string) => mockSettings[key],
  // Async settings read used by the shared-circle indicator hook — resolve from
  // the same key-aware map (undefined ⇒ the circle isn't shared ⇒ no indicator).
  getSetting: (key: string) => Promise.resolve(mockSettings[key]),
  setSetting: jest.fn(),
  // Resolve to an undo fn (its real shape) so the deferred delete-commit timer's
  // `.then((undo) => …)` never throws if it fires during a longer test run.
  hideContactWithUndo: jest.fn(() => Promise.resolve(() => {})),
  mergePeopleWithUndo: jest.fn(),
  setCircleQuiet: jest.fn(),
  undoHide: jest.fn(),
  undoMerge: jest.fn(),
}));

// The theme + repository reach through to the SQLite-backed db, which has no
// native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// A drop commit (`onMoveCommit`) schedules a coalesced `bumpVersionSoon()` reload
// (a 140ms trailing timer). The Case B tests below drive `onMove` directly, so
// stub it to a no-op — otherwise the pending timer leaks past the test and fires
// a version bump into a LATER test's tree (a hard crash under react-test-renderer
// in this stubbed env). `requireActual` keeps subscribe/getVersion intact.
jest.mock('@/data/store', () => ({
  ...jest.requireActual('@/data/store'),
  bumpVersionSoon: jest.fn(),
}));

// Arm the shared-circle relay so the native header "Share" badge renders
// (jest-expo doesn't populate app.json's `extra`, so the real config helper
// would read false). `circles.tsx` only consumes this one symbol from config.
// Mutable so a test can flip the relay OFF and assert the badge disappears when
// the circle is also unshared.
let mockRelayConfigured = true;
jest.mock('@/lib/config', () => ({
  isSharedCircleRelayConfigured: () => mockRelayConfigured,
}));

// The header badge decides shared vs. unshared from `useSharedCircleIndicators`.
// Mock it directly (rather than driving the real db-backed hook) so a test can
// map a circle as shared and assert the "Shared"/detail behavior. Empty by
// default ⇒ no circle is shared ⇒ the unshared "Share" badge path.
let mockSharedByCircle: Record<string, { sharedCircleId: string; withNames: string[] }> = {};
jest.mock('@/hooks/use-shared-circle-indicators', () => ({
  useSharedCircleIndicators: () => mockSharedByCircle,
}));

// The ring pager's pooled display (see `pooledByCircle` in `circles.tsx`) reads
// its roster from `useSharedCircleRosters`. Mock it directly (like the
// indicator above) so a test can seed a shared circle's POOLED contributions
// without a real database — the `@/data/db` stub below makes the real hook a
// permanent no-op. Empty by default ⇒ no pooled cards anywhere.
let mockSharedRosters: Record<
  string,
  {
    id: string;
    localContribId: string;
    name: string;
    phone: string | null;
    email: string | null;
    note: string | null;
    photoThumb: string | null;
    mine: boolean;
  }[]
> = {};
jest.mock('@/hooks/use-shared-circle-rosters', () => ({
  useSharedCircleRosters: () => mockSharedRosters,
}));

// Group-circle columns are a desktop-only surface backed by repository reads that
// aren't in this file's `@/data/repository` mock. Stub the hook to an inert empty
// result so a test that flips `Platform.OS` to 'web' (exercising the web overlay
// branch of `onMoveCommit`) doesn't trip the real hook's repository calls.
jest.mock('@/hooks/use-group-circles', () => ({
  useGroupCircles: () => [],
}));

// The shared-circles roster + device identity are pulled in transitively (e.g.
// by the drag auto-share helper). Neither is exercised here, so stub them to
// inert resolutions that keep import + any incidental call off the (absent) db /
// native crypto.
jest.mock('@/data/shared-circles', () => ({
  listSharedCircleMembers: () => Promise.resolve([]),
}));
jest.mock('@/lib/shared-circles/crypto', () => ({
  getOrCreateParticipantIdentity: () => Promise.resolve(null),
}));

// The shared-add drop path delegates the pool write to `applyDragShareActions`
// (its own suite covers the real write + version bump) — mock it here so the
// screen test can drive the drop with a device identity present (the crypto stub
// above returns none) and assert the SCREEN orchestration: that the drop
// contributes AND surfaces a confirmation toast. `decideDragShareActions` (used
// by the non-shared branch) is kept real via requireActual.
const mockApplyDragShareActions = jest.fn((..._a: unknown[]) =>
  Promise.resolve({ contributed: true, alreadyLinked: false, withdrawn: false }),
);
jest.mock('@/lib/shared-circles/auto-share', () => ({
  ...jest.requireActual('@/lib/shared-circles/auto-share'),
  applyDragShareActions: (...a: unknown[]) => mockApplyDragShareActions(...a),
}));

// The app-wide confirmation toast (root-mounted in _layout). Mock it to assert
// the shared add gives feedback — the card correctly snaps back to its personal
// ring, so without the toast the add would read as a no-op.
const mockShowSuccessToast = jest.fn();
jest.mock('@/hooks/use-success-toast', () => ({
  showSuccessToast: (...a: unknown[]) => mockShowSuccessToast(...a),
}));

// Make the intake ("New Friends") circle part of the live registry so the
// screen can surface it as a page (the no-db fallback otherwise omits it, as it
// is seeded at runtime). It only shows as a page once it has ≥1 member, so the
// existing "normal circle" assertions below are unaffected.
jest.mock('@/data/circles', () => {
  const { BUILTIN_CIRCLES, INTAKE_CIRCLE } = jest.requireActual('@/lib/circles');
  return {
    getCirclesSync: () => [...BUILTIN_CIRCLES, INTAKE_CIRCLE],
  };
});

// A stable router push mock so navigation targets (e.g. the Share-circle route)
// can be asserted across a render. Reset between tests.
const mockRouterPush = jest.fn();
// Stable `setParams` mock so the `?focus=new` deep-link handler can be asserted
// across re-renders (the loop-regression test). Reset between tests.
const mockRouterSetParams = jest.fn();
// Mutable route params so a test can drive the `?focus=new` deep link. Default
// empty ⇒ no focus param, matching the normal-use assertions. Reset between tests.
let mockSearchParams: Record<string, string | undefined> = {};
jest.mock('expo-router', () => {
  const React = require('react');
  return {
    // A FRESH router object per call, mirroring expo-router web, where
    // `useRouter()` hands back a new identity after a `setParams` navigation.
    // That identity churn is exactly what made the `?focus=new` effect re-fire.
    useRouter: () => ({
      push: mockRouterPush,
      navigate: jest.fn(),
      back: jest.fn(),
      replace: jest.fn(),
      setParams: mockRouterSetParams,
    }),
    useLocalSearchParams: () => mockSearchParams,
    useFocusEffect: (cb: () => void | (() => void)) => {
      React.useEffect(() => cb(), [cb]);
    },
  };
});

// The desktop handoff bridge: stub requestOpenConnectSync so the "Next, add your
// contacts." CTA test can assert the desktop overlay is requested, and keep the
// component a no-op (it never renders on native). Avoids the messages-handoff /
// SQLite import chain the real bridge module pulls in.
jest.mock('@/components/DesktopNavBridge', () => ({
  requestOpenConnectSync: jest.fn(),
  DesktopNavBridge: () => null,
}));

// Every shared value the mocked `useSharedValue` hands out, in creation order. The pager's
// UI-thread page position lives in one of these, and the mid-sync race below has to be able to
// move it the way a real swipe does (the UI thread writes the offset BEFORE `runOnJS` delivers
// the matching JS-side commit), so the tests reach it through here. Reset per test.
const mockSharedValues: { value: unknown }[] = [];

// No worklets runtime under Jest — stub the reanimated surface the screen and
// its header children touch. Animated.* are transparent passthroughs and the
// animated-style/derived hooks collapse to static values.
jest.mock('react-native-reanimated', () => {
  const React = require('react');
  const RN = require('react-native');
  // Transparent passthroughs: render the underlying host with its props (drop
  // the worklet-only `layout` prop Jest can't evaluate). Named so eslint's
  // react/display-name rule is satisfied.
  const passthrough = (Comp: unknown, name: string) => {
    const C = ({ layout: _layout, ...props }: Record<string, unknown>) =>
      React.createElement(Comp, props);
    C.displayName = name;
    return C;
  };
  const layout = { duration: () => layout, springify: () => layout, delay: () => layout };
  return {
    __esModule: true,
    default: {
      View: passthrough(RN.View, 'AnimatedView'),
      Text: passthrough(RN.Text, 'AnimatedText'),
      ScrollView: passthrough(RN.ScrollView, 'AnimatedScrollView'),
      Image: passthrough(RN.Image, 'AnimatedImage'),
      createAnimatedComponent: (C: unknown) => C,
    },
    // Held in a ref so the SAME object comes back on every render, the way the real hook
    // behaves. Identity matters here: `circles.tsx` lists its shared values in effect
    // dependency arrays, so a fresh object per render would re-run the pager's realign on
    // every render rather than only when the page order actually changes.
    useSharedValue: (v: unknown) => {
      const ref = React.useRef(null) as { current: { value: unknown } | null };
      if (ref.current === null) {
        ref.current = { value: v };
        mockSharedValues.push(ref.current);
      }
      return ref.current;
    },
    useAnimatedStyle: () => ({}),
    useAnimatedProps: () => ({}),
    useDerivedValue: (fn: () => unknown) => {
      let value: unknown = 0;
      try {
        value = fn();
      } catch {
        value = 0;
      }
      return { value };
    },
    useAnimatedReaction: () => {},
    useAnimatedRef: () => ({ current: null }),
    interpolate: () => 0,
    interpolateColor: () => '#000000',
    Extrapolation: { CLAMP: 'clamp', EXTEND: 'extend', IDENTITY: 'identity' },
    Extrapolate: { CLAMP: 'clamp' },
    LinearTransition: layout,
    FadeIn: layout,
    FadeOut: layout,
    runOnJS: (fn: (...a: unknown[]) => unknown) => fn,
    runOnUI: (fn: (...a: unknown[]) => unknown) => fn,
    withSpring: (v: unknown) => v,
    withTiming: (v: unknown) => v,
    withDelay: (_d: number, v: unknown) => v,
    withSequence: (...a: unknown[]) => a[a.length - 1],
    withRepeat: (v: unknown) => v,
    cancelAnimation: () => {},
    Easing: new Proxy({}, { get: () => () => 0 }),
  };
});

// Gesture handler has no native module under Jest — chainable no-op gestures and
// passthrough detectors/pressables keep the tree renderable. Each builder also
// RECORDS its chained method calls into `mockGestureBuilders` so tests can assert
// the gesture-arena CONTRACT (e.g. the Undo tap `.blocksExternalGesture(pagerRef)`),
// which the inert jsdom mock can't otherwise exercise (no real arena runs here).
type MockGestureCall = { method: string; args: unknown[] };
type MockGestureRecord = { kind: string; calls: MockGestureCall[] };
const mockGestureBuilders: MockGestureRecord[] = [];
jest.mock('react-native-gesture-handler', () => {
  const RN = require('react-native');
  const makeGesture = (kind: string) => {
    const record: MockGestureRecord = { kind, calls: [] };
    const proxy: unknown = new Proxy(function () {} as unknown as Record<string, unknown>, {
      get(_t, prop) {
        return (...args: unknown[]) => {
          record.calls.push({ method: String(prop), args });
          return proxy;
        };
      },
      apply() {
        return proxy;
      },
    });
    mockGestureBuilders.push(record);
    return proxy;
  };
  return {
    Gesture: new Proxy(
      {},
      {
        get:
          (_t, kind) =>
          () =>
            makeGesture(String(kind)),
      },
    ),
    GestureDetector: function GestureDetector({ children }: { children: unknown }) {
      return children;
    },
    Pressable: RN.Pressable,
    GestureHandlerRootView: RN.View,
  };
});

const makePerson = (
  id: string,
  name: string,
  circle: string,
  extra: Partial<Person> = {},
): Person =>
  ({
    id,
    name,
    initials: name
      .split(' ')
      .map((t) => t[0])
      .join(''),
    circle,
    cadence: 'Monthly',
    channelLabel: 'usually texts',
    phone: '5551234567',
    email: `${id}@example.com`,
    photoUri: undefined,
    lastContactDays: 3,
    lastContactAt: Date.now(),
    hasRealContact: true,
    rhythmProgress: 0.5,
    intervalDays: 30,
    contactNote: undefined,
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
        <Circles />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

// Reset the deep-link mocks after EVERY test so a `?focus=new` set by the
// loop-regression test below never leaks into another test's render (the default
// is no focus param, which the normal-use assertions rely on).
afterEach(() => {
  mockSearchParams = {};
  mockRouterSetParams.mockClear();
});

describe('Circles ?focus=new deep link', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
  });

  // Regression: the `?focus=new` handler must animate to intake + clear the param
  // AT MOST ONCE. `router.setParams({ focus: undefined })` does NOT drop the param
  // on web (undefined is serialized away), so `focus` stays `'new'`; with `router`
  // in the effect deps and `useRouter()` handing back a fresh identity after that
  // setParams navigation, the effect used to re-fire on every commit — a tight
  // `history.replaceState` + full-board re-render loop that pegged the renderer and
  // leaked history state. A re-render (fresh router identity, focus still 'new')
  // must NOT re-invoke the handler.
  it('handles a persisted focus=new param only once across re-renders', () => {
    mockSearchParams = { focus: 'new' };
    mockPeople = [
      makePerson('n1', 'New Person', 'new'),
      makePerson('p1', 'Ada Lovelace', 'inner'),
    ];

    const tree = render();
    expect(mockRouterSetParams).toHaveBeenCalledTimes(1);

    // Force a re-render with `focus` STILL 'new' (setParams didn't clear it) and a
    // fresh `useRouter()` identity — the exact condition that drove the loop.
    act(() => {
      tree.update(
        <SafeAreaProvider initialMetrics={metrics}>
          <Circles />
        </SafeAreaProvider>,
      );
    });
    expect(mockRouterSetParams).toHaveBeenCalledTimes(1);

    act(() => tree.unmount());
  });
});

// The screen renders via react-test-renderer (no RTL), so match on the rendered
// props like the other screen tests. People search moved to the GLOBAL top-right
// icon → `/search` overlay, so the Circles body no longer renders an in-board
// search field. This finder asserts its ABSENCE (nothing carries the old
// placeholder anymore).
const searchInputs = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props.placeholder === 'Search all Contacts');

// The "+ Friend" add-contact chip carries this accessibility label; it now lives
// in the Circles control row (styled like a SortChip), below the header — no
// longer beside a search field.
const addButtons = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' && n.props.accessibilityLabel === 'New contact',
  );

// The "+ Circle" add chip, beside "+ Friend" in the control row.
const newCircleButtons = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' && n.props.accessibilityLabel === 'New circle',
  );

describe('Circles control row (people search relocated to the global overlay)', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
  });

  it('should NOT render an in-board people-search field (it moved to the global search overlay)', () => {
    mockPeople = [
      makePerson('p1', 'Ada Lovelace', 'inner'),
      makePerson('p2', 'Alan Turing', 'close'),
    ];

    const tree = render();

    expect(searchInputs(tree)).toHaveLength(0);
  });

  it('should render the "+ Friend" and "+ Circle" add chips on a normal circle', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const friend = addButtons(tree);
    const circle = newCircleButtons(tree);

    expect(friend.length).toBeGreaterThan(0);
    expect(circle.length).toBeGreaterThan(0);
  });

  it('should render the add actions as chips (pill shape + border), matching the Sort chip style', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    // Scan the "New contact" instances (composite + host) for the one carrying
    // the chip style, then assert it uses the SortChip pill base (bordered pill).
    const chipStyle = addButtons(tree)
      .map((n) => StyleSheet.flatten(n.props.style))
      .find((s) => s && s.borderWidth != null);

    expect(chipStyle?.borderWidth).toBe(1);
    expect(chipStyle?.borderRadius).toBeGreaterThan(0);
  });

  it('should keep the add chips pressable so they can open the new-contact / new-circle routes', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const [addFriend] = addButtons(tree);
    const [addCircle] = newCircleButtons(tree);

    expect(typeof addFriend.props.onPress).toBe('function');
    expect(typeof addCircle.props.onPress).toBe('function');

    act(() => {
      addFriend.props.onPress();
      addCircle.props.onPress();
    });
  });
});

// The cadence rhythm button carries the active circle's "Monthly" / "No Rhythm"
// label; its accessibility label is the only one that starts this way.
const cadenceButtons = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('Change reach-out rhythm for'),
  );

describe('Circles cadence row height', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
  });

  it('should give the cadence label symmetric vertical padding so the row height stays stable with or without "Message all"', () => {
    mockPeople = [];

    const tree = render();
    const [cadenceBtn] = cadenceButtons(tree);
    const flat = StyleSheet.flatten(cadenceBtn.props.style);

    // A fixed vertical padding keeps the always-present cadence label as tall as
    // the optional "Message all" button, so an empty circle's row doesn't collapse
    // and shift the cadence + search block up.
    expect(flat.paddingVertical).toBeGreaterThan(0);
  });
});

// The cadence bell is a themed react-native-svg <Path> (no icon library), tinted
// to the label's text color. Find any rendered path within a subtree.
const svgPaths = (node: ReactTestInstance): ReactTestInstance[] =>
  node.findAll((n) => typeof n.type !== 'string' && n.props?.d !== undefined);

describe('Circles cadence bell', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
    mockCadenceDays = {};
  });

  it('should render a themed bell icon next to the normalized "N days" cadence label', () => {
    // A stored 14-day rhythm on the active circle: the header reads a vector bell
    // (not the old emoji) + "14 days", never "No Rhythm".
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];
    mockCadenceDays = { inner: 14, close: 14, friends: 14, acquaintances: 14, network: 14 };

    const tree = render();
    const [cadenceBtn] = cadenceButtons(tree);
    const bell = svgPaths(cadenceBtn);
    const label = tree.root.findAll((n) => n.props.children === '14 days');

    expect(bell.length).toBeGreaterThan(0);
    expect(label.length).toBeGreaterThan(0);
  });

  it('should show "No Rhythm" with no bell when the active circle has no cadence', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];
    mockCadenceDays = {};

    const tree = render();
    const [cadenceBtn] = cadenceButtons(tree);
    const bell = svgPaths(cadenceBtn);
    const label = tree.root.findAll((n) => n.props.children === 'No Rhythm');

    expect(bell).toHaveLength(0);
    expect(label.length).toBeGreaterThan(0);
  });
});

// A person card's non-selection tap target announces "Open <name>"; long-pressing
// it enters merge/delete multi-select. Pick the card that also carries onLongPress.
const cardLongPress = (
  tree: TestRenderer.ReactTestRenderer,
  name: string,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel === `Open ${name}` &&
      typeof n.props.onLongPress === 'function',
  )[0];

const deleteButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('Delete ') &&
      n.props.accessibilityLabel.includes('selected'),
  )[0];

describe('Circles long-press delete', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
  });

  it('should offer a Delete action alongside Merge once a contact is long-pressed', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const card = cardLongPress(tree, 'Ada Lovelace');

    expect(card).toBeDefined();

    act(() => {
      card!.props.onLongPress();
    });

    const del = deleteButton(tree);

    expect(del).toBeDefined();
    expect(del!.props.accessibilityRole).toBe('button');
    expect(del!.props.accessibilityLabel).toBe('Delete 1 selected contact');
  });

  it('should exit selection mode when the Delete action is pressed', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const card = cardLongPress(tree, 'Ada Lovelace');

    act(() => {
      card!.props.onLongPress();
    });
    act(() => {
      deleteButton(tree)!.props.onPress();
    });

    const del = deleteButton(tree);

    expect(del).toBeUndefined();
  });
});

// The Message-all action, rendered per active circle when it has members.
const messageAllButtons = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('Message everyone in'),
  );

describe('Circles New Friends (intake) screen', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
  });

  it('should hide the add chips, the Rhythm control, and Message-all when the intake page is active', () => {
    // A contact stored in the intake circle makes "New Friends" the visible,
    // pinned-first (and therefore active) page.
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'new')];

    const tree = render();

    // Search never renders in the body anymore (global overlay), and the control
    // row (Sort + add chips) is hidden on the intake inbox.
    expect(searchInputs(tree)).toHaveLength(0);
    expect(addButtons(tree)).toHaveLength(0);
    expect(newCircleButtons(tree)).toHaveLength(0);
    expect(cadenceButtons(tree)).toHaveLength(0);
    expect(messageAllButtons(tree)).toHaveLength(0);
  });

  it('should keep the add chips and the Rhythm control on a normal circle', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();

    expect(addButtons(tree).length).toBeGreaterThan(0);
    expect(newCircleButtons(tree).length).toBeGreaterThan(0);
    expect(cadenceButtons(tree).length).toBeGreaterThan(0);
  });

  it('should label the add chips "+ Friend" / "+ Circle" while keeping their "New contact" / "New circle" accessibility labels', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const friendLabels = tree.root.findAll((n) => n.props.children === '+ Friend');
    const circleLabels = tree.root.findAll((n) => n.props.children === '+ Circle');

    expect(friendLabels.length).toBeGreaterThan(0);
    expect(circleLabels.length).toBeGreaterThan(0);
    expect(addButtons(tree).length).toBeGreaterThan(0);
    expect(newCircleButtons(tree).length).toBeGreaterThan(0);
  });
});

// The shared-circle badge lives on the header CARD (bottom-right), not in an
// action row. UNSHARED (but relay configured) ⇒ a "Share <circle>" badge whose
// a11y label is the only one starting with "Share "; tapping it starts the
// share flow. SHARED ⇒ a "View who <circle> is shared with" badge that opens
// the pooled detail.
const shareBadges = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('Share ') &&
      typeof n.props.onPress === 'function',
  );

const sharedBadges = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('View who ') &&
      typeof n.props.onPress === 'function',
  );

describe('Circles shared-circle header badge', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
    mockSharedByCircle = {};
    mockRelayConfigured = true;
    mockRouterPush.mockClear();
  });

  it('should render a "Share <circle>" badge for an UNSHARED active circle when the relay is configured', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const share = shareBadges(tree);

    expect(share.length).toBeGreaterThan(0);
    expect(share[0].props.accessibilityRole).toBe('button');
  });

  it('should render the UNSHARED "Share" call-to-action as TEXT-ONLY (no fill/pill)', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const [share] = shareBadges(tree);
    const flat = StyleSheet.flatten(share.props.style);

    // The unshared CTA is plain accent text — no solid background, no pill radius.
    expect(flat.backgroundColor).toBeUndefined();
    expect(flat.borderRadius).toBeUndefined();
  });

  it('should keep the SHARED indicator as a solid circle-colored pill', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];
    mockSharedByCircle = { inner: { sharedCircleId: 'sc-1', withNames: ['Kai'] } };

    const tree = render();
    const [shared] = sharedBadges(tree);
    const flat = StyleSheet.flatten(shared.props.style);

    // The shared badge stays a filled, pill-shaped chip (the status indicator).
    expect(typeof flat.backgroundColor).toBe('string');
    expect(flat.borderRadius).toBeGreaterThan(0);
  });

  it('should start the share flow (/share-circle with the circle key + label) when the "Share" badge is tapped', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const [share] = shareBadges(tree);

    act(() => {
      share.props.onPress();
    });

    expect(mockRouterPush).toHaveBeenCalledWith({
      pathname: '/share-circle',
      params: { circle: 'inner', label: 'Inner' },
    });
  });

  it('should render the "Share" badge even for an empty circle (no members required to share)', () => {
    mockPeople = [];

    const tree = render();
    const share = shareBadges(tree);

    expect(share.length).toBeGreaterThan(0);
  });

  it('should render a "Shared · N" badge for a SHARED active circle and open the pooled detail when tapped', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];
    mockSharedByCircle = { inner: { sharedCircleId: 'sc-1', withNames: ['Kai'] } };

    const tree = render();
    const shared = sharedBadges(tree);
    // The shared badge replaces the "Share" call-to-action…
    expect(shareBadges(tree)).toHaveLength(0);
    expect(shared.length).toBeGreaterThan(0);
    // …and reads "Shared · 1" (one other member).
    expect(textNodes(tree, 'Shared · 1').length).toBeGreaterThan(0);

    act(() => {
      shared[0].props.onPress();
    });

    expect(mockRouterPush).toHaveBeenCalledWith({
      pathname: '/shared-circle/[id]',
      params: { id: 'sc-1' },
    });
  });

  it('should read plain "Shared" (no count) when a shared circle has no other members yet', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];
    mockSharedByCircle = { inner: { sharedCircleId: 'sc-2', withNames: [] } };

    const tree = render();

    expect(sharedBadges(tree).length).toBeGreaterThan(0);
    expect(textNodes(tree, 'Shared').length).toBeGreaterThan(0);
  });

  it('should render NO badge when the circle is unshared AND the relay is not configured', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];
    mockRelayConfigured = false;

    const tree = render();

    expect(shareBadges(tree)).toHaveLength(0);
    expect(sharedBadges(tree)).toHaveLength(0);
  });

  it('should NOT render any badge on the intake ("New Friends") page', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'new')];
    // Even if the intake key were somehow mapped as shared, the badge is hidden.
    mockSharedByCircle = { new: { sharedCircleId: 'sc-x', withNames: ['Kai'] } };

    const tree = render();

    expect(shareBadges(tree)).toHaveLength(0);
    expect(sharedBadges(tree)).toHaveLength(0);
  });
});

// Every text node whose flattened children read as the ring's "No one in …
// yet. Drag a card here …" empty placeholder — used to assert it does (or
// doesn't) show for a specific circle key.
const emptyStatePlaceholders = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll((n) => {
    const children = n.props.children;
    if (!Array.isArray(children)) return false;
    const joined = children.map((c) => (typeof c === 'string' ? c : '')).join('');
    return joined.includes('No one in') && joined.includes('Drag a card here');
  });

const emptyStateShowsFor = (tree: TestRenderer.ReactTestRenderer, circleLabelLower: string): boolean =>
  emptyStatePlaceholders(tree).some((n) => (n.props.children as unknown[]).includes(circleLabelLower));

// `PooledContactCard` (a synthetic pooled-contribution card — see
// `pooledByCircle`) and the REAL `CircleContactCard` share the same "Open
// <name>" accessibility label but carry a DIFFERENT accessibility hint, so
// these tell apart a person shown via their real personal-ring card from one
// shown as a pooled card — the crux of the de-dupe assertion below.
const pooledCardFor = (tree: TestRenderer.ReactTestRenderer, name: string): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityLabel === `Open ${name}` &&
      n.props.accessibilityHint === 'Shared contact pooled from a shared circle',
  );

const personalCardFor = (tree: TestRenderer.ReactTestRenderer, name: string): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityLabel === `Open ${name}` &&
      n.props.accessibilityHint === 'Press and hold to select and merge contacts',
  );

describe('Circles ring view renders a shared circle’s pooled contributions', () => {
  afterEach(() => {
    mockPeople = [];
    mockSharedByCircle = {};
    mockSharedRosters = {};
  });

  it('should render pooled contributions when a shared circle has NO personal-ring members', () => {
    mockPeople = [];
    mockSharedByCircle = { close: { sharedCircleId: 'sc-1', withNames: [] } };
    mockSharedRosters = {
      'sc-1': [
        {
          id: 'sc-1:me:vc1',
          localContribId: 'vc1',
          name: 'Jeff Lieberman',
          phone: null,
          email: null,
          note: null,
          photoThumb: null,
          mine: true,
        },
        {
          id: 'sc-1:peer:vc2',
          localContribId: 'vc2',
          name: 'Jennah Dohms',
          phone: null,
          email: null,
          note: null,
          photoThumb: null,
          mine: false,
        },
      ],
    };

    const tree = render();

    // The pool's contacts render as cards in the ring — the empty placeholder
    // must NOT show for this (personally empty, but pooled) circle.
    expect(textNodes(tree, 'Jeff Lieberman').length).toBeGreaterThan(0);
    expect(textNodes(tree, 'Jennah Dohms').length).toBeGreaterThan(0);
    expect(emptyStateShowsFor(tree, 'close')).toBe(false);
  });

  it('should render a pooled contact’s card once, even when it is also a personal-ring member (de-dupe)', () => {
    // Jeff is BOTH a personal "close" member AND separately pooled (by local
    // id) into the same shared circle — he must show exactly once.
    mockPeople = [makePerson('vc1', 'Jeff Lieberman', 'close')];
    mockSharedByCircle = { close: { sharedCircleId: 'sc-1', withNames: [] } };
    mockSharedRosters = {
      'sc-1': [
        {
          id: 'sc-1:me:vc1',
          localContribId: 'vc1',
          name: 'Jeff Lieberman',
          phone: null,
          email: null,
          note: null,
          photoThumb: null,
          mine: true,
        },
        {
          id: 'sc-1:peer:vc2',
          localContribId: 'vc2',
          name: 'Jennah Dohms',
          phone: null,
          email: null,
          note: null,
          photoThumb: null,
          mine: false,
        },
      ],
    };

    const tree = render();

    // Jeff shows via his REAL personal card (he's a "close" member) — NOT
    // also as a duplicate pooled card. Jennah, who is only pooled, still
    // shows via her pooled card.
    expect(personalCardFor(tree, 'Jeff Lieberman').length).toBeGreaterThan(0);
    expect(pooledCardFor(tree, 'Jeff Lieberman')).toHaveLength(0);
    expect(pooledCardFor(tree, 'Jennah Dohms').length).toBeGreaterThan(0);
  });

  it('should leave a genuinely empty, UNSHARED circle showing the "Drag a card here" placeholder', () => {
    mockPeople = [];
    mockSharedByCircle = {};
    mockSharedRosters = {};

    const tree = render();

    expect(emptyStateShowsFor(tree, 'close')).toBe(true);
  });

  it('should order pooled contributions by the active member sort (Z–A here), not arrival order', () => {
    // Non-default sort → the shared circle's pool obeys it too, instead of
    // trailing in arrival order (the native half of the shared-circle sort fix).
    mockSettings = { circle_member_sort: 'name:desc' };
    mockPeople = [];
    mockSharedByCircle = { close: { sharedCircleId: 'sc-1', withNames: [] } };
    mockSharedRosters = {
      'sc-1': [
        { id: 'sc-1:me:c', localContribId: 'c', name: 'Charlie', phone: null, email: null, note: null, photoThumb: null, mine: true },
        { id: 'sc-1:me:a', localContribId: 'a', name: 'ada', phone: null, email: null, note: null, photoThumb: null, mine: true },
        { id: 'sc-1:me:b', localContribId: 'b', name: 'Bob', phone: null, email: null, note: null, photoThumb: null, mine: true },
      ],
    };

    const tree = render();
    // One pooled contribution can back several nested nodes carrying the hint, so
    // collapse to each name's first appearance to read the render ORDER.
    const seen = new Set<string>();
    const order = tree.root
      .findAll((n) => n.props.accessibilityHint === 'Shared contact pooled from a shared circle')
      .map((n) => String(n.props.accessibilityLabel).replace('Open ', ''))
      .filter((name) => (seen.has(name) ? false : (seen.add(name), true)));

    expect(order).toEqual(['Charlie', 'Bob', 'ada']);
    mockSettings = {};
  });

  it('should open the real person for a MINE pooled card, and the read-only shared-contact view for a peer’s', () => {
    mockPeople = [];
    mockSharedByCircle = { close: { sharedCircleId: 'sc-1', withNames: [] } };
    mockSharedRosters = {
      'sc-1': [
        {
          id: 'sc-1:me:vc1',
          localContribId: 'vc1',
          name: 'Jeff Lieberman',
          phone: null,
          email: null,
          note: null,
          photoThumb: null,
          mine: true,
        },
        {
          id: 'sc-1:peer:vc2',
          localContribId: 'vc2',
          name: 'Jennah Dohms',
          phone: null,
          email: null,
          note: null,
          photoThumb: null,
          mine: false,
        },
      ],
    };

    const tree = render();
    const mineCard = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Open Jeff Lieberman' && typeof n.props.onPress === 'function',
    )[0];
    const peerCard = tree.root.findAll(
      (n) => n.props.accessibilityLabel === 'Open Jennah Dohms' && typeof n.props.onPress === 'function',
    )[0];

    act(() => mineCard.props.onPress());
    expect(mockRouterPush).toHaveBeenCalledWith('/person/vc1');

    act(() => peerCard.props.onPress());
    expect(mockRouterPush).toHaveBeenCalledWith({
      pathname: '/shared-contact/[id]',
      params: { id: 'sc-1:peer:vc2' },
    });
  });
});

// Contact cards forward the swipe-to-move geometry as props: the ordered keys a
// far-swipe walks plus the immediate closer/distant reveal targets.
const contactCards = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      Array.isArray(n.props.orderKeys) &&
      typeof n.props.onMove === 'function' &&
      n.props.person != null,
  );

const cardFor = (
  tree: TestRenderer.ReactTestRenderer,
  circle: string,
): ReactTestInstance | undefined =>
  contactCards(tree).find((c) => c.props.person.circle === circle);

describe('Circles swipe-to-move excludes the intake circle', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
  });

  it('should never offer "New Friends" as a swipe destination from a normal circle', () => {
    mockPeople = [
      makePerson('p1', 'Ada Lovelace', 'new'),
      makePerson('p2', 'Alan Turing', 'inner'),
    ];

    const tree = render();
    const inner = cardFor(tree, 'inner');

    expect(inner).toBeDefined();
    expect(inner!.props.orderKeys).not.toContain('new');
    expect(inner!.props.closerKey).not.toBe('new');
    expect(inner!.props.distantKey).not.toBe('new');
  });

  it('should still let a contact in the intake circle be filed OUT to a real circle', () => {
    mockPeople = [
      makePerson('p1', 'Ada Lovelace', 'new'),
      makePerson('p2', 'Alan Turing', 'inner'),
    ];

    const tree = render();
    const intake = cardFor(tree, 'new');

    expect(intake).toBeDefined();
    // A right-swipe moves the intake contact to the first real circle; nothing
    // sits inward of the pinned-first intake page.
    expect(intake!.props.closerKey).toBeNull();
    expect(intake!.props.distantKey).toBe('inner');
    // The far-swipe order carries the intake key only as the source slot (index
    // 0); every reachable destination after it is a real circle, never 'new'.
    expect(intake!.props.orderKeys.slice(1)).not.toContain('new');
  });
});

// Case B: a card's `onMove` is wired to the screen's `onMoveCommit`. On BOTH
// WEB/DESKTOP and NATIVE, dropping onto a SHARED ring is a COPY/overlay ADD —
// contribute to the pool WITHOUT rewriting the person's personal `circle` — so
// the friend gains a pooled contribution AND stays in their existing ring. The
// contact shows up in the shared circle via its POOLED surface (the desktop
// board's pooled cards; the native "Shared · N" badge → pooled detail), not the
// personal-members list — so the personal-circle write is DELIBERATELY skipped
// on every platform. (This replaces the earlier native "real move" behavior,
// which yanked the contact out of their personal ring — the reported "I moved a
// contact to the VCs shared group and they fully MOVED" bug.) Driving `onMove`
// directly exercises the same handler the desktop board and native swipe both
// commit through.
describe('Case B — dropping a friend onto a shared circle', () => {
  const originalOS = Platform.OS;
  afterEach(() => {
    Platform.OS = originalOS;
    mockPeople = [];
    mockSettings = {};
    mockSharedByCircle = {};
    (setCircleQuiet as jest.Mock).mockClear();
    mockApplyDragShareActions.mockClear();
    mockShowSuccessToast.mockClear();
  });

  it('should NOT rewrite the personal circle on WEB when the drop TARGET is a shared circle (overlay add)', async () => {
    // Alan lives in his personal `inner` ring; `close` is a shared circle.
    mockPeople = [makePerson('p2', 'Alan Turing', 'inner')];
    mockSharedByCircle = { close: { sharedCircleId: 'sc-1', withNames: [] } };

    const tree = render();
    const inner = cardFor(tree, 'inner');

    Platform.OS = 'web';
    await act(async () => {
      await inner!.props.onMove('p2', 'inner', 'Alan Turing', 'close', 0);
    });

    const setCircleMock = setCircleQuiet as jest.Mock;

    // The web overlay add contributes to the pool but MUST NOT issue a
    // personal-circle write — Alan stays in `inner` and merely gains a
    // shared-circle link (the pooled card renders it on the desktop board).
    expect(setCircleMock).not.toHaveBeenCalled();

    // Tear down so the drop's transient timers (settle window / pending-move
    // dismissal) are cleared by their effect cleanups and can't fire into a later test.
    act(() => tree.unmount());
  });

  it('should contribute to the shared pool and confirm with a toast on WEB (immediate feedback)', async () => {
    mockPeople = [makePerson('p2', 'Alan Turing', 'inner')];
    mockSharedByCircle = { close: { sharedCircleId: 'sc-1', withNames: [] } };

    const tree = render();
    const inner = cardFor(tree, 'inner');

    Platform.OS = 'web';
    await act(async () => {
      await inner!.props.onMove('p2', 'inner', 'Alan Turing', 'close', 0);
    });

    // (a) the drop runs the shared contribute for the target pool …
    expect(mockApplyDragShareActions).toHaveBeenCalledWith({ contribute: 'sc-1' }, 'p2');
    // … and (b) the successful add surfaces a confirmation toast (the write itself
    // bumps the store version — see contributions.test.ts — so the board, the
    // shared indicator and the pooled view re-render without a manual refresh).
    const [message] = mockShowSuccessToast.mock.calls[0] as [string];
    expect(message).toMatch(/Added Alan Turing to /);

    act(() => tree.unmount());
  });

  it('should COPY (contribute) WITHOUT rewriting the personal circle on NATIVE when the TARGET is a shared circle', async () => {
    // Alan lives in his personal `inner` ring; `close` is a shared circle. On
    // native a swipe onto the shared ring must COPY him into the pool and LEAVE
    // him in `inner` — NOT move him (the reported "I moved a contact to the VCs
    // shared group and they fully MOVED" bug). He shows up in the shared circle
    // via its pooled detail (the "Shared · N" badge), not the personal list.
    Platform.OS = 'ios';
    mockPeople = [makePerson('p2', 'Alan Turing', 'inner')];
    mockSharedByCircle = { close: { sharedCircleId: 'sc-1', withNames: [] } };

    const tree = render();
    const inner = cardFor(tree, 'inner');

    await act(async () => {
      await inner!.props.onMove('p2', 'inner', 'Alan Turing', 'close', 0);
    });

    const setCircleMock = setCircleQuiet as jest.Mock;

    // (a) NO personal-circle write — Alan keeps his `inner` ring …
    expect(setCircleMock).not.toHaveBeenCalled();
    // … and (b) he is contributed to the target pool as a copy.
    expect(mockApplyDragShareActions).toHaveBeenCalledWith({ contribute: 'sc-1' }, 'p2');

    act(() => tree.unmount());
  });

  it('should MOVE the person out AND withdraw the contribution when dragged OUT of a shared circle to a non-shared ring', async () => {
    // Alan sits in the shared `close` ring; `friends` is a plain, non-shared
    // circle. Dragging him OUT is a genuine move (his personal circle changes)
    // that also drops his pooled CONTRIBUTION — the person is kept, only the
    // shared-pool link is withdrawn.
    Platform.OS = 'ios';
    mockPeople = [makePerson('p2', 'Alan Turing', 'close')];
    mockSharedByCircle = { close: { sharedCircleId: 'sc-1', withNames: [] } };

    const tree = render();
    const closeCard = cardFor(tree, 'close');

    await act(async () => {
      await closeCard!.props.onMove('p2', 'close', 'Alan Turing', 'friends', 0);
    });

    const setCircleMock = setCircleQuiet as jest.Mock;

    // (a) leaving a NON-shared destination is a real move: the ring is rewritten …
    expect(setCircleMock).toHaveBeenCalledWith('p2', 'friends');
    // … and (b) the auto-share withdraws his contribution from the source pool
    // (the person is NOT deleted — only the pooled link is dropped).
    expect(mockApplyDragShareActions).toHaveBeenCalledWith({ withdraw: 'sc-1' }, 'p2');

    act(() => tree.unmount());
  });

  it('should still write the personal circle (setCircleQuiet) when the TARGET is a normal, non-shared circle', async () => {
    // Nothing is shared, so the very same drop is a genuine ring move.
    mockPeople = [makePerson('p2', 'Alan Turing', 'inner')];
    mockSharedByCircle = {};

    const tree = render();
    const inner = cardFor(tree, 'inner');

    await act(async () => {
      await inner!.props.onMove('p2', 'inner', 'Alan Turing', 'close', 0);
    });

    const setCircleMock = setCircleQuiet as jest.Mock;

    expect(setCircleMock).toHaveBeenCalledWith('p2', 'close');

    act(() => tree.unmount());
  });
});

// The inline confirm strip's "Undo move to <circle>" control (the tap target the
// user hits to reverse a just-committed swipe move). The strip ITSELF is the
// accessible button now (role="button" + `onAccessibilityTap`) — the tap-to-undo
// is composed into the strip's own gesture detector (see `useUndoSwipe`) rather
// than a nested Pressable in a separate gesture arena, which is the touch-routing
// fix for the dropped-first-tap bug. `onAccessibilityTap` is the screen-reader
// activation path (and the only tap path exercisable in this jsdom mock, where
// the gesture builders are inert no-ops).
const pendingUndoButton = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('Undo move to') &&
      typeof n.props.onAccessibilityTap === 'function',
  )[0];

// The "Undoing…" loader the strip swaps to the instant Undo is tapped.
const undoingStrips = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props.accessibilityLabel === 'Undoing move');

// The reported bug: swiping a contact between circles and then tapping Undo lagged
// twice — an "Undoing…" spinner gated the visible return behind the deferred DB
// write + a `listPeople` reload, so the card didn't snap back on the tap and the
// strip lingered (users tapped repeatedly). The fix makes Undo OPTIMISTIC: the
// first tap synchronously drops the strip and snaps the card back to its origin
// circle on the tap frame; the `setCircleQuiet` revert write is still deferred off
// the interaction frame (raced against a hard fallback) so it never blocks paint.
describe('Circles swipe move ▸ Undo is optimistic and defers the revert write off the tap frame', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
    (setCircleQuiet as jest.Mock).mockClear();
  });

  it('should OPTIMISTICALLY dismiss the strip on the tap frame and DEFER the revert write, then write once interactions drain', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const inner = cardFor(tree, 'inner');
    expect(inner).toBeDefined();

    // Commit a swipe move inner → close. The move registers the optimistic Undo
    // strip (the move's own write is not what's under test here).
    act(() => {
      inner!.props.onMove('p1', 'inner', 'Ada Lovelace', 'close', 0);
    });

    const undo = pendingUndoButton(tree);
    expect(undo).toBeDefined();

    // From here, only the UNDO path's write should be observed — clear the move's.
    (setCircleQuiet as jest.Mock).mockClear();

    // Capture the deferred task instead of running it, so we can prove the write is deferred.
    const deferred: (() => void)[] = [];
    const spy = jest
      .spyOn(InteractionManager, 'runAfterInteractions')
      .mockImplementation((task) => {
        if (typeof task === 'function') deferred.push(task as () => void);
        return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
      });

    act(() => {
      undo!.props.onAccessibilityTap();
    });

    // Optimistic: the confirm strip is GONE on the tap frame (no lingering
    // "Undoing…" loader), and the revert write has NOT run yet — it's queued
    // behind interactions, not blocking the card's snap-back.
    expect(undoingStrips(tree).length).toBe(0);
    expect(pendingUndoButton(tree)).toBeUndefined();
    expect(setCircleQuiet as jest.Mock).not.toHaveBeenCalled();

    // Once interactions drain, the deferred revert write lands (back to the source circle).
    act(() => {
      deferred.forEach((t) => t());
    });
    expect(setCircleQuiet as jest.Mock).toHaveBeenCalledTimes(1);
    expect((setCircleQuiet as jest.Mock).mock.calls[0]).toEqual(['p1', 'inner']);

    spy.mockRestore();
    act(() => tree.unmount());
  });

  // The REGRESSION guard (the reported "press Undo twice" bug): deferring the revert
  // via `InteractionManager.runAfterInteractions` alone is STARVABLE — while a
  // swipe/undo animation, an active pan, or a foreground sync holds an interaction
  // handle, the callback never runs until the NEXT interaction (a second tap) flushes
  // the queue, so the first tap looks ignored. Here we SIMULATE that starvation:
  // `runAfterInteractions` captures the task but never runs it, and no second tap is
  // fired. A single tap must STILL land the revert write, via the hard fallback timer.
  it('should revert on a SINGLE tap even when runAfterInteractions is starved (no second tap)', () => {
    jest.useFakeTimers();
    // The fallback timer races the (here-starved) runAfterInteractions path.
    const UNDO_WRITE_FALLBACK_MS = 32;
    try {
      mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

      const tree = render();
      const inner = cardFor(tree, 'inner');
      expect(inner).toBeDefined();

      act(() => {
        inner!.props.onMove('p1', 'inner', 'Ada Lovelace', 'close', 0);
      });

      const undo = pendingUndoButton(tree);
      expect(undo).toBeDefined();

      // Only the UNDO path's write is under test — clear the move's own write.
      (setCircleQuiet as jest.Mock).mockClear();

      // STARVATION: capture the deferred task but NEVER run it, mimicking an
      // interaction handle that never clears. The pre-fix code would leave the
      // revert write un-run until a second tap drained this queue.
      const starved: (() => void)[] = [];
      const spy = jest
        .spyOn(InteractionManager, 'runAfterInteractions')
        .mockImplementation((task) => {
          if (typeof task === 'function') starved.push(task as () => void);
          return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
        });

      // ONE tap.
      act(() => {
        undo!.props.onAccessibilityTap();
      });

      // Off the tap frame: not written synchronously.
      expect(setCircleQuiet as jest.Mock).not.toHaveBeenCalled();

      // Advance ONLY to the fallback window — no second tap, and runAfterInteractions
      // is still starved (its captured task is never invoked).
      act(() => {
        jest.advanceTimersByTime(UNDO_WRITE_FALLBACK_MS);
      });

      // It WAS starved (proving the fast path didn't fire the write)…
      expect(starved.length).toBeGreaterThan(0);
      starved.forEach((t) => expect(t).toEqual(expect.any(Function)));
      // …yet the revert still landed exactly once, back to the source circle, on one tap.
      expect(setCircleQuiet as jest.Mock).toHaveBeenCalledTimes(1);
      expect((setCircleQuiet as jest.Mock).mock.calls[0]).toEqual(['p1', 'inner']);

      spy.mockRestore();
      act(() => tree.unmount());
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  // The CRUX of the reported "button feels dead" bug: on the FIRST tap right after
  // a swipe move commits, NOTHING painted — no "Undoing…" strip — because the tap
  // never reached a handler. The Undo control used to be a nested
  // `react-native-gesture-handler` `Pressable`, a SEPARATE gesture arena competing
  // with the strip's own swipe pan; the committed move REMOUNTS the row the instant
  // it lands (`circleListKey` flips the FlatList key `id`→`pending:${id}:${committedAt}`), so on
  // the first frame the freshly-attached pan (with its `blocksExternalGesture`
  // pager relation still settling) held the touch and the Pressable's press never
  // resolved. The fix moves the tap INTO the strip's own detector (a
  // `Gesture.Race(pan, tap)`; see `useUndoSwipe`) and makes the STRIP the
  // accessible button.
  //
  // The gesture arena itself can't be exercised in this jsdom mock (the RNGH
  // builders are inert no-ops and `GestureDetector` just renders its children), so
  // this test asserts the FIX'S OBSERVABLE CONTRACT at the touch-routing layer:
  //   1. the tap target is the STRIP itself (role="button" + `onAccessibilityTap`),
  //      NOT a separate nested Pressable with its own `onPress` (the old competing
  //      arena is gone), and
  //   2. a SINGLE first activation OPTIMISTICALLY dismisses the strip immediately
  //      (no lingering loader) — no second tap.
  it('should make the STRIP the Undo tap target (no competing Pressable) and OPTIMISTICALLY dismiss on the FIRST activation', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const inner = cardFor(tree, 'inner');
    expect(inner).toBeDefined();

    // Commit a swipe move inner → close, registering the optimistic Undo strip.
    act(() => {
      inner!.props.onMove('p1', 'inner', 'Ada Lovelace', 'close', 0);
    });

    // The Undo affordance is the strip itself: an accessible button carrying the
    // accessibility-activation handler (no `onPress` — that would mean a nested
    // Pressable competing from a separate gesture arena, the exact routing bug).
    const undo = pendingUndoButton(tree);
    expect(undo).toBeDefined();
    expect(undo!.props.accessibilityRole).toBe('button');
    expect(typeof undo!.props.onAccessibilityTap).toBe('function');
    const competingPressables = tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Undo move to') &&
        typeof n.props.onPress === 'function',
    );
    expect(competingPressables).toHaveLength(0);

    // The strip never shows an "Undoing…" loader anymore (the spinner path is gone).
    expect(undoingStrips(tree).length).toBe(0);

    // …one — and only one — activation reaches the handler and OPTIMISTICALLY
    // dismisses the strip on the tap frame (the card snaps back to its origin
    // circle); no loader is ever painted.
    act(() => {
      undo!.props.onAccessibilityTap();
    });
    expect(undoingStrips(tree).length).toBe(0);
    expect(pendingUndoButton(tree)).toBeUndefined();

    // Unmount clears the strip's dismiss timers (the tab's cleanup effect), so
    // nothing leaks a state update into a later test's tree.
    act(() => tree.unmount());
  });
});

// Finds the CircleContactCard for a specific person id (the pager can mount the
// source page more than once, so there may be several; the first is enough to
// prove the card exists again).
const cardForId = (
  tree: TestRenderer.ReactTestRenderer,
  id: string,
): ReactTestInstance | undefined =>
  contactCards(tree).find((c) => c.props.person.id === id);

// The RESIDUAL slowness this change targets: the first Undo tap must SYNCHRONOUSLY
// (on the tap frame) clear the pending-move state — dropping the confirm strip and
// snapping the card back to its origin circle — WITHOUT waiting on the deferred DB
// write or a `listPeople` reload. And it must be re-entrancy-safe: a second tap for
// the same move is a no-op, so the revert write (`setCircleQuiet`) runs at most once
// per contact (the on-device log showed it firing 5× because each lingering-strip
// tap re-entered the handler).
describe('Circles swipe move ▸ Undo is synchronous (optimistic) and re-entrant-safe', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
    (setCircleQuiet as jest.Mock).mockClear();
  });

  it('should clear the pending move SYNCHRONOUSLY on the first tap: strip gone, card back in its origin circle, no timers drained', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const inner = cardFor(tree, 'inner');
    expect(inner).toBeDefined();

    // Commit a swipe move inner → close: the source card is replaced by the
    // confirm strip (so there is no CircleContactCard for p1 while pending).
    act(() => {
      inner!.props.onMove('p1', 'inner', 'Ada Lovelace', 'close', 0);
    });
    expect(pendingUndoButton(tree)).toBeDefined();
    expect(cardForId(tree, 'p1')).toBeUndefined();

    (setCircleQuiet as jest.Mock).mockClear();

    // ONE tap, and nothing else — no interaction drain, no timer advance. The
    // pending move is cleared on this very frame: the strip is gone and p1's card
    // is back in its ORIGIN circle ('inner'), optimistically — before any DB write.
    const undo = pendingUndoButton(tree);
    act(() => {
      undo!.props.onAccessibilityTap();
    });
    expect(pendingUndoButton(tree)).toBeUndefined();
    expect(undoingStrips(tree).length).toBe(0);
    const back = cardForId(tree, 'p1');
    expect(back).toBeDefined();
    expect(back!.props.person.circle).toBe('inner');

    act(() => tree.unmount());
  });

  it('should treat a SECOND tap for the same move as a no-op, so the revert write runs at most once', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const inner = cardFor(tree, 'inner');
    expect(inner).toBeDefined();

    act(() => {
      inner!.props.onMove('p1', 'inner', 'Ada Lovelace', 'close', 0);
    });

    const undo = pendingUndoButton(tree);
    expect(undo).toBeDefined();

    // Only the UNDO path's writes are under test — clear the move's own write.
    (setCircleQuiet as jest.Mock).mockClear();

    // Run the deferred revert immediately so each initiated undo would write once.
    const spy = jest
      .spyOn(InteractionManager, 'runAfterInteractions')
      .mockImplementation((task) => {
        if (typeof task === 'function') (task as () => void)();
        return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
      });

    // Two taps on the SAME captured strip handler, back-to-back on one frame. The
    // re-entrancy guard makes the second a no-op (the guard is consulted/updated
    // synchronously, before React re-renders the strip away).
    act(() => {
      undo!.props.onAccessibilityTap();
      undo!.props.onAccessibilityTap();
    });

    // The revert write ran exactly once, back to the source circle.
    expect(setCircleQuiet as jest.Mock).toHaveBeenCalledTimes(1);
    expect((setCircleQuiet as jest.Mock).mock.calls[0]).toEqual(['p1', 'inner']);

    spy.mockRestore();
    act(() => tree.unmount());
  });
});

// RENDER-SOURCE regression (why the device failed while the old optimistic test
// passed): the old test used the no-op `setCircleQuiet` mock, so the person NEVER
// actually moved to the destination circle — the moved card stayed in `inner` the
// whole time and the `revertedCircles` override was never exercised. On device the
// swipe write + reload DOES move the person to `close`; the FIRST Undo tap then has
// to (a) drop the strip AND (b) pull the card back OUT of `close` and INTO `inner`
// via the optimistic override applied at the actual render source (`visiblePeople`
// → `byCircle` → the FlatList data), with NO deferred write / reload. This test
// reproduces the device state by having the mocked `setCircleQuiet` move the person
// (returning a NEW people array, exactly like a reload), then asserts the board's
// RENDERED cards reflect the undo on the first tap WITHOUT draining timers/interactions.
describe('Circles swipe move ▸ Undo re-buckets the RENDERED board on the first tap (device-faithful)', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
    (setCircleQuiet as jest.Mock).mockReset();
  });

  // The DISTINCT circles a given person's card is currently rendered in (the pager
  // can mount a page more than once, so de-dupe to the set of circles).
  const renderedCirclesFor = (tree: TestRenderer.ReactTestRenderer, id: string): string[] =>
    [
      ...new Set(
        contactCards(tree)
          .filter((c) => c.props.person.id === id)
          .map((c) => c.props.person.circle as string),
      ),
    ].sort();

  it('should move the card OUT of the destination and back to the origin ring on the first tap, with the strip gone — no timers/interactions drained', () => {
    jest.useFakeTimers();
    try {
      mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

      // Device-faithful: the quiet write moves the person AND hands back a fresh
      // people array (like `listPeople` after the reload), so `visiblePeople`
      // recomputes and the board actually re-buckets — instead of the no-op mock
      // that left the person in `inner` and hid the override entirely.
      (setCircleQuiet as jest.Mock).mockImplementation((id: string, circle: string) => {
        mockPeople = mockPeople.map((p) => (p.id === id ? { ...p, circle } : p));
      });

      const tree = render();
      const inner = cardFor(tree, 'inner');
      expect(inner).toBeDefined();

      // Commit a swipe move inner → close. The write moves p1 to `close`; the
      // resulting render shows the strip in `inner` AND p1's card in `close`.
      act(() => {
        inner!.props.onMove('p1', 'inner', 'Ada Lovelace', 'close', 0);
      });
      expect(pendingUndoButton(tree)).toBeDefined();
      expect(renderedCirclesFor(tree, 'p1')).toEqual(['close']);

      // Freeze the deferred revert so ONLY the optimistic override is under test:
      // capture (don't run) the interaction task, and never advance timers, so the
      // DB write + reload cannot be what moves the card. The re-buckets we assert
      // below are therefore purely the on-tap optimistic re-render.
      const spy = jest
        .spyOn(InteractionManager, 'runAfterInteractions')
        .mockImplementation((task) => {
          void task; // captured, intentionally never invoked
          return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
        });
      (setCircleQuiet as jest.Mock).mockClear();

      const undo = pendingUndoButton(tree);
      act(() => {
        undo!.props.onAccessibilityTap();
      });

      // The deferred revert did NOT run (no write, interactions not drained)…
      expect(setCircleQuiet as jest.Mock).not.toHaveBeenCalled();
      // …yet the RENDERED board already reflects the undo: the strip is gone, and
      // p1's card is back in `inner` and NO LONGER in `close`.
      expect(pendingUndoButton(tree)).toBeUndefined();
      expect(undoingStrips(tree).length).toBe(0);
      expect(renderedCirclesFor(tree, 'p1')).toEqual(['inner']);

      spy.mockRestore();
      act(() => tree.unmount());
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });
});

// REGRESSION (re-swiping the SAME contact into the SAME circle): the optimistic
// revert override (`revertedCircles`) is honoured ONLY while the person is still
// in `to`, and is otherwise self-inerting. But an override left in the map from a
// PRIOR undo would REACTIVATE the instant the same contact is re-committed back to
// that same `to` circle — snapping the just-moved card straight back OUT of its new
// destination (so the destination card never renders and the strip/card land in an
// inconsistent slot). `onMoveCommit` therefore CLEARS any existing override for the
// committing id (see the `setRevertedCircles(prev => …delete(id)…)` in
// `onMoveCommit`, added in 2be389c). Without that clear, the SECOND commit of a
// commit→undo→commit(same id,same target) sequence renders NO card at the
// destination — this test pins that exact derived-board contract at the render
// source, and proves it holds for N consecutive cycles (not just two).
describe('Circles swipe move ▸ re-committing the same contact to the same circle does not reactivate a stale undo override', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
    (setCircleQuiet as jest.Mock).mockReset();
  });

  const renderedCirclesFor = (tree: TestRenderer.ReactTestRenderer, id: string): string[] =>
    [
      ...new Set(
        contactCards(tree)
          .filter((c) => c.props.person.id === id)
          .map((c) => c.props.person.circle as string),
      ),
    ].sort();

  it('renders the card at the DESTINATION after the SECOND commit (stale override cleared), and returns it to origin on the SECOND undo', () => {
    jest.useFakeTimers();
    try {
      mockPeople = [makePerson('p1', 'Ada Lovelace', 'close')];
      // Device-faithful: the quiet write moves the person AND hands back a fresh
      // people array (like `listPeople` after the reload), so `visiblePeople`
      // recomputes and the board actually re-buckets.
      (setCircleQuiet as jest.Mock).mockImplementation((id: string, circle: string) => {
        mockPeople = mockPeople.map((p) => (p.id === id ? { ...p, circle } : p));
      });
      // Run the deferred revert as soon as it is scheduled (the fast on-device path).
      const spy = jest
        .spyOn(InteractionManager, 'runAfterInteractions')
        .mockImplementation((task) => {
          if (typeof task === 'function') (task as () => void)();
          return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
        });

      const tree = render();

      // ── Cycle 1 ── commit close → inner, then undo back to close.
      act(() => {
        cardForId(tree, 'p1')!.props.onMove('p1', 'close', 'Ada Lovelace', 'inner', 0);
      });
      expect(pendingUndoButton(tree)).toBeDefined();
      expect(renderedCirclesFor(tree, 'p1')).toEqual(['inner']);

      act(() => {
        pendingUndoButton(tree)!.props.onAccessibilityTap();
      });
      act(() => {
        jest.advanceTimersByTime(64);
      });
      expect(pendingUndoButton(tree)).toBeUndefined();
      expect(renderedCirclesFor(tree, 'p1')).toEqual(['close']);

      // ── Cycle 2 ── re-commit the SAME contact into the SAME circle. This is the
      // frame that regresses WITHOUT the override clear: the card must render at the
      // destination `inner` (a fresh move), NOT be snapped back to `close` (which
      // would leave `renderedCirclesFor` === [] — the destination card missing).
      act(() => {
        cardForId(tree, 'p1')!.props.onMove('p1', 'close', 'Ada Lovelace', 'inner', 0);
      });
      expect(pendingUndoButton(tree)).toBeDefined();
      expect(renderedCirclesFor(tree, 'p1')).toEqual(['inner']);

      // …and the SECOND undo still registers and returns the card to its origin.
      act(() => {
        pendingUndoButton(tree)!.props.onAccessibilityTap();
      });
      act(() => {
        jest.advanceTimersByTime(64);
      });
      expect(pendingUndoButton(tree)).toBeUndefined();
      expect(renderedCirclesFor(tree, 'p1')).toEqual(['close']);

      spy.mockRestore();
      act(() => tree.unmount());
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  it('holds for N consecutive commit→undo cycles (no drift, no stale-override reactivation)', () => {
    jest.useFakeTimers();
    try {
      mockPeople = [makePerson('p1', 'Ada Lovelace', 'close')];
      (setCircleQuiet as jest.Mock).mockImplementation((id: string, circle: string) => {
        mockPeople = mockPeople.map((p) => (p.id === id ? { ...p, circle } : p));
      });
      const spy = jest
        .spyOn(InteractionManager, 'runAfterInteractions')
        .mockImplementation((task) => {
          if (typeof task === 'function') (task as () => void)();
          return { then: () => undefined, done: () => undefined, cancel: () => undefined } as never;
        });

      const tree = render();

      for (let cycle = 1; cycle <= 5; cycle++) {
        act(() => {
          cardForId(tree, 'p1')!.props.onMove('p1', 'close', 'Ada Lovelace', 'inner', 0);
        });
        expect(pendingUndoButton(tree)).toBeDefined();
        expect(renderedCirclesFor(tree, 'p1')).toEqual(['inner']);

        act(() => {
          pendingUndoButton(tree)!.props.onAccessibilityTap();
        });
        act(() => {
          jest.advanceTimersByTime(64);
        });
        expect(pendingUndoButton(tree)).toBeUndefined();
        expect(renderedCirclesFor(tree, 'p1')).toEqual(['close']);
      }

      spy.mockRestore();
      act(() => tree.unmount());
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });
});

// GROUND-TRUTH bug (on-device HUD): after a swipe-move commits, the PendingMoveRow
// Undo strip mounts (`mnt:1`) and touches reach it (`rt:19`), yet the Undo handler
// never fires (`taps:0`, `touch:0`) because the horizontal PAGER pan wins the
// gesture arena on every press — the HUD logged `PAGER activate (pager won)` each
// time. Root cause: the strip's Undo *tap* had NO arena relationship with the
// pager. Only the strip's *pan* blocked the pager (`.blocksExternalGesture(pagerRef)`);
// the tap shared nothing with it, so a stationary press handed the arena to the
// pager and the Undo tap was cancelled before it could land.
//
// THE FIX: give the strip's tap the SAME `.blocksExternalGesture(pagerRef)`
// relationship the pan has, so the pager pan must wait for the tap to FAIL before
// it can activate — a press on the strip is now recognised as the Undo tap.
//
// jsdom limitation: the real gesture arena can't run here (the RNGH builders are
// inert no-ops and `GestureDetector` just renders its children), so we can't
// reproduce the "pager won" race directly. Instead the mocked builders RECORD
// their chained calls (`mockGestureBuilders`), letting us assert the FIX'S
// CONFIGURATION CONTRACT: the Undo tap is wired to block the very same `pagerRef`
// the pager pan is attached to (`.withRef(pagerRef)`), with a sensible
// `maxDuration`/`maxDistance` so a normal press reads as a tap.
describe('Circles swipe move ▸ the Undo tap shares the pager gesture arena (beats "pager won")', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
    (setCircleQuiet as jest.Mock).mockClear();
  });

  const pagerRefFromRecorder = (): unknown => {
    for (const r of mockGestureBuilders) {
      if (r.kind !== 'Pan') continue;
      const withRef = r.calls.find((c) => c.method === 'withRef');
      if (withRef) return withRef.args[0];
    }
    return undefined;
  };

  const blocks = (kind: string, pagerRef: unknown): MockGestureRecord | undefined =>
    mockGestureBuilders.find(
      (r) =>
        r.kind === kind &&
        r.calls.some((c) => c.method === 'blocksExternalGesture' && c.args[0] === pagerRef),
    );

  it('should wire the Undo tap with blocksExternalGesture(pagerRef) so the pager cannot steal the press', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    // Inspect only THIS render's gestures (the recorder is module-global and
    // accumulates across tests).
    mockGestureBuilders.length = 0;
    const tree = render();
    const inner = cardFor(tree, 'inner');
    expect(inner).toBeDefined();

    // Committing the move mounts the PendingMoveRow, which builds the Undo
    // `Gesture.Race(pan, tap)` — the gestures under test.
    act(() => {
      inner!.props.onMove('p1', 'inner', 'Ada Lovelace', 'close', 0);
    });
    expect(pendingUndoButton(tree)).toBeDefined();

    // The pager pan is the ONLY gesture attached via `.withRef(pagerRef)`; that
    // ref object is the arena token every strip gesture must block.
    const pagerRef = pagerRefFromRecorder();
    expect(pagerRef).toBeDefined();

    // THE FIX: the Undo tap blocks that exact pagerRef, so the pager pan must wait
    // for the tap to fail — it can no longer win the arena on a stationary press.
    const undoTap = blocks('Tap', pagerRef);
    expect(undoTap).toBeDefined();

    // REGRESSION GUARD: the strip's pan must STILL block the pager (swipe-to-undo),
    // so horizontal paging doesn't hijack a swipe on the strip either.
    expect(blocks('Pan', pagerRef)).toBeDefined();

    // The tap is bounded so a normal press reliably reads as a tap, not a pan.
    const tapMethods = undoTap!.calls.map((c) => c.method);
    expect(tapMethods).toEqual(expect.arrayContaining(['maxDuration', 'maxDistance']));

    act(() => tree.unmount());
  });

  // The DETERMINISTIC half of the fix (the cross-arena `blocksExternalGesture`
  // relation proved unreliable on device for a slow/deliberate tap): while a
  // confirm strip is up, the pager PAN — an ancestor that wraps the whole pager
  // row — is DISABLED, so it leaves the arena entirely and physically cannot win
  // the press. We assert the config the arena would honour: the `.withRef(pagerRef)`
  // pan is `.enabled(true)` with no strip and `.enabled(false)` once one is up.
  const lastPagerEnabled = (): boolean | undefined => {
    const pagers = mockGestureBuilders.filter(
      (r) => r.kind === 'Pan' && r.calls.some((c) => c.method === 'withRef'),
    );
    const last = pagers[pagers.length - 1];
    if (!last) return undefined;
    const enabledCalls = last.calls.filter((c) => c.method === 'enabled');
    return enabledCalls.length
      ? (enabledCalls[enabledCalls.length - 1].args[0] as boolean)
      : undefined;
  };

  it('should DISABLE the pager pan while a confirm strip is up so it cannot steal the Undo press', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    // Fresh recorder → capture the no-strip pager pan built on this render.
    mockGestureBuilders.length = 0;
    const tree = render();
    const inner = cardFor(tree, 'inner');
    expect(inner).toBeDefined();
    // No strip yet: the pager pages normally.
    expect(lastPagerEnabled()).toBe(true);

    // Commit the move → strip up. Re-inspect only the gestures built on THIS
    // re-render; the pager pan is now rebuilt disabled.
    mockGestureBuilders.length = 0;
    act(() => {
      inner!.props.onMove('p1', 'inner', 'Ada Lovelace', 'close', 0);
    });
    expect(pendingUndoButton(tree)).toBeDefined();
    expect(lastPagerEnabled()).toBe(false);

    act(() => tree.unmount());
  });

  it('should relax the Undo tap so a SLOW / deliberate press still reads as a tap (not reclassified to a pan)', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    mockGestureBuilders.length = 0;
    const tree = render();
    const inner = cardFor(tree, 'inner');
    expect(inner).toBeDefined();
    act(() => {
      inner!.props.onMove('p1', 'inner', 'Ada Lovelace', 'close', 0);
    });
    expect(pendingUndoButton(tree)).toBeDefined();

    const pagerRef = pagerRefFromRecorder();
    const undoTap = blocks('Tap', pagerRef);
    expect(undoTap).toBeDefined();

    const argOf = (method: string): number => {
      const call = undoTap!.calls.find((c) => c.method === method);
      return call ? (call.args[0] as number) : NaN;
    };
    // Dwell time must NOT fail the tap (default 500ms reclassified a slow press);
    // and the finger may wobble further before it counts as a swipe.
    expect(argOf('maxDuration')).toBeGreaterThan(500);
    expect(argOf('maxDistance')).toBeGreaterThanOrEqual(24);

    act(() => tree.unmount());
  });
});

// A committed swipe-move must expose its tappable inline-Undo through ONE kind of
// affordance: the `PendingMoveRow` confirm strip (accessible "Undo move to
// <circle>"). This is the contract behind the on-device HUD investigation — the diagnostic build
// read `mnt:0` (PendingMoveRow never mounted) while an inline "Undo" was still
// visible, implicating the SECOND, DECORATIVE "Undo" in a `CircleContactCard`
// reveal band (the `hintUndo` cluster), which has NO press handler. That band is
// only revealed by a real native drag, so it can't be exercised here (the gesture
// builders are inert no-ops in jsdom); this test instead pins the observable
// contract — after `onMoveCommit`, the ONLY thing carrying an Undo *handler* is
// the strip — and documents why the broadened HUD (cmt/rvl counters) ships to
// capture the native truth the DOM can't reproduce.
describe('Circles swipe move ▸ the strip is the sole tappable inline-Undo after a commit', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
    (setCircleQuiet as jest.Mock).mockClear();
  });

  it('should register the PendingMoveRow strip as the sole Undo *handler* on a committed move', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const inner = cardFor(tree, 'inner');
    expect(inner).toBeDefined();

    // Before any swipe there is no inline Undo affordance at all.
    expect(pendingUndoButton(tree)).toBeUndefined();

    // Commit a swipe move inner → close.
    act(() => {
      inner!.props.onMove('p1', 'inner', 'Ada Lovelace', 'close', 0);
    });

    // The ONLY thing carrying an Undo *handler* is the `PendingMoveRow` strip
    // (accessible "Undo move to …" + `onAccessibilityTap`). The reveal-band "Undo"
    // is decorative text with no press handler, so it is never matched here. (The
    // pager mounts the source page more than once, so ≥1 strip instance is
    // expected — the point is that a real handler now exists where before there
    // was none.)
    const undoHandlers = tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Undo move to') &&
        typeof n.props.onAccessibilityTap === 'function',
    );
    expect(undoHandlers.length).toBeGreaterThanOrEqual(1);

    // And the first activation of that sole handler OPTIMISTICALLY dismisses the
    // strip (back to the origin circle), proving the strip — not the decorative
    // band — is the one wired to undo.
    (setCircleQuiet as jest.Mock).mockClear();
    act(() => {
      undoHandlers[0]!.props.onAccessibilityTap();
    });
    expect(undoingStrips(tree).length).toBe(0);
    expect(pendingUndoButton(tree)).toBeUndefined();

    act(() => tree.unmount());
  });
});

// Text nodes whose content matches a label — used to detect the header title
// and the "Updated" badge. The header circle name now renders as a UI-thread
// `TextInput` (its string lives in `defaultValue`/`value`, not `children`), so
// match those too — see "Circles header circle-name" below for why.
const textNodes = (
  tree: TestRenderer.ReactTestRenderer,
  text: string,
): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      n.props.children === text || n.props.value === text || n.props.defaultValue === text,
  );

// The active ring shown by the single lifted header, read from the reach-out
// rhythm chip's a11y label ("Change reach-out rhythm for <ring>[, …]"). The chip
// is hidden on the intake ("New Friends") inbox (an inbox has no rhythm), so this
// doubles as an unambiguous "which ring is showing" probe: `null` ⇒ the intake
// page is active.
const activeRingLabel = (tree: TestRenderer.ReactTestRenderer): string | null => {
  const chip = tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('Change reach-out rhythm for '),
  )[0];
  if (!chip) return null;
  const match = /Change reach-out rhythm for ([^,]+)/.exec(
    chip.props.accessibilityLabel as string,
  );
  return match ? match[1]! : null;
};

describe('Circles pager preserves the active ring across a sync (tracked BY KEY, not index)', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
  });

  // Re-render the SAME tree so the pager's component state/refs survive — this
  // mirrors what a store version bump does on a real sync commit (fresh
  // people/circles arrays, SAME mounted screen), as opposed to a fresh `render()`
  // (a cold remount that legitimately re-lands on the default ring).
  const rerender = (tree: TestRenderer.ReactTestRenderer) => {
    act(() => {
      tree.update(
        <SafeAreaProvider initialMetrics={metrics}>
          <Circles />
        </SafeAreaProvider>,
      );
    });
  };

  it('should stay on the current ring when a sync makes the intake "New" page appear in front (was snapping to Inner)', () => {
    // Arrange — everyone in real rings, so the intake page is hidden and the pager
    // opens on the first ring (Inner).
    mockPeople = [makePerson('a', 'Ann Lee', 'inner'), makePerson('b', 'Bob Ng', 'close')];
    const tree = render();

    const before = activeRingLabel(tree);

    expect(before).toBe('Inner');

    // Act — a sync files a brand-new contact into the intake ("New") circle, which
    // prepends the "New Friends" page and shifts every ring one index to the right.
    mockPeople = [...mockPeople, makePerson('n', 'New Person', 'new')];
    rerender(tree);

    // Assert — the pager stays on Inner (tracked by key), never letting the intake
    // inbox slide under the unchanged offset.
    const after = activeRingLabel(tree);
    const intakeTitles = textNodes(tree, 'New Friends');

    expect(after).toBe('Inner');
    expect(intakeTitles).toHaveLength(0);

    act(() => tree.unmount());
  });

  it('should stay on the current ring when a sync makes the intake page appear AND lands a new pooled contribution elsewhere (the pooled-union render must never disturb the by-key restore)', () => {
    // Arrange — everyone in real rings; "close" is a SHARED circle already
    // showing one pooled contact, but the ACTIVE ring stays Inner (index 0).
    mockPeople = [makePerson('a', 'Ann Lee', 'inner'), makePerson('b', 'Bob Ng', 'close')];
    mockSharedByCircle = { close: { sharedCircleId: 'sc-1', withNames: [] } };
    mockSharedRosters = {
      'sc-1': [{ id: 'sc-1:me:vc1', localContribId: 'vc1', name: 'Vera Rubin', phone: null, email: null, note: null, photoThumb: null, mine: true }],
    };
    const tree = render();

    const before = activeRingLabel(tree);

    expect(before).toBe('Inner');

    // Act — a sync BOTH files a new intake contact (prepending "New Friends" and
    // shifting every ring one index right — exactly the 3fdaab3 regression) AND
    // lands a SECOND pooled contribution into "close"'s roster — the exact
    // combination the pooled-union render (`pooledByCircle`) introduces.
    mockPeople = [...mockPeople, makePerson('n', 'New Person', 'new')];
    mockSharedRosters = {
      'sc-1': [
        { id: 'sc-1:me:vc1', localContribId: 'vc1', name: 'Vera Rubin', phone: null, email: null, note: null, photoThumb: null, mine: true },
        { id: 'sc-1:peer:vc2', localContribId: 'vc2', name: 'Jennah Dohms', phone: null, email: null, note: null, photoThumb: null, mine: false },
      ],
    };
    rerender(tree);

    // Assert — the pager stays on Inner (tracked by key), and the pooled-roster
    // change lands correctly (a second pooled card exists) WITHOUT disturbing
    // the by-key restore.
    const after = activeRingLabel(tree);
    const intakeTitles = textNodes(tree, 'New Friends');
    const pooledCard = pooledCardFor(tree, 'Jennah Dohms');

    expect(after).toBe('Inner');
    expect(intakeTitles).toHaveLength(0);
    expect(pooledCard.length).toBeGreaterThan(0);

    act(() => tree.unmount());
  });

  it('should fall back to the first ring only when the active ring no longer exists after a merge', () => {
    // Arrange — a lone intake contact makes the "New Friends" inbox the first (and
    // active) page, so the rhythm chip is hidden.
    mockPeople = [makePerson('n', 'New Person', 'new'), makePerson('a', 'Ann Lee', 'inner')];
    const tree = render();

    const before = activeRingLabel(tree);
    const intakeTitlesBefore = textNodes(tree, 'New Friends');

    expect(before).toBeNull();
    expect(intakeTitlesBefore.length).toBeGreaterThan(0);

    // Act — the intake contact is triaged/cleared by the merge, so the intake page
    // disappears from the order entirely.
    mockPeople = [makePerson('a', 'Ann Lee', 'inner')];
    rerender(tree);

    // Assert — the removed ring falls back to the sensible default (the first ring).
    const after = activeRingLabel(tree);
    const intakeTitlesAfter = textNodes(tree, 'New Friends');

    expect(after).toBe('Inner');
    expect(intakeTitlesAfter).toHaveLength(0);

    act(() => tree.unmount());
  });
});

// Comfortably longer than the pager's 400ms write debounce, so a test that waits this out
// can be sure any write the screen intended has actually reached storage.
const ACTIVE_CIRCLE_PERSIST_DEBOUNCE_WAIT_MS = 500;

describe('Circles pager restores the last-viewed ring after a COLD BOOT (the post-sync reload)', () => {
  afterEach(async () => {
    mockPeople = [];
    mockSettings = {};
    await AsyncStorage.clear();
  });

  // A cold boot is a brand-new mount with NO surviving in-memory refs — precisely what
  // `Updates.reloadAsync()` leaves behind after a sync installs new DB bytes (and what a
  // plain relaunch of a killed app leaves too). The by-key tracking the earlier describe
  // covers is useless here: `activeKeyRef` starts `null` again, which is why the view kept
  // coming back on Inner. The async flush lets the AsyncStorage read the restore awaits
  // resolve before we read the header.
  const coldBoot = async (): Promise<TestRenderer.ReactTestRenderer> => {
    const tree = render();
    await act(async () => {});
    return tree;
  };

  it('should land on the remembered ring rather than Inner', async () => {
    // Arrange — the previous session ended on Close, and nothing but durable storage
    // survived the reload.
    mockPeople = [makePerson('a', 'Ann Lee', 'inner'), makePerson('b', 'Bob Ng', 'close')];
    await AsyncStorage.setItem(ACTIVE_CIRCLE_STORAGE_KEY, 'close');

    const tree = await coldBoot();

    const active = activeRingLabel(tree);

    expect(active).toBe('Close');

    act(() => tree.unmount());
  });

  it('should land on Inner when nothing has been remembered yet (first run)', async () => {
    mockPeople = [makePerson('a', 'Ann Lee', 'inner'), makePerson('b', 'Bob Ng', 'close')];

    const tree = await coldBoot();

    const active = activeRingLabel(tree);

    expect(active).toBe('Inner');

    act(() => tree.unmount());
  });

  it('should fall back to Inner when the remembered circle was deleted or merged away', async () => {
    // Arrange — the remembered key names a circle that is no longer in the live registry.
    // Validation is BY KEY, so a tombstoned row (whose `position` can collide with a live
    // one) can never resurface as "some other ring at that index".
    mockPeople = [makePerson('a', 'Ann Lee', 'inner'), makePerson('b', 'Bob Ng', 'close')];
    await AsyncStorage.setItem(ACTIVE_CIRCLE_STORAGE_KEY, 'circle_1700000000000_gone1');

    const tree = await coldBoot();

    const active = activeRingLabel(tree);

    expect(active).toBe('Inner');

    act(() => tree.unmount());
  });

  it('should fall back to Inner when the remembered value is malformed', async () => {
    mockPeople = [makePerson('a', 'Ann Lee', 'inner'), makePerson('b', 'Bob Ng', 'close')];
    await AsyncStorage.setItem(ACTIVE_CIRCLE_STORAGE_KEY, '  ');

    const tree = await coldBoot();

    const active = activeRingLabel(tree);

    expect(active).toBe('Inner');

    act(() => tree.unmount());
  });

  it('should not let the pager\u2019s own landing overwrite the remembered ring before the restore consumes it', async () => {
    // Arrange — the pager necessarily renders on its default ring for the tick before the
    // async read resolves. That transient must NOT be written back, or a slow read would
    // race the debounce and destroy the very value it is about to restore.
    mockPeople = [makePerson('a', 'Ann Lee', 'inner'), makePerson('b', 'Bob Ng', 'close')];
    await AsyncStorage.setItem(ACTIVE_CIRCLE_STORAGE_KEY, 'close');

    const tree = await coldBoot();
    // Outlast the write debounce so any echoed write would have landed by now.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ACTIVE_CIRCLE_PERSIST_DEBOUNCE_WAIT_MS));
    });
    const remembered = await AsyncStorage.getItem(ACTIVE_CIRCLE_STORAGE_KEY);

    expect(remembered).toBe('close');

    act(() => tree.unmount());
  });

  it('should prune a vanished circle from storage so the next boot stops retrying it', async () => {
    mockPeople = [makePerson('a', 'Ann Lee', 'inner'), makePerson('b', 'Bob Ng', 'close')];
    await AsyncStorage.setItem(ACTIVE_CIRCLE_STORAGE_KEY, 'circle_1700000000000_gone1');

    const tree = await coldBoot();
    const remembered = await AsyncStorage.getItem(ACTIVE_CIRCLE_STORAGE_KEY);

    expect(remembered).toBe('inner');

    act(() => tree.unmount());
  });
});

// `useWindowDimensions()` under jest-expo, i.e. one pager page. The pager's offset is
// `-pageIndex * width`, so this converts a page index into the offset a swipe leaves behind.
const PAGER_PAGE_WIDTH = 750;

describe('Circles pager keeps a circle change made DURING a sync', () => {
  beforeEach(() => {
    mockSharedValues.length = 0;
  });

  afterEach(async () => {
    mockPeople = [];
    mockSettings = {};
    await AsyncStorage.clear();
  });

  // Re-render the SAME tree, the way a sync's `bumpVersion()` does: fresh people rows into the
  // screen that is already mounted, so its state and refs survive (as opposed to a fresh
  // `render()`, which is a cold remount).
  const syncCommits = (tree: TestRenderer.ReactTestRenderer) => {
    act(() => {
      tree.update(
        <SafeAreaProvider initialMetrics={metrics}>
          <Circles />
        </SafeAreaProvider>,
      );
    });
  };

  // The pager's UI-thread state, in the order `circles.tsx` creates it: the horizontal offset
  // (`tx`), the gesture's start offset, and the physically visible page (`reportedPage`).
  const pagerState = () => {
    const [tx, , reportedPage] = mockSharedValues;
    return { tx: tx!, reportedPage: reportedPage! };
  };

  // Move the pager the way a real swipe does — and ONLY that way. On device the gesture writes
  // the offset on the UI thread and `useAnimatedReaction` then hands the page index to the JS
  // thread through `runOnJS(commitActivePage)`; that hop is asynchronous, so while a sync is
  // busy the JS-side mirror (`activeKeyRef`) still names the ring the user swiped AWAY from.
  // The reanimated mock stubs `useAnimatedReaction` out entirely, so writing the shared values
  // here reproduces exactly that window.
  const swipeToPage = (idx: number) => {
    const { tx, reportedPage } = pagerState();
    tx.value = -idx * PAGER_PAGE_WIDTH;
    reportedPage.value = idx;
  };

  it('should expose the pager offset and page as the first shared values (probe precondition)', async () => {
    // Arrange — a cold boot that restores onto Close (index 1) drives BOTH pager shared values
    // to known, distinct numbers, which is what pins the indices `pagerState` reads.
    mockPeople = [makePerson('a', 'Ann Lee', 'inner'), makePerson('b', 'Bob Ng', 'close')];
    await AsyncStorage.setItem(ACTIVE_CIRCLE_STORAGE_KEY, 'close');

    const tree = render();
    await act(async () => {});

    const { tx, reportedPage } = pagerState();

    expect(reportedPage.value).toBe(1);
    expect(tx.value).toBe(-PAGER_PAGE_WIDTH);

    act(() => tree.unmount());
  });

  it('should stay on the ring the user swiped to when the sync commits without reordering', () => {
    // Arrange — the user is on Inner when a sync starts, then swipes to Close while it runs.
    mockPeople = [makePerson('a', 'Ann Lee', 'inner'), makePerson('b', 'Bob Ng', 'close')];
    const tree = render();

    swipeToPage(1);

    // Act — the sync commits. It only brings new PEOPLE, so the visible ring order is
    // unchanged, but the store bump still rebuilds it as a fresh array and re-runs the realign.
    mockPeople = [...mockPeople, makePerson('c', 'Cara Ito', 'close')];
    syncCommits(tree);

    // Assert — the pager is still parked on the ring the user chose, not dragged back to the
    // one that was active when the sync began.
    const { tx, reportedPage } = pagerState();
    const page = reportedPage.value;
    const offset = tx.value;

    expect(page).toBe(1);
    expect(offset).toBe(-PAGER_PAGE_WIDTH);

    act(() => tree.unmount());
  });

  it('should follow that ring to its NEW index when the sync also reorders the pages', () => {
    // Arrange — same mid-sync swipe from Inner to Close (index 1).
    mockPeople = [makePerson('a', 'Ann Lee', 'inner'), makePerson('b', 'Bob Ng', 'close')];
    const tree = render();

    swipeToPage(1);

    // Act — the sync files a brand-new contact into the intake circle, which prepends the "New
    // Friends" page and shifts every ring one slot right. Close is now index 2.
    mockPeople = [...mockPeople, makePerson('n', 'New Person', 'new')];
    syncCommits(tree);

    // Assert — the realign follows the user's ring by key instead of re-seating the ring the
    // stale mirror still named.
    const { tx, reportedPage } = pagerState();
    const page = reportedPage.value;
    const offset = tx.value;
    const active = activeRingLabel(tree);

    expect(page).toBe(2);
    expect(offset).toBe(-2 * PAGER_PAGE_WIDTH);
    expect(active).toBe('Close');

    act(() => tree.unmount());
  });

  it('should still restore the remembered ring across a sync when the user does NOT interact', async () => {
    // Arrange — a cold boot lands on the remembered ring (Close) and the user touches nothing.
    // This is the behaviour the whole by-key/durable-memory machinery exists for, so the
    // mid-sync fix above must not cost it.
    mockPeople = [makePerson('a', 'Ann Lee', 'inner'), makePerson('b', 'Bob Ng', 'close')];
    await AsyncStorage.setItem(ACTIVE_CIRCLE_STORAGE_KEY, 'close');
    const tree = render();
    await act(async () => {});

    const before = activeRingLabel(tree);

    expect(before).toBe('Close');

    // Act — a sync commits new rows, leaving the ring order untouched.
    mockPeople = [...mockPeople, makePerson('c', 'Cara Ito', 'close')];
    syncCommits(tree);

    // Assert — still on Close, at the same page.
    const { reportedPage } = pagerState();
    const after = activeRingLabel(tree);
    const page = reportedPage.value;

    expect(after).toBe('Close');
    expect(page).toBe(1);

    act(() => tree.unmount());
  });

  it('should still carry the remembered ring to its new index across a REORDERING sync when the user does NOT interact', async () => {
    // Arrange — cold boot onto Close, no interaction at all.
    mockPeople = [makePerson('a', 'Ann Lee', 'inner'), makePerson('b', 'Bob Ng', 'close')];
    await AsyncStorage.setItem(ACTIVE_CIRCLE_STORAGE_KEY, 'close');
    const tree = render();
    await act(async () => {});

    // Act — the sync prepends the intake "New Friends" page, shifting Close from 1 to 2.
    mockPeople = [...mockPeople, makePerson('n', 'New Person', 'new')];
    syncCommits(tree);

    // Assert — the ring follows its key, exactly as before the mid-sync fix.
    const { reportedPage } = pagerState();
    const after = activeRingLabel(tree);
    const page = reportedPage.value;

    expect(after).toBe('Close');
    expect(page).toBe(2);

    act(() => tree.unmount());
  });
});

describe('Circles header bullseye diagram (decorative, on every page)', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
  });

  it('should render the decorative bullseye when Inner is the active (first) page', () => {
    mockPeople = [makePerson('a', 'Ann Lee', 'inner')];

    const tree = render();
    const diagram = tree.root.findAllByType(CirclesDiagram);

    expect(diagram).toHaveLength(1);

    act(() => tree.unmount());
  });

  it('should render the bullseye on a non-Inner page too — every ring stays drawn, and the diagram itself recesses the ones that are not the active circle', () => {
    // A lone intake contact makes the "New Friends" inbox the first (and
    // active) page — the intake page has no ring of its own, the starkest
    // "not Inner" case the pager can open directly on (`activePageIdx` always
    // starts at 0, so this is the only page reachable at mount besides Inner
    // itself without simulating a swipe, which the mocked reanimated runtime
    // under Jest can't drive — see the "preserves the active ring" suite above).
    mockPeople = [makePerson('n', 'New Person', 'new')];

    const tree = render();
    const activeRing = activeRingLabel(tree);
    const intakeTitles = textNodes(tree, 'New Friends');
    const diagram = tree.root.findAllByType(CirclesDiagram);

    expect(activeRing).toBeNull();
    expect(intakeTitles.length).toBeGreaterThan(0);
    expect(diagram).toHaveLength(1);

    act(() => tree.unmount());
  });

  it('should hand the bullseye every ring plus the shared value that lights the active one, so the emphasis follows a swipe instead of a re-render', () => {
    mockPeople = [makePerson('n', 'New Person', 'new')];

    const tree = render();
    const { rings, activeKeySV } = tree.root.findByType(CirclesDiagram).props;

    expect(rings.length).toBeGreaterThan(1);
    expect(activeKeySV).toBeDefined();

    act(() => tree.unmount());
  });

  // Guards the fix for the two-lit-rings report: the bullseye resolves its
  // active ring by circle KEY, so every ring must carry the key it represents.
  // Without this the diagram falls back to lighting nothing (a key can only
  // match its own ring), which is how a position-based match came to light a
  // neighbouring circle's ring instead of the active one.
  it('should hand every bullseye ring the circle key it represents, matching the live registry', () => {
    mockPeople = [makePerson('a', 'Ann Lee', 'inner')];

    const tree = render();
    const { rings } = tree.root.findByType(CirclesDiagram).props;
    const keys = rings.map((ring: { circleKey?: string }) => ring.circleKey);

    expect(keys.every((key: string | undefined) => typeof key === 'string' && key.length > 0)).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);

    act(() => tree.unmount());
  });

  it('should color every bullseye ring from the active circle palette', () => {
    mockPeople = [makePerson('a', 'Ann Lee', 'inner')];
    const paletteColors = Object.values(BrightCircleColors).map((set) => set.color);

    const tree = render();
    const { rings } = tree.root.findByType(CirclesDiagram).props;
    const offPalette = rings.filter((ring: { color?: string }) => !paletteColors.includes(ring.color ?? ''));

    expect(offPalette).toHaveLength(0);

    act(() => tree.unmount());
  });
});

// The header circle-name now renders through a UI-thread `TextInput` — in the real
// app its visible string is driven from a Reanimated shared value over `reportedPage`
// (the same signal that lights the ring), so the name updates in the SAME frame as the
// ring/slide instead of trailing them via a `runOnJS` React re-render when the JS thread
// is saturated (a foreground sync). Under Jest the reanimated runtime is mocked —
// `useAnimatedProps` returns `{}` and `useAnimatedReaction` is a no-op — so the
// worklet-driven `text` prop never runs here. We therefore assert the header through the
// seams that DO resolve in jsdom: the input's `defaultValue` (the initial/visible string)
// and the wrapping heading node's `accessibilityRole`/`accessibilityLabel`. Live
// swipe-driven text updates ride the mocked-out UI thread and can't be exercised here.
describe('Circles header circle-name (UI-thread title)', () => {
  afterEach(async () => {
    mockPeople = [];
    mockSettings = {};
    await AsyncStorage.clear();
  });

  // The accessible heading: the View wrapping the animated title carries role
  // "header" + an accessibilityLabel bound to the active circle, preserving the
  // screen-reader experience the old `<Display>` Text heading had. It's the only
  // "header"-role node the Circles tab renders, so the first match is the title.
  const headerTitle = (
    tree: TestRenderer.ReactTestRenderer,
  ): ReactTestInstance | undefined =>
    tree.root.findAll((n) => n.props.accessibilityRole === 'header')[0];

  it('should render the active circle name as an accessible header for the active page', () => {
    mockPeople = [makePerson('a', 'Ann Lee', 'inner')];

    const tree = render();
    const header = headerTitle(tree);
    // The visible string is the input's `defaultValue` (the worklet `text` prop is
    // inert under Jest); the a11y label mirrors it on the wrapping heading node.
    const titleInputs = tree.root.findAll(
      (n) => typeof n.props.defaultValue === 'string' && n.props.defaultValue === 'Inner',
    );

    expect(header).toBeDefined();
    expect(header!.props.accessibilityLabel).toBe('Inner');
    expect(titleInputs.length).toBeGreaterThan(0);

    act(() => tree.unmount());
  });

  it('should title the header with the intake circle when the intake page is active', () => {
    // A lone intake contact makes "New Friends" the first (and active) page.
    mockPeople = [makePerson('n', 'New Person', 'new')];

    const tree = render();
    const header = headerTitle(tree);

    expect(header!.props.accessibilityLabel).toBe(INTAKE_CIRCLE.label);
    // …and the visible title (defaultValue) reads the intake label too.
    expect(textNodes(tree, INTAKE_CIRCLE.label).length).toBeGreaterThan(0);

    act(() => tree.unmount());
  });

  it('should follow the active page to a DIFFERENT circle (title tracks the page, not pinned to index 0)', async () => {
    // Land on Close (not the default Inner) via the cold-boot restore path — the one
    // seam that moves the active page in this env (a live swipe rides the mocked-out
    // UI thread). Proves the header title tracks the active page rather than always
    // reading the first ring.
    mockPeople = [makePerson('a', 'Ann Lee', 'inner'), makePerson('b', 'Bob Ng', 'close')];
    await AsyncStorage.setItem(ACTIVE_CIRCLE_STORAGE_KEY, 'close');

    const tree = render();
    await act(async () => {});

    const header = headerTitle(tree);

    expect(header!.props.accessibilityLabel).toBe('Close');

    act(() => tree.unmount());
  });
});

describe('Circles Updated badge (updated contacts stay in their circle)', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
  });

  it('should NOT surface a recently-updated home-circle contact on the intake page (no intake page on its own)', () => {
    // An already-sorted contact (circle !== 'new') with a recent info update must
    // NOT create or populate the intake page — it stays on its real circle.
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner', { recentlyUpdated: true })];

    const tree = render();

    // No "New Friends" title => the intake page was not made visible/active by
    // the updated contact alone.
    expect(textNodes(tree, 'New Friends')).toHaveLength(0);
    // The contact still renders — in its real (Inner) circle.
    const inner = cardFor(tree, 'inner');
    expect(inner).toBeDefined();
    expect(inner!.props.person.circle).toBe('inner');
  });

  it('should render an "Updated" badge on a recently-updated contact card, stacked above the full (untruncated) name', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner', { recentlyUpdated: true })];

    const tree = render();
    const badges = textNodes(tree, 'Updated');
    // The name is stacked on its own row (no sibling badge squeezing it), so the
    // full name string is still present in the tree — not shortened for the badge.
    const names = textNodes(tree, 'Ada Lovelace');

    expect(badges.length).toBeGreaterThan(0);
    expect(names.length).toBeGreaterThan(0);
  });

  it('should NOT render an "Updated" badge on a contact who is not recently updated', () => {
    mockPeople = [makePerson('p2', 'Alan Turing', 'inner', { recentlyUpdated: false })];

    const tree = render();

    expect(textNodes(tree, 'Updated')).toHaveLength(0);
  });

  it('should render the active circle name as the header (no "Friend" eyebrow) when the intake page is active', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'new')];

    const tree = render();
    const eyebrow = textNodes(tree, 'Friend');
    const title = textNodes(tree, INTAKE_CIRCLE.label);

    expect(eyebrow).toHaveLength(0);
    expect(title.length).toBeGreaterThan(0);
  });
});

// NOTE: The cross-circle people search + its swipeable, multi-selectable results
// moved OUT of the Circles body into the global `/search` overlay (reachable from
// every tab's top-right search icon). That surface — people filtering, tap-to-
// open, swipe-to-move-between-circles, and long-press Merge/Delete — is now
// covered by `src/app/search.test.tsx`. The Circles tab keeps only its per-circle
// pager + multi-select (exercised elsewhere in this file).

describe('Circles swipe-affordance grabbers', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
  });

  it('should render a swipe grabber on the friend card while still exposing the move-to-circle action', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const cards = contactCards(tree);
    const grabbers = tree.root.findAllByType(SwipeGrabber);

    // The card still forwards the shared swipe-to-move geometry (the existing
    // gesture is untouched)…
    expect(cards.length).toBeGreaterThan(0);
    expect(typeof cards[0].props.onMove).toBe('function');
    expect(Array.isArray(cards[0].props.orderKeys)).toBe(true);
    // …and the affordances are drawn: one grabber on the card PLUS the two
    // column-edge grabbers hinting the whole column swipes between circles.
    expect(grabbers.length).toBeGreaterThanOrEqual(3);
  });

  it('should draw the two column-edge grabbers even when a circle is empty', () => {
    // A single inner contact leaves the other circle columns empty, but the
    // left/right column-edge grabbers are page-level chrome, not per-card.
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const grabbers = tree.root.findAllByType(SwipeGrabber);

    expect(grabbers.length).toBeGreaterThanOrEqual(2);
  });

  it('should hide the grabbers from screen readers (decorative only)', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const [grabber] = tree.root.findAllByType(SwipeGrabber);
    const bar = grabber.findAll(
      (n) => n.props.accessibilityElementsHidden === true && n.props.pointerEvents === 'none',
    );

    expect(bar.length).toBeGreaterThan(0);
  });
});

// The desktop-web multi-column board (drag-and-drop + hover/kebab/right-click card
// actions) is gated behind `Platform.OS === 'web'`. On native (iOS/Android) the
// Circles screen MUST keep its swipe paradigm untouched — the board must never
// replace it. This test locks that in: under the default Jest platform (ios) the
// swipe affordances render and the web board is absent.
describe('Circles native swipe paradigm (Platform guard)', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
  });

  it('should run these assertions on a NON-web platform (guard precondition)', () => {
    // Sanity: `Platform.OS !== 'web'` here, so the web-only board branch is off and
    // the native swipe path is the one under test.
    expect(Platform.OS).not.toBe('web');
  });

  it('should render the swipe paradigm (grabbers + swipe-to-move cards) and NOT the desktop board on native', () => {
    mockPeople = [
      makePerson('p1', 'Ada Lovelace', 'inner'),
      makePerson('p2', 'Alan Turing', 'close'),
    ];

    const tree = render();
    const grabbers = tree.root.findAllByType(SwipeGrabber);
    const cards = contactCards(tree);
    // The desktop board renders a single root with this data-testid; the native
    // swipe pager never does.
    const boardRoots = tree.root.findAll((n) => n.props?.['data-testid'] === 'circles-board');

    // Native keeps the swipe affordances (grabbers) and the swipe-to-move cards…
    expect(grabbers.length).toBeGreaterThan(0);
    expect(cards.length).toBeGreaterThan(0);
    expect(typeof cards[0].props.onMove).toBe('function');
    // …and the drag-and-drop / hover board does NOT replace them on native.
    expect(boardRoots).toHaveLength(0);
  });

  it('should still expose the native long-press merge/move card on native (not a board card)', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const card = cardLongPress(tree, 'Ada Lovelace');

    expect(card).toBeDefined();
    expect(typeof card!.props.onLongPress).toBe('function');
  });
});

// The within-circle sort control (a "Sort" dropdown of A–Z / Last contacted /
// Has photo) + the overdue-rhythm card tint are shared cross-platform; here we
// lock in the NATIVE behavior. The trigger's label starts "Sort friends by …";
// the dropdown option rows start "Sort by …".
const sortTrigger = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('Sort friends by') &&
      typeof n.props.onPress === 'function',
  )[0];

const sortOptions = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('Sort by') &&
      typeof n.props.onPress === 'function',
  );

const cardBackgroundColors = (card: ReactTestInstance): string[] =>
  card
    .findAll((n) => n.props?.style != null)
    .map((n) => (StyleSheet.flatten(n.props.style) as { backgroundColor?: string }).backgroundColor)
    .filter((bg): bg is string => typeof bg === 'string');

describe('Circles within-circle sort control (native)', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
    (setSetting as jest.Mock).mockClear();
  });

  it('should show the active sort (A–Z, ascending) on the trigger by default', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const trigger = sortTrigger(tree);

    expect(trigger?.props.accessibilityLabel).toBe(
      'Sort friends by A–Z, ascending. Tap to change',
    );
  });

  it('should open a dropdown of all options (A–Z active) when the trigger is tapped', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    act(() => {
      sortTrigger(tree)!.props.onPress();
    });

    const labels = sortOptions(tree).map((o) => o.props.accessibilityLabel);

    expect(labels).toContain('Sort by A–Z, ascending (selected, tap to reverse)');
    expect(labels).toContain('Sort by Last contacted');
    expect(labels).toContain('Sort by Has photo');
  });

  it('should persist the chosen sort when an option is picked (Last contacted → desc)', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    act(() => {
      sortTrigger(tree)!.props.onPress();
    });
    const recent = sortOptions(tree).find(
      (o) => o.props.accessibilityLabel === 'Sort by Last contacted',
    );
    act(() => {
      recent!.props.onPress();
    });

    // Switching field lands on that field's default direction (recent → desc)
    // and is written through the same settings mechanism as the theme prefs.
    expect(setSetting).toHaveBeenCalledWith('circle_member_sort', 'recent:desc');
  });

  it('should persist a Has photo sort (photo → asc) when that option is picked', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    act(() => {
      sortTrigger(tree)!.props.onPress();
    });
    const photo = sortOptions(tree).find(
      (o) => o.props.accessibilityLabel === 'Sort by Has photo',
    );
    act(() => {
      photo!.props.onPress();
    });

    expect(setSetting).toHaveBeenCalledWith('circle_member_sort', 'photo:asc');
  });
});

describe('Circles overdue-rhythm card tint (native)', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
  });

  it('should fill an overdue card with a SOLID circle-color tint and leave a healthy card untinted', () => {
    mockPeople = [
      // 120 days since the anchor on a 90-day interval → overdue.
      makePerson('p1', 'Ada Lovelace', 'inner', { lastContactDays: 120, intervalDays: 90 }),
      // The screenshot case: never-contacted, "added 26 days ago" on a 90-day
      // circle → 26 < 90, comfortably in rhythm. Must NOT be tinted (and must
      // not depend on any per-id phase stagger).
      makePerson('p2', 'Alan Turing', 'inner', { lastContactDays: 26, intervalDays: 90 }),
    ];

    // Tests default to the Bright named theme in light mode (system scheme), so
    // the overdue fill is the SOLID (opaque) light-mode blend of the Inner ring
    // color over the surface — not a translucent wash.
    const expectedTint = overdueCardTint(BrightCircleColors.inner.color, BrightColors.surface, false);

    const tree = render();
    const overdue = contactCards(tree).find((c) => c.props.person.id === 'p1');
    const overdueBgs = cardBackgroundColors(overdue!);
    const healthy = contactCards(tree).find((c) => c.props.person.id === 'p2');
    const healthyBgs = cardBackgroundColors(healthy!);

    // The fill is a solid #rrggbb, never an rgba() wash.
    expect(expectedTint.startsWith('#')).toBe(true);
    // Overdue card carries the solid circle-color fill…
    expect(overdueBgs).toContain(expectedTint);
    // …while the in-rhythm card never applies it (keeps its solid surface).
    expect(healthyBgs).not.toContain(expectedTint);
  });
});

// NOTE: the desktop-web drag guidance no longer lives in a separate first-run
// `CirclesDragDemo` overlay mounted by this screen — it is now the single
// vertically-centered banner rendered INSIDE `CirclesBoard.web` (empty-board
// sample demo), unit-tested in `CirclesBoard.test.tsx`. So there is nothing for
// this screen-level suite to gate/dismiss anymore.

// The empty-board sample demo's "Next, add your contacts." success button hands
// off via openAddContacts. On desktop (Electron web) it MUST open the shell's
// Connect & Sync overlay (the SAME surface Settings ▸ "Connect sources" uses),
// NOT the RN phone connect-sources screen; native mobile keeps the RN screen.
describe('Circles "Next, add your contacts." handoff (openAddContacts)', () => {
  const ORIGINAL_OS = Platform.OS;

  afterEach(() => {
    Platform.OS = ORIGINAL_OS;
    (requestOpenConnectSync as jest.Mock).mockClear();
  });

  it('should open the desktop Connect & Sync overlay on web (Electron shell), not the RN screen', () => {
    Platform.OS = 'web';
    const push = jest.fn();

    openAddContacts({ push });

    expect(requestOpenConnectSync).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
  });

  it('should push the RN connect-sources screen on native (mobile fallback)', () => {
    Platform.OS = 'ios';
    const push = jest.fn();

    openAddContacts({ push });

    expect(push).toHaveBeenCalledWith({
      pathname: '/onboarding/connect-sources',
      params: { entry: 'settings' },
    });
    expect(requestOpenConnectSync).not.toHaveBeenCalled();
  });
});

// The pinned "You" self card sits atop the NATIVE Inner circle only. It is a
// fixed list header (never a member row), so it always renders FIRST — above the
// sorted members — and never participates in the member sort, section indexing,
// or counts. It shows only when a self profile/person is set up; here the
// synthetic profile-backed self is driven via the real display-name store.
const youCards = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel === 'Open your profile' &&
      typeof n.props.onPress === 'function',
  );

// The per-page member lists. Each rendered circle with members mounts one
// FlatList; only the Inner circle's list carries the pinned "You" header.
const memberLists = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAllByType(FlatList);

const innerMemberList = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance | undefined =>
  memberLists(tree).find(
    (l) =>
      Array.isArray(l.props.data) &&
      (l.props.data as Person[]).some((p) => p?.circle === 'inner'),
  );

describe('Circles pinned "You" card (native Inner circle)', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
    // Reset the module-level self display name so the synthetic "You" card does
    // not leak into other suites' trees.
    setUserDisplayName('');
    // Reset any designated self-person so the exclusion test below doesn't leak
    // into sibling suites (the store is module-level). Wrapped in `act` because
    // the emit re-renders any still-mounted tree from the finished test.
    act(() => {
      clearSelfPersonId();
    });
    mockRouterPush.mockClear();
  });

  it('should render a pinned "You" card at the TOP of the Inner circle, above the sorted members', () => {
    setUserDisplayName('Ryan Holmes');
    mockPeople = [
      makePerson('p1', 'Ada Lovelace', 'inner'),
      makePerson('p2', 'Alan Turing', 'inner'),
    ];

    const tree = render();
    const cards = youCards(tree);
    const inner = innerMemberList(tree);

    // Exactly one "You" card renders…
    expect(cards).toHaveLength(1);
    // …and it sits above the members as the Inner list's fixed header (never a
    // member row in the list data).
    expect(inner).toBeDefined();
    expect(inner!.props.ListHeaderComponent).toBeTruthy();
    expect((inner!.props.data as Person[]).some((p) => p.id === 'you')).toBe(false);
    // Its meta label reads "You".
    expect(textNodes(tree, 'You').length).toBeGreaterThan(0);
  });

  it('should NOT render the "You" card in any other circle', () => {
    setUserDisplayName('Ryan Holmes');
    mockPeople = [
      makePerson('p1', 'Ada Lovelace', 'inner'),
      makePerson('p2', 'Alan Turing', 'close'),
      makePerson('p3', 'Grace Hopper', 'friends'),
    ];

    const tree = render();

    // Only the Inner list carries the pinned header — every other circle's list
    // has none, so exactly one "You" card exists across all pages.
    expect(youCards(tree)).toHaveLength(1);
    const listsWithHeader = memberLists(tree).filter((l) => l.props.ListHeaderComponent != null);
    expect(listsWithHeader).toHaveLength(1);
    expect((listsWithHeader[0].props.data as Person[]).some((p) => p.circle === 'inner')).toBe(true);
  });

  it('should NOT render the "You" card when no self profile/person is set up', () => {
    // No display name and no designated self person ⇒ nothing to show.
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();

    expect(youCards(tree)).toHaveLength(0);
    expect(innerMemberList(tree)?.props.ListHeaderComponent).toBeFalsy();
  });

  it('should keep the "You" card pinned first regardless of the chosen member sort', () => {
    setUserDisplayName('Ryan Holmes');
    mockPeople = [
      makePerson('p1', 'Ada Lovelace', 'inner'),
      makePerson('p2', 'Zed Zephyr', 'inner'),
      makePerson('p3', 'Grace Hopper', 'inner'),
    ];

    const tree = render();

    // Default (A–Z) sort: the card is the header and never a member row.
    expect(youCards(tree)).toHaveLength(1);
    expect(innerMemberList(tree)!.props.ListHeaderComponent).toBeTruthy();
    expect((innerMemberList(tree)!.props.data as Person[]).some((p) => p.id === 'you')).toBe(false);

    // Switch to "Last contacted" — the member order changes, the pinned header
    // does not.
    act(() => {
      sortTrigger(tree)!.props.onPress();
    });
    act(() => {
      sortOptions(tree)
        .find((o) => o.props.accessibilityLabel === 'Sort by Last contacted')!
        .props.onPress();
    });

    expect(youCards(tree)).toHaveLength(1);
    expect(innerMemberList(tree)!.props.ListHeaderComponent).toBeTruthy();
    expect((innerMemberList(tree)!.props.data as Person[]).some((p) => p.id === 'you')).toBe(false);

    // Switch to "Has photo" — still pinned as the header, still excluded from
    // the sorted member data.
    act(() => {
      sortTrigger(tree)!.props.onPress();
    });
    act(() => {
      sortOptions(tree)
        .find((o) => o.props.accessibilityLabel === 'Sort by Has photo')!
        .props.onPress();
    });

    expect(youCards(tree)).toHaveLength(1);
    expect(innerMemberList(tree)!.props.ListHeaderComponent).toBeTruthy();
    expect((innerMemberList(tree)!.props.data as Person[]).some((p) => p.id === 'you')).toBe(false);
  });

  it('should give the "You" card a themed light-red border (a withAlpha wash of the danger token)', () => {
    setUserDisplayName('Ryan Holmes');
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    // Tests default to the Bright named theme in light mode, so the border is a
    // soft, half-opacity red derived from that palette's `danger` token — not a
    // hardcoded hex.
    const expectedBorder = withAlpha(BrightColors.danger, 0.5);

    const tree = render();
    const borderedViews = tree.root.findAll((n) => {
      const flat = StyleSheet.flatten(n.props?.style) as
        | { borderColor?: string; borderWidth?: number }
        | undefined;
      return !!flat && flat.borderColor === expectedBorder && flat.borderWidth === 1.5;
    });

    expect(borderedViews.length).toBeGreaterThan(0);
  });

  it('should open the user\u2019s own profile when the "You" card is tapped', () => {
    setUserDisplayName('Ryan Holmes');
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const [card] = youCards(tree);

    act(() => {
      card.props.onPress();
    });

    // The synthetic profile-backed self card routes to the Profile editor.
    expect(mockRouterPush).toHaveBeenCalledWith('/profile');
  });

  it('should exclude a DESIGNATED self person from the Inner circle member cards while still pinning them as the "You" card', () => {
    // A real imported row (`me`) sits in the Inner ring AND is designated as the
    // user's self person. Regression: on native the designated self used to be
    // bucketed into its ring, rendering twice — once as the pinned "You" card and
    // again as an ordinary friend card. It must surface ONLY as the "You" card.
    mockPeople = [
      makePerson('me', 'Ryan Holmes', 'inner'),
      makePerson('p1', 'Ada Lovelace', 'inner'),
    ];
    // Wrapped in `act` because the emit re-renders any tree a prior test left
    // mounted (react-test-renderer doesn't auto-unmount between tests).
    act(() => {
      setSelfPersonId('me');
    });

    const tree = render();

    // Exactly one "You" card (the designated self), never a second friend card.
    expect(youCards(tree)).toHaveLength(1);

    const inner = innerMemberList(tree);
    expect(inner).toBeDefined();
    const innerIds = (inner!.props.data as Person[]).map((p) => p.id);
    // Self is gone from the member list…
    expect(innerIds).not.toContain('me');
    // …but a legitimate ring friend is untouched.
    expect(innerIds).toContain('p1');
  });
});

// NOTE: the Undo diagnostic no longer renders anything on screen — the HUD has
// been removed and the shared buffer in `@/lib/undo-debug` (counters + event
// lines) is streamed to a laptop log server over the LAN instead (the forwarder
// is guarded by `src/lib/undo-debug.test.ts`). This screen keeps only the
// (now-delegating) `undoDebug*` instrumentation call-sites.
