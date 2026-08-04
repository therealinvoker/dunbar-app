/**
 * Client-side reverse geocoding for the desktop Where rail: turn the focused
 * pin's / viewport's COORDINATE into place names so the rail can operate at city
 * scale even when the pinned event location is a bare street address with no city
 * token (e.g. "8999B Trudy's Landing"), and so the LinkedIn CTA can resolve a
 * neighborhood-level coordinate UP to its enclosing city ("Vancouver", "Whistler").
 *
 * WHY THIS PROVIDER (and why we moved OFF BigDataCloud):
 *   - expo-location's reverse geocoder throws on web/Electron (the shell where
 *     this rail renders — see `friends-here.ts`), so it can't be used here, and
 *   - the pinned location strings frequently carry no structured city component,
 *     so string heuristics can't recover the city.
 *   - We previously used BigDataCloud's `reverse-geocode-client` endpoint, but it
 *     no longer serves explicit-coordinate lookups without a paid key: it now
 *     answers such requests with an HTTP 400 ("this endpoint does not support
 *     server-side operations … use '/data/reverse-geocode' instead"), so EVERY
 *     lookup fell through the `!response.ok` guard and resolved to EMPTY — which is
 *     exactly the reported bug (downtown-Vancouver / Whistler coordinates yielding
 *     `centerCity=none`). Rather than invent a keyed dependency, we reuse the
 *     app's EXISTING no-key geocoder: OpenStreetMap's Nominatim, already used for
 *     the Where place search (see `forward-geocode.ts`). Its `reverse` endpoint is
 *     free, no-key, and returns a full structured `address` object with the whole
 *     place hierarchy (suburb → city/town → county → state), which is what lets us
 *     climb a neighborhood up to its enclosing municipality.
 *   - Only a single coordinate is sent; no account, key, or PII — consistent with
 *     the map's existing posture (viewport coords already go to CARTO for tiles).
 *
 * DESKTOP CORS: Nominatim's `/reverse` sends NO `Access-Control-Allow-Origin`
 * header, so a direct browser `fetch` is BLOCKED by CORS on the desktop web build
 * (the Electron renderer is a web origin) — every lookup fails and the rail can't
 * resolve a city. Native (React Native) has no CORS, so the direct path is fine
 * there. On the desktop shell we therefore route the request through the Electron
 * MAIN process (Node `https`, not subject to browser CORS, with a compliant
 * User-Agent + system CA set), mirroring `forward-geocode.ts` and the relay-fetch
 * bridge; the bridge returns the raw payload and we run the SAME parser on it.
 *
 * NEIGHBORHOOD → CITY CLIMB: Nominatim's `address` separates sub-city localities
 * (`suburb`, `neighbourhood`, `quarter`, `city_district`) from the municipality
 * (`city`, `town`, `municipality`, `village`, `hamlet`). We read the municipality
 * fields FIRST — so a coordinate inside a neighborhood (e.g. "Downtown", Vancouver,
 * or "Alpine Meadows", Whistler) rolls UP to the enclosing city/town rather than
 * surfacing the neighborhood. Regional/administrative AGGREGATES and electoral
 * areas (matched by {@link REGION_NAME_RE}) are never treated as the display city;
 * they are kept as `region` and are still usable for matching. When no populated
 * municipality field is present (an unincorporated/electoral tract, or a bare
 * street with only a `road` + `county` + `state`), `city` resolves to null so the
 * caller shows a neutral label and NEVER a raw street/venue.
 *
 * PRIVACY / RATE-LIMIT / CACHING: results are cached in-memory per ROUNDED
 * coordinate (~110 m grid), so a given pin — and any nearby pin — resolves with a
 * single request per session. Requests are SERIALIZED with a minimum spacing to
 * respect Nominatim's fair-use policy (≤ ~1 request/second), since a viewport
 * change fans out to a grid of sample points; nearby/cached points cost nothing.
 * Genuine "no locality" answers from a valid response are cached too; transient
 * failures (offline / non-200 / bad JSON) are NOT cached, so a later focus retries.
 * Every failure path resolves to the EMPTY result and the caller falls back to a
 * neutral label, so the rail never breaks when a place can't be resolved.
 */

