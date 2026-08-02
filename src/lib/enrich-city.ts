/**
 * Choose the ONE concrete municipality the desktop Where rail should hand to a
 * LinkedIn geo search ("Find friends in this area on LinkedIn"). A LinkedIn geo
 * search needs a single real region, so this decouples the SEARCH TARGET from the
 * neutral DISPLAY label ("…this area") the CTA shows over a multi-city viewport.
 *
 * EVERY input here is a CITY/MUNICIPALITY resolved from the map VIEWPORT, never a
 * raw event/venue string. That is deliberate and load-bearing: LinkedIn's geo
 * resolver only resolves real place names, so passing a meeting venue or street
 * address (e.g. "8999B Trudy's Landing") gets rejected — "could not resolve … to
 * a geo URN". So this helper NEVER accepts a raw search term or the selected
 * event's location as a fallback; if the viewport hasn't resolved to any
 * municipality, it returns `undefined` and the caller prompts the user to pan/zoom
 * to a city rather than sending an unresolvable venue. Selecting/opening an event
 * therefore can't change what the CTA targets — only the viewport does.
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
 *     in-view city, else the reverse-geocoded center city.
 *   - exactly 1 in-view municipality → that city (already the parent municipality).
 *   - none resolved from the bounds yet → the reverse-geocoded CENTER city
 *     (`focusedCity`, the parent city of a zoomed-in neighborhood), else
 *     `largestCity`.
 *   - nothing resolves → `undefined` (the caller prompts; it must NOT send a venue).
 *
 * Pure and IO-free, so it stays unit-testable like the other `src/lib` helpers.
 */

export type EnrichCityInput = {
  /** Distinct municipalities the viewport currently spans (from `useViewportCities`). */
  viewportCities: readonly string[];
  /** The largest in-view municipality (from `useLargestCity`), when ranked. */
  largestCity?: string | null;
  /** The reverse-geocoded center municipality (parent city of a zoomed-in neighborhood). */
  focusedCity?: string | null;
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
 * signals ONLY (never a raw venue/event term — see the module header for why).
 * Returns undefined when nothing in the viewport resolves to a municipality, so
 * the caller can prompt instead of sending an unresolvable place to LinkedIn.
 */
export function resolveEnrichCity(input: EnrichCityInput): string | undefined {
  const { viewportCities, largestCity, focusedCity } = input;
  const cities = viewportCities.filter((name) => name && name.trim());

  // Multi-city viewport: target the biggest metro, never whichever small town sat
  // under the center. `largestCity` already ranks by population/prominence.
  if (cities.length > 1) {
    return firstNonBlank([largestCity, ...cities, focusedCity]);
  }

  // Exactly one in-view municipality — already the parent city of any zoomed-in
  // neighborhood (the rollup happens in reverse-geocode / viewport-cities).
  if (cities.length === 1) {
    return firstNonBlank([cities[0], largestCity, focusedCity]);
  }

  // Bounds haven't resolved to a municipality yet: fall back to the reverse-geocoded
  // center city (the parent city of a zoomed-in neighborhood), then the ranked
  // largest. Never a raw event/venue string — undefined here makes the caller prompt.
  return firstNonBlank([focusedCity, largestCity]);
}
