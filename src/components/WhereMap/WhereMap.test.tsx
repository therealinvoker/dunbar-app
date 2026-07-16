/// <reference types="jest" />
import TestRenderer, { act } from 'react-test-renderer';

import { type PlaceMarker } from '@/lib/place-markers';

import { LAST_KNOWN_MARKER_ID, WhereMap, type WhereMapProps } from './WhereMap';

// Known red so the fallback pin's tint is deterministic regardless of the active
// palette; WhereMap only reads `danger` from the theme for the last-known pin.
const DANGER = '#DD0000';
jest.mock('@/hooks/use-theme', () => ({
  useColors: () => ({ danger: DANGER }),
}));

// Bundled pin PNGs resolve async via expo-image's `useImage`; return a truthy ref
// so `pinsReady` is true and the base annotations render (mirrors a settled frame).
jest.mock('expo-image', () => ({
  useImage: () => ({ __mockImage: true }),
}));

// Capture the props expo-maps' native view receives so we can assert on the
// annotations (pins) the component builds, without a real MapKit view.
const mockAppleView = { props: null as Record<string, any> | null };
jest.mock('expo-maps', () => ({
  AppleMaps: {
    View: (props: Record<string, any>) => {
      mockAppleView.props = props;
      return null;
    },
    MapColorScheme: { AUTOMATIC: 'automatic' },
  },
  GoogleMaps: {
    View: () => null,
    MapColorScheme: { FOLLOW_SYSTEM: 'follow' },
  },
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

  it('should render a red pin at the fallback location when there is no located marker to follow', () => {
    render({ followMarker: undefined, followFallback: FALLBACK });

    const fallback = annotations().find((a) => a.id === LAST_KNOWN_MARKER_ID);

    expect(fallback).toBeDefined();
    expect(fallback?.coordinates).toEqual(FALLBACK.coordinates);
    expect(fallback?.tintColor).toBe(DANGER);
  });

  it('should draw the fallback pin as a tinted SF Symbol (no PNG icon) on top', () => {
    render({ followMarker: undefined, followFallback: FALLBACK });

    const fallback = annotations().find((a) => a.id === LAST_KNOWN_MARKER_ID);

    expect(fallback?.systemImage).toBeTruthy();
    expect(fallback?.icon).toBeUndefined();
    expect(fallback?.focused).toBe(true);
  });

  it('should NOT render the fallback pin when a located marker is being followed', () => {
    const followMarker = MARKERS[0];

    render({ followMarker, followFallback: FALLBACK });

    const fallback = annotations().find((a) => a.id === LAST_KNOWN_MARKER_ID);
    const tinted = annotations().filter((a) => a.tintColor === DANGER);

    expect(fallback).toBeUndefined();
    expect(tinted).toHaveLength(0);
  });

  it('should keep the normal located pins as icon annotations, untinted', () => {
    const followMarker = MARKERS[0];

    render({ followMarker, followFallback: FALLBACK });

    const located = annotations().filter((a) => a.id !== LAST_KNOWN_MARKER_ID);

    expect(located).toHaveLength(MARKERS.length);
    expect(located.every((a) => a.icon !== undefined)).toBe(true);
    expect(located.every((a) => a.tintColor === undefined)).toBe(true);
  });
});
