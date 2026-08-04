/**
 * Pure grouping/sorting for the Insights "Closeness score by circle" view.
 *
 * Framework- and I/O-agnostic: no React, no DB. Given the people list plus the
 * circle order (closest → most distant), it buckets people by their `circle`
 * and ranks each bucket by closeness `score` (highest first). By default the
 * terminal "Network" circle is pinned FIRST; passing `networkLastKey` instead
 * follows the given order and pins that key LAST (the Insights view now leads
 * with the closest circle and trails with Network). Any circle present in the
 * data but absent from the order is appended (sorted, for determinism).
 *
 * The "top N + Show more" reveal is UI state, but the slicing math lives here
 * too (`nextVisibleCount` / `hasMore`) so it stays pure and unit-tested.
 */

/** The terminal ("Network") circle key — pinned FIRST in this view. */
export const NETWORK_CIRCLE_KEY = 'network';

/** People shown per circle folder before the first "Show more". */
export const CLOSENESS_TOP_COUNT = 10;

/** Additional people revealed by each "Show more" tap. */
export const CLOSENESS_SHOW_MORE_BATCH = 10;

/** Minimal person shape the grouping needs; extra fields pass through untouched. */
export type ClosenessPerson = {
  id: string;
  name: string;
  /** circle key the person currently sits in */
  circle: string;
  /** unified closeness score; missing is treated as 0 for ranking */
  score?: number;
};

/** One circle folder and its people, already ranked by score (descending). */
export type CircleClosenessGroup<T extends ClosenessPerson> = {
  circle: string;
  people: T[];
};

export type GroupOptions = {
  /** Circle key forced to the FRONT of the returned groups (default "network"). */
  networkFirstKey?: string;
  /**
   * Circle key forced to the END of the returned groups. When set it takes precedence over
   * `networkFirstKey`: every other circle keeps its `circleOrder` position (then any data-only
   * circle, sorted), and this key is appended LAST. Used by the Insights view to lead with the
   * closest circle ("Inner") and trail with "Network".
   */
  networkLastKey?: string;
};

/**
 * Group `people` by their circle, rank each group by `score` descending (ties
 * broken by display name, then id, so the order is deterministic regardless of
 * input order), and return the non-empty groups with the Network circle first.
 * The input array is never mutated (each bucket is sorted on a copy).
 */
export function groupClosenessByCircle<T extends ClosenessPerson>(
  people: readonly T[],
  circleOrder: readonly string[],
  options: GroupOptions = {},
): CircleClosenessGroup<T>[] {
  const { networkFirstKey = NETWORK_CIRCLE_KEY, networkLastKey } = options;

  const buckets = new Map<string, T[]>();
  for (const p of people) {
    const list = buckets.get(p.circle);
    if (list) list.push(p);
    else buckets.set(p.circle, [p]);
  }

  // Ordered circle keys. When `networkLastKey` is set: the supplied order (minus that key), then any
  // data-only circle (sorted), then the pinned key LAST. Otherwise the legacy behaviour: the pinned
  // `networkFirstKey` first, then the supplied order, then any data-only circle (sorted). Either way
  // nothing is ever dropped.
  const ordered: string[] = [];
  const seen = new Set<string>();
  const pushKey = (k: string) => {
    if (seen.has(k)) return;
    seen.add(k);
    ordered.push(k);
  };
  if (networkLastKey != null) {
    for (const k of circleOrder) if (k !== networkLastKey) pushKey(k);
    for (const k of [...buckets.keys()].sort()) if (k !== networkLastKey) pushKey(k);
    pushKey(networkLastKey);
  } else {
    pushKey(networkFirstKey);
    for (const k of circleOrder) if (k !== networkFirstKey) pushKey(k);
    for (const k of [...buckets.keys()].sort()) pushKey(k);
  }

  const groups: CircleClosenessGroup<T>[] = [];
  for (const key of ordered) {
    const bucket = buckets.get(key);
    if (!bucket || bucket.length === 0) continue;
    const ranked = [...bucket].sort(
      (a, b) =>
        (b.score ?? 0) - (a.score ?? 0) ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    );
    groups.push({ circle: key, people: ranked });
  }
  return groups;
}

/** Whether a group of `total` people has more rows beyond the `shown` count. */
export function hasMore(total: number, shown: number): boolean {
  return shown < total;
}

/** The next visible count after a "Show more" tap, clamped to `total`. */
export function nextVisibleCount(
  shown: number,
  total: number,
  batch: number = CLOSENESS_SHOW_MORE_BATCH,
): number {
  return Math.min(shown + batch, total);
}
