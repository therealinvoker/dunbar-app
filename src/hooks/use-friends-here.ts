/**
 * Data behind the desktop Where "Friends here" rail: the friends whose known
 * home matches the place currently in focus on the map, plus how many friends
 * have ANY known home location (for the rail's honest partial-state copy).
 *
 * Reads `listPeople` + `listLocationTags` (a single `source:'location'` query,
 * NOT a per-person `getTags` loop — there are thousands of people) plus
 * `listPlaceCoords` (the shared geocode cache) and re-runs on every store-version
 * bump, so applying the "Group all as <place>" tag — or a desktop LinkedIn
 * enrichment that wrote tags straight to the DB followed by a `bumpVersion()` —
 * refreshes the rail immediately. Gated by `enabled`: the rail is desktop-only,
 * so on native/standalone web this reads nothing and stays an inert empty result
 * rather than scanning the whole people table for a surface that never renders.
 *
 * BROADENING (Workstream A): the pure matcher matches friends by CITY-scale
 * coordinate proximity to the focused pin, not just an exact string. We resolve
 * each candidate home string to a coordinate HERE (the hook), from the shared
 * `place_coords` cache, and pass the focused coordinate + that resolver map into
 * the pure `friendsHere`. We do NOT live-geocode here: the rail only runs on
 * desktop web, where expo-location's geocoder throws (`geocodeAsync` /
 * `reverseGeocodeAsync` are unavailable in the browser). The cache is filled by
 * the mobile app's background geocoder and mirrored to desktop by paired sync, so
 * the same home cities that were geocoded for the map are available here for free.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import { listLocationTags, listPeople, listPlaceCoords } from '@/data/repository';
import type { PlaceCoordRow } from '@/data/schema';
import { getVersion, subscribe } from '@/data/store';
import type { Person } from '@/data/types';
import {
  dominantHomeCity,
  friendsHere,
  knownHomeLocationCount,
  unresolvedHomePlaceTerms,
  type LatLng,
} from '@/lib/friends-here';
import { requestFriendHomeGeocode } from '@/lib/friends-here-geocode';
import { isMeetingGuessSource } from '@/lib/location-provenance';
import { isUsableCoord, type LatLngBounds, normalizePlaceKey } from '@/lib/place-markers';

const NO_GUESSED_IDS: ReadonlySet<string> = new Set();

export type FriendsHere = {
  /** friends whose known home matches the focused place — tag matches first */
  people: Person[];
  /** how many friends have ANY known home location (a location tag or a mailing address) */
  knownHomeCount: number;
  /**
   * personIds whose ONLY home signal is a low-confidence meeting-city GUESS, so
   * the roster can mark them as approximate. A friend with any authoritative home
   * (mailing address or a manual/LinkedIn location tag) is never in this set.
   */
  guessedIds: ReadonlySet<string>;
  /**
   * The dominant home CITY among the in-view friends (the unique plurality of their
   * home cities), or undefined when there's no clear one. This is the strongest
   * signal for the "find friends in THIS area on LinkedIn" CTA — it names the city
   * the visible friends actually live in even when the viewport center resolves to
   * no municipality. Never a street/venue (see `dominantHomeCity`).
   */
  dominantCity?: string;
};

const EMPTY: FriendsHere = {
  people: [],
  knownHomeCount: 0,
  guessedIds: NO_GUESSED_IDS,
  dominantCity: undefined,
};

type LocationTag = { personId: string; value: string; source: string | null };
const NO_PEOPLE: Person[] = [];
const NO_TAGS: LocationTag[] = [];
const NO_COORDS: PlaceCoordRow[] = [];

const NO_NAMES: readonly string[] = [];

