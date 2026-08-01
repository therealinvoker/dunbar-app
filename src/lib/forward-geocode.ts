/**
 * Client-side FORWARD geocoding for the desktop Where place search: turn a
 * free-text query ("Calgary") into a coordinate (+ bounding box) so the map can
 * fly there even when the place has NO meet-up history, event pins, or friends.
 *
 * WHY a network call, and why NOT the existing on-device geocoder: the app's
 * primary forward geocoder is `Location.geocodeAsync` (Apple's CLGeocoder), but
 * expo-location's geocoder is UNAVAILABLE on web/Electron — it THROWS in the
 * browser shell where this rail actually renders (same constraint documented in
 * `friends-here.ts` / `reverse-geocode.ts`). So a query with no local match
 * silently resolved to `null` and the map never moved. This client path works in
 * the browser and is the fallback `geocodeQuery` uses when the native geocoder
 * throws or finds nothing.
 *
 * PROVIDER: OpenStreetMap's Nominatim `search` endpoint — free, NO API KEY,
 * CORS-enabled, and it returns both a point (`lat`/`lon`) and a `boundingbox`.
 * Consistent with the app's existing no-key posture (reverse geocoding uses
 * BigDataCloud; basemap tiles come from CARTO). Only the typed query is sent; no
 * account, key, or PII. Per Nominatim's usage policy we identify the app: in a
 * browser the Origin/Referer header is sent automatically (User-Agent can't be set
 * from browser JS), and we cap it at one result and cache per query to stay well
 * under the fair-use limit.
 *
 * CACHING / RATE-LIMIT: results are cached in-memory per normalized query, so a
 * repeated search costs a single request per session. A genuine "no match" from a
 * valid response is cached too; transient failures (offline / non-200 / bad JSON)
 * are NOT cached, so a later search retries. Every failure path resolves to `null`
 * so the caller degrades to "no places found" rather than throwing.
 */

import { isUsableCoord, type LatLngBounds } from './place-markers';

/** Nominatim's no-key, CORS-enabled forward geocoder. */
const ENDPOINT = 'https://nominatim.openstreetmap.org/search';

/** A resolved place: its point plus a bounding box for framing, when provided. */
export type ForwardGeocode = {
  lat: number;
  lng: number;
  /** The place's bounding box for map framing, or null when only a point resolved. */
  bounds: LatLngBounds | null;
};

/** query-key → parsed result (cached only for valid responses; see module header). */
const cache = new Map<string, ForwardGeocode | null>();

/** Coerce a Nominatim numeric field (string or number) to a finite number, or null. */
function toNumber(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * Nominatim's `boundingbox` is `[south, north, west, east]` as strings. Parse it
 * into a {@link LatLngBounds}, or null when it's missing/malformed.
 */
function parseBoundingBox(value: unknown): LatLngBounds | null {
  if (!Array.isArray(value) || value.length < 4) return null;
  const south = toNumber(value[0]);
  const north = toNumber(value[1]);
  const west = toNumber(value[2]);
  const east = toNumber(value[3]);
  if (south === null || north === null || west === null || east === null) return null;
  return { south, north, west, east };
}

/**
 * Parse a Nominatim `search` payload (an array of hits) into a {@link ForwardGeocode}
 * from its FIRST usable hit, or null when the array is empty / the hit has no
 * usable coordinate. Pure — unit-testable without any IO.
 */
export function parseForwardGeocode(payload: unknown): ForwardGeocode | null {
  if (!Array.isArray(payload) || payload.length === 0) return null;
  const first = payload[0];
  if (!first || typeof first !== 'object') return null;
  const record = first as Record<string, unknown>;
  const lat = toNumber(record.lat);
  const lng = toNumber(record.lon);
  if (lat === null || lng === null || !isUsableCoord(lat, lng)) return null;
  return { lat, lng, bounds: parseBoundingBox(record.boundingbox) };
}

/**
 * Forward-geocode a free-text query to a {@link ForwardGeocode}, or null when it
 * can't be resolved (empty query / no `fetch` / offline / non-200 / no match).
 * In-memory cached per normalized query (see the module header). Never throws.
 */
export async function forwardGeocode(query: string): Promise<ForwardGeocode | null> {
  if (typeof fetch === 'undefined') return null;
  const q = query.trim();
  if (!q) return null;
  const key = q.toLowerCase();
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  try {
    const url = `${ENDPOINT}?format=json&limit=1&addressdetails=0&q=${encodeURIComponent(q)}`;
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    // A non-200 (e.g. 429 rate-limit / 5xx) is transient — return null WITHOUT
    // caching so a later search can retry rather than sticking on the miss.
    if (!response.ok) return null;
    const json: unknown = await response.json();
    const parsed = parseForwardGeocode(json);
    // A valid response (even one with no match) is authoritative — cache it.
    cache.set(key, parsed);
    return parsed;
  } catch {
    // Offline / CORS / aborted / bad JSON — transient, so don't cache; retry later.
    return null;
  }
}

/** Test-only: clear the in-memory cache so cases don't leak into each other. */
export function __clearForwardGeocodeCache(): void {
  cache.clear();
}
