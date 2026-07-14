import { Component, type ErrorInfo, type ReactNode, useEffect, useMemo, useRef } from 'react';
import { Platform, StyleSheet, View, type ViewStyle } from 'react-native';

import { type Palette } from '@/constants/theme';
import {
  FOCUSED_MARKER_ZINDEX,
  isUsableCoord,
  partitionFocusedMarkers,
  type PlaceMarker,
} from '@/lib/place-markers';

type ExpoMapsModule = {
  AppleMaps?: {
    View: React.ComponentType<Record<string, unknown>>;
    MapColorScheme: { AUTOMATIC: unknown };
  };
  GoogleMaps?: {
    View: React.ComponentType<Record<string, unknown>>;
    MapColorScheme: { FOLLOW_SYSTEM: unknown };
  };
};

let expoMaps: ExpoMapsModule | null = null;
try {
  // Dynamic require keeps build-14 OTAs safe when the native expo-maps module is absent.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  expoMaps = require('expo-maps') as ExpoMapsModule;
} catch {
  expoMaps = null;
}

function nativeMapViewAvailable(): boolean {
  if (!expoMaps) return false;
  if (Platform.OS === 'ios') return Boolean(expoMaps.AppleMaps?.View);
  if (Platform.OS === 'android') return Boolean(expoMaps.GoogleMaps?.View);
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

type CameraTarget = {
  coordinates: { latitude: number; longitude: number };
  zoom: number;
};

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

  useEffect(() => {
    // Prefer following the focused located pin; otherwise fall back to a region
    // framing the nearest pins (when the focused meet-up has no usable place).
    let target: CameraTarget | undefined;
    if (followMarker && isUsableCoord(followMarker.lat, followMarker.lng)) {
      target = {
        coordinates: { latitude: followMarker.lat, longitude: followMarker.lng },
        zoom: followZoom,
      };
    } else if (followFallback) {
      target = followFallback;
    }
    if (!target) return;
    const cam: CameraTarget = target;

    // Authoritative camera move only. We deliberately do NOT call selectMarker to
    // highlight the focused pin: that native call emits a synthetic onMarkerClick
    // echo that polluted the search field on release. The focused pin is instead
    // highlighted purely via its rendered marker props (tint + draw-on-top from
    // `markers`). All expo-maps calls are optional-chained so a build without the
    // native module stays crash-safe.
    const move = (): void => {
      lastMoveAtRef.current = Date.now();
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

  // Focused-pin-on-top (Apple Maps). SwiftUI `Map` exposes NO z-order prop and
  // ignores `.zIndex()`, but it DOES draw same-type annotations in array order —
  // the LAST one composites on top of overlapping neighbors. Our earlier attempts
  // failed only because base pins were `Marker`s (a different MapKit layer that
  // paints above custom `Annotation`s). The native patch (patches/expo-maps+*.patch)
  // draws `focused` annotations LAST, so here we put EVERY iOS pin in the single
  // `annotations` layer with the focused one last → it reliably paints on top.
  //
  // Color/shape comes from the annotation's `text` GLYPH tinted via `textColor` over a
  // TRANSPARENT `backgroundColor` (expo-maps' shape branch: `RoundedRectangle().fill(
  // backgroundColor)` + `Text(textColor)`). We deliberately do NOT use the patched
  // `systemImage`/SF-Symbol path: on build 16 it rendered white (no tint) and on build
  // 17 (patched with `.symbolRenderingMode`/`.foregroundStyle`) it rendered NOTHING at
  // all on-device — an `Image(systemName:)` inside a MapKit `Annotation` produced an
  // empty view. A tinted text glyph is the only path the shipped binaries reliably draw.
  // Base pin = a clean muted dot (transparent fill + tinted `●` glyph, so no grey/white
  // box); focused = a LARGER red `⬤` glyph, also transparent fill → PIN ONLY, no white
  // box; it stands out by color + size and is drawn last so it sits on top.
  // All pins stay visible. No programmatic selection → genuine taps are the only source
  // of onAnnotationClick.
  const { base: baseMarkers, focused: focusedMarkers } = useMemo(
    () => partitionFocusedMarkers(markers),
    [markers],
  );

  if (Platform.OS === 'ios' && expoMaps?.AppleMaps?.View) {
    const AppleMapsView = expoMaps.AppleMaps.View;
    const colorScheme = expoMaps.AppleMaps.MapColorScheme?.AUTOMATIC;
    // Fully-transparent fill (all channels 0 → clear regardless of channel order) so a
    // pin shows ONLY its glyph — no white/grey RoundedRectangle box behind it.
    const CLEAR = '#00000000';
    const appleAnnotations = [
      ...baseMarkers.map((m) => ({
        id: m.location,
        title: m.location,
        coordinates: { latitude: m.lat, longitude: m.lng },
        // Clean muted DOT: transparent fill + a `●` text glyph tinted via `textColor`
        // (a text glyph honors the tint on-device, unlike the SF-Symbol branch).
        backgroundColor: CLEAR,
        text: '●',
        textColor: m.color,
        focused: false,
      })),
      // Focused pin LAST → the native renderer draws it on top of overlaps. A LARGER red
      // `⬤` glyph on a transparent fill: PIN ONLY (no white box), standing out by color
      // + size so it clearly reads as THE active pin above the muted dots.
      ...focusedMarkers.map((m) => ({
        id: m.location,
        title: m.location,
        coordinates: { latitude: m.lat, longitude: m.lng },
        backgroundColor: CLEAR,
        text: '⬤',
        textColor: m.color,
        focused: true,
      })),
    ];
    return (
      <AppleMapsView
        ref={appleMapRef}
        style={[styles.map, style]}
        cameraPosition={initialCamera}
        colorScheme={colorScheme}
        properties={{ isMyLocationEnabled: false, selectionEnabled: true }}
        uiSettings={{
          myLocationButtonEnabled: false,
          compassEnabled: false,
          scaleBarEnabled: false,
        }}
        markers={[]}
        annotations={appleAnnotations}
        onAnnotationClick={(e: { id?: string; title?: string }) =>
          handleMarkerClick(e.id ?? e.title ?? '')
        }
      />
    );
  }

  if (Platform.OS === 'android' && expoMaps?.GoogleMaps?.View) {
    const GoogleMapsView = expoMaps.GoogleMaps.View;
    const colorScheme = expoMaps.GoogleMaps.MapColorScheme?.FOLLOW_SYSTEM;
    return (
      <GoogleMapsView
        ref={googleMapRef}
        style={[styles.map, style]}
        cameraPosition={initialCamera}
        colorScheme={colorScheme}
        properties={{ isMyLocationEnabled: false }}
        uiSettings={{ myLocationButtonEnabled: false }}
        markers={markers.map((m) => ({
          id: m.location,
          title: m.location,
          coordinates: { latitude: m.lat, longitude: m.lng },
          zIndex: m.focused ? FOCUSED_MARKER_ZINDEX : 0,
        }))}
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
