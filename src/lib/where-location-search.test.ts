/// <reference types="jest" />
import { type Meetup, type MeetupPerson } from './where-timeline';
import {
  DEFAULT_LOCATION_SEARCH_RADIUS_M,
  haversineMeters,
  locationSearchResults,
  type PlaceCoordLike,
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

    // No meet-ups at all — only the stamped contact ties this place to a person.
    const result = locationSearchResults({
      query: 'Cannes',
      coord: CANNES,
      meetups: [],
      placeCoords: [],
      people,
    });

    expect(result.meetups).toHaveLength(0);
    expect(result.people.map((p) => p.name)).toEqual(['Cara Newcomer']);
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

    expect(result.people).toHaveLength(0);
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

    expect(result.people.map((p) => p.id)).toEqual(['p1']);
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

    expect(result.people).toHaveLength(0);
  });

  it('should expose a sensible default radius', () => {
    expect(DEFAULT_LOCATION_SEARCH_RADIUS_M).toBe(25_000);
  });
});
