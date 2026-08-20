/// <reference types="jest" />
import TestRenderer, { act } from 'react-test-renderer';

import { BrightColors } from '@/constants/theme';
import { type PlaceMarker } from '@/lib/place-markers';

import {
  focusedPinNorthOffset,
  LAST_KNOWN_MARKER_ID,
  WhereMap,
  type WhereMapProps,
} from './WhereMap';

// Read the pin SVG sources at test time to assert their styling. This project has
// no @types/node, so `fs`/`path` come in via require (any-typed) and __dirname is
// declared locally; jest provides both at runtime.
declare const __dirname: string;
const { readFileSync } = require('fs');
const { join } = require('path');

const MAP_PINS_DIR = join(__dirname, '..', '..', '..', 'assets', 'images', 'mapPins');
const readPinSvg = (name: string): string => readFileSync(join(MAP_PINS_DIR, name), 'utf8');

// Bundled pin PNGs resolve async via expo-image's `useImage`; return a truthy ref
// so `pinsReady` is true and the base + fallback icon annotations render (mirrors a
// settled frame). Tag the ref with its source module (distinct per PNG under
// jest-expo's asset transform) so tests can tell the red `pin-focused` art apart
// from the white `pin-base` art.
jest.mock('expo-image', () => ({
  useImage: (src: unknown) => ({ __mockImage: true, src }),
}));

// Capture the props expo-maps' native view receives so we can assert on the
// annotations (pins) the component builds, without a real MapKit view.
const mockAppleView = { props: null as Record<string, any> | null };
// Capture the imperative camera moves so the "keep current zoom" behavior can be
// asserted; the mock view forwards a ref exposing setCameraPosition like the real
// native view, and re-exposes its props (incl. onCameraMove) for driving events.
const mockSetCameraPosition = jest.fn();
jest.mock('expo-maps', () => {
  const React = require('react');
  const MockAppleMapsView = React.forwardRef((props: Record<string, any>, ref: unknown) => {
    mockAppleView.props = props;
    React.useImperativeHandle(ref, () => ({ setCameraPosition: mockSetCameraPosition }));
    return null;
  });
  MockAppleMapsView.displayName = 'MockAppleMapsView';
  return {
    AppleMaps: {
      View: MockAppleMapsView,
      MapColorScheme: { AUTOMATIC: 'automatic', LIGHT: 'light', DARK: 'dark' },
    },
    GoogleMaps: {
      View: () => null,
      MapColorScheme: { FOLLOW_SYSTEM: 'follow', LIGHT: 'light', DARK: 'dark' },
    },
  };
});

// The map's appearance follows the APP's resolved theme via `useIsDark`; drive it
// per test so the light/dark colorScheme mapping can be asserted deterministically.
let mockIsDark = false;
jest.mock('@/hooks/use-theme', () => ({
  useIsDark: () => mockIsDark,
}));

type Annotation = {
  id?: string;
  title?: string;
  coordinates?: { latitude: number; longitude: number };
  icon?: unknown;
  systemImage?: string;
  tintColor?: string;
  focused?: boolean;
};

const MARKERS: readonly PlaceMarker[] = [
  { location: 'Portland, OR', lat: 45.52, lng: -122.68 },
  { location: 'Seattle, WA', lat: 47.61, lng: -122.33 },
];

// Markers where the FOCUSED (active) meet-up is listed BEFORE a plain base pin, so
// the assertions prove ordering is enforced by the component — the red pin ends up
// last regardless of its position in the input array.
const FOCUSED_MARKERS: readonly PlaceMarker[] = [
  { location: 'Seattle, WA', lat: 47.61, lng: -122.33, focused: true },
  { location: 'Portland, OR', lat: 45.52, lng: -122.68 },
];

// Same two places but with Portland focused instead, to prove the north lift
// FOLLOWS the focus (moves to the new pin; the old one returns to its true spot).
const FOCUSED_MARKERS_PORTLAND: readonly PlaceMarker[] = [
  { location: 'Seattle, WA', lat: 47.61, lng: -122.33 },
  { location: 'Portland, OR', lat: 45.52, lng: -122.68, focused: true },
];

const FALLBACK = { coordinates: { latitude: 45.9, longitude: -122.5 }, zoom: 8 };

