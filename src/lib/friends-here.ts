/**
 * Pure matcher for the desktop Where "Friends here" rail: given the place
 * currently in focus on the map, the people list, and each person's
 * `source:'location'` tag values, return the friends whose known home matches.
 * Framework-agnostic and side-effect-free (no React, no database, no geocoding
 * IO), mirroring the other `src/lib` helpers so it stays trivially unit-testable.
 *
 * BROADENING (Workstream A) — from "exact pinned string" to "city/area":
 * a pinned event whose location is a street address (e.g. "…, Vancouver, BC")
 * should surface EVERY friend in that city, not just friends tagged with the
 * exact same address string. We do that with COORDINATE PROXIMITY: the caller
 * passes in the focused pin's coordinate plus a `homeCoordsByKey` map (each
 * distinct home string already resolved to a coordinate via the shared
 * `place_coords` geocode cache), and a friend matches when their home coordinate
 * is within a city-scale radius ({@link FRIENDS_HERE_RADIUS_M}) of the focus.
 *
 * WHY PROXIMITY (not reverse-geocode-the-focus): expo-location's geocoder is
 * UNAVAILABLE on web — `geocodeAsync` AND `reverseGeocodeAsync` both throw in the
 * browser/Electron shell where this rail actually renders (see
 * `ExpoLocation.web`). So we cannot turn the focused coordinate into a city name
 * on desktop, nor live-geocode friend homes there. Instead we resolve home
 * strings through the shared `place_coords` cache, which the mobile app's
 * background geocoder fills and paired-sync mirrors onto the desktop DB. The
 * matcher stays PURE: all coordinate resolution happens in the hook and is passed
 * in — this function never does IO.
 *
 * Match order (highest signal first): an exact `source:'location'` tag OR a
 * tag-value within the radius; then a mailing-address component match OR a
 * mailing-address within the radius. Each person is listed at most once.
 */

import { normalizePlaceKey } from './place-markers';
import { haversineMeters } from './where-location-search';

/** The minimal shape the matcher needs from a person — the real `Person` satisfies it. */
export type FriendsHerePerson = {
  id: string;
  /** postal/mailing address, when known — the fallback signal for home location */
  mailingAddress?: string | null;
};

/** A geocoded coordinate. */
export type LatLng = { lat: number; lng: number };

/**
 * City-scale proximity radius (meters) for the "Friends here" rail: 40 km. Wide
 * enough that a street address anywhere in a metro (downtown, suburbs, outlying
 * towns) gathers the whole city's friends; tight enough that a genuinely
 * different city ~100 km away doesn't bleed in. Deliberately WIDER than the
 * place-search radius (`DEFAULT_LOCATION_SEARCH_RADIUS_M`, 25 km) because here we
 * want to include a friend who lives in a bordering suburb of the focused city,
 * not just the exact geocoded point of one meet-up venue.
 */
export const FRIENDS_HERE_RADIUS_M = 40_000;

/** Split a normalized place key into its whitespace-delimited tokens (drops blanks). */
function tokens(key: string): string[] {
  return key.split(' ').filter(Boolean);
}

/**
 * True when the leading tokens of a mailing-address COMPONENT (a comma-separated
 * chunk) are exactly the focused place's tokens. Anchoring at the START of a
 * component — rather than a bare `includes` — is what guards against the classic
 * brittle substring match: focus "York" must NOT match the component "New York"
 * (there "york" is the trailing, not leading, token), while focus "Vancouver"
 * still matches a component like "Vancouver BC V6B 1A1".
 *
 * LIMITATION (documented, deliberate): because the fallback is component- and
 * prefix-anchored, a comma-less one-line address that buries the city mid-string
 * (e.g. "123 Main St Vancouver BC") won't fallback-match, and a city that only
 * ever appears as the TAIL of a longer name can't be distinguished from that
 * longer name. Those cases are handled by the authoritative `source:'location'`
 * tag path instead (which the "Group all as <place>" action fills in).
 */
function componentMatchesFocus(componentKey: string, focusTokens: string[]): boolean {
  if (focusTokens.length === 0) return false;
  const compTokens = tokens(componentKey);
  if (compTokens.length < focusTokens.length) return false;
  for (let i = 0; i < focusTokens.length; i += 1) {
    if (compTokens[i] !== focusTokens[i]) return false;
  }
  return true;
}

/**
 * True when a mailing address names the focused place in one of its
 * comma-separated components (prefix-anchored per {@link componentMatchesFocus}).
 */
function addressMatchesFocus(
  address: string | null | undefined,
  focusTokens: string[],
): boolean {
  const key = normalizePlaceKey(address);
  if (!key) return false;
  return key
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean)
    .some((component) => componentMatchesFocus(component, focusTokens));
}

/** A home string resolves to a coordinate within `radius` of the focus. */
function coordWithinRadius(
  homeKey: string,
  focusedCoord: LatLng | null | undefined,
  homeCoordsByKey: ReadonlyMap<string, LatLng> | undefined,
  radius: number,
): boolean {
  if (!focusedCoord || !homeCoordsByKey || !homeKey) return false;
  const home = homeCoordsByKey.get(homeKey);
  if (!home) return false;
  return haversineMeters(focusedCoord, home) <= radius;
}

