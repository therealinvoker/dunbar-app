/**
 * Pure helpers for the Where map: turning distinct located places plus their
 * cached geocode results into (a) the queue of places still needing geocoding
 * and (b) the map markers to drop, and (c) a camera target that frames them.
 * Framework-agnostic and side-effect-free — no expo-location, no database.
 */

import { decodeHtmlEntities } from './html-entities';

/** A cached geocode entry, mirroring `PlaceCoordRow` so no mapping is needed. */
export type CachedPlaceCoord = {
  location: string;
  lat: number | null;
  lng: number | null;
  status: 'ok' | 'failed';
  /** epoch ms the geocode attempt resolved */
  geocodedAt: number;
};

/** A place resolved to coordinates — one map pin. */
export type PlaceMarker = {
  location: string;
  lat: number;
  lng: number;
  /** Tint applied to the pin; the focused pin uses the accent, others a muted hue. */
  color?: string;
  /** True for the currently-focused meet-up's pin (highlighted + drawn on top). */
  focused?: boolean;
};

/** Focus + tint inputs threaded through to color and order the pins. */
export type PlaceMarkerFocus = {
  focusedPlace?: string;
  focusedColor?: string;
  mutedColor?: string;
};

/** Where the map camera should sit to frame a set of markers. */
export type MapCamera = {
  latitude: number;
  longitude: number;
  /** expo-maps zoom level (higher = closer) */
  zoom: number;
};

/** Default window before a `failed` geocode is worth retrying (7 days). */
export const RETRY_FAILED_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Placeholder / non-location tokens (normalized: lowercased, dots + spaces
 * stripped) that must never be geocoded or pinned — e.g. "TBD", "T.B.D.", "TBA",
 * "N/A", "unknown", "-". A meet-up with one of these still shows in the timeline,
 * it just has no map pin and the camera won't jump to it.
 */
const PLACEHOLDER_LOCATIONS = new Set(['tbd', 'tba', 'na', 'n/a', 'unknown', '-']);

/** Coordinates within this many degrees of 0,0 are treated as the Null Island bug. */
const NULL_ISLAND_EPS = 1e-4;

/**
 * Canonical comparison key for a place string: HTML-decoded, whitespace-collapsed,
 * trimmed, and lowercased. Used to match a marker-click payload against the place
 * we programmatically selected, so the comparison is immune to entity-encoding,
 * casing, and whitespace differences between the two sources.
 */
export function normalizePlaceKey(location: string | null | undefined): string {
  if (!location) return '';
  return decodeHtmlEntities(location).replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * True when a location string is a placeholder / "no real place" value: blank,
 * whitespace-only, or a known token (TBD/TBA/N/A/unknown/-). Such values must not
 * be geocoded and must not produce a marker.
 */
export function isPlaceholderLocation(location: string | null | undefined): boolean {
  if (!location) return true;
  const normalized = location.trim().toLowerCase();
  if (normalized === '') return true;
  const compact = normalized.replace(/[.\s]/g, '');
  if (compact === '') return true;
  return PLACEHOLDER_LOCATIONS.has(compact) || PLACEHOLDER_LOCATIONS.has(normalized);
}

/**
 * True when a coordinate pair is safe to pin/follow: both finite numbers and not
 * effectively (0, 0). Guards against geocoders that resolve an unknown place to
 * Null Island and against already-cached bad (0,0) rows in `place_coords`.
 */
export function isUsableCoord(
  lat: number | null | undefined,
  lng: number | null | undefined,
): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    !(Math.abs(lat) < NULL_ISLAND_EPS && Math.abs(lng) < NULL_ISLAND_EPS)
  );
}

const MIN_ZOOM = 2;
const MAX_ZOOM = 16;
/** Zoom used for a single (or coincident) marker where there's no span to fit. */
const SINGLE_MARKER_ZOOM = 14;
/** Pad the fitted span so pins aren't flush against the map edge. */
const SPAN_PADDING = 1.4;

function cacheByLocation(cached: readonly CachedPlaceCoord[]): Map<string, CachedPlaceCoord> {
  const map = new Map<string, CachedPlaceCoord>();
  for (const c of cached) map.set(c.location, c);
  return map;
}

