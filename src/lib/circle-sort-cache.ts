/**
 * Incremental, order-preserving cache for the Circles board's per-circle member
 * sort — the fold analogue of {@link sortCircleMembers} for the huge flat-rendered
 * circle (the ~8,300-person "Network" ring under a non-default sort).
 *
 * WHY THIS EXISTS
 * ---------------
 * `src/app/(tabs)/circles.tsx`'s `byCircle` memo re-buckets on EVERY store change
 * — every swipe/undo, and repeatedly during the cold-start maintenance cascade.
 * For a flat-rendered circle it called `sortCircleMembers`, whose comparator runs
 * `getName` (the display-name formatter) + `String.localeCompare` (Intl
 * collation) twice per comparison. On the Network circle that is an O(n log n)
 * Intl sort of thousands of names — on-device instrumentation clocked it at
 * >1.1s on the JS thread (`PERF bucketing 1100–1212ms n=8308`), which starved
 * taps (the dropped 2nd Undo) and delayed screen mounts (bottom-nav lag).
 *
 * THE FOLD
 * --------
 * A single swipe/undo changes ONE person's circle; the cold-start reloads mostly
 * change fields the sort DOESN'T read. Both cases leave the circle's sort ORDER
 * almost entirely intact. So instead of re-sorting from scratch we keep the last
 * sorted array and, on the next pass, reuse it — substituting fresh object
 * references in place when a person's identity is unchanged for sort purposes,
 * and binary-inserting only the genuinely added / re-keyed rows with the SAME
 * comparator a full sort uses (so the result is byte-identical to a full sort;
 * the comparator is a strict total order — see {@link circleMemberComparator}).
 *
 * COMPLEXITY (per recompute, per cached circle)
 * ---------------------------------------------
 *  - Before: O(n log n) comparisons, EACH doing 2× `getName` + Intl collate.
 *  - After:  O(n) cheap linear relink (id map + field-equality checks, NO Intl,
 *            NO `getName`) + O(k log n) Intl work where k = rows whose sort key
 *            actually changed or were added. A one-person swipe/undo → k ≈ 1.
 *
 * The first pass for a circle (cold cache), a sort-mode / name-order change, or a
 * change set too large to fold falls back to a single full `sortCircleMembers`.
 */
import {
  circleMemberComparator,
  type CircleSort,
  serializeCircleSort,
  type SortablePerson,
  sortCircleMembers,
} from '@/lib/circle-member-sort';

type CircleSortCacheEntry<T> = {
  /** The serialized sort choice (field+direction) this `sorted` order was built under. */
  sig: string;
  /**
   * The name-formatting token this order was built under. Its identity changes
   * iff the name→display mapping changes (the memoised display-name fn ref), so a
   * name-order flip invalidates the cache. Held alongside `sig` because it may be
   * a function and so can't be folded into the string signature.
   */
  nameKey: unknown;
  /** id → the object reference currently placed in `sorted` (for the ref fast-path). */
  byId: Map<string, T>;
  /** The cached, fully-sorted members of one circle. */
  sorted: T[];
};

/** Per-circle sort cache. Hold ONE of these per Circles screen instance (a ref). */
export type CircleSortCache<T extends SortablePerson = SortablePerson> = Map<
  string,
  CircleSortCacheEntry<T>
>;

/** Create an empty cache. Keyed by circle key; bounded by the circle registry. */
export function createCircleSortCache<T extends SortablePerson = SortablePerson>(): CircleSortCache<T> {
  return new Map();
}

/**
 * True when `a` and `b` occupy the SAME position under `field`'s comparator — i.e.
 * their sort-relevant fields are equal, so swapping one reference for the other in
 * an already-sorted array cannot change the order. Deliberately CONSERVATIVE: it
 * compares raw stored fields (never the Intl `getName`), so it can only ever
 * report "changed" spuriously (→ a harmless re-insert at the same slot), never
 * miss a real change (→ a stale order). `name` is included everywhere because it
 * is the universal tiebreak. `id` is a person's invariant identity, so it is not
 * compared — a differing id is a different person, handled as add/remove.
 *
 * NOTE: comparing raw `name` (not `getName(p)`) is valid ONLY within a fixed
 * signature, where the name→display mapping is constant, so `a.name === b.name`
 * implies `getName(a) === getName(b)`. Signature changes force a full re-sort.
 */
