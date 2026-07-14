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
  /**
   * Ring/halo color drawn around the focused (red) annotation — the theme's white
   * token — so the enlarged red pin has a crisp white outline and clearly reads as
   * the active pin on top of a dense muted cluster.
   */
  focusedRingColor?: string;
};

function WhereMapInner({
  style,
  markers,
  initialCamera,
  onMarkerClick,
  followMarker,
  followZoom,
  followFallback,
  focusedRingColor = '#FFFFFF',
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

  // Apple Maps (this expo-maps version) exposes NO z-order prop for markers OR
  // annotations (only Google markers have `zIndex`), and MapKit reorders overlapping
  // views by its own heuristics — so the focused pin CANNOT be forced above an
  // overlapping neighbor from JS/OTA. We keep every pin visible (no hide/offset) and
  // render the focused one red + enlarged in a separate annotations layer as the best
  // available distinction. Guaranteed on-top needs a NATIVE change (next native build):
  // expose `displayPriority`/`zPriority` on the Apple annotation (via a UIKit MKMapView
  // representable setting `MKAnnotationView.zPriority = .max` / `displayPriority = .required`
  // for the focused pin), or programmatically SELECT the focused annotation natively
  // (MapKit draws the selected annotation above overlaps) WITHOUT emitting the JS
  // onAnnotationClick echo that would re-pollute the search field.
  const { base: baseMarkers, focused: focusedMarkers } = useMemo(
    () => partitionFocusedMarkers(markers),
    [markers],
  );

  if (Platform.OS === 'ios' && expoMaps?.AppleMaps?.View) {
    const AppleMapsView = expoMaps.AppleMaps.View;
    const colorScheme = expoMaps.AppleMaps.MapColorScheme?.AUTOMATIC;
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
        markers={baseMarkers.map((m) => ({
          id: m.location,
          title: m.location,
          coordinates: { latitude: m.lat, longitude: m.lng },
          tintColor: m.color,
          systemImage: 'mappin.circle.fill',
        }))}
        annotations={focusedMarkers.map((m) => ({
          id: m.location,
          title: m.location,
          // The native annotation view is a RoundedRectangle(fill: backgroundColor)
          // sized to its glyph, with the glyph drawn in textColor on top. There is
          // no z-order/displayPriority prop and MapKit can reorder OVERLAPPING views,
          // so we can't force this above a neighbor from JS — we make it DOMINATE
          // instead: a LARGE red (inner-circle) circle glyph on a white background,
          // so the white reads as a ring/halo around the red fill and it's clearly
          // bigger than the muted mappin pins. (All neighbor pins stay visible.)
          coordinates: { latitude: m.lat, longitude: m.lng },
          backgroundColor: focusedRingColor,
          text: '⬤',
          textColor: m.color,
        }))}
        onMarkerClick={(e: { id?: string; title?: string }) =>
          handleMarkerClick(e.id ?? e.title ?? '')
        }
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
