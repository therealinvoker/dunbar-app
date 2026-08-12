/**
 * Incremental, order-preserving cache for the Circles board's A–Z sectioned model
 * — the fold analogue of {@link buildSectionedRows} for an over-threshold circle
 * (the ~8,300-person "Network" ring on the default name-ascending sort).
 *
 * WHY THIS EXISTS
 * ---------------
 * `circles.tsx` has two per-circle derivations, and they split the work between
 * them: `byCircle` buckets and sorts the circles rendered as FLAT lists, while an
 * over-threshold circle on the default sort is deliberately left UNSORTED there
 * ("sorting here would be pure waste") because `buildSectionedRows` re-sorts
 * whatever it is given. So the huge circle's sort does not live in the bucketing
 * pass at all — it lives in the `sectionedByKey` memo.
 *
 * That memo's inputs (`byCircle`, `counts`) are freshly-allocated objects on every
 * bucketing pass, and the bucketing pass re-runs on every store-version bump. So
 * every bump — every write, every background maintenance poll — rebuilt the whole
 * sectioned model from scratch: ~8,300 name parses, an O(n log n) collating sort
 * (~100k `localeCompare` calls), and ~8,300 fresh row objects plus their geometry.
 *
 * `circle-sort-cache` already fixed exactly this shape of bug for the flat lists,
 * and its header records the measured cost of the full Intl sort on this device:
 * >1.1s of JS thread. The sectioned path kept paying it, invisibly — the
 * `PERF bucketing` probe brackets only the bucketing memo, so the log read
 * `bucketing 3-15ms` while the thread was actually unavailable for seconds. It
 * showed up instead as a picker whose native `onDismiss` could not be delivered
 * for 2.3-3.5s after a circle pick, and as this module's own coalescing flush
 * timer firing ~2-3s late.
 *
 * THE FOLD
 * --------
 * A single circle move changes ONE person's membership; a background poll usually
 * changes nothing the model reads. Both leave the section order almost entirely
 * intact. So the cached order is reused and only the genuinely changed rows are
 * re-keyed and binary-inserted, with the SAME total-order comparator a full build
 * uses ({@link compareSectionMembers}) — so the result is identical to a full
 * rebuild, not merely close to it.
 *
 * COMPLEXITY (per recompute, per cached circle)
 * ---------------------------------------------
 *  - Before: O(n) name parses + O(n log n) collating comparisons + O(n) assembly.
 *  - After (nothing changed):   O(n) reference checks, then the PREVIOUS model
 *                              object is handed back — no assembly at all, so the
 *                              FlatList also sees identical `data` and skips.
 *  - After (k rows changed):    O(n) reference checks + k parses +
 *                              O(k log n) collation + O(n) assembly.
 *    A one-person move → k = 1.
 *
 * A cold cache, a name-order change, or a change set too large to fold falls back
 * to a single honest {@link buildSectionedRows}.
 */
import {
  assembleSectionedModel,
  compareSectionMembers,
  decorateSectionMember,
  type DecoratedMember,
  type SectionedModel,
} from '@/lib/section-index';

type SectionCacheEntry<T> = {
  /**
   * The name-formatting token this order was built under. Its identity changes iff
   * the name→display mapping does, so a name-order flip invalidates the cache.
   * Held as an opaque token because it may be a function.
   */
  nameKey: unknown;
  /** id → the resolved member currently placed in `decorated`. */
  byId: Map<string, DecoratedMember<T>>;
  /** The cached, fully-sorted members of one circle. */
  decorated: DecoratedMember<T>[];
  /** The model assembled from `decorated`, handed straight back when nothing changed. */
  model: SectionedModel<T>;
};

/** Per-circle sectioned-model cache. Hold ONE per Circles screen instance (a ref). */
export type SectionedCache<T> = Map<string, SectionCacheEntry<T>>;

/** Create an empty cache. Keyed by circle key; bounded by the circle registry. */
export function createSectionedCache<T>(): SectionedCache<T> {
  return new Map();
}

/**
 * How each cached circle was resolved this pass. Accumulated across a whole
 * `sectionedByKey` recompute so the screen can report one `PERF sectioned` line
 * that says whether the expensive path ran — the probe whose absence is what let
 * this cost hide for so long.
 */
export type SectionedFoldStats = {
  /** Full rebuilds: cold cache, name-order change, or too much churn to fold. */
  full: number;
  /** Folded rebuilds: cached order reused, only the changed rows re-keyed. */
  fold: number;
  /** Untouched: nothing changed, so the previous model object was returned as-is. */
  reuse: number;
};

/** A zeroed stats accumulator for one recompute pass. */
export function createSectionedFoldStats(): SectionedFoldStats {
  return { full: 0, fold: 0, reuse: 0 };
}

