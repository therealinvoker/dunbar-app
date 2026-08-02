/**
 * Background forward-geocoding of FRIEND-HOME place strings for the desktop
 * "Friends here" rail, persisted into the shared `place_coords` store so the pure
 * matcher can include/exclude each friend by COORDINATE-in-bounds instead of a
 * fragile in-view city-NAME match (the root cause of the roster undercount: a wide
 * viewport sampled only a few municipality names, so coordless friends in the rest
 * — e.g. all of Vancouver — were dropped).
 *
 * WHY a separate path from `geocode-places.ts`: that module fills `place_coords`
 * for calendar MEET-UP places via `Location.geocodeAsync` (Apple's CLGeocoder),
 * which THROWS on web/Electron — the shell where this rail renders — and its
 * background fill does NOT fall back to a web geocoder. Friend homes therefore
 * never reached `place_coords` on desktop. Here we use the web-compatible
 * `forwardGeocode` (desktop main-process bridge → OpenStreetMap Nominatim) and
 * persist each result with `savePlaceCoord`, keyed by the exact place TERM (the
 * city name / tag value), so a city is geocoded ONCE per install and every friend
 * in it resolves for free on the next store bump.
 *
 * RATE LIMITS / CACHING (three layers, so we never re-hit or hammer the geocoder):
 *   1. `place_coords` — the durable cache. `placesNeedingGeocode` skips terms
 *      already resolved `ok` and terms `failed` within the retry window, so across
 *      sessions a known city/no-match costs no request.
 *   2. an in-memory `attempted` set — dedupes within a session so overlapping
 *      viewport-driven runs never geocode the same term twice.
 *   3. serialized (concurrency 1) with a delay between requests — honours
 *      Nominatim's ≤1 req/s fair-use policy (the bridge also sends a compliant
 *      User-Agent). Runs COALESCE, so a burst of store bumps shares one drain.
 *
 * Every failure degrades cleanly: a term that can't geocode is recorded `failed`
 * (rarely retried) and the matcher keeps its existing city-name / address-component
 * fallback for that friend — so this can only ADD matches, never regress them.
 * Fire-and-forget: callers don't await. No-op unless there's real transport.
 */
import { listPlaceCoords, savePlaceCoord } from '@/data/repository';
import { forwardGeocode } from '@/lib/forward-geocode';
import { normalizePlaceKey, placesNeedingGeocode, RETRY_FAILED_AFTER_MS } from '@/lib/place-markers';

/** Nominatim fair-use is ≤1 req/s; we geocode strictly one at a time, pausing between calls. */
const GEOCODE_DELAY_MS = 1200;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Normalized keys attempted THIS session — dedupes across overlapping drains. */
const attempted = new Set<string>();

/**
 * Geocode ONE friend-home term and persist the outcome to `place_coords`. Only
 * called with geocodable, not-yet-resolved terms (see {@link pendingTerms}, which
 * drops placeholder/virtual strings and anything already cached).
 */
async function geocodeOne(term: string): Promise<void> {
  attempted.add(normalizePlaceKey(term));
  const hit = await forwardGeocode(term);
  // `ok` with coords on a hit; `failed` (coords null) otherwise. A `failed` row is
  // retried only rarely (see RETRY_FAILED_AFTER_MS) so a genuinely unresolvable
  // place stops costing requests, and the matcher falls back to name matching.
  await savePlaceCoord(term, hit ? { lat: hit.lat, lng: hit.lng } : null);
  await delay(GEOCODE_DELAY_MS);
}

/** The terms still worth geocoding: not cached `ok`, not recently `failed`, not already attempted. */
async function pendingTerms(terms: readonly string[]): Promise<string[]> {
  const cached = await listPlaceCoords();
  const notCached = placesNeedingGeocode(terms, cached, {
    now: Date.now(),
    retryFailedAfterMs: RETRY_FAILED_AFTER_MS,
  });
  return notCached.filter((term) => !attempted.has(normalizePlaceKey(term)));
}

let running = false;
let queued: readonly string[] | null = null;

async function drain(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (queued) {
      const batch = queued;
      queued = null;
      const pending = await pendingTerms(batch);
      for (const term of pending) {
        await geocodeOne(term);
      }
    }
  } finally {
    running = false;
  }
}

/**
 * Ensure each given FRIEND-HOME place term (a city name / tag value) has a
 * coordinate in the shared `place_coords` store, geocoding the missing ones lazily
 * in the background. Safe to call on every rail data change: it coalesces with any
 * in-flight run and re-reads the cache each pass, so cached/failed/attempted terms
 * are cheap no-ops. Desktop-only in practice (its sole caller gates on `enabled`).
 * Fire-and-forget — callers don't await.
 */
export function requestFriendHomeGeocode(terms: readonly string[]): void {
  if (terms.length === 0) return;
  queued = terms;
  void drain();
}

/** Test-only: reset the in-memory session state so cases don't leak into each other. */
export function __resetFriendHomeGeocode(): void {
  attempted.clear();
  running = false;
  queued = null;
}
