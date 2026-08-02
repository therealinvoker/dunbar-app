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

import { type LatLngBounds, normalizePlaceKey } from './place-markers';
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

/** Longitude membership, tolerant of a viewport that crosses the antimeridian. */
function lngInBounds(lng: number, west: number, east: number): boolean {
  if (west <= east) return lng >= west && lng <= east;
  // Wraps past ±180 (e.g. west=170, east=-170): inside if beyond either edge.
  return lng >= west || lng <= east;
}

/**
 * A coordinate lies inside the visible map `bounds` (tolerant of a viewport that
 * crosses the antimeridian). Exported so the Where screen can reuse the SAME
 * containment test to decide whether the focused event's pin is currently framed
 * — the rule that stops a stale focused event from anchoring the resolved city
 * after the user pans away.
 */
export function pointInBounds(point: LatLng, bounds: LatLngBounds): boolean {
  return (
    point.lat >= bounds.south &&
    point.lat <= bounds.north &&
    lngInBounds(point.lng, bounds.west, bounds.east)
  );
}

/**
 * The friends whose known home is in the focused AREA. The geographic area is
 * AUTHORITATIVE and coordinate-based: the visible viewport `bounds` when present
 * (so the rail reflects exactly what's on screen), else a radius around the
 * focused pin (the pre-viewport first-frame fallback).
 *
 * MATCHING RULE (why a Vancouver friend never shows on a Whistler-focused rail):
 *   1. If ANY of a person's home strings (a `source:'location'` tag OR their
 *      mailing address) resolves to a cached coordinate, that COORDINATE is the
 *      source of truth: the person matches iff a resolved coordinate is inside the
 *      area. A name/tag/address TEXT match can NOT re-include someone whose known
 *      home coordinate is outside the area.
 *   2. Only a person we CANNOT geolocate (no cached coordinate for any home
 *      string) falls back to a text match — and only against the SPECIFIC focused
 *      city/locality names in `focusedNames`. Broad region/province/country names
 *      must be excluded by the caller (they're for DISPLAY generosity, not
 *      matching), so a coordless friend tagged only "British Columbia" never
 *      matches a Whistler rail.
 *
 * Ranking: tag matches come before address-only matches; input `people` order is
 * preserved within each rank and a person is listed at most once. Returns [] when
 * there is neither a focused name nor a viewport. Pure — no React, no IO
 * (coordinates are passed IN, resolved by the caller from `place_coords`).
 */
