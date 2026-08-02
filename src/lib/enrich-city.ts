/**
 * Choose the ONE concrete municipality the desktop Where rail should hand to a
 * LinkedIn geo search ("Find friends in this area on LinkedIn"). A LinkedIn geo
 * search needs a single real region, so this decouples the SEARCH TARGET from the
 * neutral DISPLAY label ("…this area") the CTA shows over a multi-city viewport.
 *
 * The two hard requirements from product, encoded here as a precedence:
 *
 *   1. Zoomed IN on a single neighborhood/locality → target the PARENT CITY, not
 *      the neighborhood. The neighborhood→parent-city rollup already happens
 *      upstream: `reverse-geocode.ts` returns the municipality (adminLevel 7–8)
 *      for the viewport center as `focusedCity`, and `viewport-cities.ts` reports
 *      the same municipalities for the bounds. So a single in-view municipality —
 *      or the reverse-geocoded center city — is ALREADY the parent city.
 *   2. Zoomed OUT over many cities → target the LARGEST city in view (by
 *      population, else prominence — see `largest-city.ts`/`pickLargestCity`,
 *      surfaced here as `largestCity`).
 *
 * Precedence:
 *   - > 1 in-view municipality → `largestCity` (the biggest metro), else the first
 *     in-view city, else any fallback term.
 *   - exactly 1 in-view municipality → that city (already the parent municipality).
 *   - none resolved from the bounds yet → the reverse-geocoded CENTER city
 *     (`focusedCity`, the parent city of a zoomed-in neighborhood), else
 *     `largestCity`, else any fallback term.
 *
 * `fallbackTerms` (the raw typed search term, the focused event's location, …)
 * are a LAST resort so the CTA never silently no-ops with nothing to search when
 * the geocoders haven't resolved a municipality yet. Pure and IO-free, so it stays
 * unit-testable like the other `src/lib` helpers.
 */

export type EnrichCityInput = {
  /** Distinct municipalities the viewport currently spans (from `useViewportCities`). */
  viewportCities: readonly string[];
  /** The largest in-view municipality (from `useLargestCity`), when ranked. */
  largestCity?: string | null;
  /** The reverse-geocoded center municipality (parent city of a zoomed-in neighborhood). */
  focusedCity?: string | null;
  /** Last-resort real strings to search (raw query, focused location), most→least specific. */
  fallbackTerms?: readonly (string | null | undefined)[];
};

/** The first non-blank, trimmed string in `values`, or undefined when none qualify. */
function firstNonBlank(values: readonly (string | null | undefined)[]): string | undefined {
  for (const value of values) {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (trimmed) return trimmed;
  }
  return undefined;
}

/**
 * Resolve the representative city to enrich on LinkedIn from the current viewport
 * signals. See the module header for the neighborhood→parent-city and
 * multi-city→largest-city precedence. Returns undefined only when nothing —
 * viewport cities, center city, largest, or any fallback term — resolves.
 */
export function resolveEnrichCity(input: EnrichCityInput): string | undefined {
  const { viewportCities, largestCity, focusedCity, fallbackTerms = [] } = input;
  const cities = viewportCities.filter((name) => name && name.trim());

  // Multi-city viewport: target the biggest metro, never whichever small town sat
  // under the center. `largestCity` already ranks by population/prominence.
  if (cities.length > 1) {
    return firstNonBlank([largestCity, ...cities, focusedCity, ...fallbackTerms]);
  }

  // Exactly one in-view municipality — already the parent city of any zoomed-in
  // neighborhood (the rollup happens in reverse-geocode / viewport-cities).
  if (cities.length === 1) {
    return firstNonBlank([cities[0], largestCity, focusedCity, ...fallbackTerms]);
  }

  // Bounds haven't resolved to a municipality yet: fall back to the center city
  // (the parent city of a zoomed-in neighborhood), then any ranked/fallback term.
  return firstNonBlank([focusedCity, largestCity, ...fallbackTerms]);
}
