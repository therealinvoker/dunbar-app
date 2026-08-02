/**
 * The LARGEST municipality among the ones currently framed by the desktop Where
 * viewport — the concrete city the "Find friends in this area on LinkedIn" CTA
 * should target when the viewport spans several municipalities (the visible label
 * stays neutral; only the geo-search TARGET is the biggest metro, e.g. Vancouver
 * over Whistler/Squamish). See `largest-city.ts` for the ranking precedence.
 *
 * It forward-geocodes each in-view city name to gather ranking metadata
 * (`population`/`importance`), which is fully cached per query in
 * `forward-geocode.ts` — and the same city terms are already geocoded for the
 * roster's coordinate matching — so this adds at most one request per distinct
 * city per session, and none once cached. Desktop-only via `enabled`; a single
 * in-view city short-circuits (no lookup), and any failure degrades to whatever
 * `pickLargestCity` can rank (built-in metro map, else the first/center city).
 */
import { useEffect, useState } from 'react';

import { forwardGeocode } from '@/lib/forward-geocode';
import { pickLargestCity } from '@/lib/largest-city';

export function useLargestCity(
  cities: readonly string[],
  enabled: boolean,
): string | undefined {
  const [largest, setLargest] = useState<string | undefined>(undefined);

  // Key the effect on the joined city content so an equal set (fresh array each
  // render) doesn't re-run the ranking.
  const citiesKey = cities.join('\u0001');

  useEffect(() => {
    if (!enabled || cities.length === 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale pick when disabled / no cities
      setLargest(undefined);
      return;
    }
    if (cities.length === 1) {
      setLargest(cities[0]);
      return;
    }
    let alive = true;
    void Promise.all(
      cities.map(async (name) => {
        const geo = await forwardGeocode(name);
        return { name, population: geo?.population ?? null, importance: geo?.importance ?? null };
      }),
    ).then((ranked) => {
      if (alive) setLargest(pickLargestCity(ranked));
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cities identity varies; citiesKey captures its content
  }, [enabled, citiesKey]);

  return largest;
}
