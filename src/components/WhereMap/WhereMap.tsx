import { Component, type ErrorInfo, type ReactNode, useEffect, useMemo, useRef } from 'react';
import { Platform, StyleSheet, View, type ViewStyle } from 'react-native';

import { type Palette } from '@/constants/theme';
import { type PlaceMarker } from '@/lib/place-markers';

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

export type WhereMapProps = {
  style?: ViewStyle;
  markers: readonly PlaceMarker[];
  initialCamera?: {
    coordinates: { latitude: number; longitude: number };
    zoom: number;
  };
  selectedPlace?: string;
  accentColor: string;
  faintColor: string;
  onMarkerClick: (place: string) => void;
  followMarker?: PlaceMarker;
  followZoom: number;
};

function WhereMapInner({
  style,
  markers,
  initialCamera,
  selectedPlace,
  accentColor,
  faintColor,
  onMarkerClick,
  followMarker,
  followZoom,
}: WhereMapProps): React.ReactNode {
  const appleMapRef = useRef<{ setCameraPosition?: (target: unknown) => void }>(null);
  const googleMapRef = useRef<{ setCameraPosition?: (target: unknown) => void }>(null);

  useEffect(() => {
    if (!followMarker) return;
    const target = {
      coordinates: { latitude: followMarker.lat, longitude: followMarker.lng },
      zoom: followZoom,
    };
    if (Platform.OS === 'ios') appleMapRef.current?.setCameraPosition?.(target);
    else if (Platform.OS === 'android') googleMapRef.current?.setCameraPosition?.(target);
  }, [followMarker, followZoom]);

  const markerPayload = useMemo(
    () =>
      markers.map((m) => ({
        id: m.location,
        title: m.location,
        coordinates: { latitude: m.lat, longitude: m.lng },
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
          ...m,
          tintColor: m.id === selectedPlace ? accentColor : faintColor,
          systemImage: 'mappin.circle.fill',
        }))}
        onMarkerClick={(e: { id?: string; title?: string }) =>
          onMarkerClick(e.id ?? e.title ?? '')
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
        markers={markerPayload}
        onMarkerClick={(e: { id?: string; title?: string }) =>
          onMarkerClick(e.id ?? e.title ?? '')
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
