/**
 * Client-side reverse geocoding for the desktop Where rail: turn the focused
 * pin's COORDINATE into a city/locality name ("Whistler") so the rail can operate
 * at city scale even when the pinned event location is a bare street address with
 * no city token (e.g. "8999B Trudy's Landing").
 *
 * WHY a network call, and why THIS provider:
 *   - expo-location's reverse geocoder throws on web/Electron (the shell where
 *     this rail renders — see `friends-here.ts`), so it can't be used here, and
 *   - the pinned location strings frequently carry no structured city component,
 *     so string heuristics (`broadAreaSearchTerm`) can't recover the city.
 * We use BigDataCloud's `reverse-geocode-client` endpoint: free, NO API KEY,
 * CORS-enabled, and purpose-built for client-side locality lookups. This is
 * consistent with the map's existing posture (viewport coordinates are already
 * sent to CARTO for basemap tiles — see `WhereMap.web.tsx`). Only a single
 * coordinate is sent; no account, key, or PII. A durable fix would be a desktop
 * main-process reverse-geocode bridge (owned by the shell), but this client path
 * works today and degrades cleanly.
 *
 * PRIVACY / RATE-LIMIT / CACHING: results are cached in-memory per ROUNDED
 * coordinate (~110 m grid), so a given pin — and any nearby pin — resolves with a
 * single request per session, respecting the provider's fair-use limits. Genuine
 * "no locality" answers from a valid response are cached too; transient failures
 * (offline / non-200 / bad JSON) are NOT cached, so a later focus retries. Every
 * failure path resolves to `null` and the caller falls back to the raw place
 * string, so the rail never breaks when the city can't be resolved.
 */

/** BigDataCloud's no-key, CORS-enabled client reverse-geocoder. */
const ENDPOINT = 'https://api.bigdatacloud.net/data/reverse-geocode-client';

/** Round coordinates to ~110 m so nearby pins share one cache entry / one request. */
const CACHE_PRECISION = 3;

/** coord-key → resolved locality (or null for a genuine "no city" response). */
const cache = new Map<string, string | null>();

function cacheKey(lat: number, lng: number): string {
  return `${lat.toFixed(CACHE_PRECISION)},${lng.toFixed(CACHE_PRECISION)}`;
}

/**
 * Pick the best city/locality label from a BigDataCloud reverse-geocode payload,
 * preferring the most specific: `city`, then `locality`, then the region
 * (`principalSubdivision`). Returns null when none is a non-blank string. Pure —
 * unit-testable without any IO.
 */
export function localityFromReverseGeocode(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  for (const key of ['city', 'locality', 'principalSubdivision'] as const) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/**
 * Reverse-geocode a coordinate to a city/locality name, or `null` when it can't
 * be resolved (non-web / invalid coord / offline / rate-limited / no locality).
 * In-memory cached per rounded coordinate (see the module header). Never throws.
 */
export async function reverseGeocodeCity(coord: {
  lat: number;
  lng: number;
}): Promise<string | null> {
  if (typeof fetch === 'undefined') return null;
  if (!Number.isFinite(coord.lat) || !Number.isFinite(coord.lng)) return null;
  const key = cacheKey(coord.lat, coord.lng);
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  try {
    const url = `${ENDPOINT}?latitude=${coord.lat}&longitude=${coord.lng}&localityLanguage=en`;
    const response = await fetch(url);
    // A non-200 (e.g. 429 rate-limit / 5xx) is transient — return null WITHOUT
    // caching so a later focus can retry rather than sticking on the miss.
    if (!response.ok) return null;
    const json: unknown = await response.json();
    const locality = localityFromReverseGeocode(json);
    // A valid response (even one with no locality) is authoritative — cache it.
    cache.set(key, locality);
    return locality;
  } catch {
    // Offline / CORS / aborted / bad JSON — transient, so don't cache; retry later.
    return null;
  }
}

/** Test-only: clear the in-memory cache so cases don't leak into each other. */
export function __clearReverseGeocodeCache(): void {
  cache.clear();
}
