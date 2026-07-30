/// <reference types="jest" />
import { Platform, StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { BrightCircleColors, BrightColors } from '@/constants/theme';
import { setCircleQuiet, setSetting } from '@/data/repository';
import type { RelationshipRow } from '@/data/schema';
import type { Person } from '@/data/types';
import { overdueCardTint } from '@/lib/circles';

import { SwipeGrabber } from '@/components/SwipeGrabber';
import { requestOpenConnectSync } from '@/components/DesktopNavBridge';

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

// The shared-circle indicator hook reaches into the shared-circles roster + the
// device identity. Neither is exercised by these tests (no circle is mapped as
// shared), so stub them to inert resolutions that keep the hook's async load
// from touching the (absent) db / native crypto.
jest.mock('@/data/shared-circles', () => ({
  listSharedCircleMembers: () => Promise.resolve([]),
}));
jest.mock('@/lib/shared-circles/crypto', () => ({
  getOrCreateParticipantIdentity: () => Promise.resolve(null),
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

jest.mock('expo-router', () => {
  const React = require('react');
  return {
    useRouter: () => ({
      push: jest.fn(),
      navigate: jest.fn(),
      back: jest.fn(),
      replace: jest.fn(),
      setParams: jest.fn(),
    }),
    useLocalSearchParams: () => ({}),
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
    useSharedValue: (v: unknown) => ({ value: v }),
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
// passthrough detectors/pressables keep the tree renderable.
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
    Gesture: new Proxy(
      {},
      {
        get: () => () => gesture(),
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

// The screen renders via react-test-renderer (no RTL), so match on the rendered
// props like the other screen tests. The cross-circle contact search field is
// the only input carrying this placeholder. It now renders BELOW the active
// circle's cadence + Message-all row (which was lifted out of the pager) and
// above the contact list, but remains a single always-mounted global control.
const searchInputs = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props.placeholder === 'Search all Contacts');

// The lifted-out cadence row shows "No Rhythm" for the active circle when no
// cadence is stored (the mocked `useCadenceDays` returns `{}`). Finding it
// alongside the search input locks in the new "cadence row above search" layout.
const cadenceLabels = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props.children === 'No Rhythm');

// The "+ New" add-contact button carries this accessibility label; it now lives
// in the header action row (as a text button, to the left of "Message all"),
// not beside the search field.
const addButtons = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel === 'New contact',
  );

describe('Circles search bar', () => {
  afterEach(() => {
    mockPeople = [];
    mockSettings = {};
  });

  it('should render the cross-circle contact search input below the cadence row when there are no contacts', () => {
    mockPeople = [];

    const tree = render();
    const inputs = searchInputs(tree);
    const cadence = cadenceLabels(tree);

    expect(inputs.length).toBeGreaterThan(0);
    expect(cadence.length).toBeGreaterThan(0);
  });

  it('should render the cross-circle contact search input when contacts are present', () => {
    mockPeople = [
      makePerson('p1', 'Ada Lovelace', 'inner'),
      makePerson('p2', 'Alan Turing', 'close'),
      makePerson('p3', 'Grace Hopper', 'friends'),
      makePerson('p4', 'Katherine Johnson', 'network'),
    ];

    const tree = render();
    const inputs = searchInputs(tree);

    expect(inputs.length).toBeGreaterThan(0);
  });

  it('should render both the search input and the "+ New" action in the resting (not searching) state', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const inputs = searchInputs(tree);
    const adds = addButtons(tree);

    expect(inputs.length).toBeGreaterThan(0);
    expect(adds.length).toBeGreaterThan(0);
  });

  it('should render "+ New" as a header text action immediately to the RIGHT of "Message all"', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    // In tree (document) order the header action row renders the cadence label,
    // then "Message all", then "+ New". Assert both actions are present and the
    // first "Message all" occurrence precedes the first "+ New", proving "+ New"
    // sits to its right. (Each label yields a composite + host instance, hence
    // first-occurrence indices rather than an exact array match.)
    const actionLabels = tree.root
      .findAll((n) => n.props.children === '+ New' || n.props.children === 'Message all')
      .map((n) => n.props.children);
    const messageAllIndex = actionLabels.indexOf('Message all');
    const addIndex = actionLabels.indexOf('+ New');

    expect(messageAllIndex).toBeGreaterThanOrEqual(0);
    expect(addIndex).toBeGreaterThan(messageAllIndex);
  });

  it('should style "+ New" as a text action using the same styling as "Message all"', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const [addText] = tree.root.findAll((n) => n.props.children === '+ New');
    const [messageAllText] = tree.root.findAll((n) => n.props.children === 'Message all');
    const addStyle = StyleSheet.flatten(addText.props.style);
    const messageAllStyle = StyleSheet.flatten(messageAllText.props.style);

    expect(addStyle).toEqual(messageAllStyle);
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

  it('should hide Search, the "+" add button, the Rhythm control, and Message-all when the intake page is active', () => {
    // A contact stored in the intake circle makes "New Friends" the visible,
    // pinned-first (and therefore active) page.
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'new')];

    const tree = render();

    expect(searchInputs(tree)).toHaveLength(0);
    expect(addButtons(tree)).toHaveLength(0);
    expect(cadenceButtons(tree)).toHaveLength(0);
    expect(messageAllButtons(tree)).toHaveLength(0);
  });

  it('should keep Search, the add button, and the Rhythm control on a normal circle', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();

    expect(searchInputs(tree).length).toBeGreaterThan(0);
    expect(addButtons(tree).length).toBeGreaterThan(0);
    expect(cadenceButtons(tree).length).toBeGreaterThan(0);
  });

  it('should label the add-contact button "+ New" while keeping its "New contact" accessibility label', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const addLabels = tree.root.findAll((n) => n.props.children === '+ New');

    expect(addLabels.length).toBeGreaterThan(0);
    expect(addButtons(tree).length).toBeGreaterThan(0);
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

// Text nodes whose content matches a label — used to detect the header title
// and the "Updated" badge.
const textNodes = (
  tree: TestRenderer.ReactTestRenderer,
  text: string,
): ReactTestInstance[] => tree.root.findAll((n) => n.props.children === text);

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

  it('should render the static "Friend" / "Circles" header even when the intake page is active', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'new')];

    const tree = render();
    const eyebrow = textNodes(tree, 'Friend');
    const title = textNodes(tree, 'Circles');

    expect(eyebrow.length).toBeGreaterThan(0);
    expect(title.length).toBeGreaterThan(0);
  });
});

