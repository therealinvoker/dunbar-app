import { useImage } from 'expo-image';
import {
  Component,
  type ErrorInfo,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Platform, StyleSheet, View, type ViewStyle } from 'react-native';

import { type Palette } from '@/constants/theme';
import { useIsDark } from '@/hooks/use-theme';
import {
  FOCUSED_MARKER_ZINDEX,
  isUsableCoord,
  type MapViewport,
  partitionFocusedMarkers,
  type PlaceMarker,
} from '@/lib/place-markers';

// `MapColorScheme` values used to make the map follow the APP's resolved theme
// (`useIsDark`) rather than the OS. Verified against expo-maps@56.0.7's
// `AppleMapsColorScheme` (AUTOMATIC | LIGHT | DARK) and `GoogleMapsColorScheme`
// (LIGHT | DARK | FOLLOW_SYSTEM) — see node_modules/expo-maps/build/**/*.types.d.ts.
type ExpoMapsModule = {
  AppleMaps?: {
    View: React.ComponentType<Record<string, unknown>>;
    MapColorScheme: { AUTOMATIC: unknown; LIGHT: unknown; DARK: unknown };
  };
  GoogleMaps?: {
    View: React.ComponentType<Record<string, unknown>>;
    MapColorScheme: { FOLLOW_SYSTEM: unknown; LIGHT: unknown; DARK: unknown };
  };
};

// Resolve the native `expo-maps` module LAZILY (memoized) instead of at module
// load. Requiring `expo-maps` triggers native-module registration that costs
// ~400ms on the device's FIRST call — and that call previously fired the moment
// `WhereMap.tsx` was first imported (i.e. synchronously during the Where tab's
// first mount, which is what made its first commit ~450ms while every other tab
// mounts in <120ms). Deferring the require to the first actual availability check
// / map render lets the caller pay it AFTER interactions, off the tab's mount
// path. `undefined` = not yet resolved; `null` = resolved-and-absent (keeps
// build-14 OTAs safe when the native module is missing).
let expoMaps: ExpoMapsModule | null | undefined;
function getExpoMaps(): ExpoMapsModule | null {
  if (expoMaps === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      expoMaps = require('expo-maps') as ExpoMapsModule;
    } catch {
      expoMaps = null;
    }
  }
  return expoMaps;
}

function nativeMapViewAvailable(): boolean {
  const maps = getExpoMaps();
  if (!maps) return false;
  if (Platform.OS === 'ios') return Boolean(maps.AppleMaps?.View);
  if (Platform.OS === 'android') return Boolean(maps.GoogleMaps?.View);
  return false;
}

export function isWhereMapAvailable(): boolean {
  return nativeMapViewAvailable();
}

type MapErrorBoundaryProps = {
  children: ReactNode;
};

type MapErrorBoundaryState = {
  failed: boolean;
};

class MapErrorBoundary extends Component<MapErrorBoundaryProps, MapErrorBoundaryState> {
  state: MapErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): MapErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Native module missing or mount failed — degrade to no map.
  }

  render(): ReactNode {
    if (this.state.failed) return null;
    return this.props.children;
  }
}

/**
 * Leading+trailing throttle so the camera keeps panning DURING a continuous
 * scrub (moves right away, then at most once per interval) instead of a pure
 * trailing debounce that only fired after motion stopped. A final trailing move
 * settles the camera on the last focused meet-up when the drag ends.
 */
const CAMERA_THROTTLE_MS = 80;
/** Android animated-move duration; iOS `setCameraPosition` repositions instantly. */
const CAMERA_ANIMATION_MS = 350;

/**
 * Max zoom-level delta that counts as an ECHO of our own programmatic recenter
 * rather than a real user gesture. When we `setCameraPosition({ zoom })`, expo-maps
 * builds a square-in-degrees region (`convertToMapCameraPosition` in
 * `MapUtils.swift`) which MapKit then EXPANDS to fill the view's aspect ratio, and
 * `onMapCameraChange` reports that back as a slightly WIDER zoom
 * (`log2(360 / longitudeDelta)`). Feeding that drifted value back into
 * `currentZoomRef` made every recenter compound a small zoom-OUT — the "scrubbing
 * zooms the map out" regression, which surfaced once the fallback pin (commit
 * 1b442f6) started recentering on pinless scrubs too. So the first camera report
 * right after our own move is treated as this echo (and ignored for the live zoom)
 * when it's within this tolerance; a genuine pinch moves the zoom by more and still
 * registers. ~1.5 covers MapKit's aspect re-fit (≈log2(view aspect), <1 in
 * practice) with margin, while staying well under a real pinch step.
 */
