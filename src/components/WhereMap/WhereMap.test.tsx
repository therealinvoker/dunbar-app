/// <reference types="jest" />
import TestRenderer, { act } from 'react-test-renderer';

import { BrightColors } from '@/constants/theme';
import { type PlaceMarker } from '@/lib/place-markers';

import { LAST_KNOWN_MARKER_ID, WhereMap, type WhereMapProps } from './WhereMap';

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
// settled frame).
jest.mock('expo-image', () => ({
  useImage: () => ({ __mockImage: true }),
}));

// Capture the props expo-maps' native view receives so we can assert on the
// annotations (pins) the component builds, without a real MapKit view.
const mockAppleView = { props: null as Record<string, any> | null };
// Capture the imperative camera moves so the "keep current zoom" behavior can be
// asserted; the mock view forwards a ref exposing setCameraPosition like the real
// native view, and re-exposes its props (incl. onCameraMove) for driving events.
const mockSetCameraPosition = jest.fn();
// Capture programmatic selection calls (the iOS 18 z-order lever that lifts the
// focused pin above overlapping neighbors) so we can assert the focused pin is
// selected on mount and re-selected on scrub.
const mockSelectAnnotation = jest.fn();
jest.mock('expo-maps', () => {
  const React = require('react');
  const MockAppleMapsView = React.forwardRef((props: Record<string, any>, ref: unknown) => {
    mockAppleView.props = props;
    React.useImperativeHandle(ref, () => ({
      setCameraPosition: mockSetCameraPosition,
      selectAnnotation: mockSelectAnnotation,
    }));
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

// Same two places but with Portland focused instead, to prove the newly-focused
// pin is re-selected (lifted on top) when the timeline scrubs to a different place.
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

  it('should render a red icon pin at the fallback location when there is no located marker to follow', () => {
    render({ followMarker: undefined, followFallback: FALLBACK });

    const fallback = annotations().find((a) => a.id === LAST_KNOWN_MARKER_ID);

    expect(fallback).toBeDefined();
    expect(fallback?.coordinates).toEqual(FALLBACK.coordinates);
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

// The user reported the red focused pin rendering UNDER the white pins in a dense
// cluster. Apple annotations have no z-index and SwiftUI Map ignores array order
// for overlapping same-type pins, so the fix lifts the focused pin via iOS 18's
// selection (SwiftUI draws the SELECTED annotation frontmost) — driven by a
// programmatic selectAnnotation whenever the focused place changes.
describe('WhereMap lifts the focused pin on top via selection', () => {
  beforeEach(() => {
    mockAppleView.props = null;
    mockSelectAnnotation.mockClear();
  });

  it('selects the focused annotation on mount so it draws frontmost', () => {
    render({ markers: FOCUSED_MARKERS, followMarker: FOCUSED_MARKERS[0], followFallback: undefined });

    expect(mockSelectAnnotation).toHaveBeenCalledWith('Seattle, WA', { moveCamera: false });
  });

  it('re-selects the newly focused pin when the focused place changes (scrub)', () => {
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <WhereMap
          {...baseProps}
          markers={FOCUSED_MARKERS}
          followMarker={FOCUSED_MARKERS[0]}
        />,
      );
    });
    mockSelectAnnotation.mockClear();

    act(() => {
      tree.update(
        <WhereMap
          {...baseProps}
          markers={FOCUSED_MARKERS_PORTLAND}
          followMarker={FOCUSED_MARKERS_PORTLAND[1]}
        />,
      );
    });

    expect(mockSelectAnnotation).toHaveBeenCalledWith('Portland, OR', { moveCamera: false });
  });

  it('selects the fallback (last-known) pin when there is no located pin to follow', () => {
    render({ followMarker: undefined, followFallback: FALLBACK });

    expect(mockSelectAnnotation).toHaveBeenCalledWith(LAST_KNOWN_MARKER_ID, { moveCamera: false });
  });

  it('does not move the camera when selecting (selection is z-order only)', () => {
    render({ markers: FOCUSED_MARKERS, followMarker: FOCUSED_MARKERS[0], followFallback: undefined });

    for (const call of mockSelectAnnotation.mock.calls) {
      expect(call[1]).toEqual({ moveCamera: false });
    }
  });
});

// Selecting the focused annotation makes iOS 18 echo a synthetic annotation click
// for it; that echo must NOT re-drive the scrubber (a place with several meet-ups
// would jump to the first one), while genuine taps still register.
describe('WhereMap suppresses the selection click echo', () => {
  beforeEach(() => {
    mockAppleView.props = null;
    mockSelectAnnotation.mockClear();
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('ignores the echoed click right after selection, but honors a later genuine tap', () => {
    const onMarkerClick = jest.fn();
    act(() => {
      TestRenderer.create(
        <WhereMap
          {...baseProps}
          markers={FOCUSED_MARKERS}
          followMarker={FOCUSED_MARKERS[0]}
          onMarkerClick={onMarkerClick}
        />,
      );
    });

    // Echo arrives inside the suppression window → swallowed.
    act(() => {
      mockAppleView.props?.onAnnotationClick?.({ id: 'Seattle, WA' });
    });
    expect(onMarkerClick).not.toHaveBeenCalled();

    // After the window elapses, a genuine tap scrubs the timeline as normal.
    act(() => {
      jest.advanceTimersByTime(500);
    });
    act(() => {
      mockAppleView.props?.onAnnotationClick?.({ id: 'Portland, OR' });
    });
    expect(onMarkerClick).toHaveBeenCalledWith('Portland, OR');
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

  it('should provide a red teardrop asset for the fallback (last-known) pin', () => {
    const svg = readPinSvg('pin-fallback.svg');

    const redBody = /<path[^>]*\bfill="#C0392B"/i.test(svg);

    expect(redBody).toBe(true);
  });
});
