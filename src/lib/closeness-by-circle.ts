/**
 * Pure grouping/sorting for the Insights "Closeness score by circle" view.
 *
 * Framework- and I/O-agnostic: no React, no DB. Given the people list plus the
 * circle order (closest → most distant), it buckets people by their `circle`
 * and ranks each bucket by closeness `score` (highest first), returning the
 * groups with the terminal "Network" circle pinned FIRST (this view leads with
 * Network), then the remaining circles in their given order, then any circle
 * present in the data but absent from the order (sorted, for determinism).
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
  const { networkFirstKey = NETWORK_CIRCLE_KEY } = options;

  const buckets = new Map<string, T[]>();
  for (const p of people) {
    const list = buckets.get(p.circle);
    if (list) list.push(p);
    else buckets.set(p.circle, [p]);
  }

  // Ordered circle keys: Network first, then the supplied order (minus Network),
  // then any circle seen only in the data (sorted) so nothing is ever dropped.
  const ordered: string[] = [];
  const seen = new Set<string>();
  const pushKey = (k: string) => {
    if (seen.has(k)) return;
    seen.add(k);
    ordered.push(k);
  };
  pushKey(networkFirstKey);
  for (const k of circleOrder) if (k !== networkFirstKey) pushKey(k);
  for (const k of [...buckets.keys()].sort()) pushKey(k);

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
