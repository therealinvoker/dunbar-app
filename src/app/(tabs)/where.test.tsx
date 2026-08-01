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
let mockPlaceCoords: {
  location: string;
  lat: number | null;
  lng: number | null;
  status: 'ok' | 'failed';
  geocodedAt: number;
}[] = [];
let mockAddedLocations: { id: string; name: string; initials: string; lat: number; lng: number }[] =
  [];
jest.mock('@/hooks/use-dunbar-data', () => ({
  useCalendarMeetups: () => mockMeetups,
  usePlaceCoords: () => mockPlaceCoords,
  usePeopleAddedLocations: () => mockAddedLocations,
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

// Coordinates used across the location fixtures.
const CANNES = { lat: 43.5528, lng: 7.0174 };
const PALAIS = { lat: 43.551, lng: 7.0177 }; // ~250 m from Cannes centre
const PARIS = { lat: 48.8566, lng: 2.3522 }; // ~700 km away

const okCoord = (location: string, coord: { lat: number; lng: number }) => ({
  location,
  lat: coord.lat,
  lng: coord.lng,
  status: 'ok' as const,
  geocodedAt: 0,
});

describe('Where ▸ place search geocode + pan', () => {
  afterEach(() => {
    mockMeetups = [];
    mockPlaceCoords = [];
    mockAddedLocations = [];
    mockGeocodeQuery.mockReset();
    mockWhereMap.props = null;
    mockWhereMap.renderCount = 0;
  });

  it('should geocode a place with no associated activity and pan the map to it', async () => {
    mockMeetups = [makeMeetup()]; // a Portland meet-up, unrelated to Cannes
    mockGeocodeQuery.mockResolvedValue(CANNES);

    const tree = render();
    await search(tree, 'Cannes');

    const props = mockWhereMap.props;

    expect(mockGeocodeQuery).toHaveBeenCalledWith('Cannes');
    expect(props?.followMarker).toMatchObject(CANNES);
    expect(props?.initialCamera?.coordinates).toEqual({
      latitude: CANNES.lat,
      longitude: CANNES.lng,
    });
    // Nothing tied to the place → the empty-place affordance, not a results list.
    expect(textContent(tree)).toContain('No meet-ups here yet');
  });

  it('should draw the searched pin as the red/active pin, rendered last (on top)', async () => {
    mockMeetups = [makeMeetup()];
    mockGeocodeQuery.mockResolvedValue(CANNES);

    const tree = render();
    await search(tree, 'Cannes');

    const markers = mockWhereMap.props?.markers ?? [];
    const last = markers[markers.length - 1];

    expect(last?.focused).toBe(true);
    expect(last).toMatchObject({ location: 'Cannes', lat: CANNES.lat, lng: CANNES.lng });
    // Every non-final marker is a plain (non-focused) pin.
    expect(markers.slice(0, -1).every((m) => m.focused !== true)).toBe(true);
  });

  it('should surface the meet-ups and people associated with a searched location', async () => {
    // Two meet-ups near Cannes (one by coordinate proximity with no "Cannes" in
    // its text, one by text) plus one far away in Paris that must be excluded.
    mockMeetups = [
      makeMeetup({
        when: Date.UTC(2026, 1, 8),
        location: 'Cannes, France',
        people: [{ id: 'p1', name: 'Alice Example', initials: 'AE' }],
      }),
      makeMeetup({
        when: Date.UTC(2026, 1, 10),
        location: 'Palais des Festivals, 06400',
        people: [{ id: 'p2', name: 'Bob Bishop', initials: 'BB' }],
      }),
      makeMeetup({
        when: Date.UTC(2026, 1, 12),
        location: 'Paris, France',
        people: [{ id: 'p3', name: 'Carol Faraway', initials: 'CF' }],
      }),
    ];
    mockPlaceCoords = [
      okCoord('Cannes, France', CANNES),
      okCoord('Palais des Festivals, 06400', PALAIS),
      okCoord('Paris, France', PARIS),
    ];
    mockGeocodeQuery.mockResolvedValue(CANNES);

    const tree = render();
    await search(tree, 'Cannes');

    const text = textContent(tree);
    const markers = mockWhereMap.props?.markers ?? [];

    // People involved at Cannes are surfaced; the Paris person is not.
    expect(text).toContain('Alice');
    expect(text).toContain('Bob');
    expect(text).not.toContain('Carol');
    // Results summary reflects the two associated meet-ups / two people.
    expect(text).toContain('2 meet-ups');
    expect(text).toContain('2 people');
    // Map shows both result pins plus the red searched pin (focused, last).
    expect(markers).toHaveLength(3);
    expect(markers[markers.length - 1]).toMatchObject({ location: 'Cannes', focused: true });
    expect(markers.filter((m) => m.focused === true)).toHaveLength(1);
  });

  it('should surface a contact added at the searched place even with no meet-up there', async () => {
    // No meet-ups anywhere near Cannes — only a manually-added contact stamped
    // with Cannes coordinates ties a person to the place.
    mockMeetups = [makeMeetup({ location: 'Portland, OR' })];
    mockAddedLocations = [{ id: 'c1', name: 'Cara Newcomer', initials: 'CN', ...CANNES }];
    mockGeocodeQuery.mockResolvedValue(CANNES);

    const tree = render();
    await search(tree, 'Cannes');

    const text = textContent(tree);

    // The added-in-Cannes contact shows up under the Cannes location search.
    expect(text).toContain('Around “');
    expect(text).toContain('Cara');
    expect(text).toContain('0 meet-ups');
    expect(text).toContain('1 person');
  });

  it('should exclude a meet-up outside the search radius from the results', async () => {
    mockMeetups = [
      makeMeetup({ location: 'Cannes, France', people: [{ id: 'p1', name: 'Alice Example', initials: 'AE' }] }),
      makeMeetup({ location: 'Paris, France', people: [{ id: 'p3', name: 'Carol Faraway', initials: 'CF' }] }),
    ];
    mockPlaceCoords = [okCoord('Cannes, France', CANNES), okCoord('Paris, France', PARIS)];
    mockGeocodeQuery.mockResolvedValue(CANNES);

    const tree = render();
    await search(tree, 'Cannes');

    const text = textContent(tree);

    expect(text).toContain('1 meet-up');
    expect(text).toContain('Alice');
    expect(text).not.toContain('Carol');
  });

  it('should keep a person-name search on the text-filter timeline (no place takeover)', async () => {
    mockMeetups = [makeMeetup({ location: 'Portland, OR' })]; // person: Alice Example
    // A person name does not geocode to a usable coordinate.
    mockGeocodeQuery.mockResolvedValue(null);

    const tree = render();
    await search(tree, 'Alice');

    const text = textContent(tree);

    expect(mockGeocodeQuery).toHaveBeenCalledWith('Alice');
    // No location-results panel and no searched map — the timeline still filters.
    expect(text).not.toContain('Around “');
    expect(text).not.toContain('No meet-ups here yet');
  });

  it('should show a "no places found" affordance when nothing geocodes or matches', async () => {
    mockMeetups = [makeMeetup()];
    mockGeocodeQuery.mockResolvedValue(null);

    const tree = render();
    await search(tree, 'Nowhereville');

    expect(mockGeocodeQuery).toHaveBeenCalledWith('Nowhereville');
    expect(textContent(tree)).toContain('No places found');
  });
});

// The debounce (ms) the screen waits before auto-flying a typed no-local-match query. Mirrors
// SEARCH_AUTOFLY_DEBOUNCE_MS in where.tsx (not exported); kept in sync here.
const AUTOFLY_DEBOUNCE_MS = 600;
const CALGARY = { lat: 51.0453, lng: -114.0581 };

describe('Where ▸ debounced auto-fly on a typed place (no submit)', () => {
  afterEach(() => {
    mockMeetups = [];
    mockPlaceCoords = [];
    mockAddedLocations = [];
    mockGeocodeQuery.mockReset();
    mockWhereMap.props = null;
    mockWhereMap.renderCount = 0;
    jest.useRealTimers();
  });

  it('should recenter the map after the debounce when a typed query has no local match', async () => {
    jest.useFakeTimers();
    mockMeetups = [makeMeetup()]; // a Portland meet-up, unrelated to Calgary
    mockGeocodeQuery.mockResolvedValue(CALGARY);

    const tree = render();
    const input = tree.root.findByType(TextInput);

    act(() => {
      input.props.onChangeText('Calgary'); // type only — never submit
    });

    // Nothing geocodes until the debounce elapses (intermediate keystrokes are skipped).
    expect(mockGeocodeQuery).not.toHaveBeenCalled();

    await act(async () => {
      jest.advanceTimersByTime(AUTOFLY_DEBOUNCE_MS);
      await Promise.resolve();
      await Promise.resolve();
    });

    const props = mockWhereMap.props;

    expect(mockGeocodeQuery).toHaveBeenCalledWith('Calgary');
    expect(props?.followMarker).toMatchObject(CALGARY);
  });

  it('should NOT auto-fly while a typed query still matches local meet-ups by text', async () => {
    jest.useFakeTimers();
    mockMeetups = [makeMeetup()]; // person "Alice Example" matches the text filter
    mockGeocodeQuery.mockResolvedValue(CALGARY);

    const tree = render();
    const input = tree.root.findByType(TextInput);

    act(() => {
      input.props.onChangeText('Alice');
    });

    await act(async () => {
      jest.advanceTimersByTime(AUTOFLY_DEBOUNCE_MS);
      await Promise.resolve();
    });

    // A text match keeps the timeline; the map is never geocoded on keystrokes.
    expect(mockGeocodeQuery).not.toHaveBeenCalled();
  });
});