const baseProps: WhereMapProps = {
  markers: MARKERS,
  initialCamera: { coordinates: { latitude: 45.52, longitude: -122.68 }, zoom: 12 },
  onMarkerClick: jest.fn(),
  followZoom: 15,
};

function render(props: Partial<WhereMapProps>): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<WhereMap {...baseProps} {...props} />);
  });
  return tree;
}

function annotations(): Annotation[] {
  return (mockAppleView.props?.annotations ?? []) as Annotation[];
}

describe('WhereMap fallback (last-known) pin', () => {
  beforeEach(() => {
    mockAppleView.props = null;
  });

  it('renders the RED focused (pin-focused) art — not the base pin — at the fallback location', () => {
    // A focused event with no coordinate of its own is placed at the last-known
    // location; it must read as the ACTIVE red event, i.e. use the SAME art as a
    // located focused pin (pin-focused), distinct from the white base pins.
    render({ followMarker: undefined, followFallback: FALLBACK });

    const fallback = annotations().find((a) => a.id === LAST_KNOWN_MARKER_ID);
    const basePin = annotations().find((a) => a.id === 'Portland, OR');

    expect(fallback).toBeDefined();
    expect(fallback?.focused).toBe(true);
    expect(fallback?.icon).toBeDefined();
    // Same red art as focused pins, and NOT the white base-pin art.
    expect(fallback?.icon).not.toEqual(basePin?.icon);
  });

  it('lifts the fallback focused pin north of its true coordinate (longitude untouched)', () => {
    render({ followMarker: undefined, followFallback: FALLBACK });

    const fallback = annotations().find((a) => a.id === LAST_KNOWN_MARKER_ID);
    // baseProps.initialCamera.zoom = 12 seeds the lift.
    const lift = focusedPinNorthOffset(12, FALLBACK.coordinates.latitude);

    expect(lift).toBeGreaterThan(0);
    expect(fallback?.coordinates?.latitude).toBeCloseTo(FALLBACK.coordinates.latitude + lift, 6);
    expect(fallback?.coordinates?.longitude).toBe(FALLBACK.coordinates.longitude);
  });

  it('should draw the fallback pin via the stock icon path (no systemImage/tint)', () => {
    // Regression: the pin previously used systemImage + tintColor, which renders
    // blank on binaries built before the expo-maps patch — so over OTA it "vanished".
    render({ followMarker: undefined, followFallback: FALLBACK });

    const fallback = annotations().find((a) => a.id === LAST_KNOWN_MARKER_ID);

    expect(fallback?.icon).toBeDefined();
    expect(fallback?.systemImage).toBeUndefined();
    expect(fallback?.tintColor).toBeUndefined();
  });

  it('should order the fallback pin last and focused so it sits on top', () => {
    render({ followMarker: undefined, followFallback: FALLBACK });

    const list = annotations();
    const last = list[list.length - 1];

    expect(last?.id).toBe(LAST_KNOWN_MARKER_ID);
    expect(last?.focused).toBe(true);
  });

  it('should NOT render the fallback pin when a located marker is being followed', () => {
    const followMarker = MARKERS[0];

    render({ followMarker, followFallback: FALLBACK });

    const fallback = annotations().find((a) => a.id === LAST_KNOWN_MARKER_ID);

    expect(fallback).toBeUndefined();
  });

  it('should keep the normal located pins as icon annotations, untinted', () => {
    const followMarker = MARKERS[0];

    render({ followMarker, followFallback: FALLBACK });

    const located = annotations().filter((a) => a.id !== LAST_KNOWN_MARKER_ID);

    expect(located).toHaveLength(MARKERS.length);
    expect(located.every((a) => a.icon !== undefined)).toBe(true);
    expect(located.every((a) => a.tintColor === undefined)).toBe(true);
  });

  it('should order the fallback pin above EVERY base pin, never behind one', () => {
    render({ followMarker: undefined, followFallback: FALLBACK });

    const list = annotations();
    const beforeRedPin = list.slice(0, -1);

    // Only the final (red) pin is focused; every base pin precedes it, so none can
    // composite on top of it.
    expect(beforeRedPin.every((a) => a.focused !== true)).toBe(true);
    expect(list[list.length - 1]?.focused).toBe(true);
  });
});

