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
 * Framework-agnostic and side-effect-free — no expo-location, no database. The
 * caller supplies the geocoded coordinate (from `geocodeQuery`) and the cached
 * place coordinates (from `usePlaceCoords`).
 */
import { isUsableCoord, normalizePlaceKey } from './place-markers';
import { type Meetup, type MeetupPerson } from './where-timeline';

/**
 * Default association radius around a searched place: 25 km. Wide enough to frame
 * a whole town/metro (a city geocode plus its outlying venues all count as "there"),
 * tight enough that a neighboring city doesn't bleed in. Tunable per call.
 */
export const DEFAULT_LOCATION_SEARCH_RADIUS_M = 25_000;

/** A cached place→coordinate row (subset of `PlaceCoordRow`) used for matching. */
export type PlaceCoordLike = {
  location: string;
  lat: number | null;
  lng: number | null;
  status?: 'ok' | 'failed';
};

/**
 * A person carrying a coordinate directly (no place text) — e.g. a manually-added
 * contact stamped with WHERE they were added. Matched by coordinate proximity to
 * the searched place, so they surface even without a calendar meet-up there.
 */
export type LocatedPerson = MeetupPerson & { lat: number; lng: number };

/** Everything tied to a searched location: the meet-ups there and who was there. */
export type LocationSearchResult = {
  /** Matching meet-ups, most-recent first. */
  meetups: Meetup[];
  /** Distinct people across those meet-ups, sorted by name. */
  people: MeetupPerson[];
};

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
 * they carry no place to associate. Never mutates its inputs.
 */
export function locationSearchResults(args: {
  query: string;
  coord?: { lat: number; lng: number } | null;
  meetups: readonly Meetup[];
  placeCoords: readonly PlaceCoordLike[];
  /**
   * People carrying a coordinate directly (e.g. contacts stamped with where they
   * were added). Matched by proximity to the searched point ONLY (they have no
   * meet-up / place text) and folded into `people`. Optional; omit when unused.
   */
  people?: readonly LocatedPerson[];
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
  // Fold in people stamped with a coordinate at/near the searched point (added-in
  // -Cannes contacts). Proximity only — they carry no place text. A person already
  // surfaced via a meet-up isn't duplicated.
  if (hasCoord && args.people) {
    for (const p of args.people) {
      if (byId.has(p.id)) continue;
      if (!isUsableCoord(p.lat, p.lng)) continue;
      if (haversineMeters(args.coord as { lat: number; lng: number }, p) <= radius) {
        byId.set(p.id, { id: p.id, name: p.name, initials: p.initials, photoUri: p.photoUri });
      }
    }
  }
  const people = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));

  return { meetups, people };
}
