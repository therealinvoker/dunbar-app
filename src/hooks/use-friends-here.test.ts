/// <reference types="jest" />
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';

import { bumpVersion } from '@/data/store';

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

type Coord = { lat: number; lng: number } | null | undefined;

/** Render the hook via a probe and return a live handle to its LAST value. */
async function renderFriendsHere(
  focusedName: string | null | undefined,
  enabled: boolean,
  focusedCoord?: Coord,
): Promise<{ current: FriendsHere }> {
  const handle = { current: {} as FriendsHere };
  function Probe() {
    handle.current = useFriendsHere(focusedName, focusedCoord, enabled);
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
    const handle = await renderFriendsHere('Vancouver', true);

    // b + c match by tag (listed first, in people order), a matches by address.
    expect(handle.current.people.map((p) => p.id)).toEqual(['b', 'c', 'a']);
  });

  it('should report how many friends have any known home location', async () => {
    const handle = await renderFriendsHere('Vancouver', true);

    // a (address), b (tag), c (tag + address) all have a known home; only 3 people total.
    expect(handle.current.knownHomeCount).toBe(3);
  });

  it('should be an inert empty result and read nothing when disabled', async () => {
    const handle = await renderFriendsHere('Vancouver', false);

    expect(handle.current).toEqual({ people: [], knownHomeCount: 0 });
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

    const handle = await renderFriendsHere('123 Main St, Vancouver, BC', true, {
      lat: 49.2827,
      lng: -123.1207,
    });

    // Only the Vancouver friend is within the city radius of the focused address.
    expect(handle.current.people.map((p) => p.id)).toEqual(['ben']);
  });

  it('should return no people for a blank focused name (but still count known homes)', async () => {
    const handle = await renderFriendsHere('   ', true);

    expect(handle.current.people).toEqual([]);
    expect(handle.current.knownHomeCount).toBe(3);
  });

  it('should reload when the store version bumps (so a grouping write refreshes the rail)', async () => {
    await renderFriendsHere('Vancouver', true);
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