describe('WhereMap focused (active) pin ordering', () => {
  beforeEach(() => {
    mockAppleView.props = null;
  });

  it('should order the focused (active) located pin last and focused so it sits on top', () => {
    const followMarker = FOCUSED_MARKERS[0];

    render({ markers: FOCUSED_MARKERS, followMarker, followFallback: undefined });

    const list = annotations();
    const last = list[list.length - 1];

    expect(last?.id).toBe('Seattle, WA');
    expect(last?.focused).toBe(true);
  });

  it('should place the focused pin after every base pin even when it is first in the markers array', () => {
    const followMarker = FOCUSED_MARKERS[0];

    render({ markers: FOCUSED_MARKERS, followMarker, followFallback: undefined });

    const list = annotations();
    const beforeRedPin = list.slice(0, -1);

    expect(beforeRedPin.every((a) => a.focused !== true)).toBe(true);
    expect(beforeRedPin.some((a) => a.id === 'Portland, OR')).toBe(true);
    expect(list[list.length - 1]?.id).toBe('Seattle, WA');
  });

  it('should render exactly one red (focused) pin, as the topmost annotation', () => {
    const followMarker = FOCUSED_MARKERS[0];

    render({ markers: FOCUSED_MARKERS, followMarker, followFallback: undefined });

    const focusedPins = annotations().filter((a) => a.focused === true);
    const list = annotations();

    expect(focusedPins).toHaveLength(1);
    expect(list[list.length - 1]?.focused).toBe(true);
  });
});

// The user asked to "raise the pin up a bit so it's not buried" (no z-order/
// selection). We nudge ONLY the focused pin's RENDERED coordinate north so its head
// pokes above overlapping base pins; tap→scrub and recenter still use the TRUE spot.
describe('focusedPinNorthOffset', () => {
  it('lifts the pin north (positive) for a finite zoom', () => {
    expect(focusedPinNorthOffset(9, 49.2)).toBeGreaterThan(0);
  });

  it('returns 0 when the zoom is unknown (pre-first-frame), keeping the true spot', () => {
    expect(focusedPinNorthOffset(undefined, 49.2)).toBe(0);
  });

  it('shrinks as you zoom in so the on-screen lift stays ~constant', () => {
    const wide = focusedPinNorthOffset(9, 49.2);
    const close = focusedPinNorthOffset(13, 49.2);

    expect(close).toBeLessThan(wide);
    // Halves per zoom step (offset ∝ 1 / 2^zoom).
    expect(focusedPinNorthOffset(10, 49.2)).toBeCloseTo(wide / 2, 6);
  });
});

describe('WhereMap raises the focused pin (north-nudged coordinate)', () => {
  beforeEach(() => {
    mockAppleView.props = null;
    mockSetCameraPosition.mockClear();
  });

  it('renders the focused pin NORTH of its true coordinate, base pins unchanged', () => {
    render({ markers: FOCUSED_MARKERS, followMarker: FOCUSED_MARKERS[0], followFallback: undefined });

    const focused = annotations().find((a) => a.focused === true);
    const base = annotations().find((a) => a.id === 'Portland, OR');
    // initialCamera.zoom = 12 → the seed zoomLevel used for the offset.
    const expectedLift = focusedPinNorthOffset(12, 47.61);

    expect(expectedLift).toBeGreaterThan(0);
    expect(focused?.coordinates?.latitude).toBeCloseTo(47.61 + expectedLift, 6);
    expect(focused?.coordinates?.longitude).toBe(-122.33); // longitude untouched
    // Non-focused pin keeps its EXACT coordinate.
    expect(base?.coordinates?.latitude).toBe(45.52);
  });

  it('still centers the camera on the TRUE focused coordinate, not the lifted one', () => {
    render({ markers: FOCUSED_MARKERS, followMarker: FOCUSED_MARKERS[0], followFallback: undefined });

    const call = mockSetCameraPosition.mock.calls.at(-1)?.[0];
    expect(call?.coordinates).toEqual({ latitude: 47.61, longitude: -122.33 });
  });

  it('still maps a tap on the lifted pin to its real place (id unchanged)', () => {
    const onMarkerClick = jest.fn();
    render({
      markers: FOCUSED_MARKERS,
      followMarker: FOCUSED_MARKERS[0],
      followFallback: undefined,
      onMarkerClick,
    });

    act(() => {
      mockAppleView.props?.onAnnotationClick?.({ id: 'Seattle, WA' });
    });

    expect(onMarkerClick).toHaveBeenCalledWith('Seattle, WA');
  });

  it('moves the lift to the newly focused pin on scrub; the old one returns to true', () => {
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <WhereMap {...baseProps} markers={FOCUSED_MARKERS} followMarker={FOCUSED_MARKERS[0]} />,
      );
    });

    act(() => {
      tree.update(
        <WhereMap
          {...baseProps}
          markers={FOCUSED_MARKERS_PORTLAND}
          followMarker={FOCUSED_MARKERS_PORTLAND[1]}
        />,
      );
    });

    const focused = annotations().find((a) => a.focused === true);
    const seattle = annotations().find((a) => a.id === 'Seattle, WA');

    // Portland is now focused → lifted north; Seattle is back to its true latitude.
    expect(focused?.id).toBe('Portland, OR');
    expect(focused?.coordinates?.latitude).toBeCloseTo(45.52 + focusedPinNorthOffset(12, 45.52), 6);
    expect(seattle?.coordinates?.latitude).toBe(47.61);
  });

  it('lifts the fallback focused pin but recenters the camera on its TRUE coordinate', () => {
    mockSetCameraPosition.mockClear();
    render({ followMarker: undefined, followFallback: FALLBACK });

    const fallback = annotations().find((a) => a.id === LAST_KNOWN_MARKER_ID);
    const lift = focusedPinNorthOffset(12, FALLBACK.coordinates.latitude);

    // Rendered pin is lifted north …
    expect(fallback?.coordinates?.latitude).toBeCloseTo(FALLBACK.coordinates.latitude + lift, 6);
    // … but the camera centers on the unlifted fallback coordinate.
    const call = mockSetCameraPosition.mock.calls.at(-1)?.[0];
    expect(call?.coordinates).toEqual(FALLBACK.coordinates);
  });
});

