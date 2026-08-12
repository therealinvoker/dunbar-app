/// <reference types="jest" />
import { InteractionManager, Platform, TextInput } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import type { Meetup } from '@/lib/where-timeline';

import Where from './where';

// The Where Escape handler is web-only and Where's "Friends here" rail is desktop
// only — force the desktop shell OFF so this file exercises just the page + its
// Escape behavior (the rail has its own coverage in where.linkedin.test.tsx).
jest.mock('@/lib/desktop-shell', () => ({
  isDesktopShell: () => false,
  desktopRailInset: () => 0,
}));

// Rail hooks are inert here (desktop off) — stub to trivial values so nothing
// reaches for geocoding / friends data while we drive the keyboard.
jest.mock('@/hooks/use-focused-city', () => ({
  useFocusedCity: () => ({ city: null, region: null, candidates: [] }),
}));
jest.mock('@/hooks/use-viewport-cities', () => ({ useViewportCities: () => [] }));
jest.mock('@/hooks/use-largest-city', () => ({ useLargestCity: () => undefined }));
jest.mock('@/hooks/use-friends-here', () => ({
  useFriendsHere: () => ({
    people: [],
    knownHomeCount: 0,
    guessedIds: new Set<string>(),
    dominantCity: undefined,
  }),
}));

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));
jest.mock('@/data/repository', () => ({
  CAL_CONNECTED_SETTING_KEY: 'cal_connected',
  getSettingSync: () => undefined,
  setSetting: jest.fn(),
}));

jest.mock('@/lib/where-slider-hint', () => ({
  shouldShowWhereSliderHint: () => false,
  WHERE_SLIDER_HINT_FLAG_KEY: 'where_slider_hint_seen',
}));

let mockMeetups: Meetup[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({
  useCalendarMeetups: () => mockMeetups,
  useCalendarMeetupsWithStatus: () => ({ value: mockMeetups, loading: false }),
  usePlaceCoords: () => [],
  usePeopleAddedLocations: () => [],
  useSetting: () => undefined,
}));

// The forward geocoder never resolves here — a typed query stays "pending" (its
// text is enough to make the Escape handler treat the search overlay as open),
// which keeps the geocode from racing the synchronous Escape assertions.
jest.mock('@/lib/geocode-places', () => ({
  requestGeocode: jest.fn(),
  geocodeQuery: () => new Promise(() => {}),
}));

jest.mock('@/components/WhereMap/WhereMap', () => {
  const React = require('react');
  const RN = require('react-native');
  return {
    __esModule: true,
    WhereMap: () => React.createElement(RN.View, { testID: 'where-map' }),
    isWhereMapAvailable: () => true,
    whereMapWrapStyle: () => ({}),
  };
});

// expo-router: run focus effects as plain mount effects (so the Escape listener
// registers), and expose a router push spy to prove Escape never navigates.
const mockRouterPush = jest.fn();
jest.mock('expo-router', () => {
  const React = require('react');
  return {
    useFocusEffect: (cb: () => void | (() => void)) => {
      React.useEffect(() => cb(), [cb]);
    },
    useRouter: () => ({ push: mockRouterPush }),
  };
});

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
    withSpring: (v: unknown) => v,
  };
});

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

jest.mock('react-native-svg', () => {
  const RN = require('react-native');
  return { __esModule: true, default: RN.View, Svg: RN.View, Circle: RN.View, Line: RN.View };
});

