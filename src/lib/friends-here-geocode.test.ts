/// <reference types="jest" />
import { __resetFriendHomeGeocode, requestFriendHomeGeocode } from './friends-here-geocode';

const mockSavePlaceCoord = jest.fn();
const mockListPlaceCoords = jest.fn();
jest.mock('@/data/repository', () => ({
  savePlaceCoord: (...a: unknown[]) => mockSavePlaceCoord(...a),
  listPlaceCoords: (...a: unknown[]) => mockListPlaceCoords(...a),
}));

const mockForwardGeocode = jest.fn();
jest.mock('@/lib/forward-geocode', () => ({
  forwardGeocode: (...a: unknown[]) => mockForwardGeocode(...a),
}));

const HIT = { lat: 49.2827, lng: -123.1207, bounds: null, importance: null, population: null };

beforeEach(() => {
  jest.useFakeTimers();
  mockSavePlaceCoord.mockReset().mockResolvedValue(undefined);
  mockListPlaceCoords.mockReset().mockResolvedValue([]); // nothing cached by default
  mockForwardGeocode.mockReset().mockResolvedValue(HIT);
  __resetFriendHomeGeocode();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('requestFriendHomeGeocode', () => {
  it('should geocode each pending term once and persist the coordinate to place_coords', async () => {
    requestFriendHomeGeocode(['Vancouver', 'Squamish']);

    await jest.runAllTimersAsync();

    expect(mockForwardGeocode).toHaveBeenCalledTimes(2);
    expect(mockSavePlaceCoord).toHaveBeenCalledWith('Vancouver', { lat: HIT.lat, lng: HIT.lng });
    expect(mockSavePlaceCoord).toHaveBeenCalledWith('Squamish', { lat: HIT.lat, lng: HIT.lng });
  });

  it('should NOT re-geocode a term already attempted this session (cache prevents duplicate lookups)', async () => {
    requestFriendHomeGeocode(['Vancouver']);
    await jest.runAllTimersAsync();

    requestFriendHomeGeocode(['Vancouver']); // same term, a later viewport-driven pass
    await jest.runAllTimersAsync();

    expect(mockForwardGeocode).toHaveBeenCalledTimes(1);
  });

  it('should skip a term already resolved ok in place_coords (no geocoder request)', async () => {
    mockListPlaceCoords.mockResolvedValue([
      { location: 'Vancouver', lat: 49.28, lng: -123.12, status: 'ok', geocodedAt: Date.now() },
    ]);

    requestFriendHomeGeocode(['Vancouver']);
    await jest.runAllTimersAsync();

    expect(mockForwardGeocode).not.toHaveBeenCalled();
  });

  it('should record a term that cannot geocode as failed so the matcher keeps its name fallback', async () => {
    mockForwardGeocode.mockResolvedValue(null);

    requestFriendHomeGeocode(['Nowhereville']);
    await jest.runAllTimersAsync();

    expect(mockSavePlaceCoord).toHaveBeenCalledWith('Nowhereville', null);
  });

  it('should never send a virtual/placeholder term to the geocoder or the cache', async () => {
    // `placesNeedingGeocode` drops non-geocodable strings (Zoom/URL/TBD/…) upstream,
    // so they are skipped entirely — never geocoded and never written to place_coords.
    requestFriendHomeGeocode(['https://zoom.us/j/123', 'TBD']);
    await jest.runAllTimersAsync();

    expect(mockForwardGeocode).not.toHaveBeenCalled();
    expect(mockSavePlaceCoord).not.toHaveBeenCalled();
  });

  it('should be a no-op for an empty term list', () => {
    requestFriendHomeGeocode([]);

    expect(mockListPlaceCoords).not.toHaveBeenCalled();
  });
});