export function friendsHere<P extends FriendsHerePerson>(args: {
  /** A single focused place name (back-compat). Prefer `focusedNames` for generous matching. */
  focusedName?: string | null | undefined;
  /**
   * The SPECIFIC focused city/locality names — used to text-match ONLY the friends
   * we can't geolocate (no cached coordinate). The caller must pass specific
   * municipality/locality names here and EXCLUDE broad region/province/country
   * names (those are for display generosity, not matching), so a coordless friend
   * tagged only "British Columbia" doesn't match a Whistler rail. Falls back to
   * `focusedName` when omitted/empty.
   */
  focusedNames?: readonly (string | null | undefined)[];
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
  /**
   * The visible map viewport. When provided it is the AUTHORITATIVE geographic
   * filter: a person we can geolocate matches iff a resolved home coordinate is
   * inside these bounds (zoom out → bounds grow → more friends; pan away from a
   * city → its friends drop off). Falls back to `focusedCoord` + `radiusMeters`
   * (the pre-viewport first frame) when omitted.
   */
  bounds?: LatLngBounds | null;
  /**
   * The single CITY the current view resolves to — the SAME value the rail header
   * / LinkedIn "Find friends" CTA name (e.g. "Whistler"). When set, friends whose
   * HOME CITY equals it are listed IN ADDITION to the viewport matches, regardless
   * of whether their pin sits inside the current viewport rectangle. This fixes
   * the wrong empty state where the header resolves a city but the roster is empty
   * because friends' home coordinates fall just outside a zoomed-in/neighborhood
   * viewport. It is city-SPECIFIC (home city must equal this city — via the same
   * {@link broadAreaSearchTerm}-based extraction the dominant-city tally uses), so
   * a friend in a DIFFERENT city is never pulled in. Omit / leave blank when NO
   * single city resolves (an ambiguous multi-city zoom / mid-ocean) to keep the
   * strict-viewport behavior.
   */
  resolvedCity?: string | null;
  /** Proximity radius in meters; defaults to {@link FRIENDS_HERE_RADIUS_M} (40 km). */
  radiusMeters?: number;
}): P[] {
  // Normalize every candidate name to a unique, non-blank key. `focusedNames` (the
  // generous list) wins; `focusedName` is the single-name back-compat fallback.
  const rawNames =
    args.focusedNames && args.focusedNames.length > 0 ? args.focusedNames : [args.focusedName];
  const focusedKeys: string[] = [];
  const seenKeys = new Set<string>();
  for (const name of rawNames) {
    const key = normalizePlaceKey(name);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    focusedKeys.push(key);
  }
  const { bounds, focusedCoord, homeCoordsByKey } = args;
  const resolvedCityKey = normalizePlaceKey(args.resolvedCity);
  // Nothing to match against — neither a specific name, a viewport, nor a resolved
  // city. (A resolved city alone can still populate the roster by home-city name.)
  if (focusedKeys.length === 0 && !bounds && !resolvedCityKey) return [];
  const focusTokensList = focusedKeys.map(tokens);
  const radius = args.radiusMeters ?? FRIENDS_HERE_RADIUS_M;

  // Resolve a normalized home key to its cached coordinate (undefined when uncached).
  const coordFor = (key: string): LatLng | undefined =>
    key && homeCoordsByKey ? homeCoordsByKey.get(key) : undefined;

  // Is a coordinate inside the focused AREA? Viewport bounds are authoritative when
  // present; otherwise fall back to a radius around the focused pin (first frame).
  const pointInArea = (point: LatLng): boolean =>
    bounds
      ? pointInBounds(point, bounds)
      : !!focusedCoord && haversineMeters(focusedCoord, point) <= radius;

  const tagMatches: P[] = [];
  const addressMatches: P[] = [];

  for (const person of args.people) {
    const tagValues = args.locationTagsByPersonId.get(person.id) ?? [];
    const tagKeys: string[] = [];
    for (const value of tagValues) {
      const key = normalizePlaceKey(value);
      if (key) tagKeys.push(key);
    }
    const addressKey = normalizePlaceKey(person.mailingAddress);
    // The address's CITY COMPONENT ("…, Vancouver, BC V6B 1A1" → "vancouver").
    // The friend-home geocoder (`friends-here-geocode.ts`) caches a coordinate
    // under the city TERM — not the full, unique street string — so THIS key is
    // what turns a coordless mailing-address friend coordinate-authoritative once
    // their city has been geocoded (dozens of same-city friends share one lookup).
    const addressCityKey = normalizePlaceKey(broadAreaSearchTerm(person.mailingAddress));

    // If we can geolocate this person (any home string has a cached coordinate),
    // the COORDINATE is authoritative: they match only when a resolved coordinate
    // is inside the area — never via a name/address text match. Prefer the exact
    // full-address coordinate, then fall back to the address's city coordinate.
    const tagCoords = tagKeys.map(coordFor).filter((c): c is LatLng => !!c);
    const addressCoord = coordFor(addressKey) ?? coordFor(addressCityKey);
    const hasResolvableCoord = tagCoords.length > 0 || !!addressCoord;

    if (hasResolvableCoord) {
      if (tagCoords.some(pointInArea)) {
        tagMatches.push(person);
      } else if (addressCoord && pointInArea(addressCoord)) {
        addressMatches.push(person);
      }
      // Resolvable but outside the area → excluded (the whole point of the fix).
      continue;
    }

    // COORDLESS FALLBACK (can't be bounds-checked): text-match ONLY the specific
    // focused city/locality names — broad region/province names are excluded by the
    // caller, so this never pulls in a far-away friend on a province-level tag.
    if (tagKeys.some((key) => focusedKeys.includes(key))) {
      tagMatches.push(person);
      continue;
    }
    if (focusTokensList.some((focusTokens) => addressMatchesFocus(person.mailingAddress, focusTokens))) {
      addressMatches.push(person);
    }
  }

  const viewportMatches = [...tagMatches, ...addressMatches];
  if (!resolvedCityKey) return viewportMatches;

  // RESOLVED-CITY pass: the current view named a single city (what the header /
  // LinkedIn CTA show). List every friend whose HOME CITY is that city — even
  // when their pin sits OUTSIDE the current viewport rectangle — so a zoomed-in /
  // neighborhood view (e.g. "Trudy's Landing" inside Whistler) still rosters the
  // city's residents instead of showing a wrong empty state. Appended after the
  // viewport matches and de-duplicated by id; the caller re-sorts A–Z, so this
  // internal order is not user-visible. City-specific, so it never re-includes a
  // friend who lives in a different city.
  const alreadyMatched = new Set(viewportMatches.map((person) => person.id));
  const cityMatches: P[] = [];
  for (const person of args.people) {
    if (alreadyMatched.has(person.id)) continue;
    if (personHomeCityMatches(person, args.locationTagsByPersonId, resolvedCityKey)) {
      cityMatches.push(person);
    }
  }
  return [...viewportMatches, ...cityMatches];
}

