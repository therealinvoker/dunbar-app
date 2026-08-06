/**
 * WEB-ONLY WhereMap — the desktop/browser counterpart of the native
 * (iOS/Android) `WhereMap.tsx`. React Native Web / Metro resolve `.web.tsx` over
 * `.tsx` on web, so the Electron desktop (which loads the Expo web build) picks
 * this up while phones keep the `expo-maps` path in `WhereMap.tsx`, untouched.
 *
 * It renders an interactive MapLibre GL JS map with the same public API the app
 * already consumes: `WhereMap`, `isWhereMapAvailable`, `whereMapWrapStyle`, and
 * `LAST_KNOWN_MARKER_ID`, plus the identical `WhereMapProps` shape.
 *
 * Tile provider: CARTO's free, no-API-key GL basemaps — `voyager` (light) and
 * `dark-matter` (dark) — selected by the app theme so the map obeys light/dark
 * exactly like the native AUTOMATIC color scheme.
 *   Privacy: Map tiles are fetched from CARTO (basemaps.cartocdn.com); the map
 *   viewport coordinates are sent to that tile host as tiles are requested. No
 *   API key/account is used, and these styles are self-hostable later if we want
 *   to stop sending viewport data to a third party. (OpenFreeMap —
 *   https://tiles.openfreemap.org/styles/positron — is a drop-in fallback, but it
 *   has no true dark style, so we use CARTO for a real light/dark pair.)
 */

import 'maplibre-gl/dist/maplibre-gl.css';

import {
  AttributionControl,
  Map as MapLibreMap,
  Marker as MapLibreMarker,
  NavigationControl,
  setWorkerUrl,
} from 'maplibre-gl';
import { useEffect, useRef } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';

import { type Palette } from '@/constants/theme';
import { desktopRailInset } from '@/lib/desktop-shell';
import { useColors, useIsDark } from '@/hooks/use-theme';
import {
  isUsableCoord,
  type MapViewport,
  partitionFocusedMarkers,
  type PlaceMarker,
} from '@/lib/place-markers';

import { collapseCompactAttribution } from './mapAttribution';

// maplibre-gl@6 (ESM-only) resolves its tile-decode Web Worker from
// `import.meta.url` (`new Worker(new URL('./maplibre-gl-worker.mjs', ...))`).
// Metro bundles maplibre into the app entry chunk, so that URL points at a
// worker file Metro never emits — the request 404s, the desktop SPA fallback
// returns index.html (text/html), the module worker refuses to load, and no
// tiles decode (map paints only the basemap background). We ship the worker
// (and the shared chunk it imports) verbatim from public/, served at the site
// root, and point maplibre at it. The worker's own `./maplibre-gl-shared.mjs`
// import then resolves to /maplibre-gl-shared.mjs (the second copied file).
// COUPLING: public/maplibre-gl-worker.mjs and public/maplibre-gl-shared.mjs are
// copies of node_modules/maplibre-gl/dist/*; any maplibre upgrade MUST re-copy
// both so they match the installed version.
setWorkerUrl('/maplibre-gl-worker.mjs');

/**
 * CARTO no-key GL basemap styles, one per app appearance (see file header).
 * Light uses `voyager` (softly-tinted land + gently-colored roads) rather than
 * the near-grayscale `positron` — a tasteful, less-muted middle ground that
 * stays legible under the friend pins. Dark stays `dark-matter`. Both share the
 * same CARTO GL style schema, so `setStyle` swaps between them cleanly.
 */
const STYLE_LIGHT = 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json';
const STYLE_DARK = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';

/** Default zoom when a camera target omits one (mirrors the native fallback). */
const DEFAULT_ZOOM = 11;
/** Duration of a camera-follow ease, in ms. */
const FOLLOW_DURATION_MS = 400;
/**
 * Debounce (ms) for viewport emits: MapLibre fires `moveend` after every pan/zoom
 * (and after each camera ease), so we coalesce bursts to one emit ~this long after
 * motion settles — enough to keep the rail responsive without recomputing on every
 * animation step.
 */
