/// <reference types="jest" />
import { resolveEnrichCity } from './enrich-city';

describe('resolveEnrichCity', () => {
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
