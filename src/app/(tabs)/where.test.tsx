/// <reference types="jest" />
import { TextInput } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import type { WhereMapProps } from '@/components/WhereMap/WhereMap';
import type { Meetup } from '@/lib/where-timeline';

import Where from './where';

// The theme + repository reach through to the SQLite-backed db, which has no
// native binding under Jest. Stub it to the no-db path (built-in circles/theme).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('@/data/repository', () => ({
  CAL_CONNECTED_SETTING_KEY: 'cal_connected',
  getSettingSync: () => undefined,
  setSetting: jest.fn(),
}));

// The first-run scrubber hint pulls in reanimated timing internals; force it off
// so the timeline renders without the demo overlay (its own test covers it).
jest.mock('@/lib/where-slider-hint', () => ({
  shouldShowWhereSliderHint: () => false,
  WHERE_SLIDER_HINT_FLAG_KEY: 'where_slider_hint_seen',
}));

// Drive the Where data hooks from each test.
let mockMeetups: Meetup[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({
  useCalendarMeetups: () => mockMeetups,
  usePlaceCoords: () => [],
  useSetting: () => undefined,
}));

// Forward geocoder for the place search — resolved per test.
const mockGeocodeQuery = jest.fn<Promise<{ lat: number; lng: number } | null>, [string]>();
jest.mock('@/lib/geocode-places', () => ({
  requestGeocode: jest.fn(),
  geocodeQuery: (q: string) => mockGeocodeQuery(q),
}));

// Capture the props the map receives so we can assert the camera pans to the
// geocoded coordinates (the app moves the camera via these props → the map ref's
// setCameraPosition; a stub view lets us assert the coords without native MapKit).
const mockWhereMap = { props: null as WhereMapProps | null, renderCount: 0 };
jest.mock('@/components/WhereMap/WhereMap', () => {
  const React = require('react');
  const RN = require('react-native');
  const WhereMap = (props: WhereMapProps) => {
    mockWhereMap.props = props;
    mockWhereMap.renderCount += 1;
    return React.createElement(RN.View, { testID: 'where-map' });
  };
  return {
    __esModule: true,
    WhereMap,
    isWhereMapAvailable: () => true,
    whereMapWrapStyle: () => ({}),
  };
});

// expo-router: run focus effects as plain mount effects; router push is a no-op.
jest.mock('expo-router', () => {
  const React = require('react');
  return {
    useFocusEffect: (cb: () => void | (() => void)) => {
      React.useEffect(() => cb(), [cb]);
    },
    useRouter: () => ({ push: jest.fn() }),
  };
});

jest.mock('expo-screen-orientation', () => ({
  lockAsync: jest.fn(),
  OrientationLock: { ALL: 'all', PORTRAIT_UP: 'portrait' },
}));

// No worklets runtime under Jest — stub the reanimated surface the screen touches.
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

// react-native-svg has no native backing under Jest — render its primitives as views.
jest.mock('react-native-svg', () => {
  const RN = require('react-native');
  return { __esModule: true, default: RN.View, Svg: RN.View, Circle: RN.View, Line: RN.View };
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
        <Where />
      </SafeAreaProvider>,
    );
  });
  return tree;
}

/** Flush microtasks (the awaited geocode) plus the resulting state update. */
async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const makeMeetup = (over: Partial<Meetup> = {}): Meetup => ({
  when: Date.UTC(2026, 1, 8),
  location: 'Portland, OR',
  titles: ['Coffee'],
  descriptions: [],
  people: [{ id: 'p1', name: 'Alice Example', initials: 'AE' }],
  ...over,
});

/** Type a query into the search box, then submit it (returns after the flush). */
async function search(
  tree: TestRenderer.ReactTestRenderer,
  query: string,
): Promise<void> {
  const input = tree.root.findByType(TextInput);
  act(() => {
    input.props.onChangeText(query);
  });
  act(() => {
    input.props.onSubmitEditing();
  });
  await flush();
}

/** Collect every rendered string in the tree, for empty-state assertions. */
function textContent(tree: TestRenderer.ReactTestRenderer): string {
  return JSON.stringify(tree.toJSON());
}

describe('Where ▸ place search geocode + pan', () => {
  afterEach(() => {
    mockMeetups = [];
    mockGeocodeQuery.mockReset();
    mockWhereMap.props = null;
    mockWhereMap.renderCount = 0;
  });

  it('should geocode a place that matches no meet-up and pan the map to it', async () => {
    mockMeetups = [makeMeetup()];
    mockGeocodeQuery.mockResolvedValue({ lat: 43.5528, lng: 7.0174 });

    const tree = render();
    await search(tree, 'Cannes');

    const props = mockWhereMap.props;

    expect(mockGeocodeQuery).toHaveBeenCalledWith('Cannes');
    expect(props?.followMarker).toMatchObject({ lat: 43.5528, lng: 7.0174 });
    expect(props?.initialCamera?.coordinates).toEqual({ latitude: 43.5528, longitude: 7.0174 });
  });

  it('should draw the searched pin as the red/active pin, rendered last (on top)', async () => {
    mockMeetups = [makeMeetup()];
    mockGeocodeQuery.mockResolvedValue({ lat: 43.5528, lng: 7.0174 });

    const tree = render();
    await search(tree, 'Cannes');

    const markers = mockWhereMap.props?.markers ?? [];
    const last = markers[markers.length - 1];

    expect(markers).toHaveLength(1);
    expect(last?.focused).toBe(true);
    expect(last).toMatchObject({ location: 'Cannes', lat: 43.5528, lng: 7.0174 });
  });

  it('should NOT geocode when the query matches an existing meet-up place', async () => {
    mockMeetups = [makeMeetup({ location: 'Portland, OR' })];

    const tree = render();
    await search(tree, 'Portland');

    expect(mockGeocodeQuery).not.toHaveBeenCalled();
    // No searched-place map — the filtered timeline handles the match.
    expect(mockWhereMap.props?.markers.some((m) => m.location === 'Portland')).not.toBe(true);
  });

  it('should show a "no places found" affordance when the geocoder returns nothing', async () => {
    mockMeetups = [makeMeetup()];
    mockGeocodeQuery.mockResolvedValue(null);

    const tree = render();
    await search(tree, 'Nowhereville');

    expect(mockGeocodeQuery).toHaveBeenCalledWith('Nowhereville');
    expect(mockWhereMap.props).toBeNull();
    expect(textContent(tree)).toContain('No places found');
  });
});
