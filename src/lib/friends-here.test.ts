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

  it('should text-match a coordless friend on the specific city names it is given', () => {
    // With no coordinates to bounds-check, a coordless friend matches when a tag
    // equals ANY specific focused name the caller supplies (city + heuristic + raw).
    const people = [person('city'), person('other')];
    const locationTagsByPersonId = tagMap({ city: ['Vancouver'], other: ['Toronto'] });

    const result = friendsHere({
      // Caller passes SPECIFIC names only (never the broad region/province).
      focusedNames: ['Vancouver'],
      people,
      locationTagsByPersonId,
    });

    expect(result.map((p) => p.id)).toEqual(['city']);
  });

  it('should fall back to the single focusedName when focusedNames is empty', () => {
    const people = [person('a')];
    const locationTagsByPersonId = tagMap({ a: ['Vancouver'] });

    const result = friendsHere({
      focusedNames: [],
      focusedName: 'Vancouver',
      people,
      locationTagsByPersonId,
    });

    expect(result.map((p) => p.id)).toEqual(['a']);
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

  it('should include homes inside the viewport bounds and exclude those outside', () => {
    // A Metro-Vancouver viewport frames Vancouver + Burnaby but not Seattle.
    const bounds = { west: -123.4, south: 49.1, east: -122.8, north: 49.4 };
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
      focusedNames: ['Vancouver'],
      people,
      locationTagsByPersonId,
      bounds,
      homeCoordsByKey,
    });

    expect(result.map((p) => p.id)).toEqual(['downtown', 'suburb']);
  });

  it('should match by viewport bounds even with NO focused name (viewport-only)', () => {
    const bounds = { west: -123.4, south: 49.1, east: -122.8, north: 49.4 };
    const people = [person('in'), person('out')];
    const locationTagsByPersonId = tagMap({ in: ['Burnaby'], out: ['Seattle'] });
    const homeCoordsByKey = coordMap({ burnaby: BURNABY, seattle: SEATTLE });

    const result = friendsHere({
      focusedNames: [],
      people,
      locationTagsByPersonId,
      bounds,
      homeCoordsByKey,
    });

    expect(result.map((p) => p.id)).toEqual(['in']);
  });

  it('should prefer bounds over radius: a home outside bounds is excluded even if within 40km', () => {
    // Burnaby is ~12 km from Vancouver (inside the radius) but this tight downtown
    // viewport excludes it — bounds, when present, REPLACE the radius matcher.
    const tightBounds = { west: -123.2, south: 49.26, east: -123.05, north: 49.31 };
    const people = [person('downtown'), person('suburb')];
    const locationTagsByPersonId = tagMap({ downtown: ['Vancouver'], suburb: ['Burnaby'] });
    const homeCoordsByKey = coordMap({ vancouver: VANCOUVER, burnaby: BURNABY });

    const result = friendsHere({
      focusedNames: [],
      people,
      locationTagsByPersonId,
      focusedCoord: VANCOUVER,
      bounds: tightBounds,
      homeCoordsByKey,
    });

    expect(result.map((p) => p.id)).toEqual(['downtown']);
  });

  it('should EXCLUDE a friend whose home coordinate is outside the viewport even when tagged the city or province', () => {
    // The exact regression: a Whistler viewport that does NOT include Vancouver. A
    // friend tagged "Vancouver" AND "British Columbia" whose home RESOLVES to a
    // Vancouver coordinate (~100 km outside the bounds) must NOT show — the
    // coordinate is authoritative, so no name/tag match can re-include them.
    const WHISTLER_BOUNDS = { west: -123.2, south: 50.05, east: -122.8, north: 50.2 };
    const people = [person('vanFriend')];
    const locationTagsByPersonId = tagMap({ vanFriend: ['Vancouver', 'British Columbia'] });
    const homeCoordsByKey = coordMap({ vancouver: VANCOUVER, 'british columbia': VANCOUVER });

    const result = friendsHere({
      focusedNames: ['Whistler', 'Vancouver', 'British Columbia'],
      people,
      locationTagsByPersonId,
      bounds: WHISTLER_BOUNDS,
      homeCoordsByKey,
    });

    expect(result).toEqual([]);
  });

  it('should INCLUDE a friend whose home coordinate is inside the viewport', () => {
    const WHISTLER = { lat: 50.1163, lng: -122.9574 };
    const WHISTLER_BOUNDS = { west: -123.2, south: 50.05, east: -122.8, north: 50.2 };
    const people = [person('whisFriend')];
    const locationTagsByPersonId = tagMap({ whisFriend: ['Whistler'] });
    const homeCoordsByKey = coordMap({ whistler: WHISTLER });

    const result = friendsHere({
      focusedNames: ['Whistler'],
      people,
      locationTagsByPersonId,
      bounds: WHISTLER_BOUNDS,
      homeCoordsByKey,
    });

    expect(result.map((p) => p.id)).toEqual(['whisFriend']);
  });

  it('should text-match a COORDLESS friend on the specific city only, not the province/region', () => {
    // No coordinates → the coordless fallback applies. The friend tagged the exact
    // focused city matches; the friend tagged only the province does NOT (the
    // caller passes specific names only).
    const WHISTLER_BOUNDS = { west: -123.2, south: 50.05, east: -122.8, north: 50.2 };
    const people = [person('cityTagged'), person('provinceTagged')];
    const locationTagsByPersonId = tagMap({
      cityTagged: ['Whistler'],
      provinceTagged: ['British Columbia'],
    });

    const result = friendsHere({
      focusedNames: ['Whistler'],
      people,
      locationTagsByPersonId,
      bounds: WHISTLER_BOUNDS,
    });

    expect(result.map((p) => p.id)).toEqual(['cityTagged']);
  });

  it('should still honor the exact-tag fast path alongside bounds (uncached home)', () => {
    // A friend tagged with the focused city matches by name even though their home
    // coordinate isn't cached and can't be bounds-tested.
    const bounds = { west: -123.4, south: 49.1, east: -122.8, north: 49.4 };
    const people = [person('tagged'), person('other')];
    const locationTagsByPersonId = tagMap({ tagged: ['Vancouver'], other: ['Toronto'] });

    const result = friendsHere({
      focusedNames: ['Vancouver'],
      people,
      locationTagsByPersonId,
      bounds,
    });

    expect(result.map((p) => p.id)).toEqual(['tagged']);
  });

  it('should return coord friends from EVERY municipality inside the bounds, not just the center', () => {
    // The reported bug: a metro viewport spanning Vancouver, Burnaby, North & West
    // Vancouver named itself after the center only and (for coord friends) the
    // bounds are authoritative, so friends in ALL four municipalities must return.
    const NORTH_VAN = { lat: 49.32, lng: -123.07 };
    const WEST_VAN = { lat: 49.33, lng: -123.16 };
    const METRO_BOUNDS = { west: -123.3, south: 49.2, east: -122.9, north: 49.4 };
    const people = [
      person('van'),
      person('burnaby'),
      person('northVan'),
      person('westVan'),
      person('seattle'),
    ];
    const locationTagsByPersonId = tagMap({
      van: ['Vancouver'],
      burnaby: ['Burnaby'],
      northVan: ['North Vancouver'],
      westVan: ['West Vancouver'],
      seattle: ['Seattle'],
    });
    const homeCoordsByKey = coordMap({
      vancouver: VANCOUVER,
      burnaby: BURNABY,
      'north vancouver': NORTH_VAN,
      'west vancouver': WEST_VAN,
      seattle: SEATTLE,
    });

    const result = friendsHere({
      // Even naming ONLY the center municipality, the bounds gather every city's
      // coord friends; Seattle (outside the bounds) is excluded.
      focusedNames: ['North Vancouver'],
      people,
      locationTagsByPersonId,
      bounds: METRO_BOUNDS,
      homeCoordsByKey,
    });

    expect(result.map((p) => p.id)).toEqual(['van', 'burnaby', 'northVan', 'westVan']);
  });

  it('should include a COORDLESS friend whose city matches a NON-center in-view municipality', () => {
    // A coordless friend (no cached home coord) tagged with a municipality that is
    // in view but is NOT the viewport center must still show — the caller now
    // passes every in-view municipality as a focused name, so the coordless
    // fallback is no longer gated to the single center city.
    const METRO_BOUNDS = { west: -123.3, south: 49.2, east: -122.9, north: 49.4 };
    const people = [person('centerCoordless'), person('burnabyCoordless'), person('torontoCoordless')];
    const locationTagsByPersonId = tagMap({
      centerCoordless: ['North Vancouver'],
      burnabyCoordless: ['Burnaby'],
      torontoCoordless: ['Toronto'],
    });

    const result = friendsHere({
      // Center is North Vancouver, but Burnaby is also in view.
      focusedNames: ['North Vancouver', 'Vancouver', 'Burnaby', 'West Vancouver'],
      people,
      locationTagsByPersonId,
      bounds: METRO_BOUNDS,
    });

    // Both in-view municipalities match; the out-of-area Toronto friend does not.
    expect(result.map((p) => p.id)).toEqual(['centerCoordless', 'burnabyCoordless']);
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
