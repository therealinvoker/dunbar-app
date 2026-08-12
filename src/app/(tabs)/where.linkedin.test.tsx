/// <reference types="jest" />
import { InteractionManager, StyleSheet } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { Meetup } from '@/lib/where-timeline';

import Where from './where';

// The desktop "Friends here" rail (and its LinkedIn CTA) only render on the
// Electron desktop shell, so force `isDesktopShell()` on for this whole file.
jest.mock('@/lib/desktop-shell', () => ({
  isDesktopShell: () => true,
  desktopRailInset: () => 64,
}));

// Capture the LinkedIn bridge calls: auth resolves "already signed in", and the
// geo search resolves a benign summary. `linkedinGeoSearch` is the assertion
// target — it receives the RESOLVED city term the CTA decided to search.
const mockLinkedinAuthOpen = jest.fn(async () => ({ ok: true, authenticated: true }));
const mockLinkedinGeoSearch = jest.fn(async (place: string) => ({
  ok: true as const,
  searched: place,
  enriched: 0,
}));
jest.mock('@/lib/linkedin-geo-bridge', () => ({
  linkedinAuthOpen: () => mockLinkedinAuthOpen(),
  linkedinGeoSearch: (place: string) => mockLinkedinGeoSearch(place),
}));

// Toasts: spy so we can assert the CTA never silently no-ops (error toast) when a
// city resolves, and DOES prompt when nothing resolves.
const mockShowErrorToast = jest.fn();
const mockShowSuccessToast = jest.fn();
const mockShowInfoPill = jest.fn();
jest.mock('@/hooks/use-success-toast', () => ({
  showErrorToast: (m: string) => mockShowErrorToast(m),
  showSuccessToast: (m: string) => mockShowSuccessToast(m),
  showInfoPill: (m: string) => mockShowInfoPill(m),
}));
jest.mock('@/hooks/use-undo-toast', () => ({ showUndoToast: jest.fn() }));

// City-resolution hooks are driven per test.
let mockViewportCities: string[] = [];
let mockLargestCity: string | undefined;
let mockFocusedCity: string | null = null;
// Optional COORDINATE-AWARE reverse-geocode: when set, `useFocusedCity(coord)`
// resolves per coordinate (so the viewport center and the focused pin can resolve
// to DIFFERENT cities — e.g. an electoral-area center → no city, the pin → its
// enclosing town). When null, every call returns `mockFocusedCity` (the simple path).
let mockCityResolver:
  | ((coord: { lat: number; lng: number } | null | undefined) => string | null)
  | null = null;
jest.mock('@/hooks/use-viewport-cities', () => ({
  useViewportCities: () => mockViewportCities,
}));
jest.mock('@/hooks/use-largest-city', () => ({
  useLargestCity: () => mockLargestCity,
}));
jest.mock('@/hooks/use-focused-city', () => ({
  useFocusedCity: (coord: { lat: number; lng: number } | null | undefined) => ({
    city: mockCityResolver ? mockCityResolver(coord) : mockFocusedCity,
    region: null,
    candidates: [],
  }),
}));
jest.mock('@/lib/viewport-cities', () => ({
  IN_THIS_AREA_LABEL: 'In this area',
  viewportCityLabel: () => mockViewportCities[0],
}));
// The in-view friends + their DOMINANT city are driven per test: `mockDominantCity`
// is the plurality home city of the friends currently in view (the strongest enrich
// signal), and `mockFriendsHerePeople` backs the roster / the "N in view" count.
let mockDominantCity: string | undefined;
let mockFriendsHerePeople: { id: string; name: string; initials: string }[] = [];
// Capture the args Where passes to `useFriendsHere` so we can assert the roster
// city signal (the 5th arg) that now drives roster population from the resolved city.
let mockFriendsHereArgs: unknown[] = [];
jest.mock('@/hooks/use-friends-here', () => ({
  useFriendsHere: (...args: unknown[]) => {
    mockFriendsHereArgs = args;
    return {
      people: mockFriendsHerePeople,
      knownHomeCount: 5,
      guessedIds: new Set<string>(),
      dominantCity: mockDominantCity,
    };
  },
}));

