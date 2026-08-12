/**
 * Ordering of the people (cards) WITHIN a single circle for the Circles view —
 * shared verbatim by the native swipe pager and the desktop-web board, so both
 * surfaces reorder identically.
 *
 * The Circles view historically shows each circle's members A–Z by display
 * name, so the DEFAULT here is name-ascending, which reproduces today's order
 * exactly (least-surprising). Beyond that the user can flip A–Z to descending,
 * sort by "Last contacted" (most-recent reach-out first by default, with its
 * own asc/desc toggle), or sort by "Has photo" (people with an avatar photo
 * grouped ahead of those still on initials, A–Z within each group).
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

import { resolveStoredPhotoUri } from './avatar-path';

/** Which key the members are ordered by. */
export type CircleSortField = 'name' | 'recent' | 'photo';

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

/**
 * The selectable sort options in dropdown order, each paired with its
 * user-facing label. Single-sourced so the native bottom-sheet menu, the
 * desktop-web dropdown, and their tests all read the same labels (and stay in
 * sync when a field is added).
 */
export const CIRCLE_SORT_OPTIONS: readonly { field: CircleSortField; label: string }[] = [
  { field: 'name', label: 'A–Z' },
  { field: 'recent', label: 'Last contacted' },
  { field: 'photo', label: 'Has photo' },
];

/** The user-facing label for a sort field (falls back to the default's label). */
export function circleSortLabel(field: CircleSortField): string {
  return CIRCLE_SORT_OPTIONS.find((option) => option.field === field)?.label ?? 'A–Z';
}

/** The minimal person shape the member sort reads. */
export type SortablePerson = {
  id: string;
  name: string;
  /** ms timestamp of the last-contact anchor (0 / any when `hasRealContact` is false). */
  lastContactAt: number;
  /** true when `lastContactAt` is a REAL contact, not a placeholder add stamp. */
  hasRealContact: boolean;
  /**
   * The person's avatar photo source, or absent/empty when they have none. This
   * is the SAME `photoUri` the friend cards hand to the avatar to decide photo
   * vs initials, so "Has photo" groups exactly the people shown with a picture.
   */
  photoUri?: string;
};

/**
 * The natural default direction for a field: names read best A→Z (ascending),
 * recency reads best most-recent-first (descending). Used when the user SWITCHES
 * fields (a switch resets to the field's sensible default; tapping the already
 * active field is what toggles the direction — see `cycleCircleSort`).
 */
