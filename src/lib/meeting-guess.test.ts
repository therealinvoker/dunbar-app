import {
  peopleWithHome,
  selectMeetingGuesses,
  type GuessMeeting,
  type HomeGeocodeStatus,
} from './meeting-guess';
import { friendsHere } from './friends-here';
import { normalizePlaceKey } from './place-markers';

describe('meeting-guess — peopleWithHome (eligibility gate)', () => {
  it('should count a friend with a mailing address as having a home', () => {
    const withHome = peopleWithHome({
      people: [{ id: 'a', mailingAddress: '1 Main St, Vancouver' }],
      authoritativeTagPersonIds: new Set(),
    });

    expect(withHome.has('a')).toBe(true);
  });

  it('should count a friend with an authoritative (manual/linkedin) location tag as having a home', () => {
    const withHome = peopleWithHome({
      people: [{ id: 'a', mailingAddress: null }],
      authoritativeTagPersonIds: new Set(['a']),
    });

    expect(withHome.has('a')).toBe(true);
  });

  it('should NOT count a friend with only a blank address and no authoritative tag', () => {
    const withHome = peopleWithHome({
      people: [{ id: 'a', mailingAddress: '   ' }],
      authoritativeTagPersonIds: new Set(),
    });

    expect(withHome.has('a')).toBe(false);
  });
});

describe('meeting-guess — peopleWithHome relaxed to "no GEOCODABLE home" (the Paola case)', () => {
  it('should treat a friend whose address geocode was ATTEMPTED and FAILED as having NO usable home', () => {
    const address = "8999B Trudy's landing"; // city-less street line; Nominatim returns no hits
    const homeGeocodeByKey = new Map<string, HomeGeocodeStatus>([
      [normalizePlaceKey(address), 'failed'],
    ]);

    const withHome = peopleWithHome({
      people: [{ id: 'paola', mailingAddress: address }],
      authoritativeTagPersonIds: new Set(),
      homeGeocodeByKey,
    });

    expect(withHome.has('paola')).toBe(false);
  });

  it('should treat a friend whose address geocoded OK as having a usable home (no guess)', () => {
    const address = '123 Main St, Whistler, BC';
    const homeGeocodeByKey = new Map<string, HomeGeocodeStatus>([
      [normalizePlaceKey('Whistler'), 'ok'], // city component resolved
    ]);

    const withHome = peopleWithHome({
      people: [{ id: 'geo', mailingAddress: address }],
      authoritativeTagPersonIds: new Set(),
      homeGeocodeByKey,
    });

    expect(withHome.has('geo')).toBe(true);
  });

  it('should treat a friend whose address has NOT been geocoded yet as a home (never guess prematurely)', () => {
    const homeGeocodeByKey = new Map<string, HomeGeocodeStatus>(); // no attempt recorded

    const withHome = peopleWithHome({
      people: [{ id: 'untried', mailingAddress: '5 Pending Rd, Somewhere' }],
      authoritativeTagPersonIds: new Set(),
      homeGeocodeByKey,
    });

    expect(withHome.has('untried')).toBe(true);
  });

  it('should keep an authoritative-tag friend a home even when their address failed to geocode', () => {
    const address = "8999B Trudy's landing";
    const homeGeocodeByKey = new Map<string, HomeGeocodeStatus>([
      [normalizePlaceKey(address), 'failed'],
    ]);

    const withHome = peopleWithHome({
      people: [{ id: 'a', mailingAddress: address }],
      authoritativeTagPersonIds: new Set(['a']),
      homeGeocodeByKey,
    });

    expect(withHome.has('a')).toBe(true);
  });

  it('should preserve legacy "any non-blank address is a home" when no geocode cache is supplied', () => {
    const withHome = peopleWithHome({
      people: [{ id: 'a', mailingAddress: "8999B Trudy's landing" }],
      authoritativeTagPersonIds: new Set(),
    });

    expect(withHome.has('a')).toBe(true);
  });
});

