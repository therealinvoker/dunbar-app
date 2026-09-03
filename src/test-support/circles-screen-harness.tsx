/// <reference types="jest" />
//
// Shared render harness + mocks for the Circles screen, used by the compiler-on
// reproduction suite (`src/app/(tabs)/circles.compiler.test.tsx`) so it can mount
// the real screen without duplicating the whole mock preamble. The stock suite
// (`circles.test.tsx`) keeps its own inline copy; this file exists to support the
// react-compiler jest project, which transforms everything it loads with the React
// Compiler enabled (see scripts/jest/react-compiler-transform.js).
//
// It lives OUTSIDE `src/app` on purpose: Expo Router builds routes from
// `require.context('./src/app', …)` and only Metro-blocklists `*.test.*` files, so
// a non-`.test.` helper under `src/app` would be eagerly required into the app
// bundle and hit `jest.mock` at runtime. Keeping it here keeps it test-only.
//
// jest.mock calls are hoisted to the top of THIS module by babel-plugin-jest-hoist
// and run when the harness is imported — before the screen (imported at the bottom)
// pulls in the real modules, so the mocks apply to it. Import this harness FIRST in
// a test file so its mocks register before the real repository/db chain can load.

import { InteractionManager } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Person } from '@/data/types';

export let mockPeople: Person[] = [];
export const setMockPeople = (people: Person[]) => {
  mockPeople = people;
};
export const getMockPeople = () => mockPeople;

let mockCadenceDays: Record<string, number> = {};
jest.mock('@/hooks/use-dunbar-data', () => ({
  usePeople: () => mockPeople,
  useCadenceDays: () => mockCadenceDays,
  useAllRelationships: () => [] as unknown[],
}));

let mockSettings: Record<string, string | undefined> = {};
export const setMockSettings = (settings: Record<string, string | undefined>) => {
  mockSettings = settings;
};
jest.mock('@/data/repository', () => ({
  getSettingSync: (key: string) => mockSettings[key],
  getSetting: (key: string) => Promise.resolve(mockSettings[key]),
  setSetting: jest.fn(),
  hideContactWithUndo: jest.fn(() => Promise.resolve(() => {})),
  mergePeopleWithUndo: jest.fn(),
  recordUndoableAction: jest.fn(() => Promise.resolve()),
  setCircleQuiet: jest.fn(),
  undoHide: jest.fn(),
  undoMerge: jest.fn(),
}));

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('@/data/store', () => ({
  ...jest.requireActual('@/data/store'),
  bumpVersionSoon: jest.fn(),
}));

jest.mock('@/lib/config', () => ({
  isSharedCircleRelayConfigured: () => true,
}));

jest.mock('@/hooks/use-shared-circle-indicators', () => ({
  useSharedCircleIndicators: () => ({}),
}));

jest.mock('@/hooks/use-shared-circle-rosters', () => ({
  useSharedCircleRosters: () => ({}),
}));

jest.mock('@/hooks/use-group-circles', () => ({
  useGroupCircles: () => [],
}));

jest.mock('@/data/shared-circles', () => ({
  listSharedCircleMembers: () => Promise.resolve([]),
}));
jest.mock('@/lib/shared-circles/crypto', () => ({
  getOrCreateParticipantIdentity: () => Promise.resolve(null),
}));

jest.mock('@/lib/shared-circles/auto-share', () => ({
  ...jest.requireActual('@/lib/shared-circles/auto-share'),
  applyDragShareActions: () =>
    Promise.resolve({ contributed: true, alreadyLinked: false, withdrawn: false }),
}));

jest.mock('@/hooks/use-success-toast', () => ({
  showSuccessToast: jest.fn(),
}));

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

jest.mock('@/components/DesktopNavBridge', () => ({
  requestOpenConnectSync: jest.fn(),
  DesktopNavBridge: () => null,
}));

jest.mock('react-native-reanimated', () => {
  const React = require('react');
  const RN = require('react-native');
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
    useSharedValue: (v: unknown) => {
      const ref = React.useRef(null) as { current: { value: unknown } | null };
      if (ref.current === null) ref.current = { value: v };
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

jest.mock('react-native-gesture-handler', () => {
  const RN = require('react-native');
  const makeGesture = () => {
    const proxy: unknown = new Proxy(function () {} as unknown as Record<string, unknown>, {
      get() {
        return () => proxy;
      },
      apply() {
        return proxy;
      },
    });
    return proxy;
  };
  return {
    Gesture: new Proxy(
      {},
      {
        get: () => () => makeGesture(),
      },
    ),
    GestureDetector: function GestureDetector({ children }: { children: unknown }) {
      return children;
    },
    Pressable: RN.Pressable,
    GestureHandlerRootView: RN.View,
  };
});

// Imported AFTER the mocks above are registered (hoisting keeps jest.mock first).
// eslint-disable-next-line import/first
import Circles from '@/app/(tabs)/circles';
// eslint-disable-next-line import/first
import { setCircleQuiet } from '@/data/repository';

// Re-export the mocked write so tests import it FROM the harness — that keeps the
// harness (and therefore its jest.mock calls) the first thing a test evaluates,
// so the mocks are registered before the real repository/db chain can load.
export { setCircleQuiet };

export const makePerson = (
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

export function render(): TestRenderer.ReactTestRenderer {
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

/**
 * Re-render the mounted board, picking up whatever `setMockPeople` now returns —
 * the harness stand-in for a store-version bump. Used to reproduce the case that
 * dominates on device: a background write hands back a FRESH people array holding
 * the very same person objects, so every per-circle derivation re-runs even though
 * nobody actually changed.
 */
export function rerender(tree: TestRenderer.ReactTestRenderer): void {
  act(() => {
    tree.update(
      <SafeAreaProvider initialMetrics={metrics}>
        <Circles />
      </SafeAreaProvider>,
    );
  });
}

export const contactCards = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll(
    (n) =>
      Array.isArray(n.props.orderKeys) &&
      typeof n.props.onMove === 'function' &&
      n.props.person != null,
  );

export const cardFor = (
  tree: TestRenderer.ReactTestRenderer,
  circle: string,
): ReactTestInstance | undefined =>
  contactCards(tree).find((c) => c.props.person.circle === circle);

export const cardForId = (
  tree: TestRenderer.ReactTestRenderer,
  id: string,
): ReactTestInstance | undefined => contactCards(tree).find((c) => c.props.person.id === id);

// The bottom Undo snackbar's "Undo move to <circle>" control. The Undo affordance
// now lives in a top-level snackbar overlay OUTSIDE the FlatList — a plain RN
// `Pressable` (`onPress`), not an in-row RNGH strip — so it's matched by its
// accessibility label plus the `onPress` handler it carries.
export const pendingUndoButton = (
  tree: TestRenderer.ReactTestRenderer,
): ReactTestInstance | undefined =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('Undo move to') &&
      typeof n.props.onPress === 'function',
  )[0];

export const undoingStrips = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props.accessibilityLabel === 'Undoing move');

// The DISTINCT circles a given person's card is currently rendered in (the pager
// can mount a page more than once, so de-dupe to the set of circles).
export const renderedCirclesFor = (
  tree: TestRenderer.ReactTestRenderer,
  id: string,
): string[] =>
  [
    ...new Set(
      contactCards(tree)
        .filter((c) => c.props.person.id === id)
        .map((c) => c.props.person.circle as string),
    ),
  ].sort();

export { act, InteractionManager };
export type { ReactTestInstance };