export function defaultDirectionFor(field: CircleSortField): SortDirection {
  // Recency reads best most-recent-first (desc); names (A→Z) and "Has photo"
  // (people WITH a photo first) both read best ascending.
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

/**
 * True when the person will actually DISPLAY a photo on THIS surface — i.e. their
 * `photoUri` is a source `resolveStoredPhotoUri` can load here, not merely a
 * non-empty string. Keying "Has photo" on loadability (the SAME test the cards
 * use to choose photo vs initials) means a row grouped under "Has photo" can
 * never turn out to render initials: a phone-only `contact-avatars/…` file
 * reference, unloadable on desktop web, correctly counts as no-photo there.
 */
function hasPhoto(person: SortablePerson): boolean {
  return resolveStoredPhotoUri(person.photoUri) !== undefined;
}

/**
 * One shared, case-insensitive collator reused for EVERY name comparison. Built
 * once at module load with the SAME locale (host default) + options
 * (`sensitivity: 'base'`) the per-call `localeCompare` used, so the order is
 * byte-identical — but `String.prototype.localeCompare` constructs a fresh
 * `Intl.Collator` on each call, which is the dominant cost when ordering
 * thousands of members. Reusing one collator turns that O(n log n) allocation
 * churn into a single up-front build (a confirmed cold-start / interaction hog
 * across 8k+ names).
 */
const nameCollator = new Intl.Collator(undefined, { sensitivity: 'base' });

/** A stable, case-insensitive name-then-id comparator (always ascending). */
function compareByName<T extends SortablePerson>(a: T, b: T, getName: (p: T) => string): number {
  const byName = nameCollator.compare(getName(a), getName(b));
  if (byName !== 0) return byName;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Build the exact comparator `sortCircleMembers` applies for a given `sort` +
 * `getName`. Factored out so the incremental circle-sort cache
 * (`circle-sort-cache.ts`) can binary-insert a changed row into an already-sorted
 * circle using the SAME total order a full re-sort would produce — never a
 * separate reimplementation that could drift. Every branch ends in a
 * name-then-id tiebreak, so the order is a STRICT total order (ids are unique):
 * repeated single-row insertions yield byte-identical output to one `Array.sort`.
 *
 *  - `name` — case-insensitive by `getName`, `asc`/`desc`, id tiebreak.
 *  - `recent` — by `lastContactAt`; `desc` = most-recent first, `asc` = oldest
 *    first. People with no real last-contact anchor (`hasRealContact` false)
 *    always sort to the END (both directions), ordered A–Z among themselves.
 *  - `photo` — grouped by whether they have an avatar `photoUri`; `asc` =
 *    has-photo-first, `desc` = no-photo-first. Within each group the order is
 *    always A–Z (direction flips the GROUP order, not the within-group order).
 */
export function circleMemberComparator<T extends SortablePerson>(
  sort: CircleSort,
  getName: (p: T) => string,
): (a: T, b: T) => number {
  if (sort.field === 'name') {
    const dir = sort.direction === 'asc' ? 1 : -1;
    return (a, b) => dir * compareByName(a, b, getName);
  }
  if (sort.field === 'photo') {
    // Group people WITH a photo apart from those still on initials, then keep a
    // stable A–Z order inside each group. `asc` leads with the has-photo group;
    // `desc` leads with the no-photo group. Within a group the order never
    // reverses, so flipping direction just swaps the two blocks.
    const photoFirst = sort.direction === 'asc';
    return (a, b) => {
      const aHas = hasPhoto(a);
      const bHas = hasPhoto(b);
      if (aHas !== bHas) return aHas === photoFirst ? -1 : 1;
      return compareByName(a, b, getName);
    };
  }
  // Recency: split real-anchor people from placeholder-only ones (which never
  // have a genuine recency and so always trail), then order each by timestamp.
  return (a, b) => {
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
  };
}

/**
 * Return a NEW array of `members` ordered per `sort`. `getName` extracts the
 * name to compare (callers pass their display-name formatter so the A–Z order
 * matches what's on screen). Never mutates the input.
 *
 * See {@link circleMemberComparator} for the per-field ordering rules.
 */
export function sortCircleMembers<T extends SortablePerson>(
  members: readonly T[],
  sort: CircleSort,
  getName: (p: T) => string,
): T[] {
  // Decorate–sort–undecorate (a Schwartzian transform): precompute each member's
  // display name ONCE up front. `circleMemberComparator` invokes `getName` (the
  // display-name formatter — `formatDisplayName`, whose regex-heavy
  // `personNameParts` is the real cost) up to TWICE per comparison, i.e. O(n log n)
  // formatter calls. On the ~8,300-person Network ring that redundant formatting —
  // not the Intl collation — dominated the ~1s cold-start sort that lands right
  // when the user's first taps do. Formatting O(n) times instead and comparing the
  // memoized strings makes the very first (cold-cache) sort far cheaper while
  // producing a BYTE-IDENTICAL order: the comparator reads the exact same field
  // values and the exact same display strings — only the re-computation is removed.
  const decorated = members.map((p) => ({
    id: p.id,
    name: p.name,
    lastContactAt: p.lastContactAt,
    hasRealContact: p.hasRealContact,
    photoUri: p.photoUri,
    display: getName(p),
    orig: p,
  }));
  decorated.sort(circleMemberComparator(sort, (d) => d.display));
  return decorated.map((d) => d.orig);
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
  const okField = field === 'name' || field === 'recent' || field === 'photo';
  const okDir = direction === 'asc' || direction === 'desc';
  if (!okField || !okDir) return DEFAULT_CIRCLE_SORT;
  return { field, direction };
}
