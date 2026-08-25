/**
 * Pure "what happened at this place" search for the Where map. Given a searched
 * place (its geocoded coordinate and/or free-text query), it returns the meet-ups
 * associated with that LOCATION and the distinct people involved in them.
 *
 * Association is decided by two signals, coordinate-proximity FIRST (robust to
 * spelling / formatting differences), place-text SECOND:
 *   1. A meet-up whose place geocoded to a coordinate within `radiusMeters` of
 *      the searched point (via the `place_coords` cache).
 *   2. A meet-up whose place text contains the query (catches places that aren't
 *      geocoded yet, or a searched string that isn't a real geocodable place).
 *
 * People stamped with the coordinate they were ADDED at are a third, separate
 * association — reported apart from meet-up attendees, and matched far more tightly
 * (see {@link STAMPED_PERSON_FALLBACK_RADIUS_M}).
 *
 * Framework-agnostic and side-effect-free — no expo-location, no database. The
 * caller supplies the geocoded coordinate (from `geocodeQuery`) and the cached
 * place coordinates (from `usePlaceCoords`).
 */
import { isUsableCoord, type LatLngBounds, normalizePlaceKey } from './place-markers';
import { type Meetup, type MeetupPerson } from './where-timeline';

/**
 * Default association radius around a searched place: 25 km. Wide enough to frame
 * a whole town/metro (a city geocode plus its outlying venues all count as "there"),
 * tight enough that a neighboring city doesn't bleed in. Tunable per call.
 *
 * It is this wide to absorb GEOCODING imprecision on both sides of the comparison:
 * "Palais des Festivals, Cannes" and "Cannes" resolve kilometres apart while
 * legitimately meaning the same town. Applies to MEET-UP VENUES only.
 */
export const DEFAULT_LOCATION_SEARCH_RADIUS_M = 25_000;

/**
 * Association radius for a STAMPED person when the searched place resolved to a
 * bare point with no extent: 5 km. Much tighter than the meet-up radius, because a
 * stamp is a measured GPS reading (`Location.Accuracy.Balanced`, good to ~100 m)
 * and carries none of the geocoding imprecision the 25 km above is paying for. The
 * only slack it needs is between where the user physically stood and where their
 * search TERM geocodes to — so it has to cover a stamp anywhere in the core of a
 * town or small city relative to that town's centroid (a hotel 3 km out from the
 * middle of Cannes must still answer a "Cannes" search) while leaving out the next
 * town along and most of a large metro.
 *
 * We deliberately err TIGHT, because the two errors are not symmetric. A false
 * negative merely means someone doesn't appear under a place. A false positive
 * files a person under a place they were never at — and there is no UI anywhere to
 * view, correct, or clear a stamp, so the user cannot even discover that error, let
 * alone fix it.
 *
 * This is the COMMON path on a phone, not an edge case: the native geocoder wins
 * most iOS lookups and returns no bounding box (see `geocodeQuery`).
 */
export const STAMPED_PERSON_FALLBACK_RADIUS_M = 5_000;

/** A cached place→coordinate row (subset of `PlaceCoordRow`) used for matching. */
export type PlaceCoordLike = {
  location: string;
  lat: number | null;
  lng: number | null;
  status?: 'ok' | 'failed';
};

/**
 * A person carrying a coordinate directly (no place text) — e.g. a manually-added
 * contact stamped with WHERE they were added. Matched against the searched place by
 * that coordinate alone, so they surface even without a calendar meet-up there.
 */
export type LocatedPerson = MeetupPerson & { lat: number; lng: number };

/** Everything tied to a searched location: the meet-ups there and who was there. */
export type LocationSearchResult = {
  /** Matching meet-ups, most-recent first. */
  meetups: Meetup[];
  /** Distinct people across those meet-ups, sorted by name. */
  people: MeetupPerson[];
  /**
   * People tied to this place ONLY by the stamp taken when they were added by hand
   * — nobody we know you met there. Sorted by name, and disjoint from `people`: a
   * meet-up attendee is never repeated here.
   *
   * A separate array rather than a flag on `people`, because the two associations
   * mean different things to a reader and the UI has to label them differently.
   * Keeping them apart lets `people` go on meaning exactly what its name says, and
   * makes it impossible to render a stamp as an attendee by forgetting to check a
   * flag — the mistake this field exists to prevent.
   */
  stampedPeople: MeetupPerson[];
};

/**
 * True when a point falls inside a bounding box. Longitude is compared wrap-aware,
 * so a box that CROSSES the antimeridian (`west > east` — Fiji, the Chathams, the
 * far east of Russia) matches the two spans either side of ±180 rather than the
 * empty range between them. Handled rather than asserted away: it is two cheap
 * comparisons, and the alternative failure is silent and unfixable by the user (see
 * {@link STAMPED_PERSON_FALLBACK_RADIUS_M}). Latitude never wraps. Pure.
 */
export function isWithinBounds(
  point: { lat: number; lng: number },
  bounds: LatLngBounds,
): boolean {
  if (point.lat < bounds.south || point.lat > bounds.north) return false;
  return bounds.west <= bounds.east
    ? point.lng >= bounds.west && point.lng <= bounds.east
    : point.lng >= bounds.west || point.lng <= bounds.east;
}

