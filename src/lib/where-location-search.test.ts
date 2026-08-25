/// <reference types="jest" />
import { type Meetup, type MeetupPerson } from './where-timeline';
import {
  DEFAULT_LOCATION_SEARCH_RADIUS_M,
  haversineMeters,
  isWithinBounds,
  locationResultsSummary,
  locationSearchResults,
  type PlaceCoordLike,
  STAMPED_PERSON_FALLBACK_RADIUS_M,
} from './where-location-search';

const person = (id: string, name: string): MeetupPerson => ({
  id,
  name,
  initials: name
    .split(' ')
    .map((t) => t[0])
    .join(''),
});

const meetup = (over: Partial<Meetup> = {}): Meetup => ({
  when: Date.UTC(2026, 1, 8),
  location: 'Cannes, France',
  titles: ['Festival'],
  descriptions: [],
  people: [person('p1', 'Alice Example')],
  ...over,
});

// Coordinates used across the fixtures.
const CANNES = { lat: 43.5528, lng: 7.0174 };
const NICE = { lat: 43.7102, lng: 7.262 }; // ~24 km from Cannes
const PARIS = { lat: 48.8566, lng: 2.3522 }; // ~700 km from Cannes
const CROISETTE = { lat: 43.5497, lng: 7.0227 }; // a hotel in Cannes, ~0.5 km out
const LE_CANNET = { lat: 43.5769, lng: 7.0192 }; // the commune just north, ~3 km out
const GRASSE = { lat: 43.6588, lng: 6.9225 }; // inland town, ~14 km from Cannes

// A plausible Nominatim extent for the Cannes commune — it contains the Croisette
// hotel but stops short of Le Cannet, so the two exercise both sides of the box.
const CANNES_BOUNDS = { south: 43.5301, north: 43.5651, west: 6.9797, east: 7.0509 };

describe('haversineMeters', () => {
  it('should return ~0 for identical points', () => {
    const d = haversineMeters(CANNES, CANNES);

    expect(d).toBeLessThan(1);
  });

  it('should compute a known city-to-city distance within tolerance', () => {
    // Cannes → Paris is ~700 km; assert we're in the right ballpark (±20 km).
    const km = haversineMeters(CANNES, PARIS) / 1000;

    expect(km).toBeGreaterThan(680);
    expect(km).toBeLessThan(720);
  });
});