const ZOOM_ECHO_TOLERANCE = 1.5;

/**
 * How far NORTH to nudge the RENDERED coordinate of the focused (red) pin so its
 * head pokes ABOVE overlapping base pins in a dense cluster, expressed as a
 * fraction of the viewport's (cos-corrected) longitude span. iOS has no z-order
 * or pixel-anchor prop on annotations (verified in expo-maps@56.0.7), so a
 * coordinate nudge is the only lever. Deriving from the viewport span (below)
 * keeps the ON-SCREEN lift roughly constant across zooms — the offset shrinks as
 * you zoom in, instead of a fixed degree offset that would fling the pin far
 * north at street level. ~0.05 ≈ a couple % of the map height (a pin-head or so).
 * Tuned around the metro/city zooms the user lands on (DEFAULT_RESTING_ZOOM = 9);
 * on-device tweakable via this one constant.
 */
const FOCUSED_PIN_LIFT_FRACTION = 0.05;

/**
 * Latitude delta (degrees, north-positive) to lift the focused pin at the current
 * zoom. expo-maps' `zoom` is `log2(360 / viewportLongitudeSpan)` (see
 * `AppleMapsViewiOS18.swift` `onMapCameraChange`), so the viewport spans
 * `360 / 2^zoom` degrees of longitude; we lift by a small fraction of that,
 * cos-corrected to latitude so the screen lift is even-handed by latitude. Returns
 * 0 when the zoom is unknown (pre-first-frame) so the pin stays at its true spot.
 */
export function focusedPinNorthOffset(zoom: number | undefined, lat: number): number {
  if (typeof zoom !== 'number' || !Number.isFinite(zoom)) return 0;
  const longitudeSpan = 360 / Math.pow(2, zoom);
  return FOCUSED_PIN_LIFT_FRACTION * longitudeSpan * Math.cos((lat * Math.PI) / 180);
}

/**
 * Marker id for the fallback (last-known / approximate) pin. Deliberately not a
 * real place string, so a tap on it resolves to no meet-up (`focusIndexForPlace`
 * returns -1) and is a safe no-op instead of scrubbing the timeline.
 */
export const LAST_KNOWN_MARKER_ID = '__dunbar_last_known__';
/** Callout title for the fallback pin, marking it as approximate rather than live. */
const LAST_KNOWN_MARKER_TITLE = 'Approximate location';

type CameraTarget = {
  coordinates: { latitude: number; longitude: number };
  zoom: number;
};

/**
 * The camera the native view should OPEN at: the focused (red) pin when there is
 * one, else the fallback (last-known) point, else the caller's resting camera.
 *
 * Why this is not just `initialCamera`: `initialCamera` frames the RESTING view
 * (the most-frequent meet-up place — see `where.tsx`), which is rarely where the
 * focused event is. Centering on the focused pin used to be delegated ENTIRELY to
 * the imperative `setCameraPosition` in the follow effect below, and on iOS that
 * call races the native view's own camera init:
 *
 *   .onAppear { if !state.hasInitializedCamera {
 *                 state.mapCameraPosition = convertToMapCamera(props.cameraPosition)
 *                 state.hasInitializedCamera = true } }   // AppleMapsViewiOS18.swift
 *
 * `setCameraPosition` does NOT set `hasInitializedCamera`, so when our (async,
 * over-the-bridge) call lands BEFORE SwiftUI's first layout pass, `.onAppear`
 * overwrites it with `cameraPosition` and the map settles on the resting region
 * for good — the reported "red pin is off-screen when the map first loads". By
 * handing the native view the follow target as its OWN opening camera, both sides
 * of that race agree and the pin is centered whoever wins.
 *
 * The ZOOM stays the caller's resting zoom (`DEFAULT_RESTING_ZOOM`, currently 9) —
 * never `followZoom` — so opening centered does not also open zoomed in.
 */
function openingCameraTarget(
  initialCamera: CameraTarget | undefined,
  followMarker: PlaceMarker | undefined,
  followFallback: CameraTarget | undefined,
  followZoom: number,
): CameraTarget | undefined {
  const zoom = initialCamera?.zoom ?? followZoom;
  if (followMarker && isUsableCoord(followMarker.lat, followMarker.lng)) {
    return { coordinates: { latitude: followMarker.lat, longitude: followMarker.lng }, zoom };
  }
  if (followFallback) return { coordinates: followFallback.coordinates, zoom };
  return initialCamera;
}

