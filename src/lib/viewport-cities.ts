/**
 * The set of distinct MUNICIPALITIES currently framed by the desktop Where map
 * viewport, and the header label that follows from it.
 *
 * WHY: the "Friends here" rail used to name itself after the single municipality
 * under the viewport CENTER (e.g. "North Vancouver") even when the visible area
 * clearly spanned several cities (Vancouver + Burnaby + North & West Vancouver).
 * That both mislabeled the header and, for friends we can't geolocate, gated the
 * coordless text-match to that one center city. We fix both by resolving the
 * DISTINCT municipalities across the viewport (a grid of sample points spanning
 * its center, corners, and edges — see {@link boundsSamplePoints}) and:
 *   - labelling the header "In this area" whenever more than one is in view
 *     (keeping the single city name when exactly one is), and
 *   - feeding EVERY in-view municipality name into the matcher's coordless
 *     fallback, so a coordless friend in any visible city is included.
 *
 * These helpers are pure and side-effect-free (no React, no geocoding IO) so they
 * stay trivially unit-testable; the reverse-geocoding that turns the sample points
 * into names lives in the `use-viewport-cities` hook.
 */

import type { LatLng } from './friends-here';
import type { LatLngBounds } from './place-markers';

/** Header city line shown when the viewport spans more than one municipality. */
export const IN_THIS_AREA_LABEL = 'In this area';

/** Longitude midpoint of a viewport, tolerant of one that crosses the antimeridian. */
function midLng(west: number, east: number): number {
  if (west <= east) return (west + east) / 2;
  // Wraps past ±180 (e.g. west=170, east=-170): average across the seam, re-wrapped.
  const mid = (west + east + 360) / 2;
  return mid > 180 ? mid - 360 : mid;
}

/**
 * The coordinates to reverse-geocode to discover which municipalities a viewport
 * spans: a 3×3 GRID over the visible bounds — the center, four corners, and the
 * four edge midpoints. Nine points (a superset of the old corners+center five)
 * catches municipalities that sit in the INTERIOR of a large viewport rather than
 * only at its corners — e.g. a Whistler↔Vancouver viewport whose corners land in
 * the surrounding wilderness/ocean while Whistler and Vancouver sit along the
 * center column. Still cheap: each point resolves through the coordinate-cached
 * `reverseGeocodeLocality`, so nearby/re-visited points cost no request, and the
 * CENTER (emitted FIRST) reuses the lookup the rail already does for the header.
 */
export function boundsSamplePoints(bounds: LatLngBounds): LatLng[] {
  const { north, south, west, east } = bounds;
  const midLat = (north + south) / 2;
  const centerLng = midLng(west, east);
  const lats = [north, midLat, south];
  const lngs = [west, centerLng, east];
  // Center first, so the header's representative city stays first after de-dup and
  // the center's cached lookup is reused; then the remaining eight grid points.
  const points: LatLng[] = [{ lat: midLat, lng: centerLng }];
  for (const lat of lats) {
    for (const lng of lngs) {
      if (lat === midLat && lng === centerLng) continue;
      points.push({ lat, lng });
    }
  }
  return points;
}

/**
 * De-duplicate municipality names case-insensitively, dropping blanks and
 * preserving first-seen order (so the center's city, sampled first, stays first).
 */
export function distinctMunicipalities(
  names: readonly (string | null | undefined)[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/**
 * The header city line for the rail given the distinct municipalities in view:
 *   - more than one municipality → {@link IN_THIS_AREA_LABEL} ("In this area"),
 *   - exactly one → that municipality's name,
 *   - none resolved yet → the caller's `fallback` (the viewport-center city, or
 *     undefined so the caller degrades to its own generic copy).
 */
export function viewportCityLabel(args: {
  cities: readonly string[];
  fallback?: string | null;
}): string | undefined {
  const { cities, fallback } = args;
  if (cities.length > 1) return IN_THIS_AREA_LABEL;
  if (cities.length === 1) return cities[0];
  return fallback ?? undefined;
}
