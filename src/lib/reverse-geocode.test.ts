import {
  __clearReverseGeocodeCache,
  parseReverseGeocode,
  reverseGeocodeLocality,
} from './reverse-geocode';

// The desktop-shell check gates the main-process bridge; drive it per test. Default OFF so the
// existing browser-`fetch` cases exercise the direct path (native / standalone web behaviour).
let mockIsDesktop = false;
jest.mock('@/lib/desktop-shell', () => ({
  isDesktopShell: () => mockIsDesktop,
}));

type ReverseGeoWindow = { __dunbarReverseGeocode?: unknown };
const w = globalThis as unknown as ReverseGeoWindow;

/**
 * A live-shaped OpenStreetMap Nominatim `reverse` (jsonv2, addressdetails=1)
 * payload for downtown Vancouver (49.2853,-123.1125). The coordinate sits inside
 * the "Downtown" SUBURB, but the enclosing municipality ("Vancouver") is what the
 * rail must show — the parser climbs the suburb up to the city.
 */
const downtownVancouverPayload = {
  addresstype: 'suburb',
  name: 'Downtown',
  address: {
    suburb: 'Downtown',
    city: 'Vancouver',
    county: 'Metro Vancouver Regional District',
    state: 'British Columbia',
    country: 'Canada',
    country_code: 'ca',
  },
};

const okResponse = (body: unknown): Response =>
  ({ ok: true, status: 200, json: () => Promise.resolve(body) }) as unknown as Response;

const errorResponse = (): Response =>
  ({ ok: false, status: 400, json: () => Promise.resolve({}) }) as unknown as Response;

describe('parseReverseGeocode', () => {
  it('should climb a neighborhood/suburb UP to the enclosing city for a downtown-Vancouver response', () => {
    const place = parseReverseGeocode(downtownVancouverPayload);

    expect(place.city).toBe('Vancouver');
    expect(place.region).toBe('Metro Vancouver Regional District');
    expect(place.candidates).toContain('Vancouver');
    expect(place.candidates).toContain('Metro Vancouver Regional District');
  });

  it('should resolve a bare neighborhood coordinate to its city ancestor', () => {
    // The requirement: a neighborhood/sublocality with a `city` ancestor of
    // "Vancouver" resolves to that city, never the neighborhood.
    const place = parseReverseGeocode({
      address: {
        neighbourhood: 'Strathcona',
        city: 'Vancouver',
        county: 'Metro Vancouver Regional District',
        state: 'British Columbia',
      },
    });

    expect(place.city).toBe('Vancouver');
  });

  it('should resolve the enclosing resort town "Whistler" for an Alpine-Meadows coordinate', () => {
    // Live-shaped payload for Whistler's Alpine Meadows neighborhood: the suburb is
    // "Alpine Meadows", the enclosing town is reported as "Whistler Resort
    // Municipality" — the parser climbs to the town AND normalizes the municipal
    // suffix so the CTA searches the clean "Whistler" (a place LinkedIn resolves).
    const place = parseReverseGeocode({
      addresstype: 'suburb',
      name: 'Alpine Meadows',
      address: {
        suburb: 'Alpine Meadows',
        town: 'Whistler Resort Municipality',
        county: 'Squamish-Lillooet Regional District',
        state: 'British Columbia',
        postcode: 'V8E 0G1',
      },
    });

    expect(place.city).toBe('Whistler');
    expect(place.region).toBe('Squamish-Lillooet Regional District');
  });

  it('should recover the municipality from the `municipality` field when city/town are absent', () => {
    const place = parseReverseGeocode({
      address: {
        municipality: 'Burnaby',
        county: 'Metro Vancouver Regional District',
        state: 'British Columbia',
      },
    });

    expect(place.city).toBe('Burnaby');
    expect(place.region).toBe('Metro Vancouver Regional District');
  });

  it('should resolve NO display city for an unincorporated electoral area (region only)', () => {
    // The point sits in a regional-district electoral tract with no municipality.
    // `city` must be null (never the region/electoral name), kept only as region.
    const place = parseReverseGeocode({
      address: {
        county: 'Squamish-Lillooet Regional District',
        state: 'British Columbia',
      },
    });

    expect(place.city).toBeNull();
    expect(place.region).toBe('Squamish-Lillooet Regional District');
  });

  it('should never treat an "Electoral Area" name as the display city', () => {
    const place = parseReverseGeocode({
      address: {
        municipality: 'Area D (Elaho/Garibaldi)',
        county: 'Squamish-Lillooet Regional District',
        state: 'British Columbia',
      },
    });

    expect(place.city).toBeNull();
    expect(place.region).toBe('Squamish-Lillooet Regional District');
  });

  it('should return NO city (never the venue/street) for an address with no populated-place ancestor', () => {
    // A bare street/venue coordinate whose address carries only a road + county +
    // state and NO city/town/village. `city` must be null — the raw street is never
    // surfaced (and never appears among the candidates).
    const place = parseReverseGeocode({
      address: {
        road: "Trudy's Landing",
        county: 'Squamish-Lillooet Regional District',
        state: 'British Columbia',
      },
    });

    expect(place.city).toBeNull();
    expect(place.candidates).not.toContain("Trudy's Landing");
  });

  it('should return the EMPTY result for a non-object, an error payload, or one with no address', () => {
    const fromNull = parseReverseGeocode(null);
    const fromString = parseReverseGeocode('Vancouver');
    const fromError = parseReverseGeocode({ error: 'Unable to geocode' });

    expect(fromNull).toEqual({ city: null, region: null, candidates: [] });
    expect(fromString).toEqual({ city: null, region: null, candidates: [] });
    expect(fromError).toEqual({ city: null, region: null, candidates: [] });
  });
});

