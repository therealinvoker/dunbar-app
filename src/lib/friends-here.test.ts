/// <reference types="jest" />
import {
  broadAreaSearchTerm,
  dominantHomeCity,
  friendsHere,
  knownHomeLocationCount,
  pointInBounds,
  unresolvedHomePlaceTerms,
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

  it('should include coord friends from every in-view city AND coordless friends in any of them (Whistler + Vancouver)', () => {
    // The reported viewport: a Whistler↔Vancouver corridor. Coord friends anywhere
    // in the bounds match (authoritative), coordless friends match ANY in-view city
    // (not just the center — the center is the unincorporated corridor), and a coord
    // friend outside the bounds is excluded.
    const VAN = { lat: 49.2827, lng: -123.1207 };
    const WHISTLER = { lat: 50.1163, lng: -122.9574 };
    const CALGARY = { lat: 51.0447, lng: -114.0719 };
    const CORRIDOR_BOUNDS = { west: -123.4, south: 49.1, east: -122.6, north: 50.3 };
    const people = [
      person('vanCoord'),
      person('whisCoord'),
      person('calgaryCoord'),
      person('vanCoordless'),
      person('whisCoordless'),
      person('torontoCoordless'),
    ];
    // Coord friends carry a distinct home-string key that resolves to a coordinate;
    // coordless friends are tagged with the bare city name and have NO cached coord.
    const locationTagsByPersonId = tagMap({
      vanCoord: ['van-home'],
      whisCoord: ['whis-home'],
      calgaryCoord: ['cgy-home'],
      vanCoordless: ['Vancouver'],
      whisCoordless: ['Whistler'],
      torontoCoordless: ['Toronto'],
    });
    const homeCoordsByKey = coordMap({
      'van-home': VAN,
      'whis-home': WHISTLER,
      'cgy-home': CALGARY,
    });

    const result = friendsHere({
      // Both sampled in-view municipalities are passed as focused names.
      focusedNames: ['Whistler', 'Vancouver'],
      people,
      locationTagsByPersonId,
      bounds: CORRIDOR_BOUNDS,
      homeCoordsByKey,
    });

    // van/whis coord friends by bounds; van/whis coordless friends by name. Calgary
    // (coord outside bounds) and Toronto (coordless, not in view) are excluded.
    expect(result.map((p) => p.id)).toEqual([
      'vanCoord',
      'whisCoord',
      'vanCoordless',
      'whisCoordless',
    ]);
  });

  it('should bounds-match a mailing-address friend by their CITY-component coordinate, not the full street', () => {
    // The geocoder caches a coordinate under the CITY TERM ("vancouver"), never the
    // unique full street string — so this key is what makes a coordless
    // mailing-address friend coordinate-authoritative. They must be INCLUDED when
    // the city is in the viewport even though the focused NAME set never says
    // "Vancouver" (the exact undercount the fix targets: Vancouver missed the
    // sampled municipality names, so 191 Vancouver friends were dropped).
    const METRO_BOUNDS = { west: -123.4, south: 49.1, east: -122.8, north: 49.4 };
    const people = [person('vanAddr', '928 Richards Street, Vancouver, BC V6B 6P6, Canada')];
    const locationTagsByPersonId = tagMap({});
    // Only the CITY term is cached — NOT the full street string.
    const homeCoordsByKey = coordMap({ vancouver: VANCOUVER });

    const result = friendsHere({
      focusedNames: ['Whistler'], // deliberately does NOT include Vancouver
      people,
      locationTagsByPersonId,
      bounds: METRO_BOUNDS,
      homeCoordsByKey,
    });

    expect(result.map((p) => p.id)).toEqual(['vanAddr']);
  });

  it('should EXCLUDE a mailing-address friend whose CITY-component coordinate is outside the viewport', () => {
    // A Whistler viewport that does not include Vancouver. The friend's address
    // resolves to a Vancouver coordinate (~100 km away) via its city component, so
    // the coordinate is authoritative and excludes them — even though the caller
    // names "Vancouver" among the focused names.
    const WHISTLER_BOUNDS = { west: -123.2, south: 50.05, east: -122.8, north: 50.2 };
    const people = [person('vanAddr', '928 Richards Street, Vancouver, BC')];
    const locationTagsByPersonId = tagMap({});
    const homeCoordsByKey = coordMap({ vancouver: VANCOUVER });

    const result = friendsHere({
      focusedNames: ['Whistler', 'Vancouver'],
      people,
      locationTagsByPersonId,
      bounds: WHISTLER_BOUNDS,
      homeCoordsByKey,
    });

    expect(result).toEqual([]);
  });

  it('should prefer the exact full-address coordinate over the city-component coordinate', () => {
    // When BOTH the full street string and the city term are cached, the more
    // precise full-address coordinate wins the bounds test.
    const PRECISE = { lat: 49.281, lng: -123.12 };
    const tightBounds = { west: -123.13, south: 49.279, east: -123.11, north: 49.283 };
    const people = [person('addr', '928 Richards Street, Vancouver, BC')];
    const locationTagsByPersonId = tagMap({});
    const homeCoordsByKey = coordMap({
      '928 richards street, vancouver, bc': PRECISE,
      vancouver: { lat: 49.0, lng: -123.0 }, // a coarser city point outside the tight box
    });

    const result = friendsHere({
      focusedNames: [],
      people,
      locationTagsByPersonId,
      bounds: tightBounds,
      homeCoordsByKey,
    });

    expect(result.map((p) => p.id)).toEqual(['addr']);
  });

  // ── resolvedCity: populate the roster from the header/CTA-resolved city ──────
  const WHISTLER = { lat: 50.1163, lng: -122.9574 };
  // A tiny neighborhood viewport around "Trudy's Landing" that does NOT contain
  // the Whistler city-center coordinate the friends' homes resolve to.
  const TRUDYS_LANDING_BOUNDS = { west: -122.96, south: 50.15, east: -122.94, north: 50.156 };

  it('should list friends whose HOME CITY equals the resolved city even when their pin is OUTSIDE the viewport', () => {
    // The reported bug: the header resolved "Whistler" but the roster was empty
    // because the friends' Whistler home coordinate falls just south of a tiny
    // neighborhood viewport. The resolved city recovers them; a Vancouver friend
    // (different city, coord far away) is NOT pulled in.
    const people = [person('whis1'), person('whis2'), person('van')];
    const locationTagsByPersonId = tagMap({
      whis1: ['Whistler'],
      whis2: ['Whistler'],
      van: ['Vancouver'],
    });
    const homeCoordsByKey = coordMap({ whistler: WHISTLER, vancouver: VANCOUVER });

    const result = friendsHere({
      focusedNames: [], // the sparse sample grid missed the municipality
      people,
      locationTagsByPersonId,
      bounds: TRUDYS_LANDING_BOUNDS,
      homeCoordsByKey,
      resolvedCity: 'Whistler',
    });

    expect([...result.map((p) => p.id)].sort()).toEqual(['whis1', 'whis2']);
  });

  it('should keep the STRICT-viewport roster when NO city resolves (resolvedCity omitted)', () => {
    // Same tiny viewport, but with no resolved city the roster is strictly the
    // in-bounds pins — here none — preserving the multi-city / ambiguous fallback.
    const people = [person('whis1'), person('whis2')];
    const locationTagsByPersonId = tagMap({ whis1: ['Whistler'], whis2: ['Whistler'] });
    const homeCoordsByKey = coordMap({ whistler: WHISTLER });

    const result = friendsHere({
      focusedNames: [],
      people,
      locationTagsByPersonId,
      bounds: TRUDYS_LANDING_BOUNDS,
      homeCoordsByKey,
    });

    expect(result).toEqual([]);
  });

  it('should match the resolved city via a mailing-address CITY component', () => {
    // A coordless friend whose only home signal is a street address in Whistler
    // matches the resolved city through its city component ("…, Whistler, BC").
    const people = [person('addr', "8999B Trudy's Landing, Whistler, BC V0N 1B0")];
    const locationTagsByPersonId = tagMap({});

    const result = friendsHere({
      focusedNames: [],
      people,
      locationTagsByPersonId,
      resolvedCity: 'Whistler',
    });

    expect(result.map((p) => p.id)).toEqual(['addr']);
  });

  it('should populate from the resolved city alone, with no viewport and no focused names', () => {
    // The guard must not early-return when only a resolved city is supplied.
    const people = [person('w'), person('other')];
    const locationTagsByPersonId = tagMap({ w: ['Whistler'], other: ['Vancouver'] });

    const result = friendsHere({
      focusedNames: [],
      people,
      locationTagsByPersonId,
      resolvedCity: 'Whistler',
    });

    expect(result.map((p) => p.id)).toEqual(['w']);
  });

  it('should UNION resolved-city matches with viewport matches and list each friend once', () => {
    // A friend whose Whistler pin IS inside the viewport is matched by bounds; the
    // resolved-city pass must not list them a second time, and it adds the
    // out-of-view Whistler resident.
    const WHISTLER_BOUNDS = { west: -123.0, south: 50.05, east: -122.85, north: 50.2 };
    const people = [person('inView'), person('outOfView')];
    const locationTagsByPersonId = tagMap({ inView: ['Whistler'], outOfView: ['Whistler'] });
    // Only `inView`'s home resolves to a coordinate (inside the bounds); the other
    // is coordless, so bounds can't see them — the resolved city is what includes them.
    const homeCoordsByKey = coordMap({ whistler: WHISTLER });

    const boundedInView = friendsHere({
      focusedNames: [],
      people: [person('inView')],
      locationTagsByPersonId: tagMap({ inView: ['Whistler'] }),
      bounds: WHISTLER_BOUNDS,
      homeCoordsByKey,
      resolvedCity: 'Whistler',
    });
    // Sanity: the in-view friend matches via bounds AND resolved city → listed once.
    expect(boundedInView.map((p) => p.id)).toEqual(['inView']);

    const result = friendsHere({
      focusedNames: [],
      people,
      locationTagsByPersonId,
      bounds: WHISTLER_BOUNDS,
      homeCoordsByKey,
      resolvedCity: 'Whistler',
    });

    // `inView` (bounds) once, plus `outOfView` (resolved city). No duplicates.
    expect(result.map((p) => p.id)).toEqual(['inView', 'outOfView']);
  });

  it('should NOT let the resolved city re-include a friend who lives in a DIFFERENT city', () => {
    // A Vancouver friend must never appear on a Whistler-resolved rail, whatever
    // the viewport — the resolved-city match is city-specific.
    const people = [person('van', '928 Richards Street, Vancouver, BC')];
    const locationTagsByPersonId = tagMap({ van: ['Vancouver'] });
    const homeCoordsByKey = coordMap({ vancouver: VANCOUVER });

    const result = friendsHere({
      focusedNames: ['Whistler'],
      people,
      locationTagsByPersonId,
      bounds: TRUDYS_LANDING_BOUNDS,
      homeCoordsByKey,
      resolvedCity: 'Whistler',
    });

    expect(result).toEqual([]);
  });
});