// Where data + platform glue stubs (mirrors where.test.tsx).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));
jest.mock('@/data/repository', () => ({
  CAL_CONNECTED_SETTING_KEY: 'cal_connected',
  getSettingSync: () => undefined,
  setSetting: jest.fn(),
  addLocationTagToPeople: jest.fn(async () => []),
  groupPeopleAs: jest.fn(async () => null),
  removeLocationTagFromPeople: jest.fn(),
  removePersonFromGroupCircle: jest.fn(),
}));

let mockMeetups: Meetup[] = [];
// Cached geocodes so a meet-up location can resolve to a real PIN coordinate
// (drives `focusedCoord`, which the pin reverse-geocode reads).
let mockPlaceCoords: {
  location: string;
  lat: number;
  lng: number;
  status: 'ok' | 'failed';
  geocodedAt: number;
}[] = [];
jest.mock('@/hooks/use-dunbar-data', () => ({
  useCalendarMeetups: () => mockMeetups,
  useCalendarMeetupsWithStatus: () => ({ value: mockMeetups, loading: false }),
  usePlaceCoords: () => mockPlaceCoords,
  usePeopleAddedLocations: () => [],
  useSetting: () => undefined,
}));

jest.mock('@/lib/geocode-places', () => ({ requestGeocode: jest.fn(), geocodeQuery: jest.fn() }));

jest.mock('@/lib/where-slider-hint', () => ({
  shouldShowWhereSliderHint: () => false,
  WHERE_SLIDER_HINT_FLAG_KEY: 'where_slider_hint_seen',
}));

// When `mockViewport` is set, the stubbed map emits it through `onViewportChange`
// (as the real WhereMap does on pan/zoom), so the rail resolves its city from the
// viewport CENTER rather than the pre-viewport pin. Left null in most tests.
let mockViewport: {
  bounds: { west: number; south: number; east: number; north: number };
  center: { lat: number; lng: number };
  zoom: number;
} | null = null;
// The map mirrors its `followMarker` prop onto the rendered node so a test can read
// it back from its OWN tree (avoiding cross-tree pollution from other still-mounted
// TestRenderer trees). The real WhereMap flies the camera whenever this prop's
// IDENTITY changes; a stable identity across a re-render means the camera stays put.
jest.mock('@/components/WhereMap/WhereMap', () => {
  const React = require('react');
  const RN = require('react-native');
  return {
    __esModule: true,
    WhereMap: (props: { onViewportChange?: (v: unknown) => void; followMarker?: unknown }) => {
      React.useEffect(() => {
        if (props.onViewportChange && mockViewport) props.onViewportChange(mockViewport);
      }, [props.onViewportChange]);
      return React.createElement(RN.View, { testID: 'where-map', followMarker: props.followMarker });
    },
    isWhereMapAvailable: () => true,
    whereMapWrapStyle: () => ({}),
  };
});