const metrics: Metrics = {
  frame: { x: 0, y: 0, width: 1280, height: 800 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

// A minimal DOM event bus: Where binds a CAPTURE-phase `keydown` listener on the
// document. We collect every listener (with its capture flag), then `dispatchEsc`
// runs capture listeners first — honoring stopImmediatePropagation — so we can
// prove Where swallows Escape BEFORE a (simulated) global navigation handler.
type Listener = { type: string; cb: (e: unknown) => void; capture: boolean };
let listeners: Listener[] = [];

function installDocument(): void {
  (globalThis as { document?: unknown }).document = {
    addEventListener: (type: string, cb: (e: unknown) => void, capture?: boolean) => {
      listeners.push({ type, cb, capture: !!capture });
    },
    removeEventListener: (type: string, cb: (e: unknown) => void) => {
      listeners = listeners.filter((l) => !(l.type === type && l.cb === cb));
    },
  };
}

function dispatchEsc(): {
  preventDefault: jest.Mock;
  stopImmediatePropagation: jest.Mock;
} {
  let stopped = false;
  const preventDefault = jest.fn();
  const stopImmediatePropagation = jest.fn(() => {
    stopped = true;
  });
  const event = { key: 'Escape', preventDefault, stopImmediatePropagation };
  const ordered = [...listeners.filter((l) => l.capture), ...listeners.filter((l) => !l.capture)];
  act(() => {
    for (const l of ordered) {
      if (stopped) break;
      if (l.type === 'keydown') l.cb(event);
    }
  });
  return { preventDefault, stopImmediatePropagation };
}

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <Where />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

const makeMeetup = (over: Partial<Meetup> = {}): Meetup => ({
  when: Date.UTC(2026, 1, 8),
  location: 'Portland, OR',
  titles: ['Coffee'],
  descriptions: [],
  people: [{ id: 'p1', name: 'Alice Example', initials: 'AE' }],
  ...over,
});

function searchInput(tree: TestRenderer.ReactTestRenderer): ReturnType<
  TestRenderer.ReactTestRenderer['root']['findByType']
> {
  return tree.root.findByType(TextInput);
}

describe('Where ▸ Escape stays on Where', () => {
  const originalOS = Platform.OS;

  beforeAll(() => {
    Platform.OS = 'web';
  });

  afterAll(() => {
    Platform.OS = originalOS;
  });

  beforeEach(() => {
    listeners = [];
    installDocument();
    mockMeetups = [makeMeetup()];
    mockRouterPush.mockClear();
    // The Where map mounts one frame late now (after interactions) — see
    // `DeferredWhereMap`. Flush that deferral synchronously so the screen settles
    // fully within each test's act() scope (no post-teardown deferred render).
    jest
      .spyOn(InteractionManager, 'runAfterInteractions')
      .mockImplementation((task) => {
        if (typeof task === 'function') task();
        else if (task && typeof task.gen === 'function') void task.gen();
        return { then: () => Promise.resolve(), done: () => {}, cancel: () => {} } as never;
      });
  });

  afterEach(() => {
    delete (globalThis as { document?: unknown }).document;
  });

  it('should register a capture-phase document keydown listener while focused', () => {
    render();

    const keydownCapture = listeners.find((l) => l.type === 'keydown' && l.capture);

    expect(keydownCapture).toBeDefined();
  });

  it('should close an open place-search overlay on Escape (and stay on Where)', () => {
    const tree = render();
    act(() => {
      searchInput(tree).props.onChangeText('vancouver');
    });

    // Sanity: the query is live (the overlay/selection is "open").
    expect(searchInput(tree).props.value).toBe('vancouver');

    const { preventDefault } = dispatchEsc();

    // The search is cleared (overlay dismissed) — never a navigation.
    expect(searchInput(tree).props.value).toBe('');
    expect(preventDefault).toHaveBeenCalled();
    expect(mockRouterPush).not.toHaveBeenCalled();
  });

  it('should swallow Escape when nothing is open so it never leaves Where', () => {
    // A competing GLOBAL handler that would navigate to Circles if Escape reached
    // it. Registered as a bubble-phase listener; Where's capture-phase handler must
    // stop the event before it runs.
    const globalNav = jest.fn();
    listeners.push({ type: 'keydown', cb: globalNav, capture: false });

    render();

    const { preventDefault, stopImmediatePropagation } = dispatchEsc();

    expect(preventDefault).toHaveBeenCalled();
    expect(stopImmediatePropagation).toHaveBeenCalled();
    expect(globalNav).not.toHaveBeenCalled();
    expect(mockRouterPush).not.toHaveBeenCalled();
  });
});
