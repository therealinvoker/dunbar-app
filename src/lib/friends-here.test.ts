/// <reference types="jest" />
import {
  broadAreaSearchTerm,
  friendsHere,
  knownHomeLocationCount,
  type FriendsHerePerson,
  type LatLng,
} from './friends-here';

function person(id: string, mailingAddress?: string | null): FriendsHerePerson {
  return { id, mailingAddress };
}

/** Build the personId → location-tag-values map the matcher consumes. */
function tagMap(entries: Record<string, string[]>): Map<string, string[]> {
  return new Map(Object.entries(entries));
}

/** Build the normalized-place-key → coordinate resolver the matcher consumes. */
function coordMap(entries: Record<string, LatLng>): Map<string, LatLng> {
  return new Map(Object.entries(entries));
}

// Vancouver BC and nearby / far reference points for proximity tests.
const VANCOUVER = { lat: 49.2827, lng: -123.1207 };
const BURNABY = { lat: 49.2488, lng: -122.9805 }; // ~12 km from downtown Vancouver
const SEATTLE = { lat: 47.6062, lng: -122.3321 }; // ~200 km — a different metro

describe('friendsHere', () => {
  it('should match a friend by an exact source:location tag value', () => {
    const people = [person('a'), person('b')];
    const locationTagsByPersonId = tagMap({ a: ['Vancouver'] });

    const result = friendsHere({ focusedName: 'Vancouver', people, locationTagsByPersonId });

    expect(result.map((p) => p.id)).toEqual(['a']);
  });

  it('should match a friend by their mailing address when no tag is present', () => {
    const people = [person('a', '1 Main St, Vancouver, BC V6B 1A1, Canada')];
    const locationTagsByPersonId = tagMap({});

    const result = friendsHere({ focusedName: 'Vancouver', people, locationTagsByPersonId });

    expect(result.map((p) => p.id)).toEqual(['a']);
  });

  it('should rank tag matches ahead of address-only matches and list each once', () => {
    const people = [
      person('addr', 'Somewhere, Vancouver, BC'),
      person('tagged', 'Somewhere, Vancouver, BC'),
    ];
    // `tagged` has BOTH a tag and a matching address; it must appear once, first.
    const locationTagsByPersonId = tagMap({ tagged: ['Vancouver'] });

    const result = friendsHere({ focusedName: 'Vancouver', people, locationTagsByPersonId });

    expect(result.map((p) => p.id)).toEqual(['tagged', 'addr']);
  });

  it('should return nobody when nothing matches the focused place', () => {
    const people = [person('a', '1 Main St, Seattle, WA'), person('b')];
    const locationTagsByPersonId = tagMap({ a: ['Portland'] });

    const result = friendsHere({ focusedName: 'Vancouver', people, locationTagsByPersonId });

    expect(result).toEqual([]);
  });

  it('should NOT brittle-substring-match "York" against a "New York" address', () => {
    // The classic false positive the component/prefix anchoring exists to reject.
    const people = [person('a', '5th Ave, New York, NY 10001, USA')];
    const locationTagsByPersonId = tagMap({});

    const result = friendsHere({ focusedName: 'York', people, locationTagsByPersonId });

    expect(result).toEqual([]);
  });

  it('should still match a multi-word "New York" focus against a New York address', () => {
    const people = [person('a', '5th Ave, New York, NY 10001, USA')];
    const locationTagsByPersonId = tagMap({});

    const result = friendsHere({ focusedName: 'New York', people, locationTagsByPersonId });

    expect(result.map((p) => p.id)).toEqual(['a']);
  });

  it('should return [] for a blank or missing focused name', () => {
    const people = [person('a', '1 Main St, Vancouver, BC')];
    const locationTagsByPersonId = tagMap({ a: ['Vancouver'] });

    expect(friendsHere({ focusedName: '   ', people, locationTagsByPersonId })).toEqual([]);
    expect(friendsHere({ focusedName: null, people, locationTagsByPersonId })).toEqual([]);
    expect(friendsHere({ focusedName: undefined, people, locationTagsByPersonId })).toEqual([]);
  });

  it('should match case- and whitespace-insensitively via normalizePlaceKey', () => {
    const people = [person('a')];
    const locationTagsByPersonId = tagMap({ a: ['  vANCOUVER  '] });

    const result = friendsHere({ focusedName: 'Vancouver', people, locationTagsByPersonId });

    expect(result.map((p) => p.id)).toEqual(['a']);
  });

  it('should broaden a focused street address to the whole city via coordinate proximity', () => {
    // A pinned Vancouver ADDRESS (its coord known) must gather friends tagged with
    // the city and a nearby suburb — neither of which equals the address string.
    const people = [person('downtown'), person('suburb'), person('faraway')];
    const locationTagsByPersonId = tagMap({
      downtown: ['Vancouver'],
      suburb: ['Burnaby'],
      faraway: ['Seattle'],
    });
    const homeCoordsByKey = coordMap({
      vancouver: VANCOUVER,
      burnaby: BURNABY,
      seattle: SEATTLE,
    });

    const result = friendsHere({
      focusedName: '123 Main St, Vancouver, BC V6B 1A1',
      people,
      locationTagsByPersonId,
      focusedCoord: VANCOUVER,
      homeCoordsByKey,
    });

    // Vancouver + Burnaby (within 40 km) match; Seattle (~200 km) does not.
    expect(result.map((p) => p.id)).toEqual(['downtown', 'suburb']);
  });

  it('should keep the exact-tag FAST PATH working with no coordinate at all', () => {
    // No focusedCoord / homeCoordsByKey — an exact tag still matches (LinkedIn
    // enrichment wrote the clean city string; nothing has been geocoded yet).
    const people = [person('a'), person('b')];
    const locationTagsByPersonId = tagMap({ a: ['Vancouver'] });

    const result = friendsHere({ focusedName: 'Vancouver', people, locationTagsByPersonId });

    expect(result.map((p) => p.id)).toEqual(['a']);
  });

  it('should include a home just inside the radius and exclude one just outside', () => {
    // ~33 km north (inside 40 km) vs ~55 km north (outside) of the focus.
    const near = { lat: 49.0 + 0.3, lng: -123.0 };
    const far = { lat: 49.0 + 0.5, lng: -123.0 };
    const focusedCoord = { lat: 49.0, lng: -123.0 };
    const people = [person('near'), person('far')];
    const locationTagsByPersonId = tagMap({ near: ['Near Town'], far: ['Far Town'] });
    const homeCoordsByKey = coordMap({ 'near town': near, 'far town': far });

    const result = friendsHere({
      focusedName: 'Some Address, Metroville',
      people,
      locationTagsByPersonId,
      focusedCoord,
      homeCoordsByKey,
      radiusMeters: 40_000,
    });

    expect(result.map((p) => p.id)).toEqual(['near']);
  });

  it('should NOT proximity-match a far-away home even when its name shares a substring', () => {
    // "Vancouver, WA" is ~500 km from Vancouver, BC. Same leading word, different
    // coordinate — proximity must reject it (only the coord decides, not the text).
    const VANCOUVER_WA = { lat: 45.6387, lng: -122.6615 };
    const people = [person('wa')];
    const locationTagsByPersonId = tagMap({ wa: ['Vancouver WA'] });
    const homeCoordsByKey = coordMap({ 'vancouver wa': VANCOUVER_WA });

    const result = friendsHere({
      // Focus is a Vancouver, BC address (no exact-tag match to "Vancouver WA").
      focusedName: '123 Main St, Vancouver, BC',
      people,
      locationTagsByPersonId,
      focusedCoord: VANCOUVER,
      homeCoordsByKey,
    });

    expect(result).toEqual([]);
  });

  it('should match a mailing address by proximity when its coordinate is cached', () => {
    const people = [person('addr', '500 Granville St, Vancouver, BC')];
    const locationTagsByPersonId = tagMap({});
    const homeCoordsByKey = coordMap({ '500 granville st, vancouver, bc': VANCOUVER });

    const result = friendsHere({
      focusedName: 'Downtown pin',
      people,
      locationTagsByPersonId,
      focusedCoord: VANCOUVER,
      homeCoordsByKey,
    });

    expect(result.map((p) => p.id)).toEqual(['addr']);
  });
});