const VIEWPORT_DEBOUNCE_MS = 275;

/**
 * Marker id for the fallback (last-known / approximate) pin — kept byte-for-byte
 * identical to the native constant so anything comparing against it (e.g.
 * `focusIndexForPlace` treating it as "no meet-up") behaves the same on web.
 */
export const LAST_KNOWN_MARKER_ID = '__dunbar_last_known__';
/** Title/tooltip for the fallback pin, marking it as approximate. */
const LAST_KNOWN_MARKER_TITLE = 'Approximate location';

/** The web map is always available (unlike native, which needs expo-maps). */
export function isWhereMapAvailable(): boolean {
  return true;
}

/** Class on the MapLibre host div — scopes the zoom-control theme CSS below. */
const MAP_HOST_CLASS = 'dunbar-where-map';
/** <style> id so the scoped zoom-control theme is injected exactly once. */
const ZOOM_STYLE_ELEMENT_ID = 'dunbar-zoom-ctrl-style';
/** <style> id so the scoped attribution-control theme is injected exactly once. */
const ATTRIB_STYLE_ELEMENT_ID = 'dunbar-attrib-ctrl-style';

/**
 * Inject (once) the CSS that themes MapLibre's `NavigationControl` (+/- zoom
 * buttons). MapLibre's own stylesheet hard-codes a white group with dark SVG
 * glyphs, which clashes with the app's dark basemap/chrome. We scope overrides
 * to our host class and drive the actual colors from CSS custom properties that
 * {@link applyZoomControlTheme} sets per-theme on the host element — so a single
 * static rule set follows light ↔ dark without re-injecting. The glyphs are SVG
 * background-images (not text), so dark mode recolors them with `invert(1)`.
 */
function ensureZoomControlStyles(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(ZOOM_STYLE_ELEMENT_ID)) return;
  const style = document.createElement('style');
  style.id = ZOOM_STYLE_ELEMENT_ID;
  style.textContent = `
.${MAP_HOST_CLASS} .maplibregl-ctrl-group {
  background: var(--dbc-zoom-bg);
  box-shadow: 0 0 0 1px var(--dbc-zoom-border);
}
.${MAP_HOST_CLASS} .maplibregl-ctrl-group button + button {
  border-top: 1px solid var(--dbc-zoom-border);
}
.${MAP_HOST_CLASS} .maplibregl-ctrl-group button .maplibregl-ctrl-icon {
  filter: var(--dbc-zoom-icon-filter);
}
.${MAP_HOST_CLASS} .maplibregl-ctrl-group button:not(:disabled):hover {
  background: var(--dbc-zoom-bg-hover);
}
.${MAP_HOST_CLASS} .maplibregl-ctrl-top-left {
  margin-left: var(--dbc-map-ctrl-left, 0);
}
`;
  document.head.appendChild(style);
}

/** Set the per-theme zoom-control color variables on the map host element. */
function applyZoomControlTheme(host: HTMLElement | null, c: Palette, isDark: boolean): void {
  if (!host) return;
  host.style.setProperty('--dbc-zoom-bg', c.surface);
  host.style.setProperty('--dbc-zoom-bg-hover', c.surfaceAlt);
  host.style.setProperty('--dbc-zoom-border', c.border);
  // The +/- glyphs are near-black SVGs; invert them to read on a dark control.
  host.style.setProperty('--dbc-zoom-icon-filter', isDark ? 'invert(1)' : 'none');
  // The Where map is now FULL-BLEED under the desktop nav rail, so the top-left
  // zoom control would otherwise hide behind it. Push it right by the rail width
  // so it sits in the visible corridor. 0 off desktop (no rail), so the control
  // keeps MapLibre's default 10px inset in a plain browser / native.
  host.style.setProperty('--dbc-map-ctrl-left', `${desktopRailInset()}px`);
}