type AppleMapHandle = {
  setCameraPosition?: (config?: CameraTarget) => void;
};

type GoogleMapHandle = {
  setCameraPosition?: (config?: CameraTarget & { duration?: number }) => void;
};

export type WhereMapProps = {
  style?: ViewStyle;
  markers: readonly PlaceMarker[];
  initialCamera?: CameraTarget;
  onMarkerClick: (place: string) => void;
  followMarker?: PlaceMarker;
  followZoom: number;
  /**
   * Where to move the camera when there is NO located pin to follow (the focused
   * meet-up is virtual / placeholder / not-yet-geocoded) — a region framing the
   * nearest located pins, so the map zooms out instead of sitting still.
   */
  followFallback?: CameraTarget;
  /**
   * Viewport change callback (web-only feature — the desktop rail is web-only).
   * Accepted here for prop parity so callers can pass it unconditionally; the
   * native map does not emit viewport changes.
   */
  onViewportChange?: (viewport: MapViewport) => void;
  /**
   * User pan/zoom-gesture callback (web-only feature — see WhereMap.web.tsx).
   * Accepted here for prop parity so callers can pass it unconditionally; the
   * native map does not emit this signal.
   */
  onUserPanZoom?: () => void;
};

function WhereMapInner({
  style,
  markers,
  initialCamera,
  onMarkerClick,
  followMarker,
  followZoom,
  followFallback,
}: WhereMapProps): React.ReactNode {
  const appleMapRef = useRef<AppleMapHandle>(null);
  const googleMapRef = useRef<GoogleMapHandle>(null);
  const lastMoveAtRef = useRef(0);
  const trailingRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // True between our OWN programmatic recenter and the camera report it triggers, so
  // that self-echo can be told apart from a user gesture (see ZOOM_ECHO_TOLERANCE).
  const pendingSelfMoveRef = useRef(false);

  // The map's LIVE zoom level. Seeded from the initial (default, zoomed-out)
  // camera, then kept in sync with the real viewport via `onCameraMove` (which
  // fires on user pinch/zoom and once on mount). Scrub/pan-to-place moves reuse
  // this instead of imposing a fixed zoom, so recentering never changes the zoom
  // the user (or the default framing) is currently at. A ref — not state — so
  // updating it never re-renders the map or re-runs the move effect.
  const currentZoomRef = useRef<number | undefined>(initialCamera?.zoom);

  // The camera handed to the native view, captured ONCE on the first render and
  // FROZEN — `cameraPosition` is an opening camera, not a live one.
  //
  // Frozen because expo-maps re-applies it on every change
  // (`.onChange(of: props.cameraPosition)` in AppleMapsViewiOS18.swift) using the
  // PROP's zoom. `initialCamera` is recomputed upstream whenever the meet-up /
  // geocode data changes, so leaving it live let a background geocode landing
  // mid-session snap the camera back to the resting view AND overwrite whatever
  // zoom the user had pinched to. Every post-mount move goes through the follow
  // effect's `setCameraPosition` instead, which recenters at `currentZoomRef` —
  // that is what preserves zoom across pan and timeline scrubbing.
  // Lazy `useState` (never set) rather than a ref, because it is READ during
  // render: the initializer runs on the first render only, which is exactly the
  // capture-once semantics wanted here.
  const [openingCamera] = useState<CameraTarget | undefined>(() =>
    openingCameraTarget(initialCamera, followMarker, followFallback, followZoom),
  );
  // A RENDER-visible copy of the zoom (rounded), used ONLY to recompute the focused
  // pin's north lift so the on-screen lift stays ~constant as the user zooms. Kept
  // separate from `currentZoomRef` (which drives the camera-follow effect) and
  // deliberately NOT a dependency of that effect, so recomputing the lift never
  // re-fires a camera move. `onCameraMove` fires once per gesture END, and we bail
  // when the rounded zoom is unchanged, so this re-renders at most once per zoom
  // step — cheap.
  const [zoomLevel, setZoomLevel] = useState<number | undefined>(
    initialCamera?.zoom != null ? Math.round(initialCamera.zoom) : undefined,
  );
  const handleCameraMove = (e: { zoom?: number }): void => {
    if (typeof e?.zoom !== 'number') return;
    // Ignore the camera report that our OWN recenter triggers: MapKit re-fits the
    // region and reports back a slightly wider zoom, and storing that would compound
    // a zoom-out on the next scrub. Only genuine user gestures (a larger change, or
    // any change not immediately after our move) update the live zoom we reuse when
    // recentering. See ZOOM_ECHO_TOLERANCE.
    const cur = currentZoomRef.current;
    const isSelfMoveEcho =
      pendingSelfMoveRef.current && cur != null && Math.abs(e.zoom - cur) <= ZOOM_ECHO_TOLERANCE;
    pendingSelfMoveRef.current = false;
    if (!isSelfMoveEcho) {
      currentZoomRef.current = e.zoom;
    }
    // The pin head-lift tracks the ACTUAL on-screen zoom (echo included) so its
    // offset stays visually constant.
    const rounded = Math.round(e.zoom);
    setZoomLevel((prev) => (prev === rounded ? prev : rounded));
  };

  // Drive the map's appearance from the APP's resolved light/dark theme, not the
  // OS. `useIsDark` subscribes to the theme store, so a live theme toggle
  // re-renders this component and hands the native view the new colorScheme.
  const isDark = useIsDark();

  // Real map-pin PNGs for the iOS `icon` prop. Loaded via expo-image's useImage so
  // expo-maps receives the SharedRef<'image'> it expects. Bundled assets, so these
  // resolve almost immediately (null only on the very first frame).
  const basePinIcon = useImage(require('@/assets/images/mapPins/pin-base.png'));
  // The focused (red) PNG is used for BOTH a focused event's OWN located pin and,
  // when the focused event has no coordinate of its own, its stand-in pin at the
  // last-known / fallback location — so a pinless focused event still reads as the
  // active red event (see the fallback annotation below). The old distinct
  // `pin-fallback` art is no longer used.
  const focusedPinIcon = useImage(require('@/assets/images/mapPins/pin-focused.png'));

  useEffect(() => {
    // Recenter-only: pick the new CENTER (the focused located pin, else a nearby
    // fallback region's center), but KEEP the current zoom. The user asked that
    // scrub / pan-to-place / query-resolve moves preserve the zoom they're at
    // instead of snapping to a fixed level, so `followZoom` / `followFallback.zoom`
    // are no longer imposed — they only survive as a defensive seed before the
    // first `onCameraMove`.
    let center: { latitude: number; longitude: number } | undefined;
    if (followMarker && isUsableCoord(followMarker.lat, followMarker.lng)) {
      center = { latitude: followMarker.lat, longitude: followMarker.lng };
    } else if (followFallback) {
      center = followFallback.coordinates;
    }
    if (!center) return;
    const cam: CameraTarget = {
      coordinates: center,
      zoom: currentZoomRef.current ?? followZoom,
    };

    // Authoritative camera move only. We deliberately do NOT call selectMarker to
    // highlight the focused pin: that native call emits a synthetic onMarkerClick
    // echo that polluted the search field on release. The focused pin is instead
    // highlighted purely via its rendered marker props (tint + draw-on-top from
    // `markers`). All expo-maps calls are optional-chained so a build without the
    // native module stays crash-safe.
    const move = (): void => {
      lastMoveAtRef.current = Date.now();
      // Flag the resulting camera report as our own echo so it can't drift the zoom.
      pendingSelfMoveRef.current = true;
      if (Platform.OS === 'ios') {
        appleMapRef.current?.setCameraPosition?.(cam);
      } else if (Platform.OS === 'android') {
        googleMapRef.current?.setCameraPosition?.({ ...cam, duration: CAMERA_ANIMATION_MS });
      }
    };

    // Throttle: move on the leading edge, then coalesce rapid follow changes to
    // one move per interval, so the camera tracks the thumb live during a drag.
    if (trailingRef.current) {
      clearTimeout(trailingRef.current);
      trailingRef.current = null;
    }
    const elapsed = Date.now() - lastMoveAtRef.current;
    if (elapsed >= CAMERA_THROTTLE_MS) {
      move();
    } else {
      trailingRef.current = setTimeout(move, CAMERA_THROTTLE_MS - elapsed);
    }

    return () => {
      if (trailingRef.current) {
        clearTimeout(trailingRef.current);
        trailingRef.current = null;
      }
    };
  }, [followMarker, followZoom, followFallback]);

  // Every native marker click is now a genuine user tap: we no longer call
  // selectMarker for follow/highlight, so there is no synthetic echo to suppress.
  // Tapping a pin sets the place filter (the only gesture allowed to do so).
  const handleMarkerClick = (place: string): void => {
    if (!place) return;
    onMarkerClick(place);
  };

  // Real map-pin SHAPES via the stock expo-maps `icon` prop, which renders a PNG
  // through `Image(uiImage:).resizable().frame(50,50)` inside the PREBUILT ExpoMaps
  // XCFramework. This needs NO native patch — patching node_modules Swift is a no-op
  // because expo-maps ships as a prebuilt binary framework — so it's fully OTA-safe.
  //
  // Non-active (base) markers use a WHITE pin with a blue center dot; the focused
  // marker uses a larger red pin and is placed LAST so SwiftUI Map's array-order
  // compositing draws it on top of overlapping neighbors (there is no z-order prop).
  // expo-maps frames every icon at a fixed 50x50, so the size difference is baked
  // into the PNGs: the focused art fills its canvas, the base art is scaled down.
  // No programmatic selection → genuine taps are the only source of onAnnotationClick.
  const { base: baseMarkers, focused: focusedMarkers } = useMemo(
    () => partitionFocusedMarkers(markers),
    [markers],
  );

  // Fallback (last-known / approximate) pin. When the focused meet-up has no
  // located pin to FOLLOW (virtual / TBD / not-yet-geocoded), the camera falls
  // back to `followFallback` — mirror that exact branch here so we drop a pin at
  // the same point the map recenters on. This is what keeps the map from being
  // pin-less in the fallback case; it is tinted RED (via the danger token) so it
  // reads as an approximate last-known location, not a live meet-up place.
  const followingLocated = !!followMarker && isUsableCoord(followMarker.lat, followMarker.lng);
  const fallbackPin =
    !followingLocated && followFallback ? followFallback.coordinates : undefined;

  const maps = getExpoMaps();

  if (Platform.OS === 'ios' && maps?.AppleMaps?.View) {
    const AppleMapsView = maps.AppleMaps.View;
    const colorScheme = isDark
      ? maps.AppleMaps.MapColorScheme?.DARK
      : maps.AppleMaps.MapColorScheme?.LIGHT;
    // Icons load async on the first frame; until BOTH the base and focused PNGs are
    // ready render no base/focused pins (the map still shows) so a marker never
    // falls back to a default box even briefly. The fallback red pin only needs the
    // focused PNG, so it is gated on that alone below and shows as soon as it loads.
    const pinsReady = Boolean(basePinIcon) && Boolean(focusedPinIcon);
    const appleAnnotations = [
      ...(pinsReady
        ? [
            ...baseMarkers.map((m) => ({
              id: m.location,
              title: m.location,
              coordinates: { latitude: m.lat, longitude: m.lng },
              icon: basePinIcon,
              focused: false,
            })),
            // Focused pin: nudge the RENDERED coordinate NORTH so its head pokes
            // above overlapping base pins (iOS has no z-order/anchor prop). Only the
            // drawn coordinate moves — `id`/`title` (tap → scrub) and the follow
            // camera (which uses `followMarker`'s TRUE coords) are untouched, so a
            // tap still selects this place and recentering still centers on the real
            // spot. Non-focused pins keep their exact coordinates. Also placed LAST.
            ...focusedMarkers.map((m) => ({
              id: m.location,
              title: m.location,
              coordinates: {
                latitude: m.lat + focusedPinNorthOffset(zoomLevel, m.lat),
                longitude: m.lng,
              },
              icon: focusedPinIcon,
              focused: true,
            })),
          ]
        : []),
      // Focused event with NO coordinate of its own → render its stand-in at the
      // last-known / fallback location using the SAME red `pin-focused` art as a
      // located focused pin, so a pinless focused event still clearly reads as the
      // active red event. North-lifted (like the located focused pin) so it isn't
      // buried in a cluster. Tap is a safe no-op (LAST_KNOWN_MARKER_ID maps to no
      // meet-up) and the camera recenters on the TRUE fallback coord via
      // `followFallback`, not this lifted one. Appended LAST + `focused: true`.
      ...(fallbackPin && focusedPinIcon
        ? [
            {
              id: LAST_KNOWN_MARKER_ID,
              title: LAST_KNOWN_MARKER_TITLE,
              coordinates: {
                latitude: fallbackPin.latitude + focusedPinNorthOffset(zoomLevel, fallbackPin.latitude),
                longitude: fallbackPin.longitude,
              },
              icon: focusedPinIcon,
              focused: true,
            },
          ]
        : []),
    ];

    // Guarantee the red/active pin ALWAYS paints on top of the white base pins.
    // expo-maps' Apple annotation API exposes no z-order prop (no `zIndex` /
    // `displayPriority`), so draw order is the only lever: the LAST same-type
    // annotation composites above overlapping neighbors (MapKit's own latitude
    // heuristic can otherwise let a more-southern base pin cover the red one, and
    // the Dunbar native patch itself reorders `!focused` then `focused`). This
    // stable partition moves every `focused` annotation — the active red pin OR the
    // last-known fallback pin (only one is ever present) — to the END, making
    // "red pin last → topmost" an explicit, refactor-proof invariant on the exact
    // array handed to the native view, independent of how the segments above were
    // assembled. It mirrors the native patch's reorder, so it is reliable on both
    // the stock and patched binaries.
    const orderedAppleAnnotations = [
      ...appleAnnotations.filter((annotation) => !annotation.focused),
      ...appleAnnotations.filter((annotation) => annotation.focused),
    ];
    return (
      <AppleMapsView
        ref={appleMapRef}
        style={[styles.map, style]}
        cameraPosition={openingCamera}
        onCameraMove={handleCameraMove}
        colorScheme={colorScheme}
        properties={{ isMyLocationEnabled: false, selectionEnabled: true }}
        uiSettings={{
          myLocationButtonEnabled: false,
          compassEnabled: false,
          scaleBarEnabled: false,
        }}
        markers={[]}
        annotations={orderedAppleAnnotations}
        onAnnotationClick={(e: { id?: string; title?: string }) =>
          handleMarkerClick(e.id ?? e.title ?? '')
        }
      />
    );
  }

  if (Platform.OS === 'android' && maps?.GoogleMaps?.View) {
    const GoogleMapsView = maps.GoogleMaps.View;
    const colorScheme = isDark
      ? maps.GoogleMaps.MapColorScheme?.DARK
      : maps.GoogleMaps.MapColorScheme?.LIGHT;
    return (
      <GoogleMapsView
        ref={googleMapRef}
        style={[styles.map, style]}
        cameraPosition={openingCamera}
        onCameraMove={handleCameraMove}
        colorScheme={colorScheme}
        properties={{ isMyLocationEnabled: false }}
        uiSettings={{ myLocationButtonEnabled: false }}
        markers={[
          // Non-active pins are restyled (white pin, blue dot) via the iOS `icon`
          // PNG only; Android keeps the stock GoogleMaps markers here (differentiated
          // by zIndex). OTA ships iOS-only, and matching the white/blue look on
          // Android would mean threading the base/focused `icon` PNGs through this
          // path — deferred as out of scope for this iOS-targeted change.
          ...markers.map((m) => ({
            id: m.location,
            title: m.location,
            coordinates: { latitude: m.lat, longitude: m.lng },
            zIndex: m.focused ? FOCUSED_MARKER_ZINDEX : 0,
          })),
          // Fallback (last-known) pin so the map isn't pin-less in the fallback
          // case. GoogleMapsMarker exposes no JS color/tint prop (its stock marker
          // is already red; a custom red tint would need a native/custom-icon
          // change, out of OTA scope), so this matches the iOS red pin as closely
          // as the current API allows. Lifted above the rest via the focused zIndex.
          ...(fallbackPin
            ? [
                {
                  id: LAST_KNOWN_MARKER_ID,
                  title: LAST_KNOWN_MARKER_TITLE,
                  coordinates: fallbackPin,
                  zIndex: FOCUSED_MARKER_ZINDEX,
                },
              ]
            : []),
        ]}
        onMarkerClick={(e: { id?: string; title?: string }) =>
          handleMarkerClick(e.id ?? e.title ?? '')
        }
      />
    );
  }

  return null;
}

export function WhereMap(props: WhereMapProps): React.ReactNode {
  if (!nativeMapViewAvailable() || props.markers.length === 0) return null;

  return (
    <MapErrorBoundary>
      <View style={[styles.wrap, props.style]}>
        <WhereMapInner {...props} style={undefined} />
      </View>
    </MapErrorBoundary>
  );
}

export function whereMapWrapStyle(c: Palette): ViewStyle {
  return {
    flex: 1,
    width: '100%',
    backgroundColor: c.surfaceAlt,
  };
}

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    width: '100%',
    overflow: 'hidden',
  },
  map: {
    flex: 1,
    width: '100%',
  },
});
