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

  it('should resolve the enclosing resort municipality "Whistler" for a Trudy\u2019s Landing coordinate', () => {
    // The EXACT live BigDataCloud payload (captured for 50.1525,-122.9491, the
    // "Trudys Landing" road in the Alpine Meadows neighborhood of the Resort
    // Municipality of Whistler). Proves the neighborhood/locality → parent-town
    // rollup already works here: the adminLevel-8 "Whistler" is the display city,
    // NOT the surrounding "Squamish-Lillooet Regional District". This is why the
    // LinkedIn CTA can target "Whistler" from the focused event's pin — the pin
    // coordinate reverse-geocodes to the town even when the wider viewport doesn't.
    const trudysLandingPayload = {
      city: 'Whistler',
      locality: 'Whistler',
      principalSubdivision: 'British Columbia',
      localityInfo: {
        administrative: [
          { name: 'Canada', description: 'country in North America', adminLevel: 2, order: 2 },
          { name: 'British Columbia', description: 'province of Canada', adminLevel: 4, order: 3 },
          { name: 'British Columbia', description: 'province of Canada', adminLevel: 4, order: 5 },
          {
            name: 'Squamish-Lillooet Regional District',
            description: 'regional district of British Columbia, Canada',
            adminLevel: 6,
            order: 7,
          },
          { name: 'Whistler', description: 'town in British Columbia, Canada', adminLevel: 8, order: 9 },
        ],
        informative: [
          { name: 'North America', description: 'continent in the Americas', order: 1 },
          { name: 'America/Vancouver', description: 'time zone', order: 4 },
          {
            name: 'West Vancouver—Sunshine Coast—Sea to Sky Country',
            description: 'federal electoral district in British Columbia, Canada (Since 2004)',
            order: 8,
          },
        ],
      },
    };

    const place = parseReverseGeocode(trudysLandingPayload);

    expect(place.city).toBe('Whistler');
    expect(place.region).toBe('Squamish-Lillooet Regional District');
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

  it('should resolve NO display city for an unincorporated regional-district electoral area', () => {
    // The exact bug: the viewport center sat in the Squamish-Lillooet Regional
    // District "Area D (Elaho/Garibaldi)" electoral area. Its admin ladder has NO
    // municipality (country → province → regional district → electoral area), so
    // `city` must be null — never the electoral-area string (kept only as region),
    // and never the province rolled up as if it were the city.
    const electoralAreaPayload = {
      city: 'Area D (Elaho/Garibaldi)',
      locality: '',
      principalSubdivision: 'British Columbia',
      localityInfo: {
        administrative: [
          { name: 'Canada', adminLevel: 2, order: 2 },
          { name: 'British Columbia', adminLevel: 4, order: 4 },
          { name: 'Squamish-Lillooet Regional District', adminLevel: 6, order: 6 },
          { name: 'Area D (Elaho/Garibaldi)', adminLevel: 8, order: 8 },
        ],
      },
    };

    const place = parseReverseGeocode(electoralAreaPayload);

    expect(place.city).toBeNull();
    expect(place.region).toBe('Area D (Elaho/Garibaldi)');
  });

  it('should treat an "Electoral Area" name as a region, not a display city', () => {
    const place = parseReverseGeocode({
      city: 'Squamish-Lillooet Regional District Electoral Area D',
      principalSubdivision: 'British Columbia',
      localityInfo: {
        administrative: [
          { name: 'British Columbia', adminLevel: 4, order: 4 },
          { name: 'Squamish-Lillooet Regional District Electoral Area D', adminLevel: 8, order: 8 },
        ],
      },
    });

    expect(place.city).toBeNull();
    expect(place.region).toBe('Squamish-Lillooet Regional District Electoral Area D');
  });

  it('should roll an electoral-area label UP to a recognizable municipality when the ladder has one', () => {
    // When the admin ladder DOES carry a real municipality (adminLevel 8) beneath
    // an electoral-area label, the municipality wins for display — the same rollup
    // that turns a neighborhood into its parent city.
    const place = parseReverseGeocode({
      city: 'Electoral Area A',
      principalSubdivision: 'British Columbia',
      localityInfo: {
        administrative: [
          { name: 'British Columbia', adminLevel: 4, order: 4 },
          { name: 'Capital Regional District', adminLevel: 6, order: 6 },
          { name: 'Electoral Area A', adminLevel: 7, order: 7 },
          { name: 'Sooke', adminLevel: 8, order: 8 },
        ],
      },
    });

    expect(place.city).toBe('Sooke');
  });

  it('should NOT roll a point with no municipality up to its province or country', () => {
    // Without an adminLevel FLOOR the most-local non-region entry would be the
    // province (or country), mislabeling the rail. A point with only country +
    // province in its ladder must resolve to NO city.
    const place = parseReverseGeocode({
      city: '',
      locality: '',
      principalSubdivision: 'British Columbia',
      localityInfo: {
        administrative: [
          { name: 'Canada', adminLevel: 2, order: 2 },
          { name: 'British Columbia', adminLevel: 4, order: 4 },
        ],
      },
    });

    expect(place.city).toBeNull();
    expect(place.region).toBe('British Columbia');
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

  it('should resolve NO city (neutral) from an electoral-area response', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue(
      okResponse({
        city: 'Area D (Elaho/Garibaldi)',
        principalSubdivision: 'British Columbia',
        localityInfo: {
          administrative: [
            { name: 'British Columbia', adminLevel: 4, order: 4 },
            { name: 'Squamish-Lillooet Regional District', adminLevel: 6, order: 6 },
            { name: 'Area D (Elaho/Garibaldi)', adminLevel: 8, order: 8 },
          ],
        },
      }),
    );

    const place = await reverseGeocodeLocality({ lat: 50.0, lng: -123.3 });

    expect(place.city).toBeNull();
    expect(place.region).toBe('Area D (Elaho/Garibaldi)');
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