jest.mock('expo-router', () => {
  const React = require('react');
  return {
    useFocusEffect: (cb: () => void | (() => void)) => {
      React.useEffect(() => cb(), [cb]);
    },
    useRouter: () => ({ push: jest.fn() }),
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

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** Find the LinkedIn "Find friends…" CTA by its accessibility-label prefix. */
function linkedinCta(tree: TestRenderer.ReactTestRenderer): ReactTestInstance | undefined {
  return tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('Find friends') &&
      typeof n.props.onPress === 'function',
  )[0];
}

/**
 * The rail HEADER city text. It renders EXACTLY the resolved city name (or the
 * neutral "This area"); the CTA / group buttons embed the city in longer strings
 * ("Find friends in Vancouver on", "Create a Vancouver circle"), so an exact-string
 * match isolates the header Title.
 */
function railHeaderCity(tree: TestRenderer.ReactTestRenderer): string | undefined {
  const candidates = ['Whistler', 'Vancouver', 'Squamish', 'In this area', 'This area'];
  const node = tree.root.findAll(
    (n) => typeof n.props.children === 'string' && candidates.includes(n.props.children),
  )[0];
  return node?.props.children as string | undefined;
}

const makeMeetup = (over: Partial<Meetup> = {}): Meetup => ({
  when: Date.UTC(2026, 1, 8),
  location: 'Portland, OR',
  titles: ['Coffee'],
  descriptions: [],
  people: [{ id: 'p1', name: 'Alice Example', initials: 'AE' }],
  ...over,
});

// The Where map now mounts one frame late (after interactions settle) so
// `expo-maps`' first-init stays off the tab's mount path — see `DeferredWhereMap`.
// Run that deferral SYNCHRONOUSLY here so the stubbed map (which emits the
// viewport these rail tests drive off of) is mounted by the time each test acts.
beforeEach(() => {
  jest
    .spyOn(InteractionManager, 'runAfterInteractions')
    .mockImplementation((task) => {
      if (typeof task === 'function') task();
      else if (task && typeof task.gen === 'function') void task.gen();
      return { then: () => Promise.resolve(), done: () => {}, cancel: () => {} } as never;
    });
});

describe('Where ▸ LinkedIn "Find friends in this area" CTA', () => {
  afterEach(() => {
    mockMeetups = [];
    mockViewportCities = [];
    mockLargestCity = undefined;
    mockFocusedCity = null;
    mockCityResolver = null;
    mockPlaceCoords = [];
    mockViewport = null;
    mockDominantCity = undefined;
    mockFriendsHerePeople = [];
    mockFriendsHereArgs = [];
    mockLinkedinAuthOpen.mockClear();
    mockLinkedinGeoSearch.mockClear();
    mockShowErrorToast.mockClear();
    mockShowSuccessToast.mockClear();
    mockShowInfoPill.mockClear();
  });

  it('should render an enabled, pressable CTA that names the resolved city', () => {
    mockMeetups = [makeMeetup()];
    mockFocusedCity = 'Vancouver';

    const tree = render();
    const cta = linkedinCta(tree);

    expect(cta).toBeDefined();
    expect(cta?.props.accessibilityLabel).toBe('Find friends in Vancouver on LinkedIn');
    expect(cta?.props.disabled).toBe(false);
  });

  it('should search the resolved city on LinkedIn when pressed (never a silent no-op)', async () => {
    mockMeetups = [makeMeetup()];
    mockFocusedCity = 'Vancouver';

    const tree = render();

    await act(async () => {
      linkedinCta(tree)?.props.onPress();
    });
    await flush();

    const searchCalls = mockLinkedinGeoSearch.mock.calls;

    expect(searchCalls).toEqual([['Vancouver']]);
    expect(mockShowErrorToast).not.toHaveBeenCalled();
  });

  it('should target the LARGEST city (not the center town) when the viewport spans several cities', async () => {
    mockMeetups = [makeMeetup({ location: 'Whistler, BC' })];
    // Zoomed out over Whistler + Vancouver; the center town is Whistler but the
    // largest metro in view is Vancouver.
    mockViewportCities = ['Whistler', 'Vancouver'];
    mockLargestCity = 'Vancouver';
    mockFocusedCity = 'Whistler';

    const tree = render();
    const cta = linkedinCta(tree);

    // The DISPLAY label stays neutral over a multi-city viewport…
    expect(cta?.props.accessibilityLabel).toBe('Find friends in this area on LinkedIn');

    await act(async () => {
      cta?.props.onPress();
    });
    await flush();

    // …but the geo search still targets the biggest metro, not Whistler.
    expect(mockLinkedinGeoSearch.mock.calls).toEqual([['Vancouver']]);
  });

  it('should resolve to the DOMINANT in-view friends city when the viewport center resolves to nothing', async () => {
    // The reported Vancouver bug: the map is centered over Burrard Inlet (water),
    // so the center reverse-geocodes to NOTHING and the bounds grid named no
    // municipality — but the rail already knows the in-view friends are dominantly
    // in Vancouver. That plurality city is what the CTA searches.
    mockMeetups = [makeMeetup({ location: 'Some Waterfront Venue' })];
    mockViewportCities = [];
    mockLargestCity = undefined;
    mockFocusedCity = null; // center over water → no city
    mockDominantCity = 'Vancouver'; // 223 in-view friends, dominantly Vancouver
    mockFriendsHerePeople = [{ id: 'p1', name: 'Alice Example', initials: 'AE' }];

    const tree = render();
    const cta = linkedinCta(tree);

    expect(cta).toBeDefined();

    await act(async () => {
      cta?.props.onPress();
    });
    await flush();

    expect(mockLinkedinGeoSearch.mock.calls).toEqual([['Vancouver']]);
    expect(mockShowInfoPill).not.toHaveBeenCalled();
    expect(mockShowErrorToast).not.toHaveBeenCalled();
  });

  it('should resolve to the focused event\u2019s STRUCTURED-address city when nothing else resolves', async () => {
    // No in-view friends and the center/pin reverse-geocode to nothing, but the
    // focused event's own address names the city. The parser extracts "Vancouver"
    // from the address and skips the venue/street lines — never sending them.
    mockMeetups = [
      makeMeetup({ location: 'Vogue Theatre, 918 Granville St, Vancouver, BC V6Z 1L2, Canada' }),
    ];
    mockViewportCities = [];
    mockLargestCity = undefined;
    mockFocusedCity = null;
    mockDominantCity = undefined; // no friends in view

    const tree = render();
    const cta = linkedinCta(tree);

    await act(async () => {
      cta?.props.onPress();
    });
    await flush();

    // Only the CITY component is searched — never the "Vogue Theatre"/street line.
    expect(mockLinkedinGeoSearch.mock.calls).toEqual([['Vancouver']]);
    expect(mockShowErrorToast).not.toHaveBeenCalled();
  });

  it('should NOT send the selected event venue/address to LinkedIn — it prompts instead', async () => {
    // The reported bug: zoomed onto a venue whose area reverse-geocodes to NO
    // municipality (an electoral area), with the event card showing a street
    // address. The CTA must not pass that venue string to LinkedIn (it can't be
    // resolved to a geo URN) — it prompts the user to pan/zoom to a city.
    mockMeetups = [makeMeetup({ location: "8999B Trudy's Landing" })];
    mockViewportCities = [];
    mockLargestCity = undefined;
    mockFocusedCity = null;

    const tree = render();
    const cta = linkedinCta(tree);

    // The rail is up (there's a focused location) and the CTA reads neutral copy.
    expect(cta).toBeDefined();
    expect(cta?.props.accessibilityLabel).toBe('Find friends in this area on LinkedIn');

    await act(async () => {
      cta?.props.onPress();
    });
    await flush();

    // The venue address is NEVER sent to LinkedIn; the user gets NEUTRAL guidance
    // (an Info pill), never an error toast — panning to a city isn't a failure.
    expect(mockLinkedinGeoSearch).not.toHaveBeenCalled();
    expect(mockShowInfoPill).toHaveBeenCalledWith(
      'Pan or zoom to a city to find friends on LinkedIn.',
    );
    expect(mockShowErrorToast).not.toHaveBeenCalled();
  });

  it('should target the focused event\u2019s enclosing town when the viewport center resolves no city', async () => {
    // Real geography (verified against BigDataCloud): the event pin ("Trudys
    // Landing") sits inside the Resort Municipality of Whistler, but the wider
    // viewport is centered NORTH over the Squamish-Lillooet electoral area, which
    // has no town — and the sample grid missed the small Whistler polygon, so the
    // viewport names NO city. The CTA must still resolve UPWARD to the pin's
    // enclosing town, "Whistler" (a real place LinkedIn can geo-resolve), instead
    // of prompting or sending the raw venue string.
    const pin = { lat: 50.1525, lng: -122.9491 }; // Trudys Landing → Whistler
    const center = { lat: 50.3, lng: -122.8 }; // electoral area → no city
    mockMeetups = [makeMeetup({ location: 'Trudys Landing' })];
    mockPlaceCoords = [
      { location: 'Trudys Landing', lat: pin.lat, lng: pin.lng, status: 'ok', geocodedAt: 0 },
    ];
    mockViewportCities = []; // the sparse sample grid missed the municipality
    mockLargestCity = undefined;
    mockViewport = {
      bounds: { west: -123.2, south: 50.0, east: -122.5, north: 50.6 },
      center,
      zoom: 9,
    };
    // Coordinate-aware reverse geocode: the electoral-area center → no city; the
    // pin → its enclosing resort municipality.
    mockCityResolver = (coord) => {
      if (!coord) return null;
      return Math.abs(coord.lat - pin.lat) < 1e-6 ? 'Whistler' : null;
    };

    const tree = render();
    const cta = linkedinCta(tree);

    expect(cta).toBeDefined();

    await act(async () => {
      cta?.props.onPress();
    });
    await flush();

    // The pin's enclosing town is searched — no prompt, and never the venue string.
    expect(mockLinkedinGeoSearch.mock.calls).toEqual([['Whistler']]);
    expect(mockShowErrorToast).not.toHaveBeenCalled();
  });

  it('should search the DISPLAYED city (Vancouver) and NOT move the camera when clicked with a Whistler event focused but panned out of view', async () => {
    // The reported two-part bug: panned to a Vancouver viewport (header/CTA read
    // "Vancouver") while Rick Alder's Whistler AGM stays focused with its pin
    // OFF-SCREEN. (1) The click must search the SAME city the label shows —
    // Vancouver — never the focused event's Whistler. (2) The click must not move
    // the camera: a friend-data refresh (what `bumpVersion()` triggers after the
    // enrich) rebuilds the markers array with a fresh — but coordinate-identical —
    // focused pin, and that must NOT churn the map's follow-target, so WhereMap's
    // follow-camera effect can't re-fire and yank the map back onto the event.
    const pin = { lat: 50.1525, lng: -122.9491 }; // Whistler event pin (off-screen)
    mockMeetups = [makeMeetup({ location: 'Trudys Landing' })];
    mockPlaceCoords = [
      { location: 'Trudys Landing', lat: pin.lat, lng: pin.lng, status: 'ok', geocodedAt: 0 },
    ];
    mockViewportCities = ['Vancouver'];
    mockFocusedCity = 'Vancouver';
    mockViewport = {
      bounds: { west: -123.3, south: 49.2, east: -122.9, north: 49.45 }, // excludes the Whistler pin
      center: { lat: 49.28, lng: -123.12 },
      zoom: 11,
    };

    const tree = render();
    // Read the follow-target the map currently holds, from THIS tree only.
    const currentFollow = (): unknown =>
      tree.root.findAll((n) => n.props.testID === 'where-map').pop()?.props.followMarker;
    const followBefore = currentFollow();
    // A friend-data refresh (what `bumpVersion()` triggers after the enrich):
    // same focused pin, brand-new array/object identities.
    mockPlaceCoords = [
      { location: 'Trudys Landing', lat: pin.lat, lng: pin.lng, status: 'ok', geocodedAt: 0 },
    ];

    await act(async () => {
      linkedinCta(tree)?.props.onPress();
    });
    await flush();

    expect(followBefore).toBeDefined();
    // Part 2: the click searches the DISPLAYED city (Vancouver), never the event's Whistler.
    expect(mockLinkedinGeoSearch.mock.calls).toEqual([['Vancouver']]);
    // Part 1: the follow-target identity is UNCHANGED across the click, so WhereMap's
    // follow-camera effect can't re-fire and yank the map back onto the focused event.
    expect(currentFollow()).toBe(followBefore);
  });
});

describe('Where ▸ "Friends here" roster city signal', () => {
  afterEach(() => {
    mockMeetups = [];
    mockViewportCities = [];
    mockLargestCity = undefined;
    mockFocusedCity = null;
    mockCityResolver = null;
    mockPlaceCoords = [];
    mockViewport = null;
    mockDominantCity = undefined;
    mockFriendsHerePeople = [];
    mockFriendsHereArgs = [];
  });

  it('should feed the RESOLVED city to the rail so the roster lists that city, not just viewport pins', () => {
    // Zoomed onto "Trudy's Landing"; the viewport center rolls up to the Whistler
    // municipality (header shows "Whistler"). That resolved city — the 5th arg to
    // useFriendsHere — is what now populates the roster with Whistler's residents.
    mockMeetups = [makeMeetup({ location: 'Trudys Landing' })];
    mockViewportCities = [];
    mockFocusedCity = 'Whistler';

    render();

    expect(mockFriendsHereArgs[4]).toBe('Whistler');
  });

  it('should recover the enclosing PINNED town as the roster city when the center resolves no city', () => {
    // Electoral-area center (no city) with the focused event's pin inside Whistler:
    // the roster city recovers upward to "Whistler" (same as the LinkedIn CTA).
    const pin = { lat: 50.1525, lng: -122.9491 };
    const center = { lat: 50.3, lng: -122.8 };
    mockMeetups = [makeMeetup({ location: 'Trudys Landing' })];
    mockPlaceCoords = [
      { location: 'Trudys Landing', lat: pin.lat, lng: pin.lng, status: 'ok', geocodedAt: 0 },
    ];
    mockViewportCities = [];
    mockViewport = {
      bounds: { west: -123.2, south: 50.0, east: -122.5, north: 50.6 },
      center,
      zoom: 9,
    };
    mockCityResolver = (coord) => {
      if (!coord) return null;
      return Math.abs(coord.lat - pin.lat) < 1e-6 ? 'Whistler' : null;
    };

    render();

    expect(mockFriendsHereArgs[4]).toBe('Whistler');
  });

  it('should pass NO resolved city (strict-viewport fallback) when nothing resolves to a city', () => {
    // A venue whose area reverse-geocodes to no municipality and whose address has
    // no parseable city: no single city resolves, so the rail keeps its strict
    // viewport-pin roster (undefined roster city).
    mockMeetups = [makeMeetup({ location: "8999B Trudy's Landing" })];
    mockViewportCities = [];
    mockFocusedCity = null;

    render();

    expect(mockFriendsHereArgs[4]).toBeUndefined();
  });

  it('should pass NO resolved city over a MULTI-city viewport (ambiguous zoom keeps viewport roster)', () => {
    // The viewport spans several municipalities → no single city to name the
    // roster after, so it must stay strictly viewport-driven.
    mockMeetups = [makeMeetup({ location: 'Whistler, BC' })];
    mockViewportCities = ['Whistler', 'Vancouver'];
    mockLargestCity = 'Vancouver';
    mockFocusedCity = 'Whistler';

    render();

    expect(mockFriendsHereArgs[4]).toBeUndefined();
  });

  it('should STOP anchoring the focused event’s city once its pin is panned OUT of view (no Whistler union on a Vancouver viewport)', () => {
    // The reported regression: Rick Alder’s AGM stays focused (pin in Whistler)
    // while the user pans to Vancouver, whose center is over water so it resolves
    // no city and the sample grid names none. BEFORE the fix the roster city fell
    // back to the event’s pinned town ("Whistler"), unioning Whistler friends onto
    // the Vancouver roster and leaving the header on "Whistler". Now the event pin
    // is OUTSIDE the viewport, so it no longer anchors the city: strict Vancouver
    // viewport roster (no resolved city) and a neutral header.
    const pin = { lat: 50.1525, lng: -122.9491 }; // Whistler (Trudy's Landing)
    const center = { lat: 49.28, lng: -123.12 }; // over English Bay → no city
    mockMeetups = [makeMeetup({ location: 'Trudys Landing' })];
    mockPlaceCoords = [
      { location: 'Trudys Landing', lat: pin.lat, lng: pin.lng, status: 'ok', geocodedAt: 0 },
    ];
    mockViewportCities = [];
    mockViewport = {
      bounds: { west: -123.3, south: 49.2, east: -122.9, north: 49.45 }, // excludes the Whistler pin
      center,
      zoom: 11,
    };
    // Only the pin reverse-geocodes to a city; the Vancouver-over-water center does not.
    mockCityResolver = (coord) => {
      if (!coord) return null;
      return Math.abs(coord.lat - pin.lat) < 1e-6 ? 'Whistler' : null;
    };

    const tree = render();

    expect(mockFriendsHereArgs[4]).toBeUndefined();
    expect(railHeaderCity(tree)).toBe('This area');
  });

  it('should follow the VIEWPORT (Vancouver) for header AND roster when a Whistler event is focused but panned out of view', () => {
    // Panned to a Vancouver viewport that resolves its own city while the sticky
    // Whistler event stays focused: both the header and the roster city must be
    // Vancouver, never the out-of-view event's Whistler.
    const pin = { lat: 50.1525, lng: -122.9491 }; // Whistler event pin (off-screen)
    mockMeetups = [makeMeetup({ location: 'Trudys Landing' })];
    mockPlaceCoords = [
      { location: 'Trudys Landing', lat: pin.lat, lng: pin.lng, status: 'ok', geocodedAt: 0 },
    ];
    mockViewportCities = ['Vancouver'];
    mockFocusedCity = 'Vancouver';
    mockViewport = {
      bounds: { west: -123.3, south: 49.2, east: -122.9, north: 49.45 }, // excludes the Whistler pin
      center: { lat: 49.28, lng: -123.12 },
      zoom: 11,
    };

    const tree = render();

    expect(railHeaderCity(tree)).toBe('Vancouver');
    expect(mockFriendsHereArgs[4]).toBe('Vancouver');
  });

  it('should follow the DOMINANT on-screen city (Squamish), not a barely-visible event town (Whistler)', () => {
    // The reported Squamish regression: the map is centered over Squamish while the
    // focused Whistler event pin is only just inside the TOP edge. The sparse sample
    // grid happened to name only "Whistler" (the corridor / Squamish town went
    // unsampled) and the electoral CENTER resolves to no city — but the friends
    // actually on screen are dominantly in Squamish. The dominant in-view friend
    // municipality must win over BOTH the sparse-grid single city AND the framed
    // event town, so header + roster read Squamish with no Whistler friends pulled in.
    const pin = { lat: 50.1163, lng: -122.9574 }; // Whistler event pin, near the top edge
    mockMeetups = [makeMeetup({ location: 'Trudys Landing' })];
    mockPlaceCoords = [
      { location: 'Trudys Landing', lat: pin.lat, lng: pin.lng, status: 'ok', geocodedAt: 0 },
    ];
    mockViewport = {
      bounds: { west: -123.2, south: 49.68, east: -122.85, north: 50.15 }, // pin just inside the top
      center: { lat: 49.9, lng: -123.0 },
      zoom: 10,
    };
    mockViewportCities = ['Whistler']; // sparse-grid fluke — only Whistler resolved
    // The electoral center → no city; only the pin reverse-geocodes (to Whistler).
    mockCityResolver = (coord) => {
      if (!coord) return null;
      return Math.abs(coord.lat - pin.lat) < 1e-6 ? 'Whistler' : null;
    };
    mockDominantCity = 'Squamish'; // the on-screen friends are dominantly in Squamish

    const tree = render();

    expect(railHeaderCity(tree)).toBe('Squamish');
    expect(mockFriendsHereArgs[4]).toBe('Squamish');
  });

  it('should still resolve the focused event’s town when its pin IS within the viewport (event framed)', () => {
    // Screenshot 1 / event-in-view: the viewport frames the Whistler event whose
    // center resolves no city; because the pin is inside the bounds it may still
    // anchor "Whistler" so the roster lists Whistler's residents.
    const pin = { lat: 50.1163, lng: -122.9574 }; // Whistler
    mockMeetups = [makeMeetup({ location: 'Trudys Landing' })];
    mockPlaceCoords = [
      { location: 'Trudys Landing', lat: pin.lat, lng: pin.lng, status: 'ok', geocodedAt: 0 },
    ];
    mockViewportCities = [];
    mockViewport = {
      bounds: { west: -123.2, south: 50.05, east: -122.8, north: 50.2 }, // contains the pin
      center: { lat: 50.13, lng: -122.95 },
      zoom: 12,
    };
    // The framed center is an electoral tract (no city); only the pin resolves.
    mockCityResolver = (coord) => {
      if (!coord) return null;
      return Math.abs(coord.lat - pin.lat) < 1e-6 ? 'Whistler' : null;
    };

    render();

    expect(mockFriendsHereArgs[4]).toBe('Whistler');
  });
});

// The desktop "Friends here" right rail's on-screen width (px). Mirrors the
// non-exported FRIENDS_RAIL_WIDTH in where.tsx; used to isolate the rail's root
// View (uniquely `position:'absolute'` at this width) from every other surface.
const FRIENDS_RAIL_WIDTH = 320;

describe('Where ▸ side rail transparency', () => {
  afterEach(() => {
    mockMeetups = [];
    mockViewportCities = [];
    mockLargestCity = undefined;
    mockFocusedCity = null;
    mockCityResolver = null;
    mockPlaceCoords = [];
    mockViewport = null;
    mockDominantCity = undefined;
    mockFriendsHerePeople = [];
    mockFriendsHereArgs = [];
  });

  it('should render the "Friends here" rail background at 0.8 alpha (20% transparent)', () => {
    // The rail's SURFACE is softened to 0.8 alpha via `withAlpha(c.surface, 0.8)`
    // so the map reads faintly through it (rail content stays fully opaque). The
    // rail root is the only absolutely-positioned View at the rail width, so we
    // isolate it by that and assert the resolved backgroundColor's alpha.
    mockMeetups = [makeMeetup()];
    mockFocusedCity = 'Vancouver';

    const tree = render();
    const rail = tree.root.find((n) => {
      const flat = StyleSheet.flatten(n.props?.style) as
        | { width?: number; position?: string; backgroundColor?: string }
        | undefined;
      return !!flat && flat.width === FRIENDS_RAIL_WIDTH && flat.position === 'absolute';
    });
    const flat = StyleSheet.flatten(rail.props.style) as { backgroundColor?: string };

    // withAlpha emits `rgba(r, g, b, 0.8)` — assert the 0.8 alpha (20% transparent).
    expect(flat.backgroundColor).toMatch(/^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0\.8\)$/);
  });
});