export function useFriendsHere(
  /**
   * Generous candidate names for the focused place — the municipality, its region,
   * the province, and any heuristic/raw name (from `useFocusedCity`). A friend
   * whose `source:'location'` tag equals ANY of these matches; proximity broadens
   * further via `focusedCoord`.
   */
  focusedNames: readonly string[],
  focusedCoord: LatLng | null | undefined,
  /**
   * The visible map viewport bounds — when present, matching tracks what's on
   * screen (generous, zoom-driven). Falls back to `focusedCoord` + radius before
   * the first viewport event.
   */
  bounds: LatLngBounds | null | undefined,
  enabled: boolean,
  /**
   * The single CITY the current view resolves to — the SAME value the rail header
   * / LinkedIn CTA name. When set, friends whose HOME CITY is that city are listed
   * in addition to the viewport matches (see `friendsHere`'s `resolvedCity`), so a
   * zoomed-in / neighborhood view still rosters the city's residents. Leave blank
   * when no single city resolves to keep the strict-viewport behavior.
   */
  resolvedCity?: string | null,
): FriendsHere {
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  const [people, setPeople] = useState<Person[]>(NO_PEOPLE);
  const [locationTags, setLocationTags] = useState<LocationTag[]>(NO_TAGS);
  const [placeCoords, setPlaceCoords] = useState<PlaceCoordRow[]>(NO_COORDS);

  useEffect(() => {
    if (!enabled) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale data when the rail is disabled (native/web)
      setPeople(NO_PEOPLE);
      setLocationTags(NO_TAGS);
      setPlaceCoords(NO_COORDS);
      return;
    }
    let alive = true;
    void Promise.all([listPeople(), listLocationTags(), listPlaceCoords()]).then(
      ([nextPeople, nextTags, nextCoords]) => {
        if (!alive) return;
        setPeople(nextPeople);
        setLocationTags(nextTags);
        setPlaceCoords(nextCoords);
      },
    );
    return () => {
      alive = false;
    };
  }, [enabled, version]);

  const locationTagsByPersonId = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const { personId, value } of locationTags) {
      const list = map.get(personId);
      if (list) list.push(value);
      else map.set(personId, [value]);
    }
    return map;
  }, [locationTags]);

  // personIds whose ONLY home signal is a meeting-city guess (no mailing address,
  // no authoritative — manual/LinkedIn — location tag). Drives the roster's
  // "approximate" marking. A friend with any authoritative signal is excluded.
  const guessedIds = useMemo(() => {
    const addressed = new Set<string>();
    for (const p of people) {
      if (normalizePlaceKey(p.mailingAddress) !== '') addressed.add(p.id);
    }
    const hasGuess = new Set<string>();
    const hasAuthoritative = new Set<string>();
    for (const { personId, source } of locationTags) {
      if (isMeetingGuessSource(source)) hasGuess.add(personId);
      else hasAuthoritative.add(personId);
    }
    const out = new Set<string>();
    for (const personId of hasGuess) {
      if (!addressed.has(personId) && !hasAuthoritative.has(personId)) out.add(personId);
    }
    return out;
  }, [locationTags, people]);

  // normalized-place-key → usable coordinate, from the shared geocode cache. This
  // is the home-coordinate resolver the pure matcher uses for city-scale proximity
  // (distinct home strings collapse by key, so cities that repeat resolve once).
  const homeCoordsByKey = useMemo(() => {
    const map = new Map<string, LatLng>();
    for (const row of placeCoords) {
      if (row.status !== 'ok') continue;
      if (!isUsableCoord(row.lat, row.lng)) continue;
      map.set(normalizePlaceKey(row.location), { lat: row.lat as number, lng: row.lng as number });
    }
    return map;
  }, [placeCoords]);

  // Fill the shared `place_coords` store with COORDINATES for friend-home place
  // strings that aren't geocoded yet, so the matcher can bounds-test each friend by
  // coordinate (authoritative) rather than a fragile in-view city-NAME match — the
  // root cause of the roster undercount. Fire-and-forget and heavily cached (see
  // `friends-here-geocode.ts`): a city is geocoded ONCE per install, results persist
  // in `place_coords`, and the resulting store bump re-runs the matcher so the
  // roster fills in progressively. Desktop-only (gated on `enabled`); it does NOT
  // key on the viewport, so panning/zooming never triggers geocoding.
  useEffect(() => {
    if (!enabled) return;
    const terms = unresolvedHomePlaceTerms({ people, locationTagsByPersonId, homeCoordsByKey });
    requestFriendHomeGeocode(terms);
  }, [enabled, people, locationTagsByPersonId, homeCoordsByKey]);

  // Depend on the primitive lat/lng so a fresh coord object with equal values
  // doesn't needlessly re-run the matcher.
  const coordLat = focusedCoord?.lat;
  const coordLng = focusedCoord?.lng;
  // The candidate-name array gets a fresh identity each render; key the memo on its
  // CONTENT so equal candidate lists don't re-run the matcher.
  const namesKey = (focusedNames ?? NO_NAMES).join('\u0001');
  // Same for the viewport bounds object — key the memo on its numeric edges so an
  // equal viewport doesn't re-run the matcher.
  const boundsKey = bounds
    ? `${bounds.west},${bounds.south},${bounds.east},${bounds.north}`
    : '';
  // Key the memo on the NORMALIZED resolved city (the matcher normalizes it too),
  // so an equal city — regardless of case/spacing — doesn't re-run the matcher.
  const resolvedCityKey = normalizePlaceKey(resolvedCity);

  return useMemo(() => {
    if (!enabled) return EMPTY;
    const coord =
      typeof coordLat === 'number' && typeof coordLng === 'number'
        ? { lat: coordLat, lng: coordLng }
        : null;
    const inViewPeople = friendsHere({
      focusedNames,
      people,
      locationTagsByPersonId,
      focusedCoord: coord,
      bounds,
      homeCoordsByKey,
      resolvedCity,
    });
    return {
      people: inViewPeople,
      knownHomeCount: knownHomeLocationCount({ people, locationTagsByPersonId }),
      guessedIds,
      // Derive the dominant city from the IN-VIEW friends only (what the rail shows
      // as "in view"), so the LinkedIn CTA targets exactly where they cluster.
      dominantCity: dominantHomeCity({ people: inViewPeople, locationTagsByPersonId }),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- focusedNames/bounds/resolvedCity identity varies; namesKey+boundsKey+resolvedCityKey capture their content
  }, [enabled, namesKey, boundsKey, resolvedCityKey, coordLat, coordLng, people, locationTagsByPersonId, homeCoordsByKey, guessedIds]);
}