/**
 * The friends whose known home matches the focused place, ranked so the
 * higher-signal matches come first:
 *   1. an explicit `source:'location'` tag whose value EQUALS the focused place
 *      (normalized) OR whose value resolves to a coordinate within the radius, then
 *   2. a mailing-address fallback — a prefix-anchored component match OR the
 *      address resolving to a coordinate within the radius.
 * Input `people` order is preserved within each rank, and a person is listed at
 * most once (a tag match wins over an address match). Returns [] for a blank
 * focused name. Pure — no React, no IO (coordinates are passed IN, resolved by
 * the caller from the shared `place_coords` cache).
 *
 * The exact-tag equality is a FAST PATH: it needs no coordinate at all, so a
 * friend already tagged with the focused city (e.g. LinkedIn enrichment wrote
 * "Vancouver") matches even when nothing has been geocoded. Proximity is the
 * BROADENING path: it turns a focused street address into a whole-city match
 * whenever both the focus and the friend's home are present in the coord cache.
 */
export function friendsHere<P extends FriendsHerePerson>(args: {
  focusedName: string | null | undefined;
  people: readonly P[];
  locationTagsByPersonId: ReadonlyMap<string, readonly string[]>;
  /** The focused pin's coordinate, when known — enables city-scale proximity matching. */
  focusedCoord?: LatLng | null;
  /**
   * normalized-place-key → coordinate for candidate home strings, resolved by the
   * caller from the shared `place_coords` cache. Omit to disable proximity (exact
   * tag + address-component matching still apply).
   */
  homeCoordsByKey?: ReadonlyMap<string, LatLng>;
  /** Proximity radius in meters; defaults to {@link FRIENDS_HERE_RADIUS_M} (40 km). */
  radiusMeters?: number;
}): P[] {
  const focusedKey = normalizePlaceKey(args.focusedName);
  if (!focusedKey) return [];
  const focusTokens = tokens(focusedKey);
  const radius = args.radiusMeters ?? FRIENDS_HERE_RADIUS_M;
  const { focusedCoord, homeCoordsByKey } = args;

  const tagMatches: P[] = [];
  const addressMatches: P[] = [];

  for (const person of args.people) {
    const tagValues = args.locationTagsByPersonId.get(person.id) ?? [];
    const hasTagMatch = tagValues.some((value) => {
      const key = normalizePlaceKey(value);
      // Fast path: the tag already equals the focused place — no geocode needed.
      if (key === focusedKey) return true;
      // Broadening: the tagged city sits within the focused city's radius.
      return coordWithinRadius(key, focusedCoord, homeCoordsByKey, radius);
    });
    if (hasTagMatch) {
      tagMatches.push(person);
      continue;
    }
    const addressKey = normalizePlaceKey(person.mailingAddress);
    const hasAddressMatch =
      addressMatchesFocus(person.mailingAddress, focusTokens) ||
      coordWithinRadius(addressKey, focusedCoord, homeCoordsByKey, radius);
    if (hasAddressMatch) {
      addressMatches.push(person);
    }
  }

  return [...tagMatches, ...addressMatches];
}

/**
 * A broad, city-scale search term derived from a focused location string, for
 * the "Enrich with LinkedIn" rail action (Workstream B). We can't reverse-geocode
 * the focused coordinate to a city on desktop (the web geocoder throws), so we
 * extract the city COMPONENT from the location text: drop a leading street-address
 * component (one containing a digit) so "123 Main St, Vancouver, BC" searches
 * "Vancouver" rather than the street, and return the whole string unchanged when
 * it has no commas (already a bare place like "Vancouver").
 *
 * LIMITATION (documented): this is a heuristic, not a geocoder — a comma-less
 * one-line address ("123 Main St Vancouver BC") returns as-is, and the desktop
 * LinkedIn geo resolver (which does its own place typeahead) is the authority on
 * turning the term into a region. It's deliberately the same city we broaden the
 * rail around, so the enrichment and the rail agree on "the area in focus".
 */
export function broadAreaSearchTerm(name: string | null | undefined): string {
  const raw = (name ?? '').trim();
  if (!raw) return '';
  const parts = raw
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= 1) return raw;
  // A leading component with a digit is a street address ("123 Main St", "Apt 4");
  // the city is the next component. Otherwise the first component is the city.
  const cityIdx = /\d/.test(parts[0]) ? 1 : 0;
  return parts[cityIdx] ?? raw;
}

/**
 * How many people have ANY known home-location signal — a non-blank
 * `source:'location'` tag OR a non-blank mailing address. Drives the rail's
 * honest partial-state copy ("Home location known for N friends …") so the user
 * understands the list is only as complete as the data behind it. Pure.
 */
export function knownHomeLocationCount(args: {
  people: readonly FriendsHerePerson[];
  locationTagsByPersonId: ReadonlyMap<string, readonly string[]>;
}): number {
  let count = 0;
  for (const person of args.people) {
    const tagValues = args.locationTagsByPersonId.get(person.id) ?? [];
    const hasTag = tagValues.some((value) => normalizePlaceKey(value) !== '');
    const hasAddress = normalizePlaceKey(person.mailingAddress) !== '';
    if (hasTag || hasAddress) count += 1;
  }
  return count;
}
