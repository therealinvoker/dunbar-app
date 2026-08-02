/**
 * Pick the LARGEST municipality among the ones currently in view — the concrete
 * city the desktop Where rail should target when it enriches "this area" on
 * LinkedIn. When the viewport spans several municipalities the visible CTA label
 * stays neutral ("Find friends in this area on LinkedIn"), but a LinkedIn geo
 * search still needs ONE region, and it should be the biggest metro (Vancouver),
 * not whichever small town happened to sit under the viewport center (Whistler).
 *
 * RANKING SIGNAL, in order of trust:
 *   1. `population` — the PREFERRED signal, from the geocoder itself
 *      (Nominatim `extratags.population`, surfaced by `forward-geocode.ts`).
 *   2. `importance` — Nominatim's 0–1 prominence score, when no population is known.
 *   3. {@link MAJOR_METRO_POPULATION} — a deliberately TINY, coarse built-in map,
 *      used ONLY as a last resort when the geocoder returned no metadata at all
 *      (notably the desktop main-process bridge, which forwards only point+bounds).
 *      It is not the primary mechanism — just a floor so the common "big metro vs.
 *      small town" case still resolves correctly with zero metadata.
 *   4. Failing everything, the FIRST city (the caller passes the viewport-center
 *      municipality first), preserving today's behavior.
 *
 * Pure and side-effect-free (no geocoding IO — metadata is passed in), so it stays
 * trivially unit-testable like the other `src/lib` helpers.
 */

/** A municipality plus whatever ranking metadata the geocoder returned for it. */
export type RankableCity = {
  name: string;
  /** Geocoder-reported population (preferred), or null/undefined when unknown. */
  population?: number | null;
  /** Nominatim `importance` (0–1), or null/undefined when unknown. */
  importance?: number | null;
};

/**
 * LAST-RESORT ONLY: a tiny, coarse population floor for major metros, used when the
 * geocoder returned no population/importance (e.g. the desktop bridge). Values are
 * approximate metro-area sizes — precision doesn't matter, only the ORDERING of a
 * big metro above a small town. Kept intentionally short; the geocoder metadata is
 * the real mechanism. Keys are compared via {@link normalize}.
 */
export const MAJOR_METRO_POPULATION: Readonly<Record<string, number>> = {
  'new york': 8_300_000,
  'los angeles': 3_900_000,
  toronto: 2_800_000,
  chicago: 2_700_000,
  montreal: 1_700_000,
  vancouver: 675_000,
  seattle: 750_000,
  calgary: 1_300_000,
  edmonton: 1_000_000,
  ottawa: 1_000_000,
  winnipeg: 750_000,
  'san francisco': 875_000,
  portland: 650_000,
  victoria: 90_000,
  london: 8_900_000,
  paris: 2_100_000,
  berlin: 3_700_000,
  sydney: 5_300_000,
  tokyo: 13_900_000,
};

/** Canonical comparison key: lowercased, whitespace-collapsed, trimmed. */
function normalize(name: string): string {
  return name.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** The built-in fallback population for a city name, or null when it's not a known metro. */
function fallbackPopulation(name: string): number | null {
  return MAJOR_METRO_POPULATION[normalize(name)] ?? null;
}

/** The city with the highest `value(city)`, preserving input order on ties; undefined when empty. */
function maxBy<T>(items: readonly T[], value: (item: T) => number): T | undefined {
  let best: T | undefined;
  let bestValue = -Infinity;
  for (const item of items) {
    const v = value(item);
    if (v > bestValue) {
      best = item;
      bestValue = v;
    }
  }
  return best;
}

/**
 * The largest in-view municipality name, or `undefined` when the list is empty.
 * A single city returns immediately (no ranking needed). See the module header for
 * the population → importance → built-in-map → first-city precedence.
 */
export function pickLargestCity(cities: readonly RankableCity[]): string | undefined {
  const named = cities.filter((c) => c.name && c.name.trim());
  if (named.length === 0) return undefined;
  if (named.length === 1) return named[0].name;

  // 1. Real population metadata (preferred).
  const withPopulation = named.filter(
    (c): c is RankableCity & { population: number } =>
      typeof c.population === 'number' && c.population > 0,
  );
  if (withPopulation.length > 0) return maxBy(withPopulation, (c) => c.population)?.name;

  // 2. Importance metadata.
  const withImportance = named.filter(
    (c): c is RankableCity & { importance: number } => typeof c.importance === 'number',
  );
  if (withImportance.length > 0) return maxBy(withImportance, (c) => c.importance)?.name;

  // 3. LAST RESORT: the tiny built-in metro map.
  const withFallback = named
    .map((c) => ({ name: c.name, population: fallbackPopulation(c.name) }))
    .filter((c): c is { name: string; population: number } => c.population !== null);
  if (withFallback.length > 0) return maxBy(withFallback, (c) => c.population)?.name;

  // 4. Nothing to rank on — keep the caller's first (viewport-center) city.
  return named[0].name;
}
