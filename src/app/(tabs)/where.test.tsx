/// <reference types="jest" />
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ActivityIndicator,
  InteractionManager,
  Linking,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TextInput,
} from 'react-native';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import TestRenderer, { act } from 'react-test-renderer';

import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import type { WhereMapProps } from '@/components/WhereMap/WhereMap';
import { WHERE_CARD_COLLAPSED_STORAGE_KEY } from '@/lib/where-card-memory';
import type { Meetup } from '@/lib/where-timeline';

import Where from './where';

// The theme + repository reach through to the SQLite-backed db, which has no
// native binding under Jest. Stub it to the no-db path (built-in circles/theme).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The settings rows the screen reads, per test — empty by default, which is what a
// device that has never declined the location soft-ask looks like.
let mockSettings: Record<string, string> = {};
const mockSetSetting = jest.fn();
jest.mock('@/data/repository', () => ({
  CAL_CONNECTED_SETTING_KEY: 'cal_connected',
  getSettingSync: (k: string) => mockSettings[k],
  setSetting: (k: string, v: string) => mockSetSetting(k, v),
}));

// The permission behind the empty-place location explainer. Unresolved by default:
// the hook treats a module that cannot answer as "say nothing", so every suite that
// isn't about the explainer renders exactly as it did before it existed.
const mockGetForeground = jest.fn();
const mockRequestForeground = jest.fn();
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: () => mockGetForeground(),
  requestForegroundPermissionsAsync: () => mockRequestForeground(),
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
// Drive the calendar-meetups LOADING flag per test so the spinner-vs-CTA path is
// exercised. Defaults to settled (false) so existing tests see resolved content.
let mockMeetupsLoading = false;
jest.mock('@/hooks/use-dunbar-data', () => ({
  useCalendarMeetups: () => mockMeetups,
  useCalendarMeetupsWithStatus: () => ({ value: mockMeetups, loading: mockMeetupsLoading }),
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

// The card's collapse preference is now DEVICE-LOCAL (AsyncStorage on native), not
// the synced `settings` table — see `@/lib/where-card-memory`. Clear it before
// every test so each starts from a clean device: with nothing stored, Jest's
// mobile platform (`Platform.OS === 'ios'`) defaults the card COLLAPSED.
beforeEach(async () => {
  await AsyncStorage.clear();
  mockSettings = {};
  mockSetSetting.mockReset();
  mockGetForeground.mockReset();
  mockRequestForeground.mockReset();
  // The Where map is now mounted one frame late, after interactions settle, to
  // keep `expo-maps`' ~400ms first-init off the tab's mount path (see
  // `DeferredWhereMap`). Run that deferral SYNCHRONOUSLY in tests so assertions on
  // the map (its props / presence) see it as it is once the tab has settled —
  // which is the state every test here is exercising — without each test having to
  // pump the interaction queue. Returns a handle whose `.cancel()` is a no-op.
  jest
    .spyOn(InteractionManager, 'runAfterInteractions')
    .mockImplementation((task) => {
      if (typeof task === 'function') task();
      else if (task && typeof task.gen === 'function') void task.gen();
      return { then: () => Promise.resolve(), done: () => {}, cancel: () => {} } as never;
    });
});

// Seed the remembered card state for the NEXT mount, as a prior session would have
// left it (`true` collapsed / `false` expanded).
async function seedCardCollapsed(collapsed: boolean): Promise<void> {
  await AsyncStorage.setItem(WHERE_CARD_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
}

// Read back the persisted card state ('1' collapsed / '0' expanded / null unset).
function readStoredCard(): Promise<string | null> {
  return AsyncStorage.getItem(WHERE_CARD_COLLAPSED_STORAGE_KEY);
}

// Render, then let the NATIVE async restore of the card state resolve so the card
// reflects the seeded (or default) preference before assertions run.
async function renderRestored(): Promise<TestRenderer.ReactTestRenderer> {
  const tree = render();
  await flush();
  return tree;
}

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

    // The added-in-Cannes contact shows up under the Cannes location search …
    expect(text).toContain('Around “');
    expect(text).toContain('Cara');
    // … labelled as a stamp, and NOT summarised as meet-up activity ("0 meet-ups ·
    // 1 person" read as though something happened at a place where nothing did).
    expect(text).toContain('1 person added here');
    expect(text).toContain('Added here');
    expect(text).not.toContain('0 meet-ups');
  });

  it('should label a stamped person as added here, never as met here', async () => {
    mockMeetups = [makeMeetup({ location: 'Portland, OR' })];
    mockAddedLocations = [{ id: 'c1', name: 'Cara Newcomer', initials: 'CN', ...CANNES }];
    mockGeocodeQuery.mockResolvedValue(CANNES);

    const tree = render();
    await search(tree, 'Cannes');

    const text = textContent(tree);
    const markers = mockWhereMap.props?.markers ?? [];

    // The copy must say where the user was STANDING when they added them, never
    // that this is somewhere the two of them met.
    expect(text).toContain('Where you were standing when you added them by hand');
    expect(text).toContain('not somewhere you met');
    expect(text).not.toContain('At meet-ups here');
    // And a stamp never puts anyone on the map — only the searched pin is drawn.
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ location: 'Cannes', focused: true });
  });

  it('should keep meet-up attendees out of the stamped group when both are present', async () => {
    mockMeetups = [
      makeMeetup({
        location: 'Cannes, France',
        people: [{ id: 'p1', name: 'Alice Example', initials: 'AE' }],
      }),
    ];
    mockPlaceCoords = [okCoord('Cannes, France', CANNES)];
    mockAddedLocations = [
      // Alice is also stamped here, but a meet-up outranks a stamp …
      { id: 'p1', name: 'Alice Example', initials: 'AE', ...CANNES },
      // … while Cara is only ever a stamp.
      { id: 'c1', name: 'Cara Newcomer', initials: 'CN', ...PALAIS },
    ];
    mockGeocodeQuery.mockResolvedValue(CANNES);

    const tree = render();
    await search(tree, 'Cannes');

    const text = textContent(tree);

    // Both groups render, labelled, and the summary counts them separately. The
    // stamped count of ONE is what proves Alice stayed an attendee: were she also
    // reported as a stamp, this would read "2 people added here".
    expect(text).toContain('At meet-ups here');
    expect(text).toContain('Added here');
    expect(text).toContain('1 meet-up · 1 person · 1 person added here');
    expect(text).toContain('Cara');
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
  // The inline layout is only visible when the card is EXPANDED; seed the remembered
  // "expanded" state so the native restore opens it before these assertions run.
  beforeEach(async () => {
    await seedCardCollapsed(false);
  });

  afterEach(() => {
    mockMeetups = [];
    mockPlaceCoords = [];
    mockAddedLocations = [];
    mockGeocodeQuery.mockReset();
    mockWhereMap.props = null;
    mockWhereMap.renderCount = 0;
  });

  it('should show the full URL title wrapped (not clamped) inside the width-bounded card', async () => {
    mockMeetups = [makeMeetup({ titles: [LONG_URL_TITLE] })];

    const tree = await renderRestored();

    const urlNodes = tree.root.findAll((n) => n.props?.children === LONG_URL_TITLE);

    // The title is shown WHOLE (never clamped to a single line) so it wraps within
    // the card, rather than being ellipsized behind a "more detail" tap…
    expect(urlNodes.length).toBeGreaterThan(0);
    expect(urlNodes.every((n) => n.props.numberOfLines !== 1)).toBe(true);
    // …and the card itself is width-bounded so the unbroken URL can't stretch it.
    expect(hasWidthBoundedNode(tree, EVENT_DETAIL_MAX_WIDTH)).toBe(true);
  });

  it('should NOT open a separate detail view when the event card is tapped', async () => {
    mockMeetups = [makeMeetup()];

    const tree = await renderRestored();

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

  it('should render the full attendee list, address, and description inline (no "… and N more")', async () => {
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

    const tree = await renderRestored();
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
  // These exercise the toggle mechanics from an EXPANDED starting point, so seed the
  // remembered "expanded" state (the mobile first-run default is collapsed).
  beforeEach(async () => {
    await seedCardCollapsed(false);
  });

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

  it('should show full details and a collapse affordance when expanded', async () => {
    mockMeetups = [
      makeMeetup({
        titles: ['2026 LMS3889 AGM'],
        location: "8999B Trudy's Landing",
        people: [{ id: 'p1', name: 'Rick Alder', initials: 'RA' }],
      }),
    ];

    const tree = await renderRestored();
    const showsCollapse = hasLabel(tree, 'Collapse event details');
    const showsExpand = hasLabel(tree, 'Expand event details');
    const text = textContent(tree);

    expect(showsCollapse).toBe(true);
    expect(showsExpand).toBe(false);
    expect(text).toContain("8999B Trudy's Landing");
    expect(text).toContain('Rick Alder');
  });

  it('should collapse to a single title row, hiding the address and attendees', async () => {
    mockMeetups = [
      makeMeetup({
        titles: ['2026 LMS3889 AGM'],
        location: "8999B Trudy's Landing",
        people: [{ id: 'p1', name: 'Rick Alder', initials: 'RA' }],
      }),
    ];

    const tree = await renderRestored();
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

  it('should restore the full details when expanded again', async () => {
    mockMeetups = [
      makeMeetup({
        titles: ['2026 LMS3889 AGM'],
        location: "8999B Trudy's Landing",
        people: [{ id: 'p1', name: 'Rick Alder', initials: 'RA' }],
      }),
    ];

    const tree = await renderRestored();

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

  it('should restore the card COLLAPSED on mount when the device remembers "1"', async () => {
    await seedCardCollapsed(true);
    meetupWithDetails();

    const tree = await renderRestored();
    const showsExpand = hasLabel(tree, 'Expand event details');
    const text = textContent(tree);

    expect(showsExpand).toBe(true);
    expect(text).not.toContain("8999B Trudy's Landing");
    expect(text).not.toContain('Rick Alder');
  });

  it('should default the card MINIMIZED on mobile when nothing is remembered', async () => {
    // Jest runs as mobile (`Platform.OS === 'ios'`); an unset device-local
    // preference defaults to COLLAPSED (the requested "minimized by default").
    meetupWithDetails();

    const tree = await renderRestored();
    const showsExpand = hasLabel(tree, 'Expand event details');
    const text = textContent(tree);

    expect(showsExpand).toBe(true);
    expect(text).not.toContain("8999B Trudy's Landing");
    expect(text).not.toContain('Rick Alder');
  });

  it('should default the card EXPANDED on desktop/web when nothing is remembered', () => {
    // Desktop = the web build (Electron). With no saved preference the first-run
    // default is EXPANDED, and the web path seeds it SYNCHRONOUSLY (no async
    // restore), so a plain `render()` already reflects it. Force `Platform.OS` to
    // 'web' just for this render, then restore it so the mobile suite is unaffected.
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

  it('should restore the card EXPANDED (open) on mount when the device remembers "0"', async () => {
    await seedCardCollapsed(false);
    meetupWithDetails();

    const tree = await renderRestored();
    const showsCollapse = hasLabel(tree, 'Collapse event details');

    expect(showsCollapse).toBe(true);
  });

  it('should restore EXPANDED after a simulated fresh session that last left it open', async () => {
    // Prior session ended EXPANDED and remounting simulates a fresh app launch:
    // the card comes back expanded (full details + a collapse affordance).
    await seedCardCollapsed(false);
    meetupWithDetails();

    const tree = await renderRestored();
    const text = textContent(tree);

    expect(hasLabel(tree, 'Collapse event details')).toBe(true);
    expect(text).toContain("8999B Trudy's Landing");
    expect(text).toContain('Rick Alder');
  });

  it('should persist the collapsed value device-locally when the chevron minimizes the card', async () => {
    await seedCardCollapsed(false);
    meetupWithDetails();

    const tree = await renderRestored();
    const toggle = findByLabel(tree, 'Collapse event details')[0];

    act(() => {
      toggle.props.onPress();
    });
    await flush();

    const stored = await readStoredCard();

    expect(stored).toBe('1');
  });

  it('should persist the expanded value device-locally when the chevron re-opens the card', async () => {
    await seedCardCollapsed(true);
    meetupWithDetails();

    const tree = await renderRestored();
    const toggle = findByLabel(tree, 'Expand event details')[0];

    act(() => {
      toggle.props.onPress();
    });
    await flush();

    const stored = await readStoredCard();

    expect(stored).toBe('0');
  });

  it('should NOT persist the transient auto-collapse on a map pan/zoom', async () => {
    await seedCardCollapsed(false);
    meetupWithDetails();
    mockPlaceCoords = [okCoord("8999B Trudy's Landing", PORTLAND)];

    const tree = await renderRestored();

    act(() => {
      mockWhereMap.props?.onUserPanZoom?.();
    });
    await flush();

    const stored = await readStoredCard();

    // The card still folds visually, but the user's remembered preference (open)
    // is untouched — only an explicit chevron toggle writes device-local storage.
    expect(hasLabel(tree, 'Expand event details')).toBe(true);
    expect(stored).toBe('0');
  });
});

describe('Where ▸ event card auto-collapses on map pan/zoom', () => {
  // The auto-collapse only bites an EXPANDED card, so seed the remembered "expanded"
  // state (the mobile first-run default is collapsed).
  beforeEach(async () => {
    await seedCardCollapsed(false);
  });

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

  it('should auto-collapse an expanded card when the user pans/zooms the map', async () => {
    setupGeocodedMeetup();

    const tree = await renderRestored();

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

  it('should leave an already-collapsed card collapsed on a pan/zoom', async () => {
    setupGeocodedMeetup();

    const tree = await renderRestored();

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

  it('should still allow a manual re-expand after an auto-collapse', async () => {
    setupGeocodedMeetup();

    const tree = await renderRestored();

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

  it('should place a focused event with no usable coordinate at the last-known location', () => {
    // A located Portland meet-up (so base pins exist + it's focused first, seeding
    // the last-known coord) plus a virtual Zoom call whose only attendee is "Vera
    // Virtual" — searching her name filters to the coord-less meeting (filterMeetups
    // matches on person/location/date, not the URL title).
    mockMeetups = [makeMeetup({ location: 'Portland, OR', titles: ['Coffee'] }), makeVirtualMeetup()];
    mockPlaceCoords = [okCoord('Portland, OR', PORTLAND)];

    const tree = render();
    const input = tree.root.findByType(TextInput);

    act(() => {
      input.props.onChangeText('Vera'); // filters to the virtual (coord-less) meeting only
    });

    const props = mockWhereMap.props;

    // The virtual focus has no pin of its own → no located marker to follow …
    expect(props?.followMarker).toBeUndefined();
    // … but we now drop a red focused pin at the LAST-KNOWN location (the Portland
    // pin we were focused on before the filter), instead of leaving the map pin-less.
    expect(props?.followFallback?.coordinates).toEqual({
      latitude: PORTLAND.lat,
      longitude: PORTLAND.lng,
    });
    // …and the card still sits over a live, populated base map (the Portland pin).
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

// User request: "Let's default the Where map zoom to be more zoomed out." The
// resting view (no place selected/searched) must open on a wider metro-area
// overview rather than the old city-ish close-up (INITIAL_PLACE_ZOOM = 12).
describe('Where ▸ default resting camera zoom', () => {
  afterEach(() => {
    mockMeetups = [];
    mockPlaceCoords = [];
    mockAddedLocations = [];
    mockWhereMap.props = null;
    mockWhereMap.renderCount = 0;
  });

  it('opens the default resting view zoomed out (metro-area overview, not street level)', () => {
    // A single geocoded meet-up → the resting camera centers on it.
    mockMeetups = [makeMeetup({ location: 'Portland, OR' })];
    mockPlaceCoords = [okCoord('Portland, OR', PORTLAND)];

    render();

    const props = mockWhereMap.props;
    expect(props?.initialCamera?.coordinates).toEqual({
      latitude: PORTLAND.lat,
      longitude: PORTLAND.lng,
    });
    // Wider than the previous city-ish default of 12 (lower zoom = more out).
    expect(props?.initialCamera?.zoom).toBe(9);
  });
});

// The Where tab's FIRST mount was a deterministic ~450ms (every other tab <90ms):
// mounting the whole heavy screen — every hook + a deep JSX tree — on the tab
// transition's first commit. The default export is now a thin GATE that paints
// only the header/background shell on that first commit and mounts the real
// screen one interaction-tick later, so the transition itself is instant. These
// tests pin that split: the header shows immediately, the heavy body (its search
// field) appears only after interactions settle.
describe('Where ▸ instant-transition gate', () => {
  afterEach(() => {
    mockMeetups = [];
    mockPlaceCoords = [];
    mockAddedLocations = [];
  });

  it('paints the header shell on first commit without mounting the heavy screen body', () => {
    // A meet-up so the real screen would render its search field (total > 0).
    mockMeetups = [makeMeetup()];
    // Capture — do NOT run — the deferred mount task, so we observe the shell.
    let deferred: (() => void) | null = null;
    (InteractionManager.runAfterInteractions as jest.Mock).mockImplementation((task) => {
      if (typeof task === 'function') deferred = task;
      return { then: () => Promise.resolve(), done: () => {}, cancel: () => {} } as never;
    });

    const tree = render();

    // Shell painted: the header text is on screen from the first frame …
    expect(textContent(tree)).toContain('Where and');
    // … with a loading spinner (not the connect CTA) in the cheap first commit …
    expect(tree.root.findAllByType(ActivityIndicator).length).toBeGreaterThan(0);
    expect(textContent(tree)).not.toContain('Connect Google Calendar');
    // … but the heavy screen body (its search field) is NOT mounted yet.
    expect(tree.root.findAllByType(TextInput)).toHaveLength(0);

    // Interactions settle → the real screen mounts and its body fills in.
    act(() => {
      deferred?.();
    });
    expect(tree.root.findAllByType(TextInput).length).toBeGreaterThan(0);
    // The header is unchanged across the swap → no flash of different chrome.
    expect(textContent(tree)).toContain('Where and');
  });
});

// Request: "It says 'connect google calendar' in the background while loading.
// Let's just add a loading spinner while loading." The first-data window (shell
// → WhereScreen mount → empty data on the first frames) must show a spinner, and
// the connect CTA must appear ONLY once loading has settled AND no calendar is
// connected — never as a flash during load, and never for a user who has data.
describe('Where ▸ first-data loading state', () => {
  afterEach(() => {
    mockMeetups = [];
    mockPlaceCoords = [];
    mockAddedLocations = [];
    mockMeetupsLoading = false;
  });

  it('shows a spinner (not the connect CTA) while the first data is still loading', () => {
    mockMeetupsLoading = true;
    mockMeetups = [];

    const tree = render();

    expect(tree.root.findAllByType(ActivityIndicator).length).toBeGreaterThan(0);
    expect(textContent(tree)).not.toContain('Connect Google Calendar');
  });

  it('shows the connect CTA only once loading has settled with no calendar connected', () => {
    // Settled (loading false), no meet-ups, and useSetting → undefined (unconnected).
    mockMeetupsLoading = false;
    mockMeetups = [];

    const tree = render();

    expect(textContent(tree)).toContain('Connect Google Calendar');
    expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(0);
  });

  it('never shows the connect CTA for a user who has meet-ups', () => {
    mockMeetupsLoading = false;
    mockMeetups = [makeMeetup()];

    const tree = render();

    expect(textContent(tree)).not.toContain('Connect Google Calendar');
  });
});

// Request: "can we provide an explainer before each location ask? i like that it's
// when the user hits where because it's contextual." The explainer lives on the
// empty searched-place card — the one moment the user has asked for a place and
// Dunbar has nothing to show for it — and it must be the ONLY route from here to a
// system location dialog.
describe('Where ▸ location explainer on the empty searched-place card', () => {
  const PRIME_LABEL = 'Learn about noting where you add people';
  const SETTINGS_LABEL = 'Turn on location in iOS Settings';

  afterEach(() => {
    mockMeetups = [];
    mockPlaceCoords = [];
    mockAddedLocations = [];
    mockGeocodeQuery.mockReset();
    mockWhereMap.props = null;
    mockWhereMap.renderCount = 0;
  });

  /** Search a real place with nothing tied to it — the card the explainer hangs off. */
  async function searchEmptyPlace(): Promise<TestRenderer.ReactTestRenderer> {
    mockMeetups = [makeMeetup()]; // a Portland meet-up, unrelated to Cannes
    mockGeocodeQuery.mockResolvedValue(CANNES);
    const tree = render();
    await search(tree, 'Cannes');
    // A second pass for the permission read behind the explainer.
    await flush();
    return tree;
  }

  /** The tappable explainer, or undefined when the card is offering nothing. */
  const hint = (tree: TestRenderer.ReactTestRenderer, label: string) =>
    tree.root
      .findAllByProps({ accessibilityLabel: label })
      .find((node) => typeof node.props.onPress === 'function');

  /** Just the explainer's own words — the header says "where you met people" too. */
  const hintText = (tree: TestRenderer.ReactTestRenderer, label: string): string =>
    (hint(tree, label)?.findAllByType(Text) ?? []).map((t) => String(t.props.children)).join(' ');

  const modalVisible = (tree: TestRenderer.ReactTestRenderer): boolean =>
    tree.root.findByType(Modal).props.visible === true;

  it('should offer the explainer on the empty card while the OS prompt is unspent', async () => {
    mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });

    const tree = await searchEmptyPlace();

    expect(textContent(tree)).toContain('No meet-ups here yet');
    expect(hintText(tree, PRIME_LABEL)).toContain(
      'note where you are when you add someone by hand',
    );
    expect(hintText(tree, PRIME_LABEL)).toContain('Turn on location');
  });

  it('should promise nothing retroactive, since the offer cannot fill the card in view', async () => {
    mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });

    const tree = await searchEmptyPlace();

    // The most tempting and most misleading thing this copy could imply, given the user
    // is staring at an empty result: that granting would populate it.
    expect(hintText(tree, PRIME_LABEL)).toContain('only people you add from now on');
  });

  it('should not claim a stamp lands on the map or records where you met someone', async () => {
    mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });

    const tree = await searchEmptyPlace();
    const copy = hintText(tree, PRIME_LABEL);

    // `searchDisplayMarkers` builds markers from the result meet-ups plus the searched
    // pin and never reads the people lists, and the stamp fires wherever the user was
    // doing data entry. Both claims were written and removed once already.
    expect(copy).not.toContain('map');
    expect(copy).not.toContain('where you met');
  });

  it('should show nothing at all once permission is granted', async () => {
    mockGetForeground.mockResolvedValue({ status: 'granted', canAskAgain: true });

    const tree = await searchEmptyPlace();

    expect(textContent(tree)).toContain('No meet-ups here yet');
    expect(hint(tree, PRIME_LABEL)).toBeUndefined();
    expect(hint(tree, SETTINGS_LABEL)).toBeUndefined();
  });

  it('should offer the iOS Settings line, not a soft-ask, once the prompt is spent', async () => {
    mockGetForeground.mockResolvedValue({ status: 'denied', canAskAgain: false });

    const tree = await searchEmptyPlace();

    expect(hintText(tree, SETTINGS_LABEL)).toContain('Location is off for Dunbar');
    expect(hintText(tree, SETTINGS_LABEL)).toContain('Turn it on in iOS Settings');
    expect(hint(tree, PRIME_LABEL)).toBeUndefined();
  });

  it('should deep-link out of the blocked state rather than open a modal onto a dead prompt', async () => {
    mockGetForeground.mockResolvedValue({ status: 'denied', canAskAgain: false });
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);

    const tree = await searchEmptyPlace();
    await act(async () => {
      hint(tree, SETTINGS_LABEL)?.props.onPress();
    });

    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(modalVisible(tree)).toBe(false);
    expect(mockRequestForeground).not.toHaveBeenCalled();

    openSettings.mockRestore();
  });

  it('should stop offering the explainer for good after three declines', async () => {
    mockSettings = { location_priming_declined: '3' };
    mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });

    const tree = await searchEmptyPlace();

    expect(textContent(tree)).toContain('No meet-ups here yet');
    expect(hint(tree, PRIME_LABEL)).toBeUndefined();
  });

  it('should still offer it on the third search, one decline short of the cap', async () => {
    // The boundary itself: the cap retires the hint AT three, not before it.
    mockSettings = { location_priming_declined: '2' };
    mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });

    const tree = await searchEmptyPlace();

    expect(hint(tree, PRIME_LABEL)).toBeDefined();
  });

  it('should reach the OS prompt only through the soft-ask, never straight from the card', async () => {
    // The entire point of the request. If tapping the explainer could fire
    // `requestForegroundPermissionsAsync`, this is a bare OS prompt on a search result.
    mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });
    mockRequestForeground.mockResolvedValue({ status: 'granted', canAskAgain: true });

    const tree = await searchEmptyPlace();
    await act(async () => {
      hint(tree, PRIME_LABEL)?.props.onPress();
    });

    expect(modalVisible(tree)).toBe(true);
    expect(mockRequestForeground).not.toHaveBeenCalled();

    await act(async () => {
      tree.root
        .findAllByType(Button)
        .find((b) => b.props.label === 'Allow location')
        ?.props.onPress();
    });
    await flush();

    expect(mockRequestForeground).toHaveBeenCalledTimes(1);
  });

  it('should count a decline rather than overwrite the old one-shot flag', async () => {
    // The reader that used to test `=== '1'` would have read this back as "not declined".
    mockSettings = { location_priming_declined: '1' };
    mockGetForeground.mockResolvedValue({ status: 'undetermined', canAskAgain: true });

    const tree = await searchEmptyPlace();
    await act(async () => {
      hint(tree, PRIME_LABEL)?.props.onPress();
    });
    await act(async () => {
      tree.root
        .findAllByType(Button)
        .find((b) => b.props.label === 'Not now')
        ?.props.onPress();
    });
    await flush();

    expect(mockSetSetting).toHaveBeenCalledWith('location_priming_declined', '2');
    expect(mockRequestForeground).not.toHaveBeenCalled();
  });
});