describe('WhereMap theme-aware color scheme', () => {
  beforeEach(() => {
    mockAppleView.props = null;
  });
  afterEach(() => {
    mockIsDark = false;
  });

  it('passes the LIGHT map color scheme when the app is in light mode', () => {
    mockIsDark = false;

    render({ followMarker: MARKERS[0] });

    expect(mockAppleView.props?.colorScheme).toBe('light');
  });

  it('passes the DARK map color scheme when the app is in dark mode', () => {
    mockIsDark = true;

    render({ followMarker: MARKERS[0] });

    expect(mockAppleView.props?.colorScheme).toBe('dark');
  });
});

// User request: "When we pan or scrub I'd like to keep the zoom level instead of
// changing it." A pan-to-place / scrub move must recenter ONLY, reusing the live
// zoom (seeded from the default initial camera, then tracked via onCameraMove) —
// never snapping back to a fixed followZoom.
describe('WhereMap keeps the current zoom on recenter', () => {
  beforeEach(() => {
    mockAppleView.props = null;
    mockSetCameraPosition.mockClear();
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('recenters at the default initial zoom (seed), not followZoom, before any user zoom', () => {
    act(() => {
      TestRenderer.create(
        <WhereMap {...baseProps} followMarker={MARKERS[0]} followZoom={15} />,
      );
    });

    const call = mockSetCameraPosition.mock.calls.at(-1)?.[0];
    expect(call?.coordinates).toEqual({ latitude: MARKERS[0].lat, longitude: MARKERS[0].lng });
    // Seeded from initialCamera.zoom (12), NOT the fixed followZoom (15).
    expect(call?.zoom).toBe(12);
  });

  it('recenters at the current user zoom after onCameraMove, ignoring followZoom, on a scrub', () => {
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <WhereMap {...baseProps} followMarker={MARKERS[0]} followZoom={15} />,
      );
    });

    // The user pinch-zooms → the live viewport reports zoom 8.
    act(() => {
      mockAppleView.props?.onCameraMove?.({ zoom: 8 });
    });

    // Advance past the camera throttle so the NEXT move fires on the leading edge.
    act(() => {
      jest.advanceTimersByTime(200);
    });
    mockSetCameraPosition.mockClear();

    // Scrub the timeline to a different located place.
    act(() => {
      tree.update(<WhereMap {...baseProps} followMarker={MARKERS[1]} followZoom={15} />);
    });

    const call = mockSetCameraPosition.mock.calls.at(-1)?.[0];
    expect(call?.coordinates).toEqual({ latitude: MARKERS[1].lat, longitude: MARKERS[1].lng });
    // Kept the user's zoom (8), NOT followZoom (15) — recenter only.
    expect(call?.zoom).toBe(8);
  });

  // Regression ("scrubbing zooms the map out"): our own recenter makes MapKit re-fit
  // the region and echo back a slightly WIDER zoom via onCameraMove. That echo must
  // NOT become the live zoom, or each scrub compounds a zoom-out. Proven for both a
  // located pin and the fallback (pinless) pin.
  it('ignores the self-move echo so repeated LOCATED scrubs hold the zoom steady', () => {
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<WhereMap {...baseProps} followMarker={MARKERS[0]} followZoom={15} />);
    });

    // User pinch-zooms to 8 (far from the seed 12 → a genuine gesture, recorded).
    act(() => {
      mockAppleView.props?.onCameraMove?.({ zoom: 8 });
    });
    act(() => {
      jest.advanceTimersByTime(200);
    });

    // Scrub → recenter at 8; MapKit then echoes back a slightly wider 7.
    act(() => {
      tree.update(<WhereMap {...baseProps} followMarker={MARKERS[1]} followZoom={15} />);
    });
    act(() => {
      mockAppleView.props?.onCameraMove?.({ zoom: 7 }); // self-move echo (|7-8| <= tol)
    });
    act(() => {
      jest.advanceTimersByTime(200);
    });
    mockSetCameraPosition.mockClear();

    // The echo must have been ignored: the next scrub still recenters at 8, not 7.
    act(() => {
      tree.update(<WhereMap {...baseProps} followMarker={MARKERS[0]} followZoom={15} />);
    });

    const call = mockSetCameraPosition.mock.calls.at(-1)?.[0];
    expect(call?.coordinates).toEqual({ latitude: MARKERS[0].lat, longitude: MARKERS[0].lng });
    expect(call?.zoom).toBe(8); // held steady — NOT drifted out to 7
  });

  it('ignores the self-move echo so repeated FALLBACK (pinless) scrubs hold the zoom steady', () => {
    const FALLBACK_A = { coordinates: { latitude: 45.9, longitude: -122.5 }, zoom: 8 };
    const FALLBACK_B = { coordinates: { latitude: 40.0, longitude: -120.0 }, zoom: 8 };
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<WhereMap {...baseProps} followMarker={MARKERS[0]} followZoom={15} />);
    });

    // User pinch-zooms to 8.
    act(() => {
      mockAppleView.props?.onCameraMove?.({ zoom: 8 });
    });
    act(() => {
      jest.advanceTimersByTime(200);
    });

    // Scrub to a pinless event → recenter to the fallback (last-known) coord at 8,
    // then MapKit echoes back a wider 7.
    act(() => {
      tree.update(
        <WhereMap {...baseProps} followMarker={undefined} followFallback={FALLBACK_A} followZoom={15} />,
      );
    });
    act(() => {
      mockAppleView.props?.onCameraMove?.({ zoom: 7 }); // self-move echo
    });
    act(() => {
      jest.advanceTimersByTime(200);
    });
    mockSetCameraPosition.mockClear();

    // Scrub to another pinless event → still recenters at 8, not the drifted 7.
    act(() => {
      tree.update(
        <WhereMap {...baseProps} followMarker={undefined} followFallback={FALLBACK_B} followZoom={15} />,
      );
    });

    const call = mockSetCameraPosition.mock.calls.at(-1)?.[0];
    expect(call?.coordinates).toEqual(FALLBACK_B.coordinates);
    expect(call?.zoom).toBe(8); // held steady — NOT drifted out to 7
  });
});

