/// <reference types="jest" />
import { resolveEnrichCity, structuredAddressCity } from './enrich-city';

describe('resolveEnrichCity', () => {
  it('should lead with the dominant IN-VIEW friends city even when the center resolves to nothing', () => {
    // The reported Vancouver bug: the viewport center sits over Burrard Inlet
    // (water) so it reverse-geocodes to nothing and the sparse bounds grid named no
    // municipality — but the rail already knows the 223 in-view friends are
    // dominantly in Vancouver. That plurality city IS "this area", so it resolves.
    const resolved = resolveEnrichCity({
      inViewCity: 'Vancouver',
      viewportCities: [],
      largestCity: null,
      focusedCity: null,
      pinnedCity: null,
    });

    expect(resolved).toBe('Vancouver');
  });

  it('should prefer the dominant in-view friends city over the largest metro in view', () => {
    // "Find friends in THIS area" targets where the visible friends actually
    // cluster (Burnaby) rather than the biggest metro that happens to be in frame.
    const resolved = resolveEnrichCity({
      inViewCity: 'Burnaby',
      viewportCities: ['Vancouver', 'Burnaby'],
      largestCity: 'Vancouver',
      focusedCity: 'Vancouver',
    });

    expect(resolved).toBe('Burnaby');
  });

  it('should resolve to the focused event structured city when the viewport named no municipality', () => {
    // No friends in view and the center/pin reverse-geocoded to nothing, but the
    // focused event's own structured address names the city ("Vancouver").
    const resolved = resolveEnrichCity({
      focusedEventCity: 'Vancouver',
      viewportCities: [],
      largestCity: null,
      focusedCity: null,
      pinnedCity: null,
    });

    expect(resolved).toBe('Vancouver');
  });

  it('should target the LARGEST city when the viewport spans several municipalities', () => {
    const resolved = resolveEnrichCity({
      viewportCities: ['Whistler', 'Squamish', 'Vancouver'],
      largestCity: 'Vancouver',
      focusedCity: 'Whistler',
    });

    expect(resolved).toBe('Vancouver');
  });

  it('should fall back to an in-view city over the center city when no largest is ranked yet', () => {
    const resolved = resolveEnrichCity({
      viewportCities: ['Burnaby', 'New Westminster'],
      largestCity: null,
      focusedCity: 'New Westminster',
    });

    // Multi-city with no ranking: the first in-view city, never undefined.
    expect(resolved).toBe('Burnaby');
  });

  it('should target the single in-view municipality (already the parent city of a zoomed-in neighborhood)', () => {
    // Zoomed in on the Strathcona neighborhood: reverse-geocode + viewport-cities
    // both roll it up to the parent municipality "Vancouver".
    const resolved = resolveEnrichCity({
      viewportCities: ['Vancouver'],
      largestCity: 'Vancouver',
      focusedCity: 'Vancouver',
    });

    expect(resolved).toBe('Vancouver');
  });

  it('should use the reverse-geocoded center city when the bounds have no resolved municipality yet', () => {
    // Zoomed in tight; viewport-cities hasn't resolved, but the center reverse
    // geocode already gives the PARENT municipality of the neighborhood.
    const resolved = resolveEnrichCity({
      viewportCities: [],
      largestCity: undefined,
      focusedCity: 'Vancouver',
    });

    expect(resolved).toBe('Vancouver');
  });

  it('should fall back to the pinned event town when the viewport resolves NO municipality (Whistler / Trudy\u2019s Landing)', () => {
    // The reported case: the map is over the Whistler area but the viewport center
    // (and the sparse sample grid) land in the surrounding Squamish-Lillooet
    // electoral area, which has no town — so `viewportCities`/`focusedCity` are
    // empty. The focused event's PIN, however, reverse-geocodes to its enclosing
    // resort municipality "Whistler". That town — a real place LinkedIn resolves,
    // never the venue string — is sent instead of the pill.
    const resolved = resolveEnrichCity({
      viewportCities: [],
      largestCity: undefined,
      focusedCity: null,
      pinnedCity: 'Whistler',
    });

    expect(resolved).toBe('Whistler');
  });

  it('should prefer a RESOLVED viewport city over the pinned event town (viewport wins)', () => {
    // A resolved viewport must never be overridden by whichever event is selected:
    // the center city ("Vancouver") wins over the focused event's town ("Whistler").
    const centerWins = resolveEnrichCity({
      viewportCities: [],
      largestCity: undefined,
      focusedCity: 'Vancouver',
      pinnedCity: 'Whistler',
    });
    // …and the largest in-view metro wins over the pinned town too.
    const largestWins = resolveEnrichCity({
      viewportCities: ['Burnaby', 'Vancouver'],
      largestCity: 'Vancouver',
      focusedCity: 'Burnaby',
      pinnedCity: 'Whistler',
    });

    expect(centerWins).toBe('Vancouver');
    expect(largestWins).toBe('Vancouver');
  });

  it('should return undefined (prompt) only when NOTHING — viewport, center, or pinned town — resolves', () => {
    // No populated place at any level (e.g. open ocean / world zoom, or an
    // electoral-area viewport with the pin also in unincorporated land): the helper
    // has no raw-venue channel, so it returns undefined and the caller prompts —
    // it never sends "8999B Trudy's Landing".
    const resolved = resolveEnrichCity({
      viewportCities: [],
      largestCity: null,
      focusedCity: null,
      pinnedCity: null,
    });

    expect(resolved).toBeUndefined();
  });

  it('should NOT let a raw event/venue STRING leak in — every input is a reverse-geocoded city', () => {
    // resolveEnrichCity has NO raw-terms/venue channel: its only inputs are
    // reverse-geocoded municipalities (viewport cities, largest, center, pinned
    // town). A venue/street string can never be an input, so it can never be
    // returned. (Guarded at the type level; asserted here at runtime.)
    const input: Parameters<typeof resolveEnrichCity>[0] = {
      viewportCities: [],
      largestCity: null,
      focusedCity: null,
      pinnedCity: null,
    };
    const resolved = resolveEnrichCity(input);

    expect(resolved).toBeUndefined();
    expect(Object.keys(input)).not.toContain('fallbackTerms');
  });

  it('should return undefined when the only in-view names are blank and no pinned town exists', () => {
    const resolved = resolveEnrichCity({
      viewportCities: ['', '   '],
      largestCity: null,
      focusedCity: null,
      pinnedCity: '  ',
    });

    expect(resolved).toBeUndefined();
  });

  it('should trim the resolved city name', () => {
    const resolved = resolveEnrichCity({
      viewportCities: ['  Vancouver  '],
    });

    expect(resolved).toBe('Vancouver');
  });
});