describe('meeting-guess — Paola end-to-end: non-geocodable home + Whistler meeting → guess + roster-eligible', () => {
  const WHISTLER = { lat: 50.1163, lng: -122.9574 };
  const WHISTLER_BOUNDS = { west: -123.2, south: 49.9, east: -122.7, north: 50.3 };

  it('gives a non-geocodable-home friend a Whistler meeting-guess AND places her in the Whistler roster', () => {
    const paolaAddress = "8999B Trudy's landing";
    // The roster geocode cache: her home term FAILED, but "Whistler" resolves.
    const homeGeocodeByKey = new Map<string, HomeGeocodeStatus>([
      [normalizePlaceKey(paolaAddress), 'failed'],
      [normalizePlaceKey('Whistler'), 'ok'],
    ]);

    // 1) Eligibility: Paola has a home STRING but no USABLE home → eligible.
    const withHome = peopleWithHome({
      people: [{ id: 'paola', mailingAddress: paolaAddress }],
      authoritativeTagPersonIds: new Set(),
      homeGeocodeByKey,
    });
    expect(withHome.has('paola')).toBe(false);

    // 2) Derivation: her most-recent geocodable meeting is in Whistler → guess Whistler.
    const guesses = selectMeetingGuesses({
      meetings: [{ personId: 'paola', occurredAt: 100, city: 'Whistler' }],
      peopleWithHome: withHome,
    });
    expect(guesses).toEqual([{ personId: 'paola', city: 'Whistler' }]);

    // 3) Roster: the meeting-guess tag "Whistler" feeds the coordless→city→bounds
    // path (d2f78acc), so Paola now appears in the Whistler "Friends here" roster.
    const matched = friendsHere({
      people: [{ id: 'paola', name: 'Paola', mailingAddress: paolaAddress }],
      locationTagsByPersonId: new Map([['paola', [guesses[0].city]]]),
      bounds: WHISTLER_BOUNDS,
      homeCoordsByKey: new Map([[normalizePlaceKey('Whistler'), WHISTLER]]),
    });
    expect(matched.map((p) => p.id)).toEqual(['paola']);
  });
});

describe('meeting-guess — selectMeetingGuesses (most-recent city, only when no home)', () => {
  const meeting = (over: Partial<GuessMeeting>): GuessMeeting => ({
    personId: 'a',
    occurredAt: 1,
    city: 'Vancouver',
    ...over,
  });

  it('should pick the city of the MOST-RECENT geocodable meeting', () => {
    const guesses = selectMeetingGuesses({
      meetings: [
        meeting({ occurredAt: 100, city: 'Portland' }),
        meeting({ occurredAt: 300, city: 'Vancouver' }),
        meeting({ occurredAt: 200, city: 'Seattle' }),
      ],
      peopleWithHome: new Set(),
    });

    expect(guesses).toEqual([{ personId: 'a', city: 'Vancouver' }]);
  });

  it('should NOT write a guess for a friend who already has a home', () => {
    const guesses = selectMeetingGuesses({
      meetings: [meeting({ personId: 'a', city: 'Vancouver' })],
      peopleWithHome: new Set(['a']),
    });

    expect(guesses).toEqual([]);
  });

  it('should ignore meetings whose city is null/blank (unresolved / non-geocodable)', () => {
    const guesses = selectMeetingGuesses({
      meetings: [
        meeting({ occurredAt: 300, city: null }),
        meeting({ occurredAt: 200, city: '   ' }),
        meeting({ occurredAt: 100, city: 'Vancouver' }),
      ],
      peopleWithHome: new Set(),
    });

    expect(guesses).toEqual([{ personId: 'a', city: 'Vancouver' }]);
  });

  it('should produce at most one guess per friend and skip friends with no geocodable meeting', () => {
    const guesses = selectMeetingGuesses({
      meetings: [
        meeting({ personId: 'a', occurredAt: 100, city: 'Vancouver' }),
        meeting({ personId: 'a', occurredAt: 50, city: 'Portland' }),
        meeting({ personId: 'b', occurredAt: 100, city: null }),
      ],
      peopleWithHome: new Set(),
    });

    expect(guesses).toEqual([{ personId: 'a', city: 'Vancouver' }]);
  });
});