describe('unresolvedHomePlaceTerms', () => {
  it('should collect tag values and mailing-address cities, deduped by key, skipping already-resolved terms', () => {
    const people = [
      person('a', '928 Richards Street, Vancouver, BC'),
      person('b', '1 Any Rd, vancouver, bc'), // same city (different case) → one term
      person('c', '10 King St, Toronto, ON'),
    ];
    const locationTagsByPersonId = tagMap({ a: ['Whistler'], c: ['Squamish'] });
    // Whistler is already geocoded, so it must be dropped; the rest still need it.
    const homeCoordsByKey = coordMap({ whistler: { lat: 50.1163, lng: -122.9574 } });

    const terms = unresolvedHomePlaceTerms({ people, locationTagsByPersonId, homeCoordsByKey });

    // "Vancouver" from person a (first raw form kept), Squamish tag, Toronto city.
    expect(terms).toEqual(['Vancouver', 'Squamish', 'Toronto']);
  });

  it('should return every candidate term when nothing is geocoded yet (no homeCoordsByKey)', () => {
    const people = [person('a', '1 Main St, Victoria, BC')];
    const locationTagsByPersonId = tagMap({ a: ['Nanaimo'] });

    const terms = unresolvedHomePlaceTerms({ people, locationTagsByPersonId });

    expect(terms).toEqual(['Nanaimo', 'Victoria']);
  });

  it('should ignore people with no usable home signal', () => {
    const people = [person('none'), person('blank', '   ')];
    const locationTagsByPersonId = tagMap({});

    const terms = unresolvedHomePlaceTerms({ people, locationTagsByPersonId });

    expect(terms).toEqual([]);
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

describe('dominantHomeCity', () => {
  it('should return the plurality city among the in-view friends', () => {
    // Four in-view friends: three in Vancouver (via tag / address), one in Burnaby.
    const people = [
      person('a'),
      person('b', '123 Main St, Vancouver, BC V6B 1A1, Canada'),
      person('c'),
      person('d', '9 Oak Ave, Burnaby, BC'),
    ];
    const locationTagsByPersonId = tagMap({ a: ['Vancouver'], c: ['Vancouver, BC'] });

    const dominant = dominantHomeCity({ people, locationTagsByPersonId });

    expect(dominant).toBe('Vancouver');
  });

  it('should never let a raw street/venue win — a digit-bearing home string is discarded', () => {
    // A friend whose only home signal is a raw street with no city component must
    // NOT contribute that street as a "city" — the digit filter drops it, so the
    // plurality is the real city ("Vancouver"), never "918 Granville St".
    const people = [
      person('venue'),
      person('street', '918 Granville St'),
      person('city', '10 Cordova St, Vancouver, BC V6B 1E1'),
    ];
    const locationTagsByPersonId = tagMap({ venue: ['Vogue Theatre 918'] });

    const dominant = dominantHomeCity({ people, locationTagsByPersonId });

    expect(dominant).toBe('Vancouver');
  });

  it('should return undefined when there is no clear plurality (a tie)', () => {
    const people = [person('a'), person('b')];
    const locationTagsByPersonId = tagMap({ a: ['Vancouver'], b: ['Toronto'] });

    const dominant = dominantHomeCity({ people, locationTagsByPersonId });

    expect(dominant).toBeUndefined();
  });

  it('should return undefined when no friend names a city', () => {
    const people = [person('a'), person('b', '   ')];
    const locationTagsByPersonId = tagMap({});

    const dominant = dominantHomeCity({ people, locationTagsByPersonId });

    expect(dominant).toBeUndefined();
  });

  it('should count each friend once, preferring their tag city over their address', () => {
    // The tag ("Vancouver") is the higher-signal home; the friend does NOT also
    // vote for their mailing-address city ("Burnaby").
    const people = [person('a', '9 Oak Ave, Burnaby, BC')];
    const locationTagsByPersonId = tagMap({ a: ['Vancouver'] });

    const dominant = dominantHomeCity({ people, locationTagsByPersonId });

    expect(dominant).toBe('Vancouver');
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

describe('pointInBounds', () => {
  const bounds = { west: -123.3, south: 49.2, east: -122.9, north: 49.45 };

  it('should return true for a coordinate inside the bounds', () => {
    const inside = pointInBounds(VANCOUVER, bounds);

    expect(inside).toBe(true);
  });

  it('should return false for a coordinate outside the bounds', () => {
    const whistler = { lat: 50.1163, lng: -122.9574 }; // north of the box

    const outside = pointInBounds(whistler, bounds);

    expect(outside).toBe(false);
  });

  it('should handle a viewport that crosses the antimeridian', () => {
    const antimeridianBounds = { west: 170, south: -20, east: -170, north: 20 };

    const eastOfLine = pointInBounds({ lat: 0, lng: 179 }, antimeridianBounds);
    const westOfLine = pointInBounds({ lat: 0, lng: -179 }, antimeridianBounds);
    const outside = pointInBounds({ lat: 0, lng: 0 }, antimeridianBounds);

    expect(eastOfLine).toBe(true);
    expect(westOfLine).toBe(true);
    expect(outside).toBe(false);
  });
});
