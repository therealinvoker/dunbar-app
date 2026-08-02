/**
 * Client-side reverse geocoding for the desktop Where rail: turn the focused
 * pin's COORDINATE into place names so the rail can operate at city scale even
 * when the pinned event location is a bare street address with no city token
 * (e.g. "8999B Trudy's Landing").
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
 * STRUCTURED RESULT (municipality vs region): BigDataCloud's top-level `city`
 * often returns a regional/administrative AGGREGATE ("Metro Vancouver Regional
 * District") rather than the municipality ("Vancouver"). Rather than throw the
 * region away, we return BOTH: `city` (the municipality, for DISPLAY) and
 * `region` (the broader aggregate, kept for context/matching), plus `candidates`
 * — a de-duplicated most-specific→broadest list used for GENEROUS name matching
 * (a friend tagged "Vancouver" OR "Metro Vancouver Regional District" both hit).
 * The municipality is recovered from `localityInfo.administrative[]` (the most
 * local non-regional admin entry) when the top-level `city` is an aggregate.
 *
 * PRIVACY / RATE-LIMIT / CACHING: results are cached in-memory per ROUNDED
 * coordinate (~110 m grid), so a given pin — and any nearby pin — resolves with a
 * single request per session, respecting the provider's fair-use limits. Genuine
 * "no locality" answers from a valid response are cached too; transient failures
 * (offline / non-200 / bad JSON) are NOT cached, so a later focus retries. Every
 * failure path resolves to the EMPTY result and the caller falls back to the raw
 * place string, so the rail never breaks when the place can't be resolved.
 */

/** BigDataCloud's no-key, CORS-enabled client reverse-geocoder. */
const ENDPOINT = 'https://api.bigdatacloud.net/data/reverse-geocode-client';

/** Round coordinates to ~110 m so nearby pins share one cache entry / one request. */
const CACHE_PRECISION = 3;

/**
 * OSM/BigDataCloud `adminLevel` at (or above) which an entry is a MUNICIPALITY
 * rather than a sub-city neighborhood/suburb. Cities/towns are adminLevel 8;
 * neighborhoods/suburbs/quarters are 9–10. Capping the municipality search at
 * this level rolls a within-city neighborhood (e.g. "Strathcona", adminLevel 10)
 * UP to its parent city ("Vancouver", adminLevel 8) for display.
 */
const CITY_MAX_ADMIN_LEVEL = 8;

/**
 * OSM/BigDataCloud `adminLevel` at (or below) which an entry is BROADER than a
 * municipality — a regional district (6), province/state (4), or country (2).
 * A municipality search must have a FLOOR as well as a cap, otherwise a point in
 * an unincorporated/electoral tract (which has no city entry) would "roll up" to
 * the province or country as if it were the city. Municipalities are adminLevel
 * 7–8, so we require `adminLevel >= CITY_MIN_ADMIN_LEVEL` (7). Entries missing an
 * `adminLevel` (recorded as 0) fall below the floor and are handled by the
 * top-level `city`/`locality` fallback in {@link parseReverseGeocode} instead.
 */
const CITY_MIN_ADMIN_LEVEL = 7;

/**
 * Names that are regional/administrative AGGREGATES or UNINCORPORATED
 * electoral areas — not a recognizable municipality. These must NEVER be used as
 * the DISPLAY city (we roll up to the actual town/city instead, or resolve to no
 * city at all when the admin ladder has none). They are kept as the `region`
 * value and still usable for matching. Covered:
 *   - regional-district / metropolitan / county / census aggregates, and
 *   - regional-district ELECTORAL AREAS / unincorporated tracts, whose OSM names
 *     look like "Electoral Area D", "Area D (Elaho/Garibaldi)", or carry an
 *     "Unincorporated" marker. These sit at city adminLevel (8) so the level cap
 *     alone can't exclude them — the NAME is what identifies them as non-cities.
 */
const REGION_NAME_RE =
  /Regional District|Metropolitan|Metro .*District|County|Census|Regional Municipality|District Municipality|Electoral Area|Unincorporated|\bArea [A-Z]\b/i;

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

type AdminEntry = { name: string; adminLevel: number; order: number };

/** Extract `localityInfo.administrative[]` as typed { name, adminLevel, order } entries. */
function adminEntries(payload: Record<string, unknown>): AdminEntry[] {
  const info = payload.localityInfo;
  if (!info || typeof info !== 'object') return [];
  const list = (info as Record<string, unknown>).administrative;
  if (!Array.isArray(list)) return [];
  const out: AdminEntry[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const name = cleanString(entry.name);
    if (!name) continue;
    const adminLevel = typeof entry.adminLevel === 'number' ? entry.adminLevel : 0;
    const order = typeof entry.order === 'number' ? entry.order : 0;
    out.push({ name, adminLevel, order });
  }
  return out;
}

