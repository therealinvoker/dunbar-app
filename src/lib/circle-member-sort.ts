/**
 * Ordering of the people (cards) WITHIN a single circle for the Circles view —
 * shared verbatim by the native swipe pager and the desktop-web board, so both
 * surfaces reorder identically.
 *
 * The Circles view historically shows each circle's members A–Z by display
 * name, so the DEFAULT here is name-ascending, which reproduces today's order
 * exactly (least-surprising). Beyond that the user can flip A–Z to descending,
 * or sort by "Last contacted" (most-recent reach-out first by default, with its
 * own asc/desc toggle).
 *
 * "Last contacted" reuses the person's existing last-interaction anchor
 * (`lastContactAt` + `hasRealContact`) — the SAME field the rhythm / overdue
 * computation reads — so it never invents a new data source. People with no
 * real last-contact anchor (placeholder-only, `hasRealContact` false) always
 * sink to the END regardless of direction, since they have no real recency to
 * order by; among themselves they keep a stable A–Z fallback.
 *
 * Pure + deterministic: every comparison falls back to a name-then-id tiebreak
 * so repeated runs on the same data always produce the same order.
 */

/** Which key the members are ordered by. */
export type CircleSortField = 'name' | 'recent';

/** Ascending / descending within the chosen field. */
export type SortDirection = 'asc' | 'desc';

/** The full circle-member sort choice (field + direction). */
export type CircleSort = { field: CircleSortField; direction: SortDirection };

/**
 * The initial / least-surprising sort: A–Z by display name, ascending. This
 * reproduces the Circles view's historical member order exactly, so turning the
 * feature on changes nothing until the user picks another option.
 */
export const DEFAULT_CIRCLE_SORT: CircleSort = { field: 'name', direction: 'asc' };

/** The minimal person shape the member sort reads. */
export type SortablePerson = {
  id: string;
  name: string;
  /** ms timestamp of the last-contact anchor (0 / any when `hasRealContact` is false). */
  lastContactAt: number;
  /** true when `lastContactAt` is a REAL contact, not a placeholder add stamp. */
  hasRealContact: boolean;
};

/**
 * The natural default direction for a field: names read best A→Z (ascending),
 * recency reads best most-recent-first (descending). Used when the user SWITCHES
 * fields (a switch resets to the field's sensible default; tapping the already
 * active field is what toggles the direction — see `cycleCircleSort`).
 */
export function defaultDirectionFor(field: CircleSortField): SortDirection {
  return field === 'recent' ? 'desc' : 'asc';
}

/** True when the sort is the default (name ascending) — today's untouched order. */
export function isDefaultCircleSort(sort: CircleSort): boolean {
  return sort.field === DEFAULT_CIRCLE_SORT.field && sort.direction === DEFAULT_CIRCLE_SORT.direction;
}

/**
 * Resolve the next sort when the user taps a field control. Tapping the CURRENTLY
 * active field flips its direction (asc ⇄ desc); tapping a different field
 * switches to it at that field's sensible default direction.
 */
export function cycleCircleSort(current: CircleSort, field: CircleSortField): CircleSort {
  if (current.field === field) {
    return { field, direction: current.direction === 'asc' ? 'desc' : 'asc' };
  }
  return { field, direction: defaultDirectionFor(field) };
}

/** A stable, case-insensitive name-then-id comparator (always ascending). */
function compareByName<T extends SortablePerson>(a: T, b: T, getName: (p: T) => string): number {
  const byName = getName(a).localeCompare(getName(b), undefined, { sensitivity: 'base' });
  if (byName !== 0) return byName;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Return a NEW array of `members` ordered per `sort`. `getName` extracts the
 * name to compare (callers pass their display-name formatter so the A–Z order
 * matches what's on screen). Never mutates the input.
 *
 *  - `name` — case-insensitive by `getName`, `asc`/`desc`, id tiebreak.
 *  - `recent` — by `lastContactAt`; `desc` = most-recent first, `asc` = oldest
 *    first. People with no real last-contact anchor (`hasRealContact` false)
 *    always sort to the END (both directions), ordered A–Z among themselves.
 */
export function sortCircleMembers<T extends SortablePerson>(
  members: readonly T[],
  sort: CircleSort,
  getName: (p: T) => string,
): T[] {
  const arr = [...members];
  if (sort.field === 'name') {
    const dir = sort.direction === 'asc' ? 1 : -1;
    arr.sort((a, b) => dir * compareByName(a, b, getName));
    return arr;
  }
  // Recency: split real-anchor people from placeholder-only ones (which never
  // have a genuine recency and so always trail), then order each by timestamp.
  arr.sort((a, b) => {
    const aHas = a.hasRealContact && a.lastContactAt > 0;
    const bHas = b.hasRealContact && b.lastContactAt > 0;
    if (aHas !== bHas) return aHas ? -1 : 1;
    if (!aHas) return compareByName(a, b, getName);
    if (a.lastContactAt !== b.lastContactAt) {
      return sort.direction === 'desc'
        ? b.lastContactAt - a.lastContactAt
        : a.lastContactAt - b.lastContactAt;
    }
    return compareByName(a, b, getName);
  });
  return arr;
}

/** A short arrow reflecting the direction, for the sort control's active chip. */
export function sortDirectionArrow(direction: SortDirection): string {
  return direction === 'asc' ? '↑' : '↓';
}

/** Serialize a sort choice for persistence (a single stable settings string). */
export function serializeCircleSort(sort: CircleSort): string {
  return `${sort.field}:${sort.direction}`;
}

/**
 * Parse a persisted sort string back into a `CircleSort`, falling back to the
 * default (name ascending) for anything missing or malformed — so a corrupt or
 * absent preference never breaks the Circles view.
 */
export function parseCircleSort(raw: string | undefined | null): CircleSort {
  if (!raw) return DEFAULT_CIRCLE_SORT;
  const [field, direction] = raw.split(':');
  const okField = field === 'name' || field === 'recent';
  const okDir = direction === 'asc' || direction === 'desc';
  if (!okField || !okDir) return DEFAULT_CIRCLE_SORT;
  return { field, direction };
}