/**
 * Inject (once) the CSS that themes MapLibre's compact `AttributionControl` — the
 * ⓘ pill (collapsed) and the "© CARTO, © OpenStreetMap contributors" text it
 * expands to. Same pattern as {@link ensureZoomControlStyles}: scoped to our host
 * class, colors driven by CSS custom properties {@link applyAttributionTheme}
 * sets per-theme, so one static rule set follows light ↔ dark. MapLibre's own
 * stylesheet hard-codes a white pill with a near-black ⓘ glyph and black links,
 * which clashes with the dark basemap/chrome. The control is placed BOTTOM-LEFT
 * (see the map init) so, collapsed, the ⓘ sits clear of the centered "Find
 * friends … on LinkedIn" tray and the right-hand "Friends here" rail; it is
 * pushed right past the desktop nav rail via the shared `--dbc-map-ctrl-left`
 * var so it doesn't hide under the rail (0 off desktop). The ⓘ is a
 * background-image SVG (not text), so dark mode recolors it with `invert(1)`.
 */
function ensureAttributionStyles(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(ATTRIB_STYLE_ELEMENT_ID)) return;
  const style = document.createElement('style');
  style.id = ATTRIB_STYLE_ELEMENT_ID;
  style.textContent = `
.${MAP_HOST_CLASS} .maplibregl-ctrl-bottom-left {
  margin-left: var(--dbc-map-ctrl-left, 0);
}
.${MAP_HOST_CLASS} .maplibregl-ctrl-attrib.maplibregl-compact {
  background: var(--dbc-attrib-bg);
  color: var(--dbc-attrib-fg);
  box-shadow: 0 0 0 1px var(--dbc-attrib-border);
}
.${MAP_HOST_CLASS} .maplibregl-ctrl-attrib.maplibregl-compact a {
  color: var(--dbc-attrib-link);
}
.${MAP_HOST_CLASS} .maplibregl-ctrl-attrib-button {
  filter: var(--dbc-attrib-icon-filter);
}
`;
  document.head.appendChild(style);
}

/** Set the per-theme attribution-control color variables on the map host element. */
function applyAttributionTheme(host: HTMLElement | null, c: Palette, isDark: boolean): void {
  if (!host) return;
  host.style.setProperty('--dbc-attrib-bg', c.surface);
  host.style.setProperty('--dbc-attrib-fg', c.inkSecondary);
  host.style.setProperty('--dbc-attrib-link', c.accent);
  host.style.setProperty('--dbc-attrib-border', c.border);
  // The ⓘ glyph is a near-black SVG background-image; invert it to read on a
  // dark control (mirrors the zoom glyphs).
  host.style.setProperty('--dbc-attrib-icon-filter', isDark ? 'invert(1)' : 'none');
}

type CameraTarget = {
  coordinates: { latitude: number; longitude: number };
  zoom: number;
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
   * Called (debounced) with the current viewport whenever the map settles after a
   * pan/zoom, and once after initial load. Drives the desktop viewport-based
   * "Friends here" rail. Omit off desktop / when not needed.
   */
  onViewportChange?: (viewport: MapViewport) => void;
  /**
   * Fired at the START of a USER-driven pan/zoom gesture (drag, scroll-wheel /
   * pinch zoom, double-click zoom) — NOT a programmatic camera move such as a
   * follow/fly-to `easeTo`. Distinguished by MapLibre's `movestart` carrying an
   * `originalEvent` only when the move originated from a DOM interaction. Used by
   * the Where view to auto-collapse the event overlay card the moment the user
   * grabs the map, without a programmatic fly-to (focusing an event / a search)
   * spuriously collapsing it. Omit when not needed.
   */
  onUserPanZoom?: () => void;
};

