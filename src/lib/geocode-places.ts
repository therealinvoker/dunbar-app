/**
 * On-device forward geocoding for calendar meet-up places. Turns free-text
 * location strings into coordinates via `Location.geocodeAsync` (Apple's
 * CLGeocoder on iOS — no API key, and no location-permission prompt, since
 * forward geocoding an address never touches the device's own location).
 *
 * Results are cached in SQLite (`place_coords`) so each distinct place is
 * geocoded ONCE. Requests are serialized with a delay between them to respect
 * Apple's geocoder rate limits, and calls coalesce so overlapping screen mounts
 * never geocode the same place twice concurrently.
 */
import * as Location from 'expo-location';

import { listPlaceCoords, savePlaceCoord } from '@/data/repository';
import { mapWithConcurrency } from '@/lib/async-pool';
import { forwardGeocode } from '@/lib/forward-geocode';
import {
  isGeocodableLocation,
  isUsableCoord,
  type LatLngBounds,
  placesNeedingGeocode,
  RETRY_FAILED_AFTER_MS,
} from '@/lib/place-markers';

/**
 * Apple's CLGeocoder expects requests one at a time and throttles bursts, so we
 * serialize (concurrency 1) and pause between calls — ~one request per delay,
 * comfortably under the geocoder's soft per-minute limit. Distinct place counts
 * for a personal calendar are small, so pins still fill in within seconds.
 */
const GEOCODE_CONCURRENCY = 1;
const GEOCODE_DELAY_MS = 1200;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function geocodeOne(location: string): Promise<void> {
  // Defense in depth: never geocode a placeholder or virtual (Zoom/URL/online/
  // phone) location. Mark it failed so a previously-cached bogus physical hit
  // (e.g. a Zoom link that resolved to "Detroit, MI") is neutralized if re-scanned.
  if (!isGeocodableLocation(location)) {
    await savePlaceCoord(location, null);
    return;
  }
  try {
    const results = await Location.geocodeAsync(location);
    // Reject non-finite and Null-Island (0,0) results — the geocoder returns the
    // latter for unresolved/placeholder queries, which would drop a bogus pin.
    const hit = results.find((r) => isUsableCoord(r.latitude, r.longitude));
    if (hit) {
      await savePlaceCoord(location, { lat: hit.latitude, lng: hit.longitude });
    } else {
      // A genuine "no match for this address" — cache as failed so we don't keep
      // retrying a place the geocoder simply can't resolve.
      await savePlaceCoord(location, null);
    }
  } catch {
    // Transient failure (offline / rate-limited). Leave it uncached so the next
    // mount retries, rather than poisoning the cache with a sticky failure.
  }
  await delay(GEOCODE_DELAY_MS);
}

/**
 * A geocoded query: the place's point, plus its EXTENT when we were given one.
 * `bounds` is what lets a caller ask "is this coordinate INSIDE the place the user
 * searched for?" instead of "is it within N km of that place's centre".
 *
 * `bounds` is null more often than not, and on the phone it is null nearly always:
 * {@link geocodeQuery} tries the native geocoder FIRST and that returns points with
 * no box, so a successful iOS lookup carries no extent. Only the Nominatim fallback
 * — reached when the native geocoder throws (web/Electron) or finds nothing —
 * supplies one. Treat the boxed case as the exception: whatever a caller does when
 * `bounds` is null is the behaviour it will get on an iPhone.
 */
export type GeocodedQuery = {
  lat: number;
  lng: number;
  bounds: LatLngBounds | null;
};

/**
 * On-demand forward geocoding for a single free-text query (the Where map's place
 * search). Returns the first usable coordinate for the query (with the place's
 * bounding box when the provider gave one — see {@link GeocodedQuery}), or `null`
 * when the query is empty / non-geocodable / has no usable result anywhere.
 *
 * Tries the on-device geocoder first (`Location.geocodeAsync` — Apple's CLGeocoder
 * on iOS: no API key, no location-permission prompt). But that geocoder is
 * UNAVAILABLE on web/Electron — it THROWS in the browser shell where the desktop
 * Where view renders — which is why a place with no local pins (e.g. "Calgary")
 * used to resolve to `null` and the map never moved. So when the native geocoder
 * throws OR finds nothing, we FALL BACK to the client-side `forwardGeocode`
 * (OpenStreetMap Nominatim), which works in the browser. Result: any real place
 * flies the map there regardless of meeting history. Unlike `requestGeocode`, this
 * resolves a coordinate the caller awaits so the map can pan to an arbitrary place.
 */
export async function geocodeQuery(query: string): Promise<GeocodedQuery | null> {
  const q = query.trim();
  // Never send placeholder (TBD/N/A) or virtual (Zoom/URL/online/phone) strings to
  // the geocoder — they resolve to bogus physical hits (e.g. a Zoom link → Detroit).
  if (!isGeocodableLocation(q)) return null;
  try {
    const results = await Location.geocodeAsync(q);
    // Reject non-finite and Null-Island (0,0) results the geocoder returns for
    // unresolved/placeholder queries, which would otherwise pan to nowhere.
    const hit = results.find((r) => isUsableCoord(r.latitude, r.longitude));
    // CLGeocoder reports a point and no extent, so this (the usual outcome on a
    // phone) is the `bounds: null` path.
    if (hit) return { lat: hit.latitude, lng: hit.longitude, bounds: null };
    // Native geocoder ran but found nothing — try the web forward geocoder before
    // giving up (it often resolves places CLGeocoder misses).
  } catch {
    // The native geocoder is unavailable (web/Electron throw) or failed transiently
    // — fall through to the client-side forward geocoder below.
  }
  const fallback = await forwardGeocode(q);
  return fallback ? { lat: fallback.lat, lng: fallback.lng, bounds: fallback.bounds } : null;
}

/** Geocode a set of places, skipping anything already resolved (or recently failed). */
async function geocodePendingPlaces(places: readonly string[]): Promise<void> {
  if (places.length === 0) return;
  const cached = await listPlaceCoords();
  const pending = placesNeedingGeocode(places, cached, {
    now: Date.now(),
    retryFailedAfterMs: RETRY_FAILED_AFTER_MS,
  });
  if (pending.length === 0) return;
  await mapWithConcurrency(pending, GEOCODE_CONCURRENCY, geocodeOne);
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
      await geocodePendingPlaces(batch);
    }
  } finally {
    running = false;
  }
}

/**
 * Ensure every located place has been geocoded, lazily and in the background.
 * Safe to call on every Where-screen mount / data change: it coalesces with any
 * in-flight run and re-reads the cache each pass, so uncached places geocode
 * once and cached ones are cheap no-ops. Fire-and-forget — callers don't await.
 */
export function requestGeocode(places: readonly string[]): void {
  queued = places;
  void drain();
}
