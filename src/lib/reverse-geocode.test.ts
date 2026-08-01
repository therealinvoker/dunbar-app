import {
  __clearReverseGeocodeCache,
  localityFromReverseGeocode,
  reverseGeocodeCity,
} from './reverse-geocode';

const okResponse = (body: unknown): Response =>
  ({ ok: true, json: () => Promise.resolve(body) }) as unknown as Response;

const errorResponse = (): Response => ({ ok: false, json: () => Promise.resolve({}) }) as unknown as Response;

describe('localityFromReverseGeocode', () => {
  it('should prefer city over locality and region', () => {
    const city = localityFromReverseGeocode({
      city: 'Whistler',
      locality: 'Whistler Village',
      principalSubdivision: 'British Columbia',
    });

    expect(city).toBe('Whistler');
  });

  it('should fall back to locality, then principalSubdivision, when city is blank', () => {
    const locality = localityFromReverseGeocode({ city: '  ', locality: 'Squamish' });
    const region = localityFromReverseGeocode({ city: '', locality: '', principalSubdivision: 'BC' });

    expect(locality).toBe('Squamish');
    expect(region).toBe('BC');
  });

  it('should return null for a non-object or a payload with no usable label', () => {
    const fromNull = localityFromReverseGeocode(null);
    const fromString = localityFromReverseGeocode('Whistler');
    const fromEmpty = localityFromReverseGeocode({ city: '', locality: '   ' });

    expect(fromNull).toBeNull();
    expect(fromString).toBeNull();
    expect(fromEmpty).toBeNull();
  });
});

describe('reverseGeocodeCity', () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    __clearReverseGeocodeCache();
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    jest.restoreAllMocks();
  });

  it('should resolve the locality from a successful response', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue(okResponse({ city: 'Whistler' }));

    const city = await reverseGeocodeCity({ lat: 50.1163, lng: -122.9574 });

    expect(city).toBe('Whistler');
  });

  it('should cache a resolved coordinate so a second lookup makes no request', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okResponse({ city: 'Whistler' }));
    globalThis.fetch = fetchMock;

    const first = await reverseGeocodeCity({ lat: 50.1163, lng: -122.9574 });
    const second = await reverseGeocodeCity({ lat: 50.1163, lng: -122.9574 });

    expect(first).toBe('Whistler');
    expect(second).toBe('Whistler');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('should NOT cache a non-200 response, so a later lookup retries', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(errorResponse())
      .mockResolvedValueOnce(okResponse({ locality: 'Squamish' }));
    globalThis.fetch = fetchMock;

    const firstMiss = await reverseGeocodeCity({ lat: 49.7, lng: -123.15 });
    const retry = await reverseGeocodeCity({ lat: 49.7, lng: -123.15 });

    expect(firstMiss).toBeNull();
    expect(retry).toBe('Squamish');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('should resolve null (never throw) when fetch rejects', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new Error('offline'));

    const city = await reverseGeocodeCity({ lat: 50.1, lng: -123.0 });

    expect(city).toBeNull();
  });

  it('should return null for a non-finite coordinate without fetching', async () => {
    const fetchMock = jest.fn();
    globalThis.fetch = fetchMock;

    const city = await reverseGeocodeCity({ lat: Number.NaN, lng: -123.0 });

    expect(city).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
