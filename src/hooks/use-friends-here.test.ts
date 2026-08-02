/// <reference types="jest" />
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';

import { bumpVersion } from '@/data/store';
import type { LatLngBounds } from '@/lib/place-markers';

import { type FriendsHere, useFriendsHere } from './use-friends-here';

// Importing the store pulls in `@/data/db`, whose real module opens native
// SQLite (unavailable under the test renderer). Stub it out — the hook only needs
// the store's version bumps, not a live database (mirrors sibling hook tests).
jest.mock('@/data/db', () => ({
  get hasDatabase() {
    return false;
  },
}));

const mockListPeople = jest.fn();
const mockListLocationTags = jest.fn();
const mockListPlaceCoords = jest.fn();
jest.mock('@/data/repository', () => ({
  listPeople: (...a: unknown[]) => mockListPeople(...a),
  listLocationTags: (...a: unknown[]) => mockListLocationTags(...a),
  listPlaceCoords: (...a: unknown[]) => mockListPlaceCoords(...a),
}));

// The rail now fills the place_coords cache by background-geocoding friend homes.
// That side-effect is out of scope here (its own suite covers it) — stub it so this
// suite isolates the pure matcher behavior and never hits the geocoder / DB writes.
const mockRequestFriendHomeGeocode = jest.fn();
jest.mock('@/lib/friends-here-geocode', () => ({
  requestFriendHomeGeocode: (...a: unknown[]) => mockRequestFriendHomeGeocode(...a),
}));

type Coord = { lat: number; lng: number } | null | undefined;