/**
 * True when a person's HOME CITY equals `resolvedCityKey` (a normalized place
 * key). The home city is their first city-naming `source:'location'` tag, else
 * their mailing address's city component — both via {@link homeCityName}, which
 * runs {@link broadAreaSearchTerm} and discards streets/postal codes and regional
 * aggregates. So a raw venue/street can never match, and only a genuine same-city
 * home does. Pure.
 */
function personHomeCityMatches(
  person: FriendsHerePerson,
  locationTagsByPersonId: ReadonlyMap<string, readonly string[]>,
  resolvedCityKey: string,
): boolean {
  if (!resolvedCityKey) return false;
  const tagValues = locationTagsByPersonId.get(person.id) ?? [];
  for (const value of tagValues) {
    const city = homeCityName(value);
    if (city && normalizePlaceKey(city) === resolvedCityKey) return true;
  }
  const addressCity = homeCityName(person.mailingAddress);
  return !!addressCity && normalizePlaceKey(addressCity) === resolvedCityKey;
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
 * Regional/administrative AGGREGATES / electoral areas (mirrors
 * `reverse-geocode.ts` and `enrich-city.ts`): never counted as a friend's home
 * CITY, so the dominant-city tally can't surface a region/electoral name.
 */
const DOMINANT_AGGREGATE_NAME_RE =
  /Regional District|Metropolitan|Metro .*District|County|Census|Regional Municipality|District Municipality|Electoral Area|Unincorporated|\bArea [A-Z]\b/i;

/**
 * The CITY a home string names, or `undefined` when it doesn't cleanly name one.
 * Runs the string through {@link broadAreaSearchTerm} (so "123 Main St, Vancouver,
 * BC" → "Vancouver" and "Vancouver, BC" → "Vancouver"), then rejects anything that
 * still looks like a street/postal component (contains a digit) or a regional
 * aggregate — so a raw street can NEVER become a vote. Pure.
 */
function homeCityName(raw: string | null | undefined): string | undefined {
  const city = broadAreaSearchTerm(raw).trim();
  if (!city) return undefined;
  if (/\d/.test(city)) return undefined;
  if (DOMINANT_AGGREGATE_NAME_RE.test(city)) return undefined;
  return city;
}

/**
 * The DOMINANT home city among a set of (typically IN-VIEW) friends — the unique
 * plurality of their known home cities — for the desktop "find friends in THIS
 * area on LinkedIn" CTA. It directly answers "this area": the rail already knows
 * which friends' homes fall in the viewport, so the city most of them live in is
 * the concrete region to enrich, and it holds up even when the viewport center
 * reverse-geocodes to nothing (open water / an electoral tract).
 *
 * Each friend casts AT MOST ONE vote for the city named by their highest-signal
 * home string — their first `source:'location'` tag that names a city, else their
 * mailing address's city component (both via {@link homeCityName}, which discards
 * streets/postal codes and regional aggregates, so a raw venue/street can never
 * win). Votes are tallied by normalized key (so "Vancouver"/"vancouver" merge),
 * keeping the first display form seen. Returns the unique most-voted city, or
 * `undefined` when there are no city votes OR the top two are tied (no CLEAR
 * plurality — let the viewport/pinned signals decide instead). Pure.
 */
export function dominantHomeCity(args: {
  people: readonly FriendsHerePerson[];
  locationTagsByPersonId: ReadonlyMap<string, readonly string[]>;
}): string | undefined {
  const counts = new Map<string, { display: string; count: number }>();
  for (const person of args.people) {
    const tagValues = args.locationTagsByPersonId.get(person.id) ?? [];
    let city: string | undefined;
    for (const value of tagValues) {
      city = homeCityName(value);
      if (city) break;
    }
    if (!city) city = homeCityName(person.mailingAddress);
    if (!city) continue;
    const key = normalizePlaceKey(city);
    if (!key) continue;
    const entry = counts.get(key);
    if (entry) entry.count += 1;
    else counts.set(key, { display: city, count: 1 });
  }

  let best: { display: string; count: number } | undefined;
  let tied = false;
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) {
      best = entry;
      tied = false;
    } else if (entry.count === best.count) {
      tied = true;
    }
  }
  return best && !tied ? best.display : undefined;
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

