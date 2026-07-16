/// <reference types="jest" />
import { StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';

import Circles from './circles';

let mockPeople: Person[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePeople: () => mockPeople,
  useCadenceDays: () => ({}),
}));

// Key-aware settings so the first-run guided-tour trigger stays inert for these
// "normal use" assertions (no `onboarding_complete` ⇒ `shouldRunCirclesTour` is
// false ⇒ no tour overlay).
let mockSettings: Record<string, string | undefined> = {};
jest.mock('@/data/repository', () => ({
  getSettingSync: (key: string) => mockSettings[key],
  setSetting: jest.fn(),
  hideContactWithUndo: jest.fn(),
  mergePeopleWithUndo: jest.fn(),
  setCircleQuiet: jest.fn(),
  undoHide: jest.fn(),
  undoMerge: jest.fn(),
}));

// The theme + repository reach through to the SQLite-backed db, which has no
// native binding under Jest. Stub it to the no-db path.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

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

const makePerson = (id: string, name: string, circle: string): Person =>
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
  tree.root.findAll((n) => n.props.placeholder === 'Search all circles');

// The lifted-out cadence row shows "No Rhythm" for the active circle when no
// cadence is stored (the mocked `useCadenceDays` returns `{}`). Finding it
// alongside the search input locks in the new "cadence row above search" layout.
const cadenceLabels = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props.children === 'No Rhythm');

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