// Reported: "on the Where tab the red pin is off-screen when the map first loads."
//
// The map used to be MOUNTED with the RESTING camera (`initialCamera` — the
// most-frequent meet-up place) and rely solely on the imperative
// `setCameraPosition` in the follow effect to bring the focused pin into view. On
// iOS that call races the native view's own camera init, which re-applies
// `cameraPosition` on `.onAppear` WITHOUT marking the camera initialized
// (AppleMapsViewiOS18.swift) — so when the imperative call lands first it is
// silently overwritten and the map settles on the resting region for good. Whoever
// wins that race, the native view must be handed an opening camera that is already
// on the red pin.
describe('WhereMap opens centered on the focused (red) pin', () => {
  beforeEach(() => {
    mockAppleView.props = null;
    mockSetCameraPosition.mockClear();
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('mounts the native view already centered on the focused pin, not the resting camera', () => {
    // Resting camera on Portland (baseProps), focused pin on Seattle — 250 km
    // apart, i.e. far outside the viewport at the resting zoom.
    act(() => {
      TestRenderer.create(
        <WhereMap {...baseProps} markers={FOCUSED_MARKERS} followMarker={MARKERS[1]} followZoom={15} />,
      );
    });

    expect(mockAppleView.props?.cameraPosition?.coordinates).toEqual({
      latitude: MARKERS[1].lat,
      longitude: MARKERS[1].lng,
    });
  });

  it('opens at the RESTING zoom, never the tighter followZoom', () => {
    act(() => {
      TestRenderer.create(
        <WhereMap {...baseProps} markers={FOCUSED_MARKERS} followMarker={MARKERS[1]} followZoom={15} />,
      );
    });

    // baseProps.initialCamera.zoom (12) — the caller's resting framing — not 15.
    expect(mockAppleView.props?.cameraPosition?.zoom).toBe(12);
  });

  it('opens on the fallback (last-known) point when the focused event has no pin', () => {
    act(() => {
      TestRenderer.create(
        <WhereMap {...baseProps} followMarker={undefined} followFallback={FALLBACK} followZoom={15} />,
      );
    });

    // The TRUE fallback coordinate — the red stand-in pin is drawn north-lifted,
    // but the camera centers on the real point (see the north-lift suite above).
    expect(mockAppleView.props?.cameraPosition?.coordinates).toEqual(FALLBACK.coordinates);
  });

  it('falls back to the resting camera when there is nothing to follow', () => {
    act(() => {
      TestRenderer.create(<WhereMap {...baseProps} />);
    });

    expect(mockAppleView.props?.cameraPosition).toEqual(baseProps.initialCamera);
  });

  // `cameraPosition` is an OPENING camera: expo-maps re-applies it on every change
  // using the PROP's zoom, so leaving it live let an upstream recompute (a geocode
  // landing, a data refresh) snap the camera back to the resting view and clobber
  // the zoom the user had pinched to. Post-mount moves must go through the follow
  // effect alone, which recenters at the live zoom.
  it('freezes cameraPosition after mount so a data refresh cannot snap the camera or zoom', () => {
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <WhereMap {...baseProps} markers={FOCUSED_MARKERS} followMarker={MARKERS[1]} followZoom={15} />,
      );
    });
    const atMount = mockAppleView.props?.cameraPosition;

    // Upstream recomputes the resting camera (a later geocode moved the
    // most-frequent place) and the timeline is scrubbed to another pin.
    act(() => {
      jest.advanceTimersByTime(200); // clear the camera throttle from the mount move
    });
    act(() => {
      tree.update(
        <WhereMap
          {...baseProps}
          markers={FOCUSED_MARKERS_PORTLAND}
          initialCamera={{ coordinates: { latitude: 40, longitude: -120 }, zoom: 3 }}
          followMarker={MARKERS[0]}
          followZoom={15}
        />,
      );
    });

    expect(mockAppleView.props?.cameraPosition).toEqual(atMount);
    // The scrub still moved the camera — via the imperative path, at the live zoom.
    expect(mockSetCameraPosition.mock.calls.at(-1)?.[0]).toEqual({
      coordinates: { latitude: MARKERS[0].lat, longitude: MARKERS[0].lng },
      zoom: 12,
    });
  });
});

describe('WhereMap non-active pin styling', () => {
  it('should style the non-active base pin as a white body with a blue center dot', () => {
    const svg = readPinSvg('pin-base.svg');

    const whiteBody = /<path[^>]*\bfill="#FFFFFF"/i.test(svg);
    const blueDot = svg.includes(`<circle`) && svg.includes(`fill="${BrightColors.accent}"`);

    expect(whiteBody).toBe(true);
    expect(blueDot).toBe(true);
    // The old muted-grey body must be gone.
    expect(svg).not.toContain('#9AA0AA');
  });

  it('should leave the focused pin red (unchanged)', () => {
    const svg = readPinSvg('pin-focused.svg');

    const redBody = /<path[^>]*\bfill="#E23B3B"/i.test(svg);

    expect(redBody).toBe(true);
    // Focused pin is not restyled to the base white/blue look.
    expect(svg).not.toContain(`fill="#FFFFFF" stroke`);
  });

});