/** First index at which `item` can be inserted keeping `arr` sorted under `cmp`. */
function lowerBound<T>(arr: readonly T[], item: T, cmp: (a: T, b: T) => number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cmp(arr[mid]!, item) < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * When the number of rows we'd have to binary-insert exceeds this fraction of the
 * circle, one full sort beats many O(log n) inserts + splices. Mirrors
 * `circle-sort-cache`'s budget so both caches degrade at the same point: `>> 3` ≈
 * 12.5% of members, far above any real move (k ≈ 1) yet below the "half the list
 * changed" case where folding loses. The floor keeps small circles always cheap.
 */
function foldBudget(memberCount: number): number {
  return Math.max(32, memberCount >> 3);
}

/**
 * Return the A–Z sectioned model for `key`, reusing the cached order and folding
 * in only what changed since the last call (see the file header for strategy and
 * complexity). Drop-in for {@link buildSectionedRows} apart from the cache, the
 * id accessor and the `nameKey` token.
 *
 * When NOTHING changed the previous {@link SectionedModel} is returned by
 * reference, so downstream memos and the FlatList itself can skip. Never mutates
 * `members`.
 */
export function buildSectionedRowsCached<T>(
  cache: SectionedCache<T>,
  key: string,
  members: readonly T[],
  getName: (item: T) => string,
  getId: (item: T) => string,
  nameKey: unknown,
  stats?: SectionedFoldStats,
): SectionedModel<T> {
  const prev = cache.get(key);

  // Decorate → sort → assemble once, keeping the sorted order so the NEXT call can
  // fold against it. Equivalent to `buildSectionedRows`, which is that same
  // pipeline without the retained order.
  const full = (): SectionedModel<T> => {
    const decorated = members.map((item) =>
      decorateSectionMember(item, getName(item), getId(item)),
    );
    decorated.sort(compareSectionMembers);
    const model = assembleSectionedModel(decorated);
    const byId = new Map<string, DecoratedMember<T>>();
    for (const d of decorated) byId.set(d.id, d);
    cache.set(key, { nameKey, byId, decorated, model });
    if (stats) stats.full += 1;
    return model;
  };

  // Cold cache or a name-order change → one honest full build.
  if (!prev || prev.nameKey !== nameKey) return full();

  // Pass 1 (O(n), no parsing, no collation): find rows that are new or renamed.
  // A reference-identical row is trivially unchanged (the common case — the
  // people-list fold keeps the object for every row it didn't touch). A row whose
  // reference differs but whose name is identical only needs its reference
  // swapped in, reusing the parse.
  const currentIds = new Set<string>();
  const toInsert: DecoratedMember<T>[] = [];
  const substitutions = new Map<string, DecoratedMember<T>>();
  for (const item of members) {
    const id = getId(item);
    currentIds.add(id);
    const before = prev.byId.get(id);
    if (before !== undefined && before.item === item) continue;
    const name = getName(item);
    if (before !== undefined && before.name === name) {
      substitutions.set(id, { ...before, item });
      continue;
    }
    toInsert.push(decorateSectionMember(item, name, id));
  }

  // Too much churn (e.g. a reload that renamed many rows) → full build.
  if (toInsert.length > foldBudget(members.length)) return full();

  const toInsertIds = new Set(toInsert.map((d) => d.id));

  // Pass 2 (O(n), no parsing, no collation): rebuild the kept order from the
  // cached array, dropping removed and re-keyed rows and substituting fresh
  // references where the position is unchanged. Removal preserves sortedness.
  let removed = 0;
  const kept: DecoratedMember<T>[] = [];
  for (const d of prev.decorated) {
    if (!currentIds.has(d.id) || toInsertIds.has(d.id)) {
      removed += 1;
      continue;
    }
    kept.push(substitutions.get(d.id) ?? d);
  }

  // Nothing moved, nothing added, nothing replaced → hand back the very same
  // model. This is the case that matters most in practice: it is every background
  // store bump, and it now costs one linear reference scan instead of a rebuild.
  if (removed === 0 && toInsert.length === 0 && substitutions.size === 0) {
    if (stats) stats.reuse += 1;
    return prev.model;
  }

  // Pass 3 (O(k log n) collation): binary-insert the added / re-keyed rows. `kept`
  // stays sorted after each insert, so the final order is exactly what a full
  // build produces — `compareSectionMembers` is a strict total order.
  const decorated = kept;
  for (const d of toInsert) {
    decorated.splice(lowerBound(decorated, d, compareSectionMembers), 0, d);
  }

  const byId = new Map<string, DecoratedMember<T>>();
  for (const d of decorated) byId.set(d.id, d);
  const model = assembleSectionedModel(decorated);
  cache.set(key, { nameKey, byId, decorated, model });
  if (stats) stats.fold += 1;
  return model;
}