/** Render the hook via a probe and return a live handle to its LAST value. */
async function renderFriendsHere(
  focusedNames: readonly string[],
  enabled: boolean,
  focusedCoord?: Coord,
  bounds?: LatLngBounds | null,
  resolvedCity?: string | null,
): Promise<{ current: FriendsHere }> {
  const handle = { current: {} as FriendsHere };
  function Probe() {
    handle.current = useFriendsHere(focusedNames, focusedCoord, bounds ?? null, enabled, resolvedCity);
    return null;
  }
  await act(async () => {
    create(createElement(Probe));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  return handle;
}

beforeEach(() => {
  mockListPeople.mockReset().mockResolvedValue([
    { id: 'a', name: 'Ada', initials: 'A', mailingAddress: '1 Main St, Vancouver, BC' },
    { id: 'b', name: 'Ben', initials: 'B', mailingAddress: null },
    { id: 'c', name: 'Cara', initials: 'C', mailingAddress: '9 Oak Ave, Seattle, WA' },
  ]);
  mockListLocationTags.mockReset().mockResolvedValue([
    { personId: 'b', value: 'Vancouver' },
    // A person can carry more than one location tag; both must fold into the map.
    { personId: 'c', value: 'Portland' },
    { personId: 'c', value: 'Vancouver' },
  ]);
  mockListPlaceCoords.mockReset().mockResolvedValue([]);
});

describe('useFriendsHere', () => {
  it('should return tag matches first, then address fallbacks, for the focused place', async () => {
    const handle = await renderFriendsHere(['Vancouver'], true);

    // b + c match by tag (listed first, in people order), a matches by address.
    expect(handle.current.people.map((p) => p.id)).toEqual(['b', 'c', 'a']);
  });

  it('should report how many friends have any known home location', async () => {
    const handle = await renderFriendsHere(['Vancouver'], true);

    // a (address), b (tag), c (tag + address) all have a known home; only 3 people total.
    expect(handle.current.knownHomeCount).toBe(3);
  });

  it('should flag a friend whose ONLY home signal is a meeting-guess as approximate', async () => {
    mockListPeople.mockResolvedValue([
      { id: 'g', name: 'Gil', initials: 'G', mailingAddress: null },
      { id: 'lk', name: 'Lin', initials: 'L', mailingAddress: null },
    ]);
    mockListLocationTags.mockResolvedValue([
      { personId: 'g', value: 'Vancouver', source: 'meeting-guess' },
      // A LinkedIn scan is authoritative — never marked approximate.
      { personId: 'lk', value: 'Vancouver', source: 'linkedin' },
    ]);

    const handle = await renderFriendsHere(['Vancouver'], true);

    const guessedIds = handle.current.guessedIds;

    expect(guessedIds.has('g')).toBe(true);
    expect(guessedIds.has('lk')).toBe(false);
  });

  it('should NOT flag a guessed friend as approximate once they also have an address', async () => {
    mockListPeople.mockResolvedValue([
      { id: 'g', name: 'Gil', initials: 'G', mailingAddress: '1 Real St, Vancouver' },
    ]);
    mockListLocationTags.mockResolvedValue([
      { personId: 'g', value: 'Vancouver', source: 'meeting-guess' },
    ]);

    const handle = await renderFriendsHere(['Vancouver'], true);

    const guessedIds = handle.current.guessedIds;

    expect(guessedIds.has('g')).toBe(false);
  });

  it('should be an inert empty result and read nothing when disabled', async () => {
    const handle = await renderFriendsHere(['Vancouver'], false);

    expect(handle.current).toEqual({ people: [], knownHomeCount: 0, guessedIds: new Set() });
    expect(mockListPeople).not.toHaveBeenCalled();
    expect(mockListLocationTags).not.toHaveBeenCalled();
    expect(mockListPlaceCoords).not.toHaveBeenCalled();
  });

  it('should broaden a focused address to the whole city using the shared coord cache', async () => {
    // Ben is tagged "Vancouver" (near the focused address), Cara "Seattle" (far).
    mockListPeople.mockResolvedValue([
      { id: 'ben', name: 'Ben', initials: 'B', mailingAddress: null },
      { id: 'cara', name: 'Cara', initials: 'C', mailingAddress: null },
    ]);
    mockListLocationTags.mockResolvedValue([
      { personId: 'ben', value: 'Vancouver' },
      { personId: 'cara', value: 'Seattle' },
    ]);
    mockListPlaceCoords.mockResolvedValue([
      { location: 'Vancouver', lat: 49.2827, lng: -123.1207, status: 'ok', geocodedAt: 0 },
      { location: 'Seattle', lat: 47.6062, lng: -122.3321, status: 'ok', geocodedAt: 0 },
    ]);

    const handle = await renderFriendsHere(['123 Main St, Vancouver, BC'], true, {
      lat: 49.2827,
      lng: -123.1207,
    });

    // Only the Vancouver friend is within the city radius of the focused address.
    expect(handle.current.people.map((p) => p.id)).toEqual(['ben']);
  });

  it('should match every friend whose home falls inside the viewport bounds', async () => {
    mockListPeople.mockResolvedValue([
      { id: 'ben', name: 'Ben', initials: 'B', mailingAddress: null },
      { id: 'cara', name: 'Cara', initials: 'C', mailingAddress: null },
    ]);
    mockListLocationTags.mockResolvedValue([
      { personId: 'ben', value: 'Vancouver' },
      { personId: 'cara', value: 'Seattle' },
    ]);
    mockListPlaceCoords.mockResolvedValue([
      { location: 'Vancouver', lat: 49.2827, lng: -123.1207, status: 'ok', geocodedAt: 0 },
      { location: 'Seattle', lat: 47.6062, lng: -122.3321, status: 'ok', geocodedAt: 0 },
    ]);

    // A viewport around Vancouver includes Ben but excludes Seattle (out of bounds),
    // even though no focused coord is given — bounds drive the match.
    const bounds: LatLngBounds = { west: -123.3, south: 49.0, east: -122.9, north: 49.4 };
    const handle = await renderFriendsHere(['Vancouver'], true, undefined, bounds);

    expect(handle.current.people.map((p) => p.id)).toEqual(['ben']);
  });

  it('should exclude a Vancouver friend from a Whistler viewport even when tagged "Vancouver"/"British Columbia"', async () => {
    mockListPeople.mockResolvedValue([
      { id: 'van', name: 'Van', initials: 'V', mailingAddress: null },
      { id: 'whis', name: 'Whis', initials: 'W', mailingAddress: null },
    ]);
    mockListLocationTags.mockResolvedValue([
      { personId: 'van', value: 'Vancouver' },
      { personId: 'van', value: 'British Columbia' },
      { personId: 'whis', value: 'Whistler' },
    ]);
    mockListPlaceCoords.mockResolvedValue([
      { location: 'Vancouver', lat: 49.2827, lng: -123.1207, status: 'ok', geocodedAt: 0 },
      { location: 'Whistler', lat: 50.1163, lng: -122.9574, status: 'ok', geocodedAt: 0 },
    ]);

    // Whistler viewport that does NOT include Vancouver (~100 km south).
    const bounds: LatLngBounds = { west: -123.2, south: 50.05, east: -122.8, north: 50.2 };
    // Even though the specific focused name is "Whistler", pass the leaky names too
    // to prove the coordinate — not the tag — decides membership.
    const handle = await renderFriendsHere(['Whistler'], true, undefined, bounds);

    expect(handle.current.people.map((p) => p.id)).toEqual(['whis']);
  });

  it('should widen the roster as the viewport grows to cover more homes', async () => {
    mockListPeople.mockResolvedValue([
      { id: 'ben', name: 'Ben', initials: 'B', mailingAddress: null },
      { id: 'cara', name: 'Cara', initials: 'C', mailingAddress: null },
    ]);
    mockListLocationTags.mockResolvedValue([
      { personId: 'ben', value: 'Vancouver' },
      { personId: 'cara', value: 'Seattle' },
    ]);
    mockListPlaceCoords.mockResolvedValue([
      { location: 'Vancouver', lat: 49.2827, lng: -123.1207, status: 'ok', geocodedAt: 0 },
      { location: 'Seattle', lat: 47.6062, lng: -122.3321, status: 'ok', geocodedAt: 0 },
    ]);

    // Zoomed out to span both cities → both friends are now in view.
    const wide: LatLngBounds = { west: -124, south: 47, east: -122, north: 50 };
    const handle = await renderFriendsHere([], true, undefined, wide);

    expect(handle.current.people.map((p) => p.id).sort()).toEqual(['ben', 'cara']);
  });

  it('should list a resolved-city friend whose home pin is OUTSIDE the viewport bounds', async () => {
    // The reported bug: a tiny "Trudy's Landing" viewport that does not contain the
    // Whistler city-center coordinate. Strictly by bounds the roster is empty, but
    // the resolved city ("Whistler") lists the friend whose home city is Whistler.
    mockListPeople.mockResolvedValue([
      { id: 'whis', name: 'Whitney', initials: 'W', mailingAddress: null },
      { id: 'van', name: 'Van', initials: 'V', mailingAddress: null },
    ]);
    mockListLocationTags.mockResolvedValue([
      { personId: 'whis', value: 'Whistler' },
      { personId: 'van', value: 'Vancouver' },
    ]);
    mockListPlaceCoords.mockResolvedValue([
      { location: 'Whistler', lat: 50.1163, lng: -122.9574, status: 'ok', geocodedAt: 0 },
      { location: 'Vancouver', lat: 49.2827, lng: -123.1207, status: 'ok', geocodedAt: 0 },
    ]);

    // A neighborhood viewport north of the Whistler city center (excludes both pins).
    const bounds: LatLngBounds = { west: -122.96, south: 50.15, east: -122.94, north: 50.156 };
    const handle = await renderFriendsHere([], true, undefined, bounds, 'Whistler');

    // Only the Whistler resident is recovered; the Vancouver friend stays excluded.
    expect(handle.current.people.map((p) => p.id)).toEqual(['whis']);
  });

  it('should keep the strict-viewport roster when NO city resolves (resolvedCity blank)', async () => {
    mockListPeople.mockResolvedValue([
      { id: 'whis', name: 'Whitney', initials: 'W', mailingAddress: null },
    ]);
    mockListLocationTags.mockResolvedValue([{ personId: 'whis', value: 'Whistler' }]);
    mockListPlaceCoords.mockResolvedValue([
      { location: 'Whistler', lat: 50.1163, lng: -122.9574, status: 'ok', geocodedAt: 0 },
    ]);

    const bounds: LatLngBounds = { west: -122.96, south: 50.15, east: -122.94, north: 50.156 };
    const handle = await renderFriendsHere([], true, undefined, bounds);

    // No resolved city → strict viewport → the out-of-bounds Whistler pin is excluded.
    expect(handle.current.people).toEqual([]);
  });

  it('should return no people for a blank focused name and no viewport', async () => {
    const handle = await renderFriendsHere(['   '], true);

    expect(handle.current.people).toEqual([]);
    expect(handle.current.knownHomeCount).toBe(3);
  });

  it('should reload when the store version bumps (so a grouping write refreshes the rail)', async () => {
    await renderFriendsHere(['Vancouver'], true);
    mockListLocationTags.mockClear();

    await act(async () => {
      bumpVersion();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockListLocationTags).toHaveBeenCalled();
  });
});
