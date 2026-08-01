/// <reference types="jest" />
import {
  __clearForwardGeocodeCache,
  forwardGeocode,
  parseForwardGeocode,
} from './forward-geocode';

// A realistic Nominatim `search` hit for "Calgary": a point + [S, N, W, E] bbox.
const CALGARY_HIT = {
  place_id: 1,
  lat: '51.0456064',
  lon: '-114.057541',
  boundingbox: ['50.8477653', '51.2129517', '-114.3157165', '-113.8600296'],
  display_name: 'Calgary, Alberta, Canada',
};

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

describe('parseForwardGeocode', () => {
  it('should read the coordinate and bounding box from the first hit', () => {
    const result = parseForwardGeocode([CALGARY_HIT]);

    expect(result).toEqual({
      lat: 51.0456064,
      lng: -114.057541,
      bounds: { south: 50.8477653, north: 51.2129517, west: -114.3157165, east: -113.8600296 },
    });
  });

  it('should return a point with null bounds when the bounding box is missing', () => {
    const result = parseForwardGeocode([{ lat: '51.05', lon: '-114.05' }]);

    expect(result).toEqual({ lat: 51.05, lng: -114.05, bounds: null });
  });

  it('should return null for an empty results array', () => {
    const result = parseForwardGeocode([]);

    expect(result).toBeNull();
  });

  it('should return null for a hit at Null Island (unusable coordinate)', () => {
    const result = parseForwardGeocode([{ lat: '0', lon: '0' }]);

    expect(result).toBeNull();
  });

  it('should return null for a non-array payload', () => {
    expect(parseForwardGeocode(null)).toBeNull();
    expect(parseForwardGeocode({ lat: '1', lon: '2' })).toBeNull();
  });
});

describe('forwardGeocode', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    __clearForwardGeocodeCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('should resolve coordinates and bounds for a place with no local history', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse([CALGARY_HIT]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await forwardGeocode('Calgary');

    expect(result).toEqual({
      lat: 51.0456064,
      lng: -114.057541,
      bounds: { south: 50.8477653, north: 51.2129517, west: -114.3157165, east: -113.8600296 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const calledUrl = fetchMock.mock.calls[0][0] as string;
    expect(calledUrl).toContain('nominatim.openstreetmap.org/search');
    expect(calledUrl).toContain('q=Calgary');
  });

  it('should return null when the query resolves to no place', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue(jsonResponse([])) as unknown as typeof fetch;

    const result = await forwardGeocode('Nowhereville, Atlantis');

    expect(result).toBeNull();
  });

  it('should return null for a blank query without calling fetch', async () => {
    const fetchMock = jest.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await forwardGeocode('   ');

    expect(result).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('should return null and NOT cache a transient non-200 (so a later search retries)', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(null, false, 429))
      .mockResolvedValueOnce(jsonResponse([CALGARY_HIT]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const first = await forwardGeocode('Calgary');
    const second = await forwardGeocode('Calgary');

    expect(first).toBeNull();
    expect(second).toMatchObject({ lat: 51.0456064, lng: -114.057541 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('should cache a resolved query so a repeat search issues no second request', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse([CALGARY_HIT]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await forwardGeocode('Calgary');
    await forwardGeocode('  calgary  ');

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('should return null when fetch rejects (offline)', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch;

    const result = await forwardGeocode('Calgary');

    expect(result).toBeNull();
  });
});
