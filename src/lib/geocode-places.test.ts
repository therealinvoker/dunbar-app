/// <reference types="jest" />
import { geocodeQuery } from './geocode-places';

// geocode-places imports the repository (SQLite) at module load; stub it so the
// test never touches a native db. geocodeQuery itself only needs the geocoders.
jest.mock('@/data/repository', () => ({
  listPlaceCoords: jest.fn().mockResolvedValue([]),
  savePlaceCoord: jest.fn().mockResolvedValue(undefined),
}));

const mockGeocodeAsync = jest.fn();
jest.mock('expo-location', () => ({
  geocodeAsync: (...a: unknown[]) => mockGeocodeAsync(...a),
}));

const mockForwardGeocode = jest.fn();
jest.mock('@/lib/forward-geocode', () => ({
  forwardGeocode: (...a: unknown[]) => mockForwardGeocode(...a),
}));

const CALGARY = { lat: 51.0456, lng: -114.0575 };
const CALGARY_BOUNDS = { south: 50.8425, north: 51.2124, west: -114.3157, east: -113.859 };

beforeEach(() => {
  mockGeocodeAsync.mockReset();
  mockForwardGeocode.mockReset();
});

describe('geocodeQuery', () => {
  it('should fall back to the web forward geocoder when the native geocoder THROWS (web/Electron)', async () => {
    // The exact desktop bug: expo-location's geocoder is unavailable on web and
    // throws, so a place with no local pins must still resolve via the fallback.
    mockGeocodeAsync.mockRejectedValue(new Error('Location.geocodeAsync is not available on web'));
    mockForwardGeocode.mockResolvedValue({ ...CALGARY, bounds: null });

    const result = await geocodeQuery('Calgary');

    expect(result).toEqual({ ...CALGARY, bounds: null });
    expect(mockForwardGeocode).toHaveBeenCalledWith('Calgary');
  });

  it('should return the native geocoder hit and NOT call the fallback when it resolves', async () => {
    mockGeocodeAsync.mockResolvedValue([{ latitude: CALGARY.lat, longitude: CALGARY.lng }]);

    const result = await geocodeQuery('Calgary');

    // CLGeocoder reports a point only — the native path can never carry an extent,
    // which is why `bounds === null` is the everyday outcome on a phone.
    expect(result).toEqual({ ...CALGARY, bounds: null });
    expect(mockForwardGeocode).not.toHaveBeenCalled();
  });

  it('should fall back to the forward geocoder when the native geocoder finds nothing', async () => {
    mockGeocodeAsync.mockResolvedValue([]);
    mockForwardGeocode.mockResolvedValue({ ...CALGARY, bounds: null });

    const result = await geocodeQuery('Calgary');

    expect(result).toEqual({ ...CALGARY, bounds: null });
    expect(mockForwardGeocode).toHaveBeenCalledWith('Calgary');
  });

  it("should carry the fallback geocoder's bounding box through to the caller", async () => {
    // Nominatim (the fallback) DOES return an extent — the only path that can — and
    // it must survive, since it is what lets a stamp be matched against the place
    // itself instead of a radius around its centroid.
    mockGeocodeAsync.mockRejectedValue(new Error('unavailable'));
    mockForwardGeocode.mockResolvedValue({ ...CALGARY, bounds: CALGARY_BOUNDS });

    const result = await geocodeQuery('Calgary');

    expect(result).toEqual({ ...CALGARY, bounds: CALGARY_BOUNDS });
  });

  it('should return null for a non-geocodable (virtual/placeholder) query without geocoding', async () => {
    const result = await geocodeQuery('TBD');

    expect(result).toBeNull();
    expect(mockGeocodeAsync).not.toHaveBeenCalled();
    expect(mockForwardGeocode).not.toHaveBeenCalled();
  });

  it('should return null when both the native and fallback geocoders fail to resolve', async () => {
    mockGeocodeAsync.mockRejectedValue(new Error('unavailable'));
    mockForwardGeocode.mockResolvedValue(null);

    const result = await geocodeQuery('Nowhereville');

    expect(result).toBeNull();
  });
});