describe('structuredAddressCity', () => {
  it('should extract the city from a full venue+street+region+postal+country address', () => {
    // The reported case: a Google-Calendar-style address. The venue ("Vogue
    // Theatre") and street ("918 Granville St") are structurally skipped; the city
    // is the component just before the "region + postal" one.
    const city = structuredAddressCity('Vogue Theatre, 918 Granville St, Vancouver, BC V6Z 1L2, Canada');

    expect(city).toBe('Vancouver');
  });

  it('should extract the city from a street+city+region-postal address', () => {
    const city = structuredAddressCity('918 Granville St, Vancouver, BC V6Z 1L2, Canada');

    expect(city).toBe('Vancouver');
  });

  it('should extract the city from a US ZIP address', () => {
    const city = structuredAddressCity('1355 Market St, San Francisco, CA 94103, USA');

    expect(city).toBe('San Francisco');
  });

  it('should NOT return the venue/street when there is no resolvable city component', () => {
    // A bare venue, a bare street, and a venue+city WITHOUT a postal-code component
    // all yield undefined — the parser never guesses, so a raw venue/street can
    // never be sent to LinkedIn.
    const bareVenue = structuredAddressCity('Vogue Theatre');
    const bareStreet = structuredAddressCity('918 Granville St');
    const venueThenCityNoPostal = structuredAddressCity('Vogue Theatre, Vancouver');

    expect(bareVenue).toBeUndefined();
    expect(bareStreet).toBeUndefined();
    expect(venueThenCityNoPostal).toBeUndefined();
  });

  it('should skip a regional aggregate before the postal component rather than return it', () => {
    // If the component before "region + postal" is a regional aggregate, walk back
    // to the real city instead of surfacing the aggregate name.
    const city = structuredAddressCity(
      'Some Venue, Vancouver, Metro Vancouver Regional District, BC V6Z 1L2, Canada',
    );

    expect(city).toBe('Vancouver');
  });

  it('should return undefined for blank / null input', () => {
    expect(structuredAddressCity('')).toBeUndefined();
    expect(structuredAddressCity(null)).toBeUndefined();
    expect(structuredAddressCity(undefined)).toBeUndefined();
  });
});