import { isDebugLoggingEnabled } from '@/lib/debug-flag';
import { isDesktopShell } from '@/lib/desktop-shell';

/**
 * OpenStreetMap Nominatim's no-key reverse geocoder. Note: `/reverse` does NOT send an
 * `Access-Control-Allow-Origin` header, so a direct browser `fetch` is blocked by CORS on the DESKTOP
 * web build (a web origin). Native (React Native) has no CORS, so the direct path works there; on the
 * desktop shell we route through the main-process bridge instead (see {@link desktopReverseGeocodeBridge}).
 */
const ENDPOINT = 'https://nominatim.openstreetmap.org/reverse';

/**
 * Reverse-geocode zoom (Nominatim `zoom` = detail level). 14 ≈ suburb/quarter
 * granularity; `addressdetails=1` returns the FULL address hierarchy regardless,
 * so the municipality is always present to climb up to.
 */
const REVERSE_ZOOM = 14;

/** Round coordinates to ~110 m so nearby pins share one cache entry / one request. */
const CACHE_PRECISION = 3;

/**
 * Minimum spacing between actual NETWORK requests (ms). Nominatim's usage policy
 * caps bulk use at ~1 request/second; a viewport change fans out to a grid of
 * points, so we serialize and space real requests to stay a good citizen (and to
 * avoid the temporary IP blocks a burst would otherwise earn). Cache hits and
 * coalesced in-flight duplicates bypass this entirely, so it only throttles
 * genuinely new coordinates.
 */
const MIN_REQUEST_INTERVAL_MS = 1000;

/**
 * Nominatim `address` fields that name a MUNICIPALITY (a real town/city), most
 * useful → least. Read BEFORE the sub-city locality fields so a neighborhood
 * coordinate climbs up to its enclosing city/town. `municipality` and `village`/
 * `hamlet` are lower-priority populated-place fallbacks.
 */
const MUNICIPALITY_FIELDS = ['city', 'town', 'municipality', 'village', 'hamlet'] as const;

/**
 * Broader admin/regional fields, most local → broadest. `county` is typically the
 * regional district ("Metro Vancouver Regional District"); `state` the province.
 */
const REGION_FIELDS = ['county', 'state_district', 'region', 'state'] as const;

/**
 * Sub-city LOCALITY fields (neighborhood / suburb / quarter). These are the levels
 * we CLIMB PAST to reach the municipality — never the display city — but they are
 * kept as match candidates. Order most-specific → broadest.
 */
const LOCALITY_FIELDS = ['neighbourhood', 'quarter', 'suburb', 'city_district'] as const;

/**
 * Names that are regional/administrative AGGREGATES or UNINCORPORATED electoral
 * areas — not a recognizable municipality. These must NEVER be used as the DISPLAY
 * city (we resolve to no city instead, showing a neutral label). Kept as `region`
 * and still usable for matching. Covers regional-district / metropolitan / county /
 * census aggregates and regional-district electoral areas / unincorporated tracts
 * ("Electoral Area D", "Area D (Elaho/Garibaldi)", an "Unincorporated" marker).
 */
const REGION_NAME_RE =
  /Regional District|Metropolitan|Metro .*District|County|Census|Regional Municipality|District Municipality|Electoral Area|Unincorporated|\bArea [A-Z]\b/i;

/**
 * Trailing municipal-type descriptor Nominatim sometimes appends to a town's name
 * (e.g. "Whistler Resort Municipality") that we strip so the CTA/rail show — and
 * LinkedIn's geo resolver receives — the clean place name ("Whistler"). Only the
 * "Resort Municipality" suffix is stripped: "Regional Municipality" / "District
 * Municipality" are AGGREGATES handled by {@link REGION_NAME_RE} above, so they are
 * intentionally NOT normalized into a city here.
 */
const MUNICIPAL_SUFFIX_RE = /\s+Resort Municipality$/i;