/**
 * The distinct FRIEND-HOME place terms that still need geocoding so the matcher
 * can bounds-test each friend by COORDINATE (authoritative) instead of a fragile
 * in-view city-NAME match — the root cause of the "Friends here" roster
 * undercount. For every person we take:
 *   - each `source:'location'` tag value AS-IS (the tag is already a place name), and
 *   - the mailing address's CITY COMPONENT via {@link broadAreaSearchTerm}
 *     ("123 Main St, Vancouver, BC" → "Vancouver"), NOT the full unique street
 *     string — so dozens of friends in the same city collapse to ONE geocode.
 * Terms whose normalized key is ALREADY resolvable in `homeCoordsByKey` are
 * dropped (they're geocoded); the rest are de-duplicated by normalized key,
 * preserving the first raw form seen. Pure: the hook feeds the result to the
 * background geocoder (`requestFriendHomeGeocode`), which caches each result into
 * the shared `place_coords` store so a city is geocoded once per install.
 */
export function unresolvedHomePlaceTerms(args: {
  people: readonly FriendsHerePerson[];
  locationTagsByPersonId: ReadonlyMap<string, readonly string[]>;
  /** normalized-place-key → coordinate already known (from `place_coords`); resolved terms are skipped. */
  homeCoordsByKey?: ReadonlyMap<string, LatLng>;
}): string[] {
  const { people, locationTagsByPersonId, homeCoordsByKey } = args;
  const out: string[] = [];
  const seen = new Set<string>();
  const consider = (raw: string | null | undefined): void => {
    const term = (raw ?? '').trim();
    if (!term) return;
    const key = normalizePlaceKey(term);
    if (!key || seen.has(key)) return;
    // Already geocoded → the matcher can bounds-test it; no lookup needed.
    if (homeCoordsByKey?.has(key)) return;
    seen.add(key);
    out.push(term);
  };
  for (const person of people) {
    const tagValues = locationTagsByPersonId.get(person.id) ?? [];
    for (const value of tagValues) consider(value);
    consider(broadAreaSearchTerm(person.mailingAddress));
  }
  return out;
}
