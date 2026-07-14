import { Component, type ErrorInfo, type ReactNode, useEffect, useMemo, useRef } from 'react';
import { Platform, StyleSheet, View, type ViewStyle } from 'react-native';

import { type Palette } from '@/constants/theme';
import { isUsableCoord, type PlaceMarker } from '@/lib/place-markers';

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
  selectMarker?: (id?: string, options?: { zoom?: number; moveCamera?: boolean }) => void;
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
};

function WhereMapInner({
  style,
  markers,
  initialCamera,
  onMarkerClick,
  followMarker,
  followZoom,
}: WhereMapProps): React.ReactNode {
  const appleMapRef = useRef<AppleMapHandle>(null);
  const googleMapRef = useRef<GoogleMapHandle>(null);
  const lastMoveAtRef = useRef(0);
  const trailingRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!followMarker) return;
    // Never animate the camera to a non-finite / Null-Island (0,0) target.
    if (!isUsableCoord(followMarker.lat, followMarker.lng)) return;
    const target: CameraTarget = {
      coordinates: { latitude: followMarker.lat, longitude: followMarker.lng },
      zoom: followZoom,
    };
    const place = followMarker.location;

    // Authoritative move: iOS repositions instantly via setCameraPosition, then
    // selectMarker only highlights (moveCamera:false). All expo-maps calls are
    // optional-chained so a build without the native module stays crash-safe.
    const move = (): void => {
      lastMoveAtRef.current = Date.now();
      if (Platform.OS === 'ios') {
        const ref = appleMapRef.current;
        ref?.setCameraPosition?.(target);
        ref?.selectMarker?.(place, { zoom: followZoom, moveCamera: false });
      } else if (Platform.OS === 'android') {
        googleMapRef.current?.setCameraPosition?.({ ...target, duration: CAMERA_ANIMATION_MS });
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
  }, [followMarker, followZoom]);

  // Route native marker clicks through here. Scrubbing highlights the focused
  // meet-up via a programmatic selectMarker, and Apple Maps emits onMarkerClick
  // for that selection — an echo that can arrive at any time (notably after the
  // camera settles on release). Rather than race it with a timer, we drop any
  // click whose place is already the focused meet-up: a "tap" on the marker the
  // scrubber is sitting on is an echo, never a new filter intent. Taps on a
  // DIFFERENT marker still reach the caller to set the place filter.
  const handleMarkerClick = (place: string): void => {
    if (!place) return;
    if (place === followMarker?.location) return;
    onMarkerClick(place);
  };

  const markerPayload = useMemo(
    () =>
      markers.map((m) => ({
        id: m.location,
        title: m.location,
        coordinates: { latitude: m.lat, longitude: m.lng },
        tintColor: m.color,
        focused: m.focused ?? false,
      })),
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
        markers={markerPayload.map((m) => ({
          id: m.id,
          title: m.title,
          coordinates: m.coordinates,
          tintColor: m.tintColor,
          systemImage: 'mappin.circle.fill',
        }))}
        onMarkerClick={(e: { id?: string; title?: string }) =>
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
        markers={markerPayload.map((m) => ({
          id: m.id,
          title: m.title,
          coordinates: m.coordinates,
          zIndex: m.focused ? 1 : 0,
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
