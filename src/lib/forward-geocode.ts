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

import { isDesktopShell } from '@/lib/desktop-shell';

import { isUsableCoord, type LatLngBounds } from './place-markers';

/** Nominatim's no-key, CORS-enabled forward geocoder. */
const ENDPOINT = 'https://nominatim.openstreetmap.org/search';

/** A resolved place: its point plus a bounding box for framing, when provided. */
export type ForwardGeocode = {
  lat: number;
  lng: number;
  /** The place's bounding box for map framing, or null when only a point resolved. */
  bounds: LatLngBounds | null;
  /**
   * Nominatim's `importance` score (0–1) for the hit — a rough prominence signal
   * used to rank in-view municipalities for the LinkedIn CTA when no population is
   * available. Null when the provider didn't return it (e.g. the desktop bridge,
   * which returns only point + bounds). See `largest-city.ts`.
   */
  importance: number | null;
  /**
   * The place's population when the provider reports it (`extratags.population`,
   * requested with `extratags=1`) — the PREFERRED "largest city" ranking signal.
   * Null when absent (many hits, and the desktop bridge, omit it).
   */
  population: number | null;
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

/** Read `extratags.population` (a string or number) from a Nominatim hit, or null. */
function parsePopulation(record: Record<string, unknown>): number | null {
  const extratags = record.extratags;
  if (!extratags || typeof extratags !== 'object') return null;
  const pop = toNumber((extratags as Record<string, unknown>).population);
  return pop !== null && pop > 0 ? pop : null;
}

/**
 * Parse a Nominatim `search` payload (an array of hits) into a {@link ForwardGeocode}
 * from its FIRST usable hit, or null when the array is empty / the hit has no
 * usable coordinate. Also carries the hit's `importance` and (when present)
 * `extratags.population` for ranking in-view cities. Pure — unit-testable without IO.
 */
export function parseForwardGeocode(payload: unknown): ForwardGeocode | null {
  if (!Array.isArray(payload) || payload.length === 0) return null;
  const first = payload[0];
  if (!first || typeof first !== 'object') return null;
  const record = first as Record<string, unknown>;
  const lat = toNumber(record.lat);
  const lng = toNumber(record.lon);
  if (lat === null || lng === null || !isUsableCoord(lat, lng)) return null;
  return {
    lat,
    lng,
    bounds: parseBoundingBox(record.boundingbox),
    importance: toNumber(record.importance),
    population: parsePopulation(record),
  };
}

/**
 * The desktop shell's main-process forward-geocode bridge (installed by
 * dunbar-desktop/preload-app.js). It returns an already-parsed `{ lat, lng, bounds }`
 * (or null) so we don't re-run the Nominatim-array `parseForwardGeocode` on it —
 * we just validate the shape defensively below since it crosses the IPC boundary.
 */
type ForwardGeocodeBridge = (
  query: string,
) => Promise<
  | { lat?: unknown; lng?: unknown; bounds?: unknown; importance?: unknown; population?: unknown }
  | null
  | undefined
>;

/**
 * The desktop bridge when running inside the Electron shell (and it's actually
 * installed), or undefined off-desktop / in a plain browser — where we fall back
 * to the browser `fetch` path below.
 */
function desktopForwardGeocodeBridge(): ForwardGeocodeBridge | undefined {
  if (!isDesktopShell() || typeof window === 'undefined') return undefined;
  const fn = (window as unknown as { __dunbarForwardGeocode?: ForwardGeocodeBridge })
    .__dunbarForwardGeocode;
  return typeof fn === 'function' ? fn : undefined;
}

/** Validate the desktop bridge's `bounds` object, or null when it's missing/malformed. */
function normalizeBridgeBounds(value: unknown): LatLngBounds | null {
  if (!value || typeof value !== 'object') return null;
  const b = value as Record<string, unknown>;
  const south = toNumber(b.south);
  const north = toNumber(b.north);
  const west = toNumber(b.west);
  const east = toNumber(b.east);
  if (south === null || north === null || west === null || east === null) return null;
  return { south, north, west, east };
}

/**
 * Validate the desktop bridge's already-parsed result, or null. The current bridge
 * returns only `{ lat, lng, bounds }` (no ranking metadata), so `importance` /
 * `population` normalize to null unless a future bridge starts forwarding them —
 * in which case they're picked up here with no further change.
 */
function normalizeBridgeResult(raw: unknown): ForwardGeocode | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { lat?: unknown; lng?: unknown; bounds?: unknown; importance?: unknown; population?: unknown };
  const lat = toNumber(r.lat);
  const lng = toNumber(r.lng);
  if (lat === null || lng === null || !isUsableCoord(lat, lng)) return null;
  const population = toNumber(r.population);
  return {
    lat,
    lng,
    bounds: normalizeBridgeBounds(r.bounds),
    importance: toNumber(r.importance),
    population: population !== null && population > 0 ? population : null,
  };
}

/**
 * Forward-geocode a free-text query to a {@link ForwardGeocode}, or null when it
 * can't be resolved (empty query / no transport / offline / non-200 / no match).
 * In-memory cached per normalized query (see the module header). Never throws.
 *
 * On the desktop shell it prefers the main-process bridge (compliant User-Agent +
 * system CA set — see dunbar-desktop/lib/forwardGeocode.js), which avoids the
 * webview's Nominatim throttling / CORS / TLS-proxy failures. Everywhere else it
 * uses the browser `fetch` path.
 */
export async function forwardGeocode(query: string): Promise<ForwardGeocode | null> {
  const q = query.trim();
  if (!q) return null;
  const key = q.toLowerCase();
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const bridge = desktopForwardGeocodeBridge();
  return bridge ? forwardGeocodeViaBridge(bridge, q, key) : forwardGeocodeViaFetch(q, key);
}

/**
 * Desktop path: resolve via the main-process bridge. Only a POSITIVE result is
 * cached — the bridge collapses "no match" and transient failures both to null, so
 * caching null would stick on a failure; leaving it uncached lets a later search
 * retry. Never throws.
 */
async function forwardGeocodeViaBridge(
  bridge: ForwardGeocodeBridge,
  q: string,
  key: string,
): Promise<ForwardGeocode | null> {
  try {
    const parsed = normalizeBridgeResult(await bridge(q));
    if (parsed) cache.set(key, parsed);
    return parsed;
  } catch {
    // The bridge is defensive and shouldn't reject, but never let it throw here.
    return null;
  }
}

/** Browser path: `fetch` Nominatim directly (native / standalone web). Never throws. */
async function forwardGeocodeViaFetch(q: string, key: string): Promise<ForwardGeocode | null> {
  if (typeof fetch === 'undefined') return null;
  try {
    // `extratags=1` surfaces `extratags.population` when OSM has it — the preferred
    // "largest city" ranking signal (see `largest-city.ts`); `importance` is always
    // present. Still capped at one hit and cached, so this adds no extra requests.
    const url = `${ENDPOINT}?format=json&limit=1&addressdetails=0&extratags=1&q=${encodeURIComponent(q)}`;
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