/** Build the DOM element for a normal (base or focused) place pin. */
function buildPinElement(
  m: PlaceMarker,
  c: Palette,
  onClick: (place: string) => void,
): HTMLDivElement {
  const focused = Boolean(m.focused);
  const size = focused ? 20 : 14;
  // Focused pins use their explicit tint (or the danger token); base pins are a
  // white body ringed by their muted tint (or the faint token), matching native.
  const tint = m.color ?? (focused ? c.danger : c.faint);
  const el = document.createElement('div');
  el.style.width = `${size}px`;
  el.style.height = `${size}px`;
  el.style.borderRadius = '50%';
  el.style.boxSizing = 'border-box';
  el.style.cursor = 'pointer';
  if (focused) {
    el.style.background = tint;
    el.style.border = `2px solid ${c.white}`;
    el.style.boxShadow = '0 0 0 1px rgba(0,0,0,0.25)';
  } else {
    el.style.background = c.white;
    el.style.border = `3px solid ${tint}`;
  }
  el.setAttribute('title', m.location);
  el.addEventListener('click', (event) => {
    event.stopPropagation();
    onClick(m.location);
  });
  return el;
}

/** Build the DOM element for the red fallback (last-known / approximate) pin. */
function buildFallbackElement(c: Palette): HTMLDivElement {
  const el = document.createElement('div');
  el.style.width = '20px';
  el.style.height = '20px';
  el.style.borderRadius = '50%';
  el.style.boxSizing = 'border-box';
  el.style.background = c.danger;
  el.style.border = `2px solid ${c.white}`;
  el.style.boxShadow = '0 0 0 1px rgba(0,0,0,0.25)';
  el.setAttribute('title', LAST_KNOWN_MARKER_TITLE);
  el.setAttribute('data-marker-id', LAST_KNOWN_MARKER_ID);
  return el;
}

