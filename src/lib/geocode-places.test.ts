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

    expect(result).toEqual(CALGARY);
    expect(mockForwardGeocode).toHaveBeenCalledWith('Calgary');
  });

  it('should return the native geocoder hit and NOT call the fallback when it resolves', async () => {
    mockGeocodeAsync.mockResolvedValue([{ latitude: CALGARY.lat, longitude: CALGARY.lng }]);

    const result = await geocodeQuery('Calgary');

    expect(result).toEqual(CALGARY);
    expect(mockForwardGeocode).not.toHaveBeenCalled();
  });

  it('should fall back to the forward geocoder when the native geocoder finds nothing', async () => {
    mockGeocodeAsync.mockResolvedValue([]);
    mockForwardGeocode.mockResolvedValue({ ...CALGARY, bounds: null });

    const result = await geocodeQuery('Calgary');

    expect(result).toEqual(CALGARY);
    expect(mockForwardGeocode).toHaveBeenCalledWith('Calgary');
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