/**
 * The one-line count shown under a location-search result. Groups that are empty
 * are LEFT OUT, so a stamps-only result reads "1 person added here" rather than the
 * old "0 meet-ups · 1 person" — which announced meet-up activity at a place where
 * nothing happened.
 */
export function locationResultsSummary(result: LocationSearchResult): string {
  const parts: string[] = [];
  const meetups = result.meetups.length;
  const people = result.people.length;
  const stamped = result.stampedPeople.length;
  if (meetups > 0) parts.push(`${meetups} ${meetups === 1 ? 'meet-up' : 'meet-ups'}`);
  if (people > 0) parts.push(`${people} ${people === 1 ? 'person' : 'people'}`);
  if (stamped > 0) parts.push(`${stamped} ${stamped === 1 ? 'person' : 'people'} added here`);
  return parts.join(' · ');
}

/** Great-circle distance in meters between two lat/lng points (haversine). */
export function haversineMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const R = 6_371_000; // mean Earth radius, meters
  const toRad = (deg: number): number => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Build a normalized-place-key → usable coordinate map from cached place coords. */
function coordIndex(placeCoords: readonly PlaceCoordLike[]): Map<string, { lat: number; lng: number }> {
  const index = new Map<string, { lat: number; lng: number }>();
  for (const row of placeCoords) {
    if (row.status && row.status !== 'ok') continue;
    if (!isUsableCoord(row.lat, row.lng)) continue;
    index.set(normalizePlaceKey(row.location), { lat: row.lat as number, lng: row.lng as number });
  }
  return index;
}

/**
 * The meet-ups (and people) associated with a searched place. A meet-up counts
 * when its geocoded place is within `radiusMeters` of `coord` (primary) OR its
 * place text contains `query` (secondary). Location-less meet-ups never match —
 * they carry no place to associate. Stamped `people` are matched separately and
 * far more tightly, and come back as `stampedPeople`. Never mutates its inputs.
 */
export function locationSearchResults(args: {
  query: string;
  coord?: { lat: number; lng: number } | null;
  meetups: readonly Meetup[];
  placeCoords: readonly PlaceCoordLike[];
  /**
   * People carrying a coordinate directly (e.g. contacts stamped with where they
   * were added). Matched against the searched place ONLY by that coordinate (they
   * have no meet-up / place text) and reported as `stampedPeople`. Optional; omit
   * when unused.
   */
  people?: readonly LocatedPerson[];
  /**
   * The searched place's extent, when the geocoder supplied one. Stamped `people`
   * are matched by point-in-bounds against it; with no bounds they fall back to
   * {@link STAMPED_PERSON_FALLBACK_RADIUS_M} around `coord` — the usual case on a
   * phone. Never used for meet-ups, which keep the wide `radiusMeters`.
   */
  bounds?: LatLngBounds | null;
  /** Meet-up venue radius; defaults to {@link DEFAULT_LOCATION_SEARCH_RADIUS_M}. */
  radiusMeters?: number;
}): LocationSearchResult {
  const radius = args.radiusMeters ?? DEFAULT_LOCATION_SEARCH_RADIUS_M;
  const q = normalizePlaceKey(args.query);
  const hasCoord = !!args.coord && isUsableCoord(args.coord.lat, args.coord.lng);
  const byKey = hasCoord ? coordIndex(args.placeCoords) : null;

  const matched: Meetup[] = [];
  for (const m of args.meetups) {
    if (!m.location) continue;
    const key = normalizePlaceKey(m.location);
    let hit = false;
    // Primary: coordinate proximity to the searched point.
    if (hasCoord && byKey) {
      const c = byKey.get(key);
      if (c && haversineMeters(args.coord as { lat: number; lng: number }, c) <= radius) {
        hit = true;
      }
    }
    // Secondary: the place text contains the query.
    if (!hit && q && key.includes(q)) hit = true;
    if (hit) matched.push(m);
  }

  const meetups = [...matched].sort((a, b) => b.when - a.when);

  const byId = new Map<string, MeetupPerson>();
  for (const m of matched) {
    for (const p of m.people) {
      if (!byId.has(p.id)) byId.set(p.id, p);
    }
  }
  // People stamped with a coordinate at/near the searched point (added-in-Cannes
  // contacts). Coordinate only — they carry no place text — and matched against the
  // place's own extent when we have it, a tight radius when we don't. Never the
  // meet-up radius: that one is sized for geocoding slop a measured GPS reading
  // doesn't have. A person already surfaced via a meet-up isn't reported again.
  const stamped: MeetupPerson[] = [];
  if (hasCoord && args.people) {
    const origin = args.coord as { lat: number; lng: number };
    for (const p of args.people) {
      if (byId.has(p.id)) continue;
      if (!isUsableCoord(p.lat, p.lng)) continue;
      const here = args.bounds
        ? isWithinBounds(p, args.bounds)
        : haversineMeters(origin, p) <= STAMPED_PERSON_FALLBACK_RADIUS_M;
      if (!here) continue;
      stamped.push({ id: p.id, name: p.name, initials: p.initials, photoUri: p.photoUri });
    }
  }
  const people = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  const stampedPeople = stamped.sort((a, b) => a.name.localeCompare(b.name));

  return { meetups, people, stampedPeople };
}