/** A resolved place: municipality for display, broader region, and match candidates. */
export type ReverseGeocode = {
  /** The municipality/town for DISPLAY (e.g. "Vancouver"), or null. */
  city: string | null;
  /** The broader admin/regional name (e.g. "Metro Vancouver Regional District"), or null. */
  region: string | null;
  /** De-duplicated usable place names, most-specific → broadest, for generous matching. */
  candidates: string[];
};

/** The graceful-fallback result: nothing resolved. */
export const EMPTY_REVERSE_GEOCODE: ReverseGeocode = { city: null, region: null, candidates: [] };

/** coord-key → parsed result (cached only for valid responses; see module header). */
const cache = new Map<string, ReverseGeocode>();

/** coord-key → in-flight request, so concurrent lookups of the same point coalesce. */
const inflight = new Map<string, Promise<ReverseGeocode>>();

/** Serial queue tail + timestamp of the last real network request (for spacing). */
let requestQueue: Promise<unknown> = Promise.resolve();
let lastRequestAt = 0;

function cacheKey(lat: number, lng: number): string {
  return `${lat.toFixed(CACHE_PRECISION)},${lng.toFixed(CACHE_PRECISION)}`;
}

/** Trimmed non-blank string, or null. */
function cleanString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function isRegionName(name: string): boolean {
  return REGION_NAME_RE.test(name);
}

/** Strip a trailing municipal-type descriptor ("Whistler Resort Municipality" → "Whistler"). */
function normalizeMunicipality(name: string): string {
  return name.replace(MUNICIPAL_SUFFIX_RE, '').trim();
}

/** Append a non-blank, case-insensitively-unique name to the candidate list. */
function pushUnique(out: string[], seen: Set<string>, value: string | null): void {
  if (!value) return;
  const key = value.toLowerCase();
  if (seen.has(key)) return;
  seen.add(key);
  out.push(value);
}

/**
 * Parse a Nominatim `reverse` payload (jsonv2, `addressdetails=1`) into a
 * {@link ReverseGeocode}. Pure — unit-testable without any IO.
 *
 * Selection:
 *   - `city` (display municipality): the first present {@link MUNICIPALITY_FIELDS}
 *     entry that is a real municipality (not a regional aggregate / electoral area
 *     by {@link REGION_NAME_RE}). Because the municipality fields are read BEFORE
 *     the sub-city `suburb`/`neighbourhood` locality, a neighborhood coordinate
 *     climbs UP to its enclosing city/town. Resolves to null when the address has
 *     no populated municipality (an unincorporated/electoral tract, or a bare
 *     street with only road + county + state), so the caller shows a neutral label
 *     rather than a region or a raw street/venue.
 *   - `region` (broader admin): the first present {@link REGION_FIELDS} entry
 *     (county/regional-district, else province), nulled when it duplicates `city`.
 *   - `candidates`: dedup [city, locality…, region, state], most-specific → broadest.
 */
export function parseReverseGeocode(payload: unknown): ReverseGeocode {
  if (!payload || typeof payload !== 'object') return EMPTY_REVERSE_GEOCODE;
  const record = payload as Record<string, unknown>;
  const address = record.address;
  if (!address || typeof address !== 'object') return EMPTY_REVERSE_GEOCODE;
  const addr = address as Record<string, unknown>;

  // Display municipality — climb the neighborhood/suburb UP to the enclosing
  // city/town by reading the municipality fields first, skipping regional
  // aggregates and electoral areas (which are kept only as `region`).
  let city: string | null = null;
  for (const field of MUNICIPALITY_FIELDS) {
    const raw = cleanString(addr[field]);
    if (!raw || isRegionName(raw)) continue;
    city = normalizeMunicipality(raw);
    break;
  }

  // Broader region — kept, not discarded (context + generous matching).
  let region: string | null = null;
  for (const field of REGION_FIELDS) {
    const value = cleanString(addr[field]);
    if (value) {
      region = value;
      break;
    }
  }
  if (region && city && region.toLowerCase() === city.toLowerCase()) region = null;

  // Match candidates, most-specific → broadest: city, then the sub-city locality
  // (neighborhood/suburb), the region, and the province.
  const candidates: string[] = [];
  const seen = new Set<string>();
  pushUnique(candidates, seen, city);
  for (const field of LOCALITY_FIELDS) pushUnique(candidates, seen, cleanString(addr[field]));
  pushUnique(candidates, seen, region);
  pushUnique(candidates, seen, cleanString(addr.state));

  return { city, region, candidates };
}

