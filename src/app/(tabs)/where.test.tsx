/// <reference types="jest" />
import { Platform, StyleSheet, TextInput } from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import { Avatar } from '@/components/Avatar';
import type { WhereMapProps } from '@/components/WhereMap/WhereMap';
import { getSettingSync, setSetting } from '@/data/repository';
import type { Meetup } from '@/lib/where-timeline';

import Where from './where';

// The theme + repository reach through to the SQLite-backed db, which has no
// native binding under Jest. Stub it to the no-db path (built-in circles/theme).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

jest.mock('@/data/repository', () => ({
  CAL_CONNECTED_SETTING_KEY: 'cal_connected',
  getSettingSync: jest.fn(() => undefined),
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

// Typed handles on the mocked settings helpers so persistence can be driven and
// asserted per test. Mirrors the (non-exported) constant key in where.tsx.
const mockGetSettingSync = getSettingSync as jest.Mock;
const mockSetSetting = setSetting as jest.Mock;
const CARD_COLLAPSED_SETTING_KEY = 'where_event_digest_collapsed';

// Jest runs as mobile (`Platform.OS === 'ios'`), where the first-run digest
// default is now COLLAPSED. Most suites intend to start from an EXPANDED card, so
// the shared setup returns an explicit saved '0' FOR THE DIGEST KEY ONLY — a saved
// preference wins on every platform, so this keeps those suites expanded without
// per-test edits. Every OTHER key still returns undefined (the slider-hint and
// other reads depend on that). The first-run platform split (unset → collapsed on
// mobile, expanded on desktop/web) is covered by dedicated tests below.
beforeEach(() => {
  mockGetSettingSync.mockImplementation((key) =>
    key === CARD_COLLAPSED_SETTING_KEY ? '0' : undefined,
  );
  mockSetSetting.mockClear();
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

describe('Where ▸ attendee avatars carry the person photo', () => {
  afterEach(() => {
    mockMeetups = [];
    mockPlaceCoords = [];
    mockAddedLocations = [];
    mockGeocodeQuery.mockReset();
    mockWhereMap.props = null;
    mockWhereMap.renderCount = 0;
  });

  const PHOTO = 'data:image/png;base64,AAAA';

  it("should forward a searched-location attendee's photo to the Avatar", async () => {
    mockMeetups = [
      makeMeetup({
        location: 'Cannes, France',
        people: [{ id: 'p1', name: 'Alice Example', initials: 'AE', photoUri: PHOTO }],
      }),
    ];
    mockPlaceCoords = [okCoord('Cannes, France', CANNES)];
    mockGeocodeQuery.mockResolvedValue(CANNES);

    const tree = render();
    await search(tree, 'Cannes');

    const avatars = tree.root.findAllByType(Avatar).filter((a) => a.props.id === 'p1');
    const withPhoto = avatars.find((a) => a.props.photoUri === PHOTO);

    expect(withPhoto).toBeDefined();
  });

  it('should leave the Avatar photoUri undefined for an attendee with no photo (initials fallback)', async () => {
    mockMeetups = [
      makeMeetup({
        location: 'Cannes, France',
        people: [{ id: 'p2', name: 'Bob Bishop', initials: 'BB' }],
      }),
    ];
    mockPlaceCoords = [okCoord('Cannes, France', CANNES)];
    mockGeocodeQuery.mockResolvedValue(CANNES);

    const tree = render();
    await search(tree, 'Cannes');

    const avatars = tree.root.findAllByType(Avatar).filter((a) => a.props.id === 'p2');
    const everyPhotoUndefined = avatars.every((a) => a.props.photoUri === undefined);

    expect(avatars.length).toBeGreaterThan(0);
    expect(everyPhotoUndefined).toBe(true);
  });
});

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

// A long meet-up title that is a full URL (e.g. a Zoom join link) — the kind of
// unbroken string that, without a width cap + wrapping/clamp, would blow out the
// event-detail card/popup across the desktop corridor.
const LONG_URL_TITLE =
  'https://us02web.zoom.us/j/89123456789?pwd=aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789';
const EVENT_DETAIL_MAX_WIDTH = 640; // mirrors the (non-exported) cap in where.tsx

/** True when any node in the tree is width-bounded to the given maxWidth. */
function hasWidthBoundedNode(
  tree: TestRenderer.ReactTestRenderer,
  maxWidth: number,
): boolean {
  return tree.root.findAll((n) => {
    const flat = StyleSheet.flatten(n.props?.style) as { maxWidth?: number } | undefined;
    return !!flat && flat.maxWidth === maxWidth;
  }).length > 0;
}

describe('Where ▸ event info is inline (no separate detail view)', () => {
  afterEach(() => {
    mockMeetups = [];
    mockPlaceCoords = [];
    mockAddedLocations = [];
    mockGeocodeQuery.mockReset();
    mockWhereMap.props = null;
    mockWhereMap.renderCount = 0;
  });

  it('should show the full URL title wrapped (not clamped) inside the width-bounded card', () => {
    mockMeetups = [makeMeetup({ titles: [LONG_URL_TITLE] })];

    const tree = render();

    const urlNodes = tree.root.findAll((n) => n.props?.children === LONG_URL_TITLE);

    // The title is shown WHOLE (never clamped to a single line) so it wraps within
    // the card, rather than being ellipsized behind a "more detail" tap…
    expect(urlNodes.length).toBeGreaterThan(0);
    expect(urlNodes.every((n) => n.props.numberOfLines !== 1)).toBe(true);
    // …and the card itself is width-bounded so the unbroken URL can't stretch it.
    expect(hasWidthBoundedNode(tree, EVENT_DETAIL_MAX_WIDTH)).toBe(true);
  });

  it('should NOT open a separate detail view when the event card is tapped', () => {
    mockMeetups = [makeMeetup()];

    const tree = render();

    // The old "Show full meeting details" opener and its dismissable modal are gone
    // — there is no separate detail view to open, so tapping the card does nothing.
    const openers = tree.root.findAll(
      (n) => n.props?.accessibilityLabel === 'Show full meeting details',
    );
    const dismissers = tree.root.findAll(
      (n) => n.props?.accessibilityLabel === 'Dismiss meeting details',
    );

    expect(openers).toHaveLength(0);
    expect(dismissers).toHaveLength(0);
  });

  it('should render the full attendee list, address, and description inline (no "… and N more")', () => {
    mockMeetups = [
      makeMeetup({
        location: 'JW Marriott Parq Vancouver, 39 Smithe St, Vancouver, BC',
        descriptions: ['Meet in the lobby of the hotel'],
        people: [
          { id: 'p1', name: 'Francois Lafortune', initials: 'FL' },
          { id: 'p2', name: 'Jonathan Becker', initials: 'JB' },
        ],
      }),
    ];

    const tree = render();
    const text = textContent(tree);

    // Every attendee is listed inline on the card — not collapsed behind a summary.
    expect(text).toContain('Francois Lafortune');
    expect(text).toContain('Jonathan Becker');
    expect(text).not.toContain('and 1 more');
    // The address + description are shown inline too (all info, no detail view).
    expect(text).toContain('39 Smithe St');
    expect(text).toContain('Meet in the lobby of the hotel');
  });
});

describe('Where ▸ inline event card collapse toggle', () => {
  afterEach(() => {
    mockMeetups = [];
    mockPlaceCoords = [];
    mockAddedLocations = [];
    mockGeocodeQuery.mockReset();
    mockWhereMap.props = null;
    mockWhereMap.renderCount = 0;
  });

  // Pressable forwards `accessibilityLabel` to more than one host node, so match
  // on PRESENCE (any node) rather than an exact count.
  const findByLabel = (tree: TestRenderer.ReactTestRenderer, label: string) =>
    tree.root.findAll((n) => n.props?.accessibilityLabel === label);
  const hasLabel = (tree: TestRenderer.ReactTestRenderer, label: string): boolean =>
    findByLabel(tree, label).length > 0;

  it('should default to expanded, showing full details and a collapse affordance', () => {
    mockMeetups = [
      makeMeetup({
        titles: ['2026 LMS3889 AGM'],
        location: "8999B Trudy's Landing",
        people: [{ id: 'p1', name: 'Rick Alder', initials: 'RA' }],
      }),
    ];

    const tree = render();
    const showsCollapse = hasLabel(tree, 'Collapse event details');
    const showsExpand = hasLabel(tree, 'Expand event details');
    const text = textContent(tree);

    expect(showsCollapse).toBe(true);
    expect(showsExpand).toBe(false);
    expect(text).toContain("8999B Trudy's Landing");
    expect(text).toContain('Rick Alder');
  });

  it('should collapse to a single title row, hiding the address and attendees', () => {
    mockMeetups = [
      makeMeetup({
        titles: ['2026 LMS3889 AGM'],
        location: "8999B Trudy's Landing",
        people: [{ id: 'p1', name: 'Rick Alder', initials: 'RA' }],
      }),
    ];

    const tree = render();
    const toggle = findByLabel(tree, 'Collapse event details')[0];

    act(() => {
      toggle.props.onPress();
    });

    const text = textContent(tree);

    expect(hasLabel(tree, 'Expand event details')).toBe(true);
    expect(hasLabel(tree, 'Collapse event details')).toBe(false);
    expect(text).toContain('2026 LMS3889 AGM');
    expect(text).not.toContain("8999B Trudy's Landing");
    expect(text).not.toContain('Rick Alder');
  });

  it('should restore the full details when expanded again', () => {
    mockMeetups = [
      makeMeetup({
        titles: ['2026 LMS3889 AGM'],
        location: "8999B Trudy's Landing",
        people: [{ id: 'p1', name: 'Rick Alder', initials: 'RA' }],
      }),
    ];

    const tree = render();

    act(() => {
      findByLabel(tree, 'Collapse event details')[0].props.onPress();
    });
    act(() => {
      findByLabel(tree, 'Expand event details')[0].props.onPress();
    });

    const text = textContent(tree);

    expect(hasLabel(tree, 'Collapse event details')).toBe(true);
    expect(text).toContain("8999B Trudy's Landing");
    expect(text).toContain('Rick Alder');
  });
});

const PORTLAND = { lat: 45.5152, lng: -122.6784 };

describe('Where ▸ event card collapse preference persists across sessions', () => {
  afterEach(() => {
    mockMeetups = [];
    mockPlaceCoords = [];
    mockAddedLocations = [];
    mockGeocodeQuery.mockReset();
    mockWhereMap.props = null;
    mockWhereMap.renderCount = 0;
  });

  const findByLabel = (tree: TestRenderer.ReactTestRenderer, label: string) =>
    tree.root.findAll((n) => n.props?.accessibilityLabel === label);
  const hasLabel = (tree: TestRenderer.ReactTestRenderer, label: string): boolean =>
    findByLabel(tree, label).length > 0;

  const meetupWithDetails = (): void => {
    mockMeetups = [
      makeMeetup({
        titles: ['2026 LMS3889 AGM'],
        location: "8999B Trudy's Landing",
        people: [{ id: 'p1', name: 'Rick Alder', initials: 'RA' }],
      }),
    ];
  };

  it('should restore the card COLLAPSED on mount when the setting is "1"', () => {
    mockGetSettingSync.mockReturnValue('1');
    meetupWithDetails();

    const tree = render();
    const showsExpand = hasLabel(tree, 'Expand event details');
    const text = textContent(tree);

    expect(mockGetSettingSync).toHaveBeenCalledWith(CARD_COLLAPSED_SETTING_KEY);
    expect(showsExpand).toBe(true);
    expect(text).not.toContain("8999B Trudy's Landing");
    expect(text).not.toContain('Rick Alder');
  });

  it('should default the card MINIMIZED on mobile when the setting is unset', () => {
    // Jest runs as mobile (`Platform.OS === 'ios'`), where an unset preference now
    // defaults to COLLAPSED — no saved '0'/'1' to honor.
    mockGetSettingSync.mockReturnValue(undefined);
    meetupWithDetails();

    const tree = render();
    const showsExpand = hasLabel(tree, 'Expand event details');
    const text = textContent(tree);

    expect(showsExpand).toBe(true);
    expect(text).not.toContain("8999B Trudy's Landing");
    expect(text).not.toContain('Rick Alder');
  });

  it('should default the card EXPANDED on desktop/web when the setting is unset', () => {
    // Desktop = the web build (Electron). With no saved preference, the first-run
    // default is EXPANDED. Force `Platform.OS` to 'web' just for this render, then
    // restore it so the rest of the (mobile) suite is unaffected.
    mockGetSettingSync.mockReturnValue(undefined);
    meetupWithDetails();
    const originalOS = Platform.OS;
    Platform.OS = 'web';

    try {
      const tree = render();
      const showsCollapse = hasLabel(tree, 'Collapse event details');
      const text = textContent(tree);

      expect(showsCollapse).toBe(true);
      expect(text).toContain("8999B Trudy's Landing");
      expect(text).toContain('Rick Alder');
    } finally {
      Platform.OS = originalOS;
    }
  });

  it('should restore the card EXPANDED (open) on mount when the setting is "0"', () => {
    mockGetSettingSync.mockReturnValue('0');
    meetupWithDetails();

    const tree = render();
    const showsCollapse = hasLabel(tree, 'Collapse event details');

    expect(showsCollapse).toBe(true);
  });

  it('should persist the collapsed value when the chevron minimizes the card', () => {
    meetupWithDetails();

    const tree = render();
    const toggle = findByLabel(tree, 'Collapse event details')[0];

    act(() => {
      toggle.props.onPress();
    });

    expect(mockSetSetting).toHaveBeenCalledWith(CARD_COLLAPSED_SETTING_KEY, '1');
  });

  it('should persist the expanded value when the chevron re-opens the card', () => {
    mockGetSettingSync.mockReturnValue('1');
    meetupWithDetails();

    const tree = render();
    const toggle = findByLabel(tree, 'Expand event details')[0];

    act(() => {
      toggle.props.onPress();
    });

    expect(mockSetSetting).toHaveBeenCalledWith(CARD_COLLAPSED_SETTING_KEY, '0');
  });

  it('should NOT persist the transient auto-collapse on a map pan/zoom', () => {
    meetupWithDetails();
    mockPlaceCoords = [okCoord("8999B Trudy's Landing", PORTLAND)];

    const tree = render();

    act(() => {
      mockWhereMap.props?.onUserPanZoom?.();
    });

    // The card still folds visually, but the user's remembered preference (open)
    // is untouched — only an explicit chevron toggle writes to settings.
    expect(hasLabel(tree, 'Expand event details')).toBe(true);
    expect(mockSetSetting).not.toHaveBeenCalled();
  });
});

describe('Where ▸ event card auto-collapses on map pan/zoom', () => {
  afterEach(() => {
    mockMeetups = [];
    mockPlaceCoords = [];
    mockAddedLocations = [];
    mockGeocodeQuery.mockReset();
    mockWhereMap.props = null;
    mockWhereMap.renderCount = 0;
  });

  const findByLabel = (tree: TestRenderer.ReactTestRenderer, label: string) =>
    tree.root.findAll((n) => n.props?.accessibilityLabel === label);
  const hasLabel = (tree: TestRenderer.ReactTestRenderer, label: string): boolean =>
    findByLabel(tree, label).length > 0;

  // A geocoded meet-up so the map (which reports the user pan/zoom gesture) actually
  // renders behind the card and captures the `onUserPanZoom` callback.
  const setupGeocodedMeetup = (): void => {
    mockMeetups = [
      makeMeetup({
        location: 'Portland, OR',
        titles: ['2026 LMS3889 AGM'],
        people: [{ id: 'p1', name: 'Rick Alder', initials: 'RA' }],
      }),
    ];
    mockPlaceCoords = [okCoord('Portland, OR', PORTLAND)];
  };

  it('should auto-collapse an expanded card when the user pans/zooms the map', () => {
    setupGeocodedMeetup();

    const tree = render();

    // Precondition: the card renders EXPANDED (a collapse affordance + full details).
    expect(hasLabel(tree, 'Collapse event details')).toBe(true);
    expect(textContent(tree)).toContain('Rick Alder');

    act(() => {
      mockWhereMap.props?.onUserPanZoom?.();
    });

    const text = textContent(tree);

    // A user pan/zoom folds it to the single title row (same state the chevron gives).
    expect(hasLabel(tree, 'Expand event details')).toBe(true);
    expect(hasLabel(tree, 'Collapse event details')).toBe(false);
    expect(text).toContain('2026 LMS3889 AGM');
    expect(text).not.toContain('Rick Alder');
  });

  it('should leave an already-collapsed card collapsed on a pan/zoom', () => {
    setupGeocodedMeetup();

    const tree = render();

    // Manually collapse first, then simulate a pan/zoom.
    act(() => {
      findByLabel(tree, 'Collapse event details')[0].props.onPress();
    });
    act(() => {
      mockWhereMap.props?.onUserPanZoom?.();
    });

    // Still collapsed — no thrash back to expanded, details stay hidden.
    expect(hasLabel(tree, 'Expand event details')).toBe(true);
    expect(hasLabel(tree, 'Collapse event details')).toBe(false);
    expect(textContent(tree)).not.toContain('Rick Alder');
  });

  it('should still allow a manual re-expand after an auto-collapse', () => {
    setupGeocodedMeetup();

    const tree = render();

    act(() => {
      mockWhereMap.props?.onUserPanZoom?.();
    });
    act(() => {
      findByLabel(tree, 'Expand event details')[0].props.onPress();
    });

    const text = textContent(tree);

    // The chevron re-expands the auto-collapsed card, restoring the full details.
    expect(hasLabel(tree, 'Collapse event details')).toBe(true);
    expect(text).toContain('Rick Alder');
  });
});

describe('Where ▸ no empty-state flash while a place search resolves', () => {
  afterEach(() => {
    mockMeetups = [];
    mockPlaceCoords = [];
    mockAddedLocations = [];
    mockGeocodeQuery.mockReset();
    mockWhereMap.props = null;
    mockWhereMap.renderCount = 0;
    jest.useRealTimers();
  });

  it('should keep the map (not flash "No meet-ups match your search.") while the geocode is pending', () => {
    jest.useFakeTimers();
    // One Portland meet-up (geocoded, so a base pin exists); "calg" matches none
    // of it locally, and the auto-fly geocode has not resolved yet.
    mockMeetups = [makeMeetup()];
    mockPlaceCoords = [okCoord('Portland, OR', PORTLAND)];
    mockGeocodeQuery.mockResolvedValue(CALGARY);

    const tree = render();
    const input = tree.root.findByType(TextInput);

    act(() => {
      input.props.onChangeText('calg'); // type only — debounce still pending
    });

    // The geocode hasn't fired, and we must NOT flash the empty timeline.
    expect(mockGeocodeQuery).not.toHaveBeenCalled();
    expect(textContent(tree)).not.toContain('No meet-ups match your search.');
    // The map stays on screen instead of the empty state.
    expect(tree.root.findAllByProps({ testID: 'where-map' }).length).toBeGreaterThan(0);
  });

  it('should show the not-found empty state only once the place search definitively fails', async () => {
    jest.useFakeTimers();
    mockMeetups = [makeMeetup()];
    mockPlaceCoords = [okCoord('Portland, OR', PORTLAND)];
    mockGeocodeQuery.mockResolvedValue(null); // "zzzz" is neither a place nor a text match

    const tree = render();
    const input = tree.root.findByType(TextInput);

    act(() => {
      input.props.onChangeText('zzzz');
    });

    // Mid-search: no flash of the "no meet-ups" empty state.
    expect(textContent(tree)).not.toContain('No meet-ups match your search.');

    await act(async () => {
      jest.advanceTimersByTime(AUTOFLY_DEBOUNCE_MS);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Resolved to a definitive miss (`searchNotFound`) → the empty message shows.
    expect(mockGeocodeQuery).toHaveBeenCalledWith('zzzz');
    expect(textContent(tree)).toContain('No places found');
  });
});

// A virtual (no physical coordinate) meet-up — e.g. a Zoom call. Its location is a
// URL, so it is never geocoded and never produces a map pin.
const makeVirtualMeetup = (over: Partial<Meetup> = {}): Meetup =>
  makeMeetup({
    when: Date.UTC(2026, 1, 10),
    location: 'https://us02web.zoom.us/j/98765432100',
    titles: ['Calgary sync call'],
    people: [{ id: 'pv', name: 'Vera Virtual', initials: 'VV' }],
    ...over,
  });

describe('Where ▸ keep a live map behind the card / never move to unusable coords', () => {
  afterEach(() => {
    mockMeetups = [];
    mockPlaceCoords = [];
    mockAddedLocations = [];
    mockGeocodeQuery.mockReset();
    mockWhereMap.props = null;
    mockWhereMap.renderCount = 0;
    jest.useRealTimers();
  });

  it('should keep a populated map and NOT move the camera when the matched meet-up has no usable coordinate', () => {
    // A located Portland meet-up (so base pins exist) plus a virtual Zoom call whose
    // only attendee is "Vera Virtual" — searching her name filters to the coord-less
    // meeting (filterMeetups matches on person/location/date, not the URL title).
    mockMeetups = [makeMeetup({ location: 'Portland, OR', titles: ['Coffee'] }), makeVirtualMeetup()];
    mockPlaceCoords = [okCoord('Portland, OR', PORTLAND)];

    const tree = render();
    const input = tree.root.findByType(TextInput);

    act(() => {
      input.props.onChangeText('Vera'); // filters to the virtual (coord-less) meeting only
    });

    const props = mockWhereMap.props;

    // The virtual focus has no usable coord → the camera is given nothing to move to.
    expect(props?.followMarker).toBeUndefined();
    expect(props?.followFallback).toBeUndefined();
    // …but the card still sits over a live, populated base map (the Portland pin).
    expect((props?.markers ?? []).length).toBeGreaterThan(0);
    expect(props?.initialCamera?.coordinates).toEqual({
      latitude: PORTLAND.lat,
      longitude: PORTLAND.lng,
    });
  });

  it('should keep the current map (real place, no camera-follow) for a partial query with no geocode hit', async () => {
    jest.useFakeTimers();
    mockMeetups = [makeMeetup({ location: 'Portland, OR' })]; // "cal" matches nothing locally
    mockPlaceCoords = [okCoord('Portland, OR', PORTLAND)];
    mockGeocodeQuery.mockResolvedValue(null); // "cal" doesn't geocode to a place

    const tree = render();
    const input = tree.root.findByType(TextInput);

    act(() => {
      input.props.onChangeText('cal');
    });

    // Pending: a base map anchored to a REAL place (not a remote/default), and no
    // camera-follow target — so the map stays put.
    const pending = mockWhereMap.props;
    expect(pending?.followMarker).toBeUndefined();
    expect((pending?.markers ?? []).length).toBeGreaterThan(0);
    expect(pending?.initialCamera?.coordinates).toEqual({
      latitude: PORTLAND.lat,
      longitude: PORTLAND.lng,
    });

    await act(async () => {
      jest.advanceTimersByTime(AUTOFLY_DEBOUNCE_MS);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Resolved to no place → still never a fly (no follow marker was ever set).
    expect(mockGeocodeQuery).toHaveBeenCalledWith('cal');
    expect(mockWhereMap.props?.followMarker).toBeUndefined();
  });

  it('should fly the map when a query resolves to a usable coordinate', async () => {
    mockMeetups = [makeMeetup()];
    mockGeocodeQuery.mockResolvedValue(CALGARY);

    const tree = render();
    await search(tree, 'Calgary');

    // A real geocode hit IS an actual move: the camera follows the searched coord.
    expect(mockWhereMap.props?.followMarker).toMatchObject(CALGARY);
  });

  it('should NOT fly when a query geocodes to an unusable (0,0) coordinate', async () => {
    mockMeetups = [makeMeetup()];
    mockGeocodeQuery.mockResolvedValue({ lat: 0, lng: 0 }); // Null Island — unusable

    const tree = render();
    await search(tree, 'Nullville');

    // (0,0) is not a usable coord → treated as a miss: no searched pin, no fly.
    expect(mockWhereMap.props?.followMarker).toBeUndefined();
    expect(textContent(tree)).not.toContain('Around “');
    expect(textContent(tree)).toContain('No places found');
  });
});