describe('locationSearchResults', () => {
  it('should include a meet-up whose geocoded place is within the radius (coordinate proximity)', () => {
    const meetups: Meetup[] = [meetup({ location: 'Palais des Festivals, 06400' })];
    const placeCoords: PlaceCoordLike[] = [
      { location: 'Palais des Festivals, 06400', lat: CANNES.lat, lng: CANNES.lng, status: 'ok' },
    ];

    const result = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      meetups,
      placeCoords,
    });

    expect(result.meetups).toHaveLength(1);
    // Matched on coordinates even though the place TEXT contains no "Cannes".
    expect(result.meetups[0].location).toBe('Palais des Festivals, 06400');
  });

  it('should exclude a meet-up whose geocoded place is outside the radius', () => {
    const meetups: Meetup[] = [meetup({ location: 'Nice, France' })];
    const placeCoords: PlaceCoordLike[] = [
      { location: 'Nice, France', lat: NICE.lat, lng: NICE.lng, status: 'ok' },
    ];

    // Nice is ~26 km from Cannes — inside a wide 30 km radius, outside a tight 10 km one.
    const wide = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      meetups,
      placeCoords,
      radiusMeters: 30_000,
    });
    const tight = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      meetups,
      placeCoords,
      radiusMeters: 10_000,
    });

    expect(wide.meetups).toHaveLength(1);
    expect(tight.meetups).toHaveLength(0);
  });

  it('should include a meet-up by place-text match when it is not geocoded', () => {
    const meetups: Meetup[] = [meetup({ location: 'Cannes, France' })];

    // No cached coord for the place, but the text matches the query.
    const result = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      meetups,
      placeCoords: [],
    });

    expect(result.meetups).toHaveLength(1);
  });

  it('should return the distinct people across matching meet-ups, sorted by name', () => {
    const meetups: Meetup[] = [
      meetup({
        when: Date.UTC(2026, 1, 8),
        location: 'Cannes, France',
        people: [person('p2', 'Zoe Zephyr'), person('p1', 'Alice Example')],
      }),
      meetup({
        when: Date.UTC(2026, 2, 1),
        location: 'Cannes, France',
        people: [person('p1', 'Alice Example'), person('p3', 'Bob Bishop')],
      }),
    ];

    const result = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      meetups,
      placeCoords: [],
    });

    const names = result.people.map((p) => p.name);

    expect(names).toEqual(['Alice Example', 'Bob Bishop', 'Zoe Zephyr']);
  });

  it('should order matching meet-ups most-recent first', () => {
    const older = meetup({ when: Date.UTC(2026, 0, 1), location: 'Cannes, France' });
    const newer = meetup({ when: Date.UTC(2026, 5, 1), location: 'Cannes, France' });

    const result = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      meetups: [older, newer],
      placeCoords: [],
    });

    expect(result.meetups.map((m) => m.when)).toEqual([newer.when, older.when]);
  });

  it('should never match a location-less meet-up', () => {
    const meetups: Meetup[] = [meetup({ location: undefined })];

    const result = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      meetups,
      placeCoords: [],
    });

    expect(result.meetups).toHaveLength(0);
    expect(result.people).toHaveLength(0);
  });

  it('should fall back to text-only matching when no coordinate is supplied', () => {
    const meetups: Meetup[] = [
      meetup({ location: 'Cannes, France' }),
      meetup({ location: 'Palais des Festivals, 06400' }),
    ];
    const placeCoords: PlaceCoordLike[] = [
      { location: 'Palais des Festivals, 06400', lat: CANNES.lat, lng: CANNES.lng, status: 'ok' },
    ];

    // Without a coord, only the text match ("Cannes") counts — the coord-only
    // Palais row is not associated.
    const result = locationSearchResults({ query: 'Cannes', coord: null, meetups, placeCoords });

    expect(result.meetups).toHaveLength(1);
    expect(result.meetups[0].location).toBe('Cannes, France');
  });

  it('should ignore failed / unusable cached coordinates for proximity', () => {
    const meetups: Meetup[] = [meetup({ location: 'Somewhere Unresolved' })];
    const placeCoords: PlaceCoordLike[] = [
      { location: 'Somewhere Unresolved', lat: null, lng: null, status: 'failed' },
    ];

    const result = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      meetups,
      placeCoords,
    });

    // No coord proximity (failed row) and no text match → excluded.
    expect(result.meetups).toHaveLength(0);
  });

  it('should include a located person (added-in-Cannes contact) within the radius', () => {
    const people = [{ ...person('c1', 'Cara Newcomer'), lat: CANNES.lat, lng: CANNES.lng }];

    // No meet-ups at all — only the stamped contact ties this place to a person,
    // and it comes back as a STAMP, never as someone you met here.
    const result = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      meetups: [],
      placeCoords: [],
      people,
    });

    expect(result.meetups).toHaveLength(0);
    expect(result.people).toHaveLength(0);
    expect(result.stampedPeople.map((p) => p.name)).toEqual(['Cara Newcomer']);
  });

  it('should exclude a located person stamped outside the radius', () => {
    const people = [{ ...person('c1', 'Far Away'), lat: PARIS.lat, lng: PARIS.lng }];

    const result = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      meetups: [],
      placeCoords: [],
      people,
    });

    expect(result.stampedPeople).toHaveLength(0);
  });

  it('should not duplicate a located person who is also a meet-up attendee', () => {
    const meetups: Meetup[] = [meetup({ location: 'Cannes, France', people: [person('p1', 'Alice Example')] })];
    const people = [{ ...person('p1', 'Alice Example'), lat: CANNES.lat, lng: CANNES.lng }];

    const result = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      meetups,
      placeCoords: [],
      people,
    });

    // The meet-up wins: Alice is an attendee, and is NOT also reported as a stamp.
    expect(result.people.map((p) => p.id)).toEqual(['p1']);
    expect(result.stampedPeople).toHaveLength(0);
  });

  it('should ignore located people when no coordinate is supplied', () => {
    const people = [{ ...person('c1', 'Cara Newcomer'), lat: CANNES.lat, lng: CANNES.lng }];

    // Text-only search (no coord) can't place a coordinate-only person.
    const result = locationSearchResults({
      query: 'Cannes',
      coord: null,
      meetups: [],
      placeCoords: [],
      people,
    });

    expect(result.stampedPeople).toHaveLength(0);
  });

  it('should match a stamped person inside the searched place’s bounds', () => {
    const people = [{ ...person('c1', 'Cara Newcomer'), ...CROISETTE }];

    const result = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      bounds: CANNES_BOUNDS,
      meetups: [],
      placeCoords: [],
      people,
    });

    expect(result.stampedPeople.map((p) => p.name)).toEqual(['Cara Newcomer']);
  });

  it('should not match a stamped person outside the searched place’s bounds', () => {
    // Le Cannet is ~3 km away — INSIDE the fallback radius — but outside the box
    // the geocoder gave for Cannes. When we know the extent, the extent decides.
    const people = [{ ...person('c1', 'Nadia Nextdoor'), ...LE_CANNET }];

    const result = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      bounds: CANNES_BOUNDS,
      meetups: [],
      placeCoords: [],
      people,
    });

    expect(haversineMeters(CANNES, LE_CANNET)).toBeLessThan(STAMPED_PERSON_FALLBACK_RADIUS_M);
    expect(result.stampedPeople).toHaveLength(0);
  });

  it('should fall back to the tight stamp radius when the geocoder gave no bounds', () => {
    // The everyday phone case: the native geocoder resolved a point and no box.
    const people = [{ ...person('c1', 'Nadia Nextdoor'), ...LE_CANNET }];

    const result = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      bounds: null,
      meetups: [],
      placeCoords: [],
      people,
    });

    expect(result.stampedPeople.map((p) => p.name)).toEqual(['Nadia Nextdoor']);
  });

  it('should NOT match a stamp that the old shared 25 km radius would have swept in', () => {
    // The bug this change exists to fix: Grasse is a different town ~14 km inland,
    // well inside the venue radius that used to be applied to stamps too, and well
    // outside the stamp radius. Someone added in Grasse is not "in Cannes".
    const distance = haversineMeters(CANNES, GRASSE);
    const people = [{ ...person('c1', 'Gaby Grasse'), ...GRASSE }];

    const result = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      meetups: [],
      placeCoords: [],
      people,
    });

    expect(distance).toBeGreaterThan(STAMPED_PERSON_FALLBACK_RADIUS_M);
    expect(distance).toBeLessThan(DEFAULT_LOCATION_SEARCH_RADIUS_M);
    expect(result.stampedPeople).toHaveLength(0);
  });

  it('should still associate a meet-up venue at the wide default radius', () => {
    // Same 14 km distance, opposite verdict: a VENUE that far out still counts,
    // because 25 km is there to absorb geocoding slop that a GPS stamp doesn't have.
    const meetups: Meetup[] = [meetup({ location: 'Villa des Roses' })];
    const placeCoords: PlaceCoordLike[] = [
      { location: 'Villa des Roses', lat: GRASSE.lat, lng: GRASSE.lng, status: 'ok' },
    ];

    const result = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      meetups,
      placeCoords,
    });

    expect(result.meetups).toHaveLength(1);
  });

  it('should ignore bounds when matching meet-up venues', () => {
    // Grasse sits outside the Cannes box, but a venue is matched by radius only —
    // supplying an extent must not quietly tighten meet-up association.
    const meetups: Meetup[] = [meetup({ location: 'Villa des Roses' })];
    const placeCoords: PlaceCoordLike[] = [
      { location: 'Villa des Roses', lat: GRASSE.lat, lng: GRASSE.lng, status: 'ok' },
    ];

    const result = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      bounds: CANNES_BOUNDS,
      meetups,
      placeCoords,
    });

    expect(isWithinBounds(GRASSE, CANNES_BOUNDS)).toBe(false);
    expect(result.meetups).toHaveLength(1);
  });

  it('should expose a sensible default radius', () => {
    expect(DEFAULT_LOCATION_SEARCH_RADIUS_M).toBe(25_000);
  });

  it('should match stamps far tighter than meet-up venues', () => {
    expect(STAMPED_PERSON_FALLBACK_RADIUS_M).toBe(5_000);
    expect(STAMPED_PERSON_FALLBACK_RADIUS_M).toBeLessThan(DEFAULT_LOCATION_SEARCH_RADIUS_M);
  });
});

