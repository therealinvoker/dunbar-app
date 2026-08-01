/**
 * Resolve the focused map pin's COORDINATE to a city/locality name ("Whistler")
 * for the desktop Where rail. Desktop-only via `enabled`; returns `null` until
 * (and unless) a locality resolves, so callers fall back to the raw place string.
 * The lookup is coordinate-cached in `reverse-geocode.ts`, so re-focusing the same
 * pin costs nothing, and any failure degrades to `null` rather than throwing.
 */
import { useEffect, useState } from 'react';

import { reverseGeocodeCity } from '@/lib/reverse-geocode';

export function useFocusedCity(
  coord: { lat: number; lng: number } | null | undefined,
  enabled: boolean,
): string | null {
  const [city, setCity] = useState<string | null>(null);
  // Depend on the primitive lat/lng so a fresh coord object with equal values
  // doesn't needlessly re-fetch.
  const lat = coord?.lat;
  const lng = coord?.lng;

  useEffect(() => {
    if (!enabled || typeof lat !== 'number' || typeof lng !== 'number') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale city when disabled / no coord
      setCity(null);
      return;
    }
    let alive = true;
    void reverseGeocodeCity({ lat, lng }).then((name) => {
      if (alive) setCity(name);
    });
    return () => {
      alive = false;
    };
  }, [enabled, lat, lng]);

  return city;
}