describe('reverseGeocodeLocality', () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    mockIsDesktop = false;
    delete w.__dunbarReverseGeocode;
    __clearReverseGeocodeCache();
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    jest.restoreAllMocks();
  });

  it('should resolve the enclosing city from a downtown-Vancouver response', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue(okResponse(downtownVancouverPayload));

    const place = await reverseGeocodeLocality({ lat: 49.2853, lng: -123.1125 });

    expect(place.city).toBe('Vancouver');
    expect(place.region).toBe('Metro Vancouver Regional District');
  });

  it('should cache a resolved coordinate so a second lookup makes no request', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okResponse(downtownVancouverPayload));
    globalThis.fetch = fetchMock;

    const first = await reverseGeocodeLocality({ lat: 49.2853, lng: -123.1125 });
    const second = await reverseGeocodeLocality({ lat: 49.2853, lng: -123.1125 });

    expect(first.city).toBe('Vancouver');
    expect(second.city).toBe('Vancouver');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('should coalesce concurrent lookups of the same coordinate into one request', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okResponse(downtownVancouverPayload));
    globalThis.fetch = fetchMock;

    const [a, b] = await Promise.all([
      reverseGeocodeLocality({ lat: 49.2853, lng: -123.1125 }),
      reverseGeocodeLocality({ lat: 49.2853, lng: -123.1125 }),
    ]);

    expect(a.city).toBe('Vancouver');
    expect(b.city).toBe('Vancouver');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('should NOT cache a non-200 response, so a later lookup retries', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(errorResponse())
      .mockResolvedValueOnce(okResponse({ address: { town: 'Squamish', state: 'British Columbia' } }));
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

describe('reverseGeocodeLocality ▸ desktop bridge', () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    mockIsDesktop = true;
    delete w.__dunbarReverseGeocode;
    __clearReverseGeocodeCache();
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    jest.restoreAllMocks();
  });

  it('should prefer the desktop bridge and NOT touch fetch when the bridge is installed', async () => {
    const bridge = jest.fn().mockResolvedValue(downtownVancouverPayload);
    w.__dunbarReverseGeocode = bridge;
    const fetchSpy = jest.fn();
    globalThis.fetch = fetchSpy;

    const place = await reverseGeocodeLocality({ lat: 49.2853, lng: -123.1125 });

    expect(place.city).toBe('Vancouver');
    expect(bridge).toHaveBeenCalledWith({ lat: 49.2853, lng: -123.1125 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('should cache a resolved bridge payload so a second lookup does not call the bridge again', async () => {
    const bridge = jest.fn().mockResolvedValue(downtownVancouverPayload);
    w.__dunbarReverseGeocode = bridge;
    globalThis.fetch = jest.fn();

    const first = await reverseGeocodeLocality({ lat: 49.2853, lng: -123.1125 });
    const second = await reverseGeocodeLocality({ lat: 49.2853, lng: -123.1125 });

    expect(first.city).toBe('Vancouver');
    expect(second.city).toBe('Vancouver');
    expect(bridge).toHaveBeenCalledTimes(1);
  });

  it('should NOT cache a null bridge result, so a later lookup retries the bridge', async () => {
    const bridge = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ address: { town: 'Squamish', state: 'British Columbia' } });
    w.__dunbarReverseGeocode = bridge;
    globalThis.fetch = jest.fn();

    const firstMiss = await reverseGeocodeLocality({ lat: 49.7, lng: -123.15 });
    const retry = await reverseGeocodeLocality({ lat: 49.7, lng: -123.15 });

    expect(firstMiss.city).toBeNull();
    expect(retry.city).toBe('Squamish');
    expect(bridge).toHaveBeenCalledTimes(2);
  });

  it('should resolve the EMPTY result (never throw) when the bridge rejects', async () => {
    w.__dunbarReverseGeocode = jest.fn().mockRejectedValue(new Error('boom'));
    globalThis.fetch = jest.fn();

    const place = await reverseGeocodeLocality({ lat: 50.1, lng: -123.0 });

    expect(place).toEqual({ city: null, region: null, candidates: [] });
  });

  it('should fall back to direct fetch on the desktop shell when the bridge is not installed', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okResponse(downtownVancouverPayload));
    globalThis.fetch = fetchMock;

    const place = await reverseGeocodeLocality({ lat: 49.2853, lng: -123.1125 });

    expect(place.city).toBe('Vancouver');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