// Type into the always-mounted cross-circle search field to flip the screen into
// the results view. The TextInput host node carries `onChangeText` (= setQuery).
const typeSearch = (tree: TestRenderer.ReactTestRenderer, text: string): void => {
  const input = searchInputs(tree).find((n) => typeof n.props.onChangeText === 'function');
  act(() => {
    input!.props.onChangeText(text);
  });
};

// While searching, the pager is unmounted, so every contact card in the tree is
// a search result. A search row is now the FULL `CircleContactCard` the
// per-circle lists render: it forwards the shared move-to-circle geometry
// (`orderKeys` + `onMove`), a terminal-circle `onDelete`, AND the friend-card
// props the old compact search row never had (`onRevealActiveChange`, `pagerRef`,
// `listIndex`).
const searchSwipeRows = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      Array.isArray(n.props.orderKeys) &&
      typeof n.props.onMove === 'function' &&
      typeof n.props.onDelete === 'function' &&
      typeof n.props.onRevealActiveChange === 'function' &&
      n.props.pagerRef != null &&
      n.props.person != null,
  );

describe('Circles search results are swipeable (move-to-circle)', () => {
  // The results view is a FlatList and a committed move schedules deferred timers
  // (VirtualizedList cell batching, the coalesced version bump, the settle
  // freeze). Fake timers keep all of that inside the test: flush + unmount in
  // afterEach so nothing logs/updates after the test finishes.
  let trees: TestRenderer.ReactTestRenderer[] = [];
  const renderTracked = (): TestRenderer.ReactTestRenderer => {
    const t = render();
    trees.push(t);
    return t;
  };

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    act(() => {
      jest.runOnlyPendingTimers();
    });
    act(() => {
      trees.forEach((t) => t.unmount());
    });
    jest.useRealTimers();
    trees = [];
    mockPeople = [];
    mockRelationships = [];
    mockSettings = {};
    jest.clearAllMocks();
  });

  it('should surface a contact whose FAMILY member name or relationship label matches the query', () => {
    mockPeople = [
      makePerson('p1', 'Ada Lovelace', 'inner'),
      makePerson('p2', 'Alan Turing', 'close'),
    ];
    // Ada has a kid "Byron" (Child) — neither string rides on her Person row, so
    // matching relies on the family data loaded via `useAllRelationships`.
    mockRelationships = [
      {
        id: 'rel_p1_byron_child',
        personId: 'p1',
        name: 'Byron',
        normalizedName: 'byron',
        relationship: 'Child',
        relatedPersonId: null,
        birthdayMonth: null,
        birthdayDay: null,
        birthdayYear: null,
        source: 'assistant',
        createdAt: 0,
      },
    ] as RelationshipRow[];

    const tree = renderTracked();

    // The family member's NAME surfaces Ada (and not Alan, who has no such family).
    typeSearch(tree, 'byron');
    const adaByName = searchSwipeRows(tree).find((r) => r.props.person.id === 'p1');
    const alanByName = searchSwipeRows(tree).find((r) => r.props.person.id === 'p2');

    expect(adaByName).toBeDefined();
    expect(alanByName).toBeUndefined();

    // The relationship LABEL likewise surfaces her.
    typeSearch(tree, 'child');
    const adaByRelationship = searchSwipeRows(tree).find((r) => r.props.person.id === 'p1');

    expect(adaByRelationship).toBeDefined();
  });

  it('should render matching search results as swipeable rows exposing the shared move-to-circle action', () => {
    mockPeople = [
      makePerson('p1', 'Ada Lovelace', 'inner'),
      makePerson('p2', 'Alan Turing', 'close'),
    ];

    const tree = renderTracked();
    typeSearch(tree, 'ada');
    const ada = searchSwipeRows(tree).find((r) => r.props.person.id === 'p1');

    expect(ada).toBeDefined();
    expect(typeof ada!.props.onMove).toBe('function');
    expect(Array.isArray(ada!.props.orderKeys)).toBe(true);
    expect(ada!.props.orderKeys.length).toBeGreaterThan(0);
  });

  it('should render each search result as a full friend card (CircleContactCard) showing the last-contact meta the compact row never did', () => {
    mockPeople = [
      // hasRealContact:false ⇒ the friend card's meta reads "Added <when>" — a
      // line the old compact row (email/phone + circle badge) never rendered.
      makePerson('p1', 'Ada Lovelace', 'inner', { hasRealContact: false }),
      makePerson('p2', 'Alan Turing', 'close'),
    ];

    const tree = renderTracked();
    typeSearch(tree, 'ada');
    const ada = searchSwipeRows(tree).find((r) => r.props.person.id === 'p1');

    // Same component the per-circle lists render (full friend-card props)…
    expect(ada).toBeDefined();
    expect(typeof ada!.props.onRevealActiveChange).toBe('function');
    expect(ada!.props.pagerRef).toBeDefined();
    expect(ada!.props.listIndex).toBe(0);

    // …so it displays the friend-card meta line, which the compact row didn't.
    const meta = tree.root.findAll(
      (n) => typeof n.props.children === 'string' && n.props.children.startsWith('Added '),
    );

    expect(meta.length).toBeGreaterThan(0);
  });

  it('should never offer the intake "New Friends" circle as a swipe destination for a search result', () => {
    // The intake ("New") circle is in the registry but must never be a move
    // target. No intake member is needed to prove the exclusion — the search
    // row's `swipeOrderFor` drops it either way (and adding one would flip the
    // intake page active, hiding the search field entirely).
    mockPeople = [
      makePerson('p1', 'Ada Lovelace', 'inner'),
      makePerson('p2', 'Alan Turing', 'close'),
    ];

    const tree = renderTracked();
    typeSearch(tree, 'ada');
    const ada = searchSwipeRows(tree).find((r) => r.props.person.id === 'p1');

    expect(ada).toBeDefined();
    expect(ada!.props.orderKeys).not.toContain('new');
    expect(ada!.props.closerKey).not.toBe('new');
    expect(ada!.props.distantKey).not.toBe('new');
  });

  it('should move a searched contact through the same commit + inline Undo path as a circle card', () => {
    mockPeople = [
      makePerson('p1', 'Ada Lovelace', 'inner'),
      makePerson('p2', 'Alan Turing', 'close'),
    ];

    const tree = renderTracked();
    typeSearch(tree, 'ada');
    const ada = searchSwipeRows(tree).find((r) => r.props.person.id === 'p1');

    expect(ada).toBeDefined();

    act(() => {
      ada!.props.onMove('p1', 'inner', 'Ada Lovelace', 'close', 0);
    });

    // The move goes through the SAME quiet DB write the circle cards use.
    expect(setCircleQuiet).toHaveBeenCalledWith('p1', 'close');

    // …and the moved search row swaps to the same inline "Moving to … / Undo"
    // confirm strip a per-circle move shows.
    const undoStrip = tree.root.findAll(
      (n) =>
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('Moving to'),
    );

    expect(undoStrip.length).toBeGreaterThan(0);
  });

  it('should keep the header/chrome above the search field mounted while a query is active', () => {
    mockPeople = [
      makePerson('p1', 'Ada Lovelace', 'inner'),
      makePerson('p2', 'Alan Turing', 'close'),
    ];

    const tree = renderTracked();
    const cadenceBefore = cadenceButtons(tree);
    const addBefore = addButtons(tree);

    // Baseline: the resting (browsing) state shows the cadence rhythm control and
    // the "+ New" header action above the search field.
    expect(cadenceBefore.length).toBeGreaterThan(0);
    expect(addBefore.length).toBeGreaterThan(0);

    typeSearch(tree, 'ada');
    const results = searchSwipeRows(tree);
    const cadenceWhileSearching = cadenceButtons(tree);
    const addWhileSearching = addButtons(tree);

    // Only the region BELOW the search swaps to results — the above-search
    // header/chrome (cadence rhythm control + "+ New") stays mounted.
    expect(results.length).toBeGreaterThan(0);
    expect(cadenceWhileSearching.length).toBeGreaterThan(0);
    expect(addWhileSearching.length).toBeGreaterThan(0);
  });
});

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

// The within-circle sort control (A–Z / Last contacted) + the overdue-rhythm
// card tint are shared cross-platform; here we lock in the NATIVE behavior.
const sortChips = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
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

  it('should render A–Z (active, ascending) and Last contacted chips by default', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const chips = sortChips(tree);
    const az = chips.find((c) => /A–Z/.test(c.props.accessibilityLabel));
    const recent = chips.find((c) => c.props.accessibilityLabel === 'Sort by Last contacted');

    expect(az?.props.accessibilityLabel).toBe('Sort by A–Z, ascending (tap to reverse)');
    expect(recent).toBeDefined();
  });

  it('should persist the chosen sort when a field chip is tapped', () => {
    mockPeople = [makePerson('p1', 'Ada Lovelace', 'inner')];

    const tree = render();
    const recent = sortChips(tree).find(
      (c) => c.props.accessibilityLabel === 'Sort by Last contacted',
    );

    act(() => {
      recent!.props.onPress();
    });

    // Switching field lands on that field's default direction (recent → desc)
    // and is written through the same settings mechanism as the theme prefs.
    expect(setSetting).toHaveBeenCalledWith('circle_member_sort', 'recent:desc');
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
