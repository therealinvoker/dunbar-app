/**
 * The distinct MUNICIPALITIES currently framed by the desktop Where viewport,
 * resolved by reverse-geocoding a grid of sample points across the visible bounds
 * (center, corners, and edge midpoints — see {@link boundsSamplePoints}). Drives the "Friends here"
 * rail header ("In this area" vs a single city name) and broadens the matcher's
 * coordless fallback to every in-view city — see `viewport-cities.ts`.
 *
 * Desktop-only via `enabled` (the rail never renders elsewhere) and returns [] when
 * disabled / before any bounds arrive, so callers fall back to the viewport-center
 * city. Each sample point resolves through the coordinate-cached
 * `reverseGeocodeLocality`, so the corners of a metro cost at most one request each
 * per session and re-visiting the same viewport costs nothing; a settled result is
 * returned only when it CHANGES (keyed by its joined names) so an equal set doesn't
 * re-render the rail. Every failure degrades to the names that DID resolve (or [])
 * rather than throwing.
 */
import { useEffect, useMemo, useState } from 'react';

import type { LatLngBounds } from '@/lib/place-markers';
import { reverseGeocodeLocality } from '@/lib/reverse-geocode';
import { boundsSamplePoints, distinctMunicipalities } from '@/lib/viewport-cities';

const NO_CITIES: string[] = [];

export function useViewportCities(
  bounds: LatLngBounds | null | undefined,
  enabled: boolean,
): string[] {
  const [cities, setCities] = useState<string[]>(NO_CITIES);

  // Key the effect on the numeric edges so an equal viewport (fresh object each
  // render) doesn't re-run the reverse-geocoding.
  const boundsKey = bounds
    ? `${bounds.west},${bounds.south},${bounds.east},${bounds.north}`
    : '';

  useEffect(() => {
    if (!enabled || !bounds) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale cities when disabled / no viewport
      setCities(NO_CITIES);
      return;
    }
    let alive = true;
    const points = boundsSamplePoints(bounds);
    void Promise.all(points.map((p) => reverseGeocodeLocality(p))).then((results) => {
      if (!alive) return;
      const next = distinctMunicipalities(results.map((r) => r.city));
      setCities((prev) => (prev.join('\u0001') === next.join('\u0001') ? prev : next));
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- bounds identity varies; boundsKey captures its content
  }, [enabled, boundsKey]);

  // Stable identity while the content is unchanged, so downstream memos don't churn.
  return useMemo(() => cities, [cities]);
}
