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

  it('should fall back to a raw term so the CTA never has nothing to search', () => {
    const resolved = resolveEnrichCity({
      viewportCities: [],
      largestCity: undefined,
      focusedCity: null,
      fallbackTerms: [null, '  ', 'Cannes, France'],
    });

    expect(resolved).toBe('Cannes, France');
  });

  it('should return undefined only when nothing — cities, center, largest, or fallback — resolves', () => {
    const resolved = resolveEnrichCity({
      viewportCities: ['', '   '],
      largestCity: null,
      focusedCity: null,
      fallbackTerms: [undefined, ''],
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