describe('isWithinBounds', () => {
  it('should accept a point inside the box', () => {
    expect(isWithinBounds(CROISETTE, CANNES_BOUNDS)).toBe(true);
  });

  it('should reject a point outside the box on either axis', () => {
    // North of the box (Le Cannet) and east of it (Nice).
    expect(isWithinBounds(LE_CANNET, CANNES_BOUNDS)).toBe(false);
    expect(isWithinBounds(NICE, CANNES_BOUNDS)).toBe(false);
  });

  it('should handle a box that crosses the antimeridian', () => {
    // Fiji-shaped: west 177°E, east 179°W. The box is the two spans either side of
    // ±180, not the 354° of empty ocean between them.
    const fiji = { south: -19, north: -16, west: 177, east: -179 };

    expect(isWithinBounds({ lat: -17.8, lng: 178.4 }, fiji)).toBe(true);
    expect(isWithinBounds({ lat: -17.8, lng: -179.5 }, fiji)).toBe(true);
    expect(isWithinBounds({ lat: -17.8, lng: 0 }, fiji)).toBe(false);
    expect(isWithinBounds({ lat: -17.8, lng: 170 }, fiji)).toBe(false);
  });
});

describe('locationResultsSummary', () => {
  const summary = (over: Partial<ReturnType<typeof locationSearchResults>>): string =>
    locationResultsSummary({ meetups: [], people: [], stampedPeople: [], ...over });

  it('should count meet-ups and the people who were at them', () => {
    expect(
      summary({
        meetups: [meetup(), meetup()],
        people: [person('p1', 'Alice Example'), person('p2', 'Bob Bishop')],
      }),
    ).toBe('2 meet-ups · 2 people');
  });

  it('should never report meet-up activity for a stamps-only result', () => {
    const line = summary({ stampedPeople: [person('c1', 'Cara Newcomer')] });

    // The old line read "0 meet-ups · 1 person", which claimed something happened
    // at a place where nothing did.
    expect(line).toBe('1 person added here');
    expect(line).not.toContain('meet-up');
  });

  it('should keep the two associations separate when both are present', () => {
    expect(
      summary({
        meetups: [meetup()],
        people: [person('p1', 'Alice Example')],
        stampedPeople: [person('c1', 'Cara Newcomer'), person('c2', 'Dee Drop-in')],
      }),
    ).toBe('1 meet-up · 1 person · 2 people added here');
  });
});
