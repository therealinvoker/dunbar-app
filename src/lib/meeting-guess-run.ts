/**
 * The IO orchestration for the meeting-city GUESS enrichment (the impure shell
 * around the pure {@link selectMeetingGuesses} core). Runs on the MOBILE app,
 * where the calendar is scanned, `place_coords` is filled by the background
 * forward-geocoder, and reverse-geocoding works.
 *
 * Pipeline: read meetups + people + the "already has a city" set → keep only
 * friends with NO home → for each, take their MOST-RECENT geocodable meeting →
 * resolve its location string to a coordinate via the shared `place_coords`
 * cache (enqueue a forward-geocode for any that aren't cached yet, so a later run
 * resolves them) → reverse-geocode that coordinate to a municipality → stamp the
 * friend with a `source:'meeting-guess'` tag via {@link writeMeetingGuesses}.
 *
 * Deliberately cheap and idempotent: at most ONE reverse-geocode per eligible
 * friend (coordinates are cached per ~110 m grid inside `reverseGeocodeLocality`,
 * so same-venue friends share a lookup), guesses are only written when the friend
 * still has no home, and a re-run refreshes a moved friend's city.
 */
import {
  listAuthoritativeLocationTagPersonIds,
  listCalendarMeetups,
  listPeople,
  listPlaceCoords,
  writeMeetingGuesses,
} from '@/data/repository';
import { mapWithConcurrency } from '@/lib/async-pool';
import { requestGeocode } from '@/lib/geocode-places';
import {
  peopleWithHome,
  selectMeetingGuesses,
  type GuessMeeting,
  type HomeGeocodeStatus,
} from '@/lib/meeting-guess';
import { isGeocodableLocation, isUsableCoord, normalizePlaceKey } from '@/lib/place-markers';
import { reverseGeocodeLocality } from '@/lib/reverse-geocode';

/** At most a few reverse-geocode requests in flight, respecting the provider's fair-use. */
const REVERSE_GEOCODE_CONCURRENCY = 3;

/**
 * Run one pass of the meeting-city guess enrichment. Safe to call after any
 * calendar sync slice that recorded meetings and on Where-screen mount: it's
 * idempotent, only writes for friends with no home, and no-ops when there's
 * nothing to do. Returns the personIds that received (or refreshed) a guess.
 * Never throws — any failure degrades to "no guesses this pass".
 */
export async function runMeetingGuessEnrichment(): Promise<string[]> {
  try {
    const [meetups, people, authoritativeTagPersonIds, placeCoords] = await Promise.all([
      listCalendarMeetups(),
      listPeople(),
      listAuthoritativeLocationTagPersonIds(),
      listPlaceCoords(),
    ]);
    if (meetups.length === 0) return [];

    // normalized place key → usable coordinate, from the shared geocode cache.
    const coordByKey = new Map<string, { lat: number; lng: number }>();
    // normalized place key → geocode OUTCOME ('ok' when it resolved to a usable
    // coord, else 'failed'). A key absent here was never attempted. Feeds the
    // relaxed eligibility gate: a friend whose home term was attempted and failed
    // is un-placeable and stays guess-eligible (the "Paola" case).
    const homeGeocodeByKey = new Map<string, HomeGeocodeStatus>();
    for (const row of placeCoords) {
      const key = normalizePlaceKey(row.location);
      const usable = row.status === 'ok' && isUsableCoord(row.lat, row.lng);
      if (usable) {
        coordByKey.set(key, { lat: row.lat as number, lng: row.lng as number });
      }
      homeGeocodeByKey.set(key, usable ? 'ok' : 'failed');
    }

    const withHome = peopleWithHome({ people, authoritativeTagPersonIds, homeGeocodeByKey });

    // For each eligible (home-less) friend, keep their MOST-RECENT geocodable
    // meeting. Collect any uncached locations so we can enqueue a forward-geocode.
    const bestMeetingByPerson = new Map<
      string,
      { occurredAt: number; location: string }
    >();
    const uncachedLocations = new Set<string>();
    for (const m of meetups) {
      const personId = m.person.id;
      if (withHome.has(personId)) continue;
      const location = (m.location ?? '').trim();
      if (!location || !isGeocodableLocation(location)) continue;
      const cur = bestMeetingByPerson.get(personId);
      if (!cur || m.occurredAt > cur.occurredAt) {
        bestMeetingByPerson.set(personId, { occurredAt: m.occurredAt, location });
      }
      if (!coordByKey.has(normalizePlaceKey(location))) uncachedLocations.add(location);
    }

    // Kick off geocoding for meeting places we couldn't resolve yet; the next run
    // (after the background geocoder fills `place_coords`) will pick them up.
    if (uncachedLocations.size > 0) requestGeocode([...uncachedLocations]);

    // Reverse-geocode each eligible friend's most-recent CACHED meeting coord to a
    // municipality (bounded concurrency; coordinates are cached inside the helper).
    const candidates = [...bestMeetingByPerson.entries()]
      .map(([personId, best]) => ({
        personId,
        occurredAt: best.occurredAt,
        coord: coordByKey.get(normalizePlaceKey(best.location)),
      }))
      .filter((c): c is { personId: string; occurredAt: number; coord: { lat: number; lng: number } } => !!c.coord);

    const resolved = await mapWithConcurrency(
      candidates,
      REVERSE_GEOCODE_CONCURRENCY,
      async (c): Promise<GuessMeeting> => {
        const place = await reverseGeocodeLocality(c.coord);
        return { personId: c.personId, occurredAt: c.occurredAt, city: place.city };
      },
    );

    const guesses = selectMeetingGuesses({ meetings: resolved, peopleWithHome: withHome });
    if (guesses.length === 0) return [];
    return await writeMeetingGuesses(guesses);
  } catch {
    return [];
  }
}
