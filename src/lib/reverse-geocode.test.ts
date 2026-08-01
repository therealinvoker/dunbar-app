import {
  __clearReverseGeocodeCache,
  parseReverseGeocode,
  reverseGeocodeLocality,
} from './reverse-geocode';

/**
 * A BigDataCloud payload whose TOP-LEVEL `city` is a regional aggregate ("Metro
 * Vancouver Regional District") while the actual municipality ("Vancouver") lives
 * in `localityInfo.administrative`. This is the exact bug this parser fixes.
 */
const metroVancouverPayload = {
  city: 'Metro Vancouver Regional District',
  locality: 'Vancouver',
  principalSubdivision: 'British Columbia',
  localityInfo: {
    administrative: [
      { name: 'Canada', adminLevel: 2, order: 2 },
      { name: 'British Columbia', adminLevel: 4, order: 4 },
      { name: 'Metro Vancouver Regional District', adminLevel: 6, order: 6 },
      { name: 'Vancouver', adminLevel: 8, order: 8 },
    ],
  },
};

const okResponse = (body: unknown): Response =>
  ({ ok: true, json: () => Promise.resolve(body) }) as unknown as Response;

const errorResponse = (): Response => ({ ok: false, json: () => Promise.resolve({}) }) as unknown as Response;

describe('parseReverseGeocode', () => {
  it('should resolve the municipality (not the regional district) for a Metro Vancouver response', () => {
    const place = parseReverseGeocode(metroVancouverPayload);

    expect(place.city).toBe('Vancouver');
    expect(place.region).toBe('Metro Vancouver Regional District');
    expect(place.candidates).toEqual([
      'Vancouver',
      'Metro Vancouver Regional District',
      'British Columbia',
    ]);
  });

  it('should roll a within-city neighborhood up to its parent municipality', () => {
    // BigDataCloud can report the NEIGHBORHOOD as the top-level `city`/`locality`
    // (e.g. "Strathcona") while the actual municipality ("Vancouver", adminLevel 8)
    // and the neighborhood (adminLevel 10) both sit in administrative[]. The rail
    // must show the city, not the neighborhood.
    const strathconaPayload = {
      city: 'Strathcona',
      locality: 'Strathcona',
      principalSubdivision: 'British Columbia',
      localityInfo: {
        administrative: [
          { name: 'Canada', adminLevel: 2, order: 2 },
          { name: 'British Columbia', adminLevel: 4, order: 4 },
          { name: 'Metro Vancouver Regional District', adminLevel: 6, order: 6 },
          { name: 'Vancouver', adminLevel: 8, order: 8 },
          { name: 'Strathcona', adminLevel: 10, order: 10 },
        ],
      },
    };

    const place = parseReverseGeocode(strathconaPayload);

    expect(place.city).toBe('Vancouver');
    expect(place.region).toBe('Metro Vancouver Regional District');
  });

  it('should keep a clean top-level city and still capture the broader region', () => {
    const place = parseReverseGeocode({
      city: 'Whistler',
      principalSubdivision: 'British Columbia',
      localityInfo: {
        administrative: [
          { name: 'Squamish-Lillooet Regional District', adminLevel: 6, order: 6 },
          { name: 'Whistler', adminLevel: 8, order: 8 },
        ],
      },
    });

    expect(place.city).toBe('Whistler');
    expect(place.region).toBe('Squamish-Lillooet Regional District');
    expect(place.candidates).toContain('Whistler');
    expect(place.candidates).toContain('Squamish-Lillooet Regional District');
  });

  it('should recover the municipality from administrative[] when top-level city is blank', () => {
    const place = parseReverseGeocode({
      city: '',
      locality: '',
      principalSubdivision: 'British Columbia',
      localityInfo: {
        administrative: [
          { name: 'Metro Vancouver Regional District', adminLevel: 6, order: 6 },
          { name: 'Burnaby', adminLevel: 8, order: 8 },
        ],
      },
    });

    expect(place.city).toBe('Burnaby');
    expect(place.region).toBe('Metro Vancouver Regional District');
  });

  it('should fall back to the province as the region when no aggregate is present', () => {
    const place = parseReverseGeocode({ city: 'Whistler', principalSubdivision: 'British Columbia' });

    expect(place.city).toBe('Whistler');
    expect(place.region).toBe('British Columbia');
    expect(place.candidates).toEqual(['Whistler', 'British Columbia']);
  });

  it('should return the EMPTY result for a non-object or a payload with no usable place', () => {
    const fromNull = parseReverseGeocode(null);
    const fromString = parseReverseGeocode('Vancouver');
    const fromEmpty = parseReverseGeocode({ city: '   ', locality: '' });

    expect(fromNull).toEqual({ city: null, region: null, candidates: [] });
    expect(fromString).toEqual({ city: null, region: null, candidates: [] });
    expect(fromEmpty).toEqual({ city: null, region: null, candidates: [] });
  });
});

describe('reverseGeocodeLocality', () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    __clearReverseGeocodeCache();
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    jest.restoreAllMocks();
  });

  it('should resolve the municipality from a Metro-Vancouver-style response', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue(okResponse(metroVancouverPayload));

    const place = await reverseGeocodeLocality({ lat: 49.2827, lng: -123.1207 });

    expect(place.city).toBe('Vancouver');
    expect(place.region).toBe('Metro Vancouver Regional District');
  });

  it('should cache a resolved coordinate so a second lookup makes no request', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okResponse(metroVancouverPayload));
    globalThis.fetch = fetchMock;

    const first = await reverseGeocodeLocality({ lat: 49.2827, lng: -123.1207 });
    const second = await reverseGeocodeLocality({ lat: 49.2827, lng: -123.1207 });

    expect(first.city).toBe('Vancouver');
    expect(second.city).toBe('Vancouver');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('should NOT cache a non-200 response, so a later lookup retries', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(errorResponse())
      .mockResolvedValueOnce(okResponse({ city: 'Squamish' }));
    globalThis.fetch = fetchMock;

    const firstMiss = await reverseGeocodeLocality({ lat: 49.7, lng: -123.15 });
    const retry = await reverseGeocodeLocality({ lat: 49.7, lng: -123.15 });

    expect(firstMiss.city).toBeNull();
    expect(retry.city).toBe('Squamish');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('should resolve the EMPTY result (never throw) when fetch rejects', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new Error('offline'));

    const place = await reverseGeocodeLocality({ lat: 50.1, lng: -123.0 });

    expect(place).toEqual({ city: null, region: null, candidates: [] });
  });

  it('should return the EMPTY result for a non-finite coordinate without fetching', async () => {
    const fetchMock = jest.fn();
    globalThis.fetch = fetchMock;

    const place = await reverseGeocodeLocality({ lat: Number.NaN, lng: -123.0 });

    expect(place).toEqual({ city: null, region: null, candidates: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