/**
 * The MUNICIPALITY administrative entry — the deepest entry at city granularity:
 * not a regional aggregate or electoral area (by NAME), and within the
 * municipality adminLevel band (`CITY_MIN_ADMIN_LEVEL <= adminLevel <=
 * CITY_MAX_ADMIN_LEVEL`, i.e. 7–8). This recovers "Vancouver" when the top-level
 * `city` is the aggregate "Metro Vancouver Regional District", rolls a within-city
 * neighborhood/suburb ("Strathcona", adminLevel 10) UP to its parent city, AND —
 * with the floor — refuses to roll a point in an unincorporated/electoral tract
 * (no city entry) UP to its province/country. Returns null when no city-band
 * entry exists (an unincorporated area), so the caller can fall back to a neutral
 * label. Ties break on the higher `order` (the more-local of two same-level entries).
 */
function mostLocalMunicipality(admin: readonly AdminEntry[]): string | null {
  let best: AdminEntry | null = null;
  for (const entry of admin) {
    if (isRegionName(entry.name)) continue;
    if (entry.adminLevel > CITY_MAX_ADMIN_LEVEL) continue;
    if (entry.adminLevel < CITY_MIN_ADMIN_LEVEL) continue;
    if (
      !best ||
      entry.adminLevel > best.adminLevel ||
      (entry.adminLevel === best.adminLevel && entry.order > best.order)
    ) {
      best = entry;
    }
  }
  return best?.name ?? null;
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
 * Parse a BigDataCloud reverse-geocode payload into a {@link ReverseGeocode}.
 * Pure — unit-testable without any IO.
 *
 * Selection:
 *   - `city` (display municipality): the CITY-band entry from
 *     `localityInfo.administrative` (adminLevel 7–8, so a sub-city neighborhood
 *     rolls up to its parent city while a province/country never rolls up INTO a
 *     city); else the top-level `city` when it's a real municipality (not a
 *     regional aggregate or electoral area); else `locality` when not an
 *     aggregate. Resolves to null in an unincorporated/electoral tract with no
 *     municipality, so the caller shows a neutral label instead of a region name.
 *   - `region` (broader admin): the top-level `city` when it IS an aggregate;
 *     else the first aggregate in `administrative`; else `principalSubdivision`.
 *     Nulled when it would just duplicate the city.
 *   - `candidates`: dedup [city, locality, region, principalSubdivision],
 *     most-specific → broadest.
 */
export function parseReverseGeocode(payload: unknown): ReverseGeocode {
  if (!payload || typeof payload !== 'object') return EMPTY_REVERSE_GEOCODE;
  const record = payload as Record<string, unknown>;
  const topCity = cleanString(record.city);
  const locality = cleanString(record.locality);
  const principal = cleanString(record.principalSubdivision);
  const admin = adminEntries(record);

  // Display municipality. The admin ladder is authoritative on granularity, so we
  // take the CITY-level entry FIRST — this rolls a within-city neighborhood up to
  // its parent city even when BigDataCloud reports that neighborhood as the
  // top-level `city`. Only fall back to the top-level `city`/`locality` (when they
  // aren't regional aggregates) if the admin ladder has no city-level entry.
  let city: string | null = mostLocalMunicipality(admin);
  if (!city && topCity && !isRegionName(topCity)) city = topCity;
  if (!city && locality && !isRegionName(locality)) city = locality;

  // Broader region — kept, not discarded.
  let region: string | null = null;
  if (topCity && isRegionName(topCity)) region = topCity;
  if (!region) region = admin.find((entry) => isRegionName(entry.name))?.name ?? null;
  if (!region) region = principal;
  if (region && city && region.toLowerCase() === city.toLowerCase()) region = null;

  // Match candidates, most-specific → broadest.
  const candidates: string[] = [];
  const seen = new Set<string>();
  pushUnique(candidates, seen, city);
  pushUnique(candidates, seen, locality);
  pushUnique(candidates, seen, region);
  pushUnique(candidates, seen, principal);

  return { city, region, candidates };
}

/**
 * Reverse-geocode a coordinate to a {@link ReverseGeocode}, or the EMPTY result
 * when it can't be resolved (non-web / invalid coord / offline / rate-limited).
 * In-memory cached per rounded coordinate (see the module header). Never throws.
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
  try {
    const url = `${ENDPOINT}?latitude=${coord.lat}&longitude=${coord.lng}&localityLanguage=en`;
    const response = await fetch(url);
    // A non-200 (e.g. 429 rate-limit / 5xx) is transient — return EMPTY WITHOUT
    // caching so a later focus can retry rather than sticking on the miss.
    if (!response.ok) return EMPTY_REVERSE_GEOCODE;
    const json: unknown = await response.json();
    const parsed = parseReverseGeocode(json);
    // A valid response (even one with no place) is authoritative — cache it.
    cache.set(key, parsed);
    return parsed;
  } catch {
    // Offline / CORS / aborted / bad JSON — transient, so don't cache; retry later.
    return EMPTY_REVERSE_GEOCODE;
  }
}

/** Test-only: clear the in-memory cache so cases don't leak into each other. */
export function __clearReverseGeocodeCache(): void {
  cache.clear();
}