function sameSortKey<T extends SortablePerson>(a: T, b: T, field: CircleSort['field']): boolean {
  if (a.name !== b.name) return false;
  if (field === 'recent') {
    return a.lastContactAt === b.lastContactAt && a.hasRealContact === b.hasRealContact;
  }
  if (field === 'photo') {
    return a.photoUri === b.photoUri;
  }
  return true;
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
 * circle, a single full `Array.sort` is cheaper than many O(log n) inserts +
 * splices, so we fall back. `>> 3` ≈ 12.5% of members; well above any real
 * swipe/undo (k ≈ 1) yet below the "half the list changed" case where folding
 * loses. A small floor keeps tiny circles always cheap to just full-sort.
 */
function foldBudget(memberCount: number): number {
  return Math.max(32, memberCount >> 3);
}

/**
 * Return `members` sorted per `sort`, reusing the cached order for `key` and
 * folding in only what changed since the last call (see the file header for the
 * strategy + complexity). `getName` is the display-name formatter (same one
 * passed to {@link sortCircleMembers}); `nameKey` is a stable token that changes
 * identity iff that formatter's mapping changes (pass the formatter reference).
 *
 * The returned array is a fresh reference whenever the membership/order changed,
 * and the SAME reference as last time when nothing changed at all (so downstream
 * memos can skip). Never mutates `members`.
 */
export function sortCircleMembersCached<T extends SortablePerson>(
  cache: CircleSortCache<T>,
  key: string,
  members: readonly T[],
  sort: CircleSort,
  getName: (p: T) => string,
  nameKey: unknown,
): T[] {
  const sig = serializeCircleSort(sort);
  const prev = cache.get(key);

  const fullSort = (): T[] => {
    const sorted = sortCircleMembers(members, sort, getName);
    const byId = new Map<string, T>();
    for (const p of sorted) byId.set(p.id, p);
    cache.set(key, { sig, nameKey, byId, sorted });
    return sorted;
  };

  // Cold cache, a sort-mode change, or a name-order change → one honest full sort.
  if (!prev || prev.sig !== sig || prev.nameKey !== nameKey) return fullSort();

  const cmp = circleMemberComparator(sort, getName);
  const prevById = prev.byId;

  // Pass 1 (O(m), no Intl): find rows that are new or whose sort key changed.
  // A reference-identical row is trivially unchanged (the common fold case where
  // `listPeople` kept the object). A ref that differs but whose sort fields match
  // just needs its reference swapped in place — no re-ordering.
  const currentIds = new Set<string>();
  const toInsert: T[] = [];
  const substitutions = new Map<string, T>();
  for (const p of members) {
    currentIds.add(p.id);
    const before = prevById.get(p.id);
    if (before === p) continue;
    if (before !== undefined && sameSortKey(before, p, sort.field)) {
      substitutions.set(p.id, p);
      continue;
    }
    toInsert.push(p);
  }

  // Too much churn (e.g. a full DB reload that changed many names) → full sort.
  if (toInsert.length > foldBudget(members.length)) return fullSort();

  const toInsertIds = new Set(toInsert.map((p) => p.id));

  // Pass 2 (O(m), no Intl): rebuild the kept order from the cached array, dropping
  // removed and re-keyed rows and substituting fresh references where the position
  // is unchanged. Removing preserves the existing sorted order.
  let removed = 0;
  const kept: T[] = [];
  for (const p of prev.sorted) {
    if (!currentIds.has(p.id)) {
      removed += 1;
      continue;
    }
    if (toInsertIds.has(p.id)) {
      removed += 1;
      continue;
    }
    const sub = substitutions.get(p.id);
    kept.push(sub ?? p);
  }

  // Nothing moved and nothing was replaced → hand back the exact same array so
  // downstream `useMemo`/list consumers see a stable reference and skip work.
  if (removed === 0 && toInsert.length === 0 && substitutions.size === 0) {
    return prev.sorted;
  }

  // Pass 3 (O(k log m) Intl): binary-insert the added / re-keyed rows into the
  // kept order. `kept` stays sorted after each insert, so the final array is
  // exactly what a full sort would produce (unique total order).
  const next = kept;
  for (const p of toInsert) {
    next.splice(lowerBound(next, p, cmp), 0, p);
  }

  const byId = new Map<string, T>();
  for (const p of next) byId.set(p.id, p);
  cache.set(key, { sig, nameKey, byId, sorted: next });
  return next;
}
