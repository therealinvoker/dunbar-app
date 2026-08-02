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

  it('should return undefined (never a venue) when the viewport resolves to no municipality', () => {
    // The Whistler/"Trudy's Landing" electoral-area case: reverse geocode yields no
    // city, so there is nothing city-like to send. The helper has no way to accept
    // a raw venue/street string, so it returns undefined and the caller prompts
    // rather than sending "8999B Trudy's Landing" to LinkedIn (which it can't resolve).
    const resolved = resolveEnrichCity({
      viewportCities: [],
      largestCity: null,
      focusedCity: null,
    });

    expect(resolved).toBeUndefined();
  });

  it('should NOT let a selected event location leak in — only viewport-derived cities are inputs', () => {
    // resolveEnrichCity takes ONLY viewport signals; there is no channel for the
    // focused event's venue/address, so a venue can never be returned even when
    // every viewport signal is empty. (Type-level guarantee, asserted at runtime.)
    const input: Parameters<typeof resolveEnrichCity>[0] = {
      viewportCities: [],
      largestCity: null,
      focusedCity: null,
    };
    const resolved = resolveEnrichCity(input);

    expect(resolved).toBeUndefined();
    expect(Object.keys(input)).not.toContain('fallbackTerms');
  });

  it('should return undefined when the only in-view names are blank', () => {
    const resolved = resolveEnrichCity({
      viewportCities: ['', '   '],
      largestCity: null,
      focusedCity: null,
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