describe('broadAreaSearchTerm', () => {
  it('should extract the city from a full street address', () => {
    const term = broadAreaSearchTerm('123 Main St, Vancouver, BC V6B 1A1, Canada');

    expect(term).toBe('Vancouver');
  });

  it('should return the first component when it is not a street address', () => {
    const cityRegion = broadAreaSearchTerm('Vancouver, BC');
    const cityOnly = broadAreaSearchTerm('Vancouver');

    expect(cityRegion).toBe('Vancouver');
    expect(cityOnly).toBe('Vancouver');
  });

  it('should return an empty string for blank or missing input', () => {
    expect(broadAreaSearchTerm('   ')).toBe('');
    expect(broadAreaSearchTerm(null)).toBe('');
    expect(broadAreaSearchTerm(undefined)).toBe('');
  });
});

describe('knownHomeLocationCount', () => {
  it('should count people with a location tag or a mailing address, once each', () => {
    const people = [
      person('tagOnly'),
      person('addrOnly', '1 Main St, Vancouver, BC'),
      person('both', '2 Oak Ave, Portland, OR'),
      person('neither'),
      person('blankAddr', '   '),
    ];
    const locationTagsByPersonId = tagMap({ tagOnly: ['Berlin'], both: ['Portland'], blankAddr: ['  '] });

    const count = knownHomeLocationCount({ people, locationTagsByPersonId });

    // tagOnly + addrOnly + both = 3; neither and blank-only signals don't count.
    expect(count).toBe(3);
  });
});