/**
 * Serialize a network task behind the shared queue, spacing real requests by at
 * least {@link MIN_REQUEST_INTERVAL_MS} to respect Nominatim's fair-use policy.
 * The queue never rejects the chain (each link swallows its own error), so one
 * failed lookup can't stall the rest.
 */
function scheduleRequest<T>(task: () => Promise<T>): Promise<T> {
  const result = requestQueue.then(async () => {
    const sinceLast = Date.now() - lastRequestAt;
    if (sinceLast < MIN_REQUEST_INTERVAL_MS) {
      await new Promise((resolve) => setTimeout(resolve, MIN_REQUEST_INTERVAL_MS - sinceLast));
    }
    lastRequestAt = Date.now();
    return task();
  });
  requestQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/**
 * The desktop shell's main-process reverse-geocode bridge (installed by
 * dunbar-desktop/preload-app.js). It runs the Nominatim `/reverse` request in the Electron main
 * process — which is NOT subject to browser CORS — and returns the RAW Nominatim payload (or null on
 * any failure), so we run the SAME {@link parseReverseGeocode} on it as the browser path.
 */
type ReverseGeocodeBridge = (coord: { lat: number; lng: number }) => Promise<unknown>;

/**
 * The desktop bridge when running inside the Electron shell (and it's actually installed), or
 * undefined off-desktop / in a plain browser / on native — where we fall back to the direct browser
 * `fetch` path below (which is CORS-free on native and works in a standalone browser).
 */
function desktopReverseGeocodeBridge(): ReverseGeocodeBridge | undefined {
  if (!isDesktopShell() || typeof window === 'undefined') return undefined;
  const fn = (window as unknown as { __dunbarReverseGeocode?: ReverseGeocodeBridge })
    .__dunbarReverseGeocode;
  return typeof fn === 'function' ? fn : undefined;
}

/** DUNBAR_DEBUG-gated trace of the RAW address components + resolved city, so the failing layer shows in logs. */
function logReverseGeocode(
  coord: { lat: number; lng: number },
  json: unknown,
  parsed: ReverseGeocode,
  via: 'fetch' | 'bridge',
): void {
  if (!isDebugLoggingEnabled()) return;
  const raw = json && typeof json === 'object' ? (json as Record<string, unknown>) : {};
  console.log(
    `[reverse-geocode] (${via}) ${coord.lat.toFixed(4)},${coord.lng.toFixed(4)} addresstype=${
      typeof raw.addresstype === 'string' ? raw.addresstype : 'none'
    } address=${JSON.stringify(raw.address ?? raw.error ?? null)} → city=${
      parsed.city ?? 'none'
    } region=${parsed.region ?? 'none'}`,
  );
}

/**
 * Perform ONE reverse-geocode request. Returns the parsed place and whether it is
 * authoritative (cacheable): a valid response (even one with no place) is cached;
 * a transient failure (non-200 / offline / bad JSON) is not, so a later focus
 * retries. Never throws.
 *
 * On the DESKTOP shell it prefers the main-process bridge (Node `https`, not subject to browser CORS
 * — see dunbar-desktop/lib/reverseGeocode.js), which is REQUIRED because Nominatim's `/reverse` sends
 * no `Access-Control-Allow-Origin` header so the webview's own `fetch` is blocked. Everywhere else
 * (native / standalone web) it uses the direct browser `fetch`.
 */
async function fetchReverseGeocode(coord: {
  lat: number;
  lng: number;
}): Promise<{ value: ReverseGeocode; cacheable: boolean }> {
  const bridge = desktopReverseGeocodeBridge();
  return bridge ? fetchReverseGeocodeViaBridge(bridge, coord) : fetchReverseGeocodeViaFetch(coord);
}

/**
 * Desktop path: resolve via the main-process bridge, which returns the raw Nominatim payload (or null
 * on any transport/non-200/bad-JSON failure). A payload is authoritative and cached (even one with no
 * place); a null is transient and NOT cached so a later focus retries. Never throws.
 */
async function fetchReverseGeocodeViaBridge(
  bridge: ReverseGeocodeBridge,
  coord: { lat: number; lng: number },
): Promise<{ value: ReverseGeocode; cacheable: boolean }> {
  try {
    const json = await bridge({ lat: coord.lat, lng: coord.lng });
    if (json == null) return { value: EMPTY_REVERSE_GEOCODE, cacheable: false };
    const parsed = parseReverseGeocode(json);
    logReverseGeocode(coord, json, parsed, 'bridge');
    return { value: parsed, cacheable: true };
  } catch {
    // The bridge is defensive and shouldn't reject, but never let it throw here — treat as transient.
    return { value: EMPTY_REVERSE_GEOCODE, cacheable: false };
  }
}

/** Browser/native path: `fetch` Nominatim `/reverse` directly. CORS-free on native; works in a standalone browser. Never throws. */
async function fetchReverseGeocodeViaFetch(coord: {
  lat: number;
  lng: number;
}): Promise<{ value: ReverseGeocode; cacheable: boolean }> {
  try {
    const url = `${ENDPOINT}?format=jsonv2&lat=${coord.lat}&lon=${coord.lng}&zoom=${REVERSE_ZOOM}&addressdetails=1`;
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    // A non-200 (e.g. 429 rate-limit / 5xx) is transient — return EMPTY WITHOUT
    // caching so a later focus can retry rather than sticking on the miss.
    if (!response.ok) {
      if (isDebugLoggingEnabled()) {
        console.log(
          `[reverse-geocode] (fetch) ${coord.lat.toFixed(4)},${coord.lng.toFixed(4)} → HTTP ${response.status} (transient, not cached)`,
        );
      }
      return { value: EMPTY_REVERSE_GEOCODE, cacheable: false };
    }
    const json: unknown = await response.json();
    const parsed = parseReverseGeocode(json);
    logReverseGeocode(coord, json, parsed, 'fetch');
    // A valid response (even one with no place) is authoritative — cache it.
    return { value: parsed, cacheable: true };
  } catch {
    // Offline / CORS / aborted / bad JSON — transient, so don't cache; retry later.
    return { value: EMPTY_REVERSE_GEOCODE, cacheable: false };
  }
}

/**
 * Reverse-geocode a coordinate to a {@link ReverseGeocode}, or the EMPTY result
 * when it can't be resolved (non-web / invalid coord / offline / rate-limited).
 * In-memory cached per rounded coordinate and coalesced so concurrent lookups of
 * the same point share one request (see the module header). Never throws.
 */
export async function reverseGeocodeLocality(coord: {
  lat: number;
  lng: number;
}): Promise<ReverseGeocode> {
  if (typeof fetch === 'undefined') return EMPTY_REVERSE_GEOCODE;
  if (!Number.isFinite(coord.lat) || !Number.isFinite(coord.lng)) return EMPTY_REVERSE_GEOCODE;
  const key = cacheKey(coord.lat, coord.lng);
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const pending = inflight.get(key);
  if (pending) return pending;
  const request = scheduleRequest(() => fetchReverseGeocode(coord)).then((outcome) => {
    inflight.delete(key);
    if (outcome.cacheable) cache.set(key, outcome.value);
    return outcome.value;
  });
  inflight.set(key, request);
  return request;
}

/** Test-only: clear the in-memory cache + in-flight map so cases don't leak. */
export function __clearReverseGeocodeCache(): void {
  cache.clear();
  inflight.clear();
  requestQueue = Promise.resolve();
  lastRequestAt = 0;
}