/**
 * The distinct located places that still need geocoding: never-seen places, plus
 * `failed` places whose last attempt is older than `retryFailedAfterMs`. Places
 * already cached `ok`, or recently `failed`, are skipped. Input order is
 * preserved and duplicates are collapsed, so the caller can geocode each once.
 */
export function placesNeedingGeocode(
  places: readonly string[],
  cached: readonly CachedPlaceCoord[],
  opts?: { now?: number; retryFailedAfterMs?: number },
): string[] {
  const now = opts?.now ?? Date.now();
  const retryAfter = opts?.retryFailedAfterMs ?? RETRY_FAILED_AFTER_MS;
  const byLocation = cacheByLocation(cached);

  const out: string[] = [];
  const seen = new Set<string>();
  for (const place of places) {
    if (seen.has(place)) continue;
    seen.add(place);
    // Never send placeholder / non-location strings (TBD, N/A, …) to the geocoder.
    if (isPlaceholderLocation(place)) continue;
    const entry = byLocation.get(place);
    if (!entry) {
      out.push(place);
    } else if (entry.status === 'failed' && now - entry.geocodedAt >= retryAfter) {
      out.push(place);
    }
  }
  return out;
}

/**
 * Map markers for the located places that have usable coordinates (`ok` cache
 * rows with finite lat/lng). Places that failed or aren't geocoded yet get no
 * pin — they still appear in the place filter/timeline. Markers follow the order
 * of `places`, and stale cache rows for places no longer present are ignored.
 *
 * When `focus` is supplied, each pin is tinted (`focusedColor` for the focused
 * place, `mutedColor` otherwise) and the focused pin is moved to the end so it
 * draws on top of the rest where the map has no explicit z-order.
 */
export function buildPlaceMarkers(
  places: readonly string[],
  cached: readonly CachedPlaceCoord[],
  focus?: PlaceMarkerFocus,
): PlaceMarker[] {
  const byLocation = cacheByLocation(cached);
  const out: PlaceMarker[] = [];
  const seen = new Set<string>();
  for (const place of places) {
    if (seen.has(place)) continue;
    seen.add(place);
    // Placeholder / non-location strings never get a pin.
    if (isPlaceholderLocation(place)) continue;
    const entry = byLocation.get(place);
    if (
      entry &&
      entry.status === 'ok' &&
      typeof entry.lat === 'number' &&
      typeof entry.lng === 'number' &&
      // Reject non-finite and Null-Island (0,0) coords, including bad cached rows.
      isUsableCoord(entry.lat, entry.lng)
    ) {
      const marker: PlaceMarker = { location: place, lat: entry.lat, lng: entry.lng };
      if (focus) {
        const isFocused = focus.focusedPlace === place;
        marker.focused = isFocused;
        const color = isFocused ? focus.focusedColor : focus.mutedColor;
        if (color) marker.color = color;
      }
      out.push(marker);
    }
  }
  if (focus?.focusedPlace) {
    out.sort((a, b) => Number(a.focused ?? false) - Number(b.focused ?? false));
  }
  return out;
}

/**
 * A camera target that frames the given markers: centered on their bounding-box
 * midpoint with a zoom that fits their span (padded). Returns `null` when there
 * are no markers, and a close default zoom for a single/coincident cluster.
 */
export function markersCamera(markers: readonly PlaceMarker[]): MapCamera | null {
  if (markers.length === 0) return null;

  let minLat = markers[0].lat;
  let maxLat = markers[0].lat;
  let minLng = markers[0].lng;
  let maxLng = markers[0].lng;
  for (const m of markers) {
    if (m.lat < minLat) minLat = m.lat;
    if (m.lat > maxLat) maxLat = m.lat;
    if (m.lng < minLng) minLng = m.lng;
    if (m.lng > maxLng) maxLng = m.lng;
  }

  const latitude = (minLat + maxLat) / 2;
  const longitude = (minLng + maxLng) / 2;
  const span = Math.max(maxLat - minLat, maxLng - minLng) * SPAN_PADDING;

  if (span <= 0) return { latitude, longitude, zoom: SINGLE_MARKER_ZOOM };

  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.floor(Math.log2(360 / span))));
  return { latitude, longitude, zoom };
}