function WhereMapInner({
  style,
  markers,
  initialCamera,
  onMarkerClick,
  followMarker,
  followZoom,
  followFallback,
  onViewportChange,
  onUserPanZoom,
}: WhereMapProps): React.ReactNode {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerObjsRef = useRef<MapLibreMarker[]>([]);
  const fallbackObjRef = useRef<MapLibreMarker | null>(null);
  // Track the applied style URL so the theme effect can skip the redundant
  // setStyle on first mount (init already set the correct one).
  const styleUrlRef = useRef<string>('');
  // Keep the latest click handler in a ref so a new callback identity (it depends
  // on the timeline in where.tsx) doesn't force every marker to be recreated.
  const onMarkerClickRef = useRef(onMarkerClick);
  // Same for the viewport callback: the map listener is bound once (init effect),
  // so it reads the latest handler through this ref.
  const onViewportChangeRef = useRef(onViewportChange);
  // Same for the user-gesture callback: the `movestart` listener is bound once
  // (init effect) and reads the latest handler through this ref.
  const onUserPanZoomRef = useRef(onUserPanZoom);

  const c = useColors();
  const isDark = useIsDark();

  useEffect(() => {
    onMarkerClickRef.current = onMarkerClick;
  }, [onMarkerClick]);

  useEffect(() => {
    onViewportChangeRef.current = onViewportChange;
  }, [onViewportChange]);

  useEffect(() => {
    onUserPanZoomRef.current = onUserPanZoom;
  }, [onUserPanZoom]);

  // Initialize the MapLibre map once. WebGL/init failures degrade to an empty
  // container so the rest of the Where screen keeps working. Effects below run
  // after this one on mount (declaration order), so they see the created map.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const url = isDark ? STYLE_DARK : STYLE_LIGHT;
    // Debounce timer for viewport emits; cleared on unmount.
    let viewportTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      const map = new MapLibreMap({
        container,
        style: url,
        center: [
          initialCamera?.coordinates.longitude ?? 0,
          initialCamera?.coordinates.latitude ?? 0,
        ],
        zoom: initialCamera?.zoom ?? DEFAULT_ZOOM,
        // Add the attribution ourselves (below) so we can place it BOTTOM-LEFT
        // and start it collapsed; the inline option only ever mounts it
        // bottom-right and expanded.
        attributionControl: false,
      });
      // OSM/CARTO REQUIRE attribution, so we keep it — but compact + collapsed to
      // just the ⓘ so the full "© CARTO, © OpenStreetMap contributors" text
      // doesn't clash with the centered "Find friends … on LinkedIn" tray by
      // default (clicking the ⓘ still expands it — see collapseCompactAttribution).
      // Bottom-LEFT keeps the collapsed ⓘ clear of that centered tray AND the
      // right-hand "Friends here" rail; a scoped CSS rule pushes it right past the
      // desktop nav rail (shared `--dbc-map-ctrl-left`, see ensureAttributionStyles).
      map.addControl(new AttributionControl({ compact: true }), 'bottom-left');
      // Zoom in/out buttons. Placed top-left (the friends rail spans the right
      // side, attribution sits bottom-left). The map is full-bleed UNDER the
      // desktop nav rail, so the top-left control is pushed right past the rail via
      // the `--dbc-map-ctrl-left` CSS var (see applyZoomControlTheme) to stay
      // visible. Compass and pitch visualizer are off (2-D map). Scroll-wheel and
      // double-click zoom stay on the MapLibre defaults.
      map.addControl(
        new NavigationControl({ showCompass: false, showZoom: true, visualizePitch: false }),
        'top-left',
      );
      // Clicking the canvas gives it a focus outline (a visible border); the UI
      // rule forbids added borders, so suppress it inline (no global CSS bleed).
      map.getCanvas().style.outline = 'none';

      // Emit the current viewport (bounds + center + zoom) so the desktop rail can
      // track what's on screen. Debounced: MapLibre fires `moveend` after every
      // pan/zoom AND after each camera ease, so coalesce bursts. Fired once on
      // `load` for the initial frame. The handler is read through a ref so it stays
      // current without re-binding.
      const emitViewport = (): void => {
        const cb = onViewportChangeRef.current;
        if (!cb) return;
        const b = map.getBounds();
        const center = map.getCenter();
        cb({
          bounds: { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() },
          center: { lat: center.lat, lng: center.lng },
          zoom: map.getZoom(),
        });
      };
      const debouncedEmitViewport = (): void => {
        if (viewportTimer) clearTimeout(viewportTimer);
        viewportTimer = setTimeout(emitViewport, VIEWPORT_DEBOUNCE_MS);
      };
      map.on('moveend', debouncedEmitViewport);
      map.on('load', emitViewport);

      // Notify on the START of a USER-driven pan/zoom so the Where overlay card can
      // auto-collapse. MapLibre sets `originalEvent` on `movestart` ONLY when the
      // move originates from a DOM interaction (drag, scroll-wheel / pinch zoom,
      // double-click zoom) — a programmatic `easeTo` (follow / fly-to) leaves it
      // undefined — so this guard fires for genuine gestures but never for the
      // camera-follow that focusing an event or a place search performs. Bound once
      // here (like the viewport emit) and read through the ref so it stays current.
      const handleUserMoveStart = (e: { originalEvent?: unknown }): void => {
        if (!e.originalEvent) return;
        onUserPanZoomRef.current?.();
      };
      map.on('movestart', handleUserMoveStart);

      // Collapse the compact attribution to just the ⓘ once it has mounted.
      // MapLibre adds `maplibregl-compact-show` (expanded) asynchronously when the
      // style's attributions populate, so we retry on both `load` and the first
      // `idle` — collapseCompactAttribution is idempotent, and MapLibre never
      // re-expands it on its own (its `_updateCompact` only ADDS the show class
      // while `maplibregl-compact` is still absent). The ⓘ click still expands it.
      const collapseAttribution = (): void => {
        collapseCompactAttribution(container);
      };
      map.on('load', collapseAttribution);
      map.once('idle', collapseAttribution);

      mapRef.current = map;
      styleUrlRef.current = url;
    } catch {
      // WebGL unavailable (or map init threw) — leave the empty container.
      mapRef.current = null;
    }
    return () => {
      if (viewportTimer) clearTimeout(viewportTimer);
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // Init-once: initialCamera/isDark are read as their first-render values on
    // purpose; later changes flow through the theme/camera effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Follow the app theme. DOM `MapLibreMarker`s are overlays that survive a
  // setStyle (only style-layer sources are cleared), so pins are left in place.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const url = isDark ? STYLE_DARK : STYLE_LIGHT;
    if (url === styleUrlRef.current) return;
    styleUrlRef.current = url;
    map.setStyle(url);
  }, [isDark]);

  // Theme the map controls (the +/- zoom buttons AND the compact attribution ⓘ /
  // text) to the current palette: inject the scoped rules once each, then push the
  // per-theme color variables onto the host so backgrounds, borders, glyphs, links,
  // and hover follow light ↔ dark.
  useEffect(() => {
    ensureZoomControlStyles();
    ensureAttributionStyles();
    applyZoomControlTheme(containerRef.current, c, isDark);
    applyAttributionTheme(containerRef.current, c, isDark);
  }, [c, isDark]);

  // Rebuild the place pins whenever the marker set (or theme colors) changes.
  // Base pins are added before focused ones so the focused pin's DOM overlay
  // composites on top.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const { base, focused } = partitionFocusedMarkers(markers);
    const objs: MapLibreMarker[] = [];
    for (const m of [...base, ...focused]) {
      if (!isUsableCoord(m.lat, m.lng)) continue;
      const el = buildPinElement(m, c, (place) => onMarkerClickRef.current(place));
      const marker = new MapLibreMarker({ element: el })
        .setLngLat([m.lng, m.lat])
        .addTo(map);
      objs.push(marker);
    }
    markerObjsRef.current = objs;
    return () => {
      objs.forEach((marker) => marker.remove());
      markerObjsRef.current = [];
    };
  }, [markers, c]);

  // The fallback (last-known / approximate) red pin — dropped at the same point
  // the camera falls back to when there's no located pin to follow, mirroring
  // native so the map is never pin-less in that case.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const followingLocated =
      Boolean(followMarker) && isUsableCoord(followMarker?.lat, followMarker?.lng);
    const fallbackCoord =
      !followingLocated && followFallback ? followFallback.coordinates : undefined;
    if (fallbackCoord) {
      fallbackObjRef.current = new MapLibreMarker({ element: buildFallbackElement(c) })
        .setLngLat([fallbackCoord.longitude, fallbackCoord.latitude])
        .addTo(map);
    }
    return () => {
      fallbackObjRef.current?.remove();
      fallbackObjRef.current = null;
    };
  }, [followMarker, followFallback, c]);

  // Camera follow: prefer the focused located pin, else the framing fallback.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (followMarker && isUsableCoord(followMarker.lat, followMarker.lng)) {
      map.easeTo({
        center: [followMarker.lng, followMarker.lat],
        zoom: followZoom,
        duration: FOLLOW_DURATION_MS,
      });
    } else if (followFallback) {
      map.easeTo({
        center: [
          followFallback.coordinates.longitude,
          followFallback.coordinates.latitude,
        ],
        zoom: followFallback.zoom,
        duration: FOLLOW_DURATION_MS,
      });
    }
  }, [followMarker, followZoom, followFallback]);

  return (
    <View style={[styles.wrap, style]}>
      {/* Raw DOM host for MapLibre (Expo web runs on react-dom). Absolutely
          fills the flex:1 wrapper so the map takes all available space. The host
          class scopes the zoom-control theme CSS (see `ensureZoomControlStyles`). */}
      <div ref={containerRef} className={MAP_HOST_CLASS} style={{ position: 'absolute', inset: 0 }} />
    </View>
  );
}

export function WhereMap(props: WhereMapProps): React.ReactNode {
  // Match native: render nothing when there are no markers to show.
  if (props.markers.length === 0) return null;
  return <WhereMapInner {...props} />;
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
});
