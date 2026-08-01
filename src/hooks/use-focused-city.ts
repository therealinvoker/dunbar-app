/**
 * Resolve the focused map pin's COORDINATE to place names ("Vancouver" +
 * "Metro Vancouver Regional District") for the desktop Where rail. Desktop-only
 * via `enabled`; returns the EMPTY result until (and unless) a place resolves, so
 * callers fall back to the raw place string. The lookup is coordinate-cached in
 * `reverse-geocode.ts`, so re-focusing the same pin costs nothing, and any failure
 * degrades to EMPTY rather than throwing.
 *
 * Returns the full {@link ReverseGeocode} so callers can DISPLAY the municipality
 * (`city`, falling back to `region`) while MATCHING generously against every
 * `candidate` (city AND region AND province).
 */
import { useEffect, useState } from 'react';

import {
  EMPTY_REVERSE_GEOCODE,
  reverseGeocodeLocality,
  type ReverseGeocode,
} from '@/lib/reverse-geocode';

export function useFocusedCity(
  coord: { lat: number; lng: number } | null | undefined,
  enabled: boolean,
): ReverseGeocode {
  const [place, setPlace] = useState<ReverseGeocode>(EMPTY_REVERSE_GEOCODE);
  // Depend on the primitive lat/lng so a fresh coord object with equal values
  // doesn't needlessly re-fetch.
  const lat = coord?.lat;
  const lng = coord?.lng;

  useEffect(() => {
    if (!enabled || typeof lat !== 'number' || typeof lng !== 'number') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale place when disabled / no coord
      setPlace(EMPTY_REVERSE_GEOCODE);
      return;
    }
    let alive = true;
    void reverseGeocodeLocality({ lat, lng }).then((next) => {
      if (alive) setPlace(next);
    });
    return () => {
      alive = false;
    };
  }, [enabled, lat, lng]);

  return place;
}
