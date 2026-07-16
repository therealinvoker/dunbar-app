/**
 * Pure aggregation for the Insights "Top 10 friend interactions by year" section.
 *
 * "Interactions" are touchpoints — every real reach-out / meet-up, from any
 * source (seed, manual, calendar). The neutral `Skipped` touchpoint is NOT an
 * interaction; it's expected to be filtered out by the caller (the repository
 * selector already excludes the `skip` source), so this helper simply counts
 * whatever rows it's given. Framework- and I/O-agnostic: no DB, no React.
 */

/** The minimal touchpoint shape the aggregation needs: who and when. */
export type InteractionRow = {
  personId: string;
  /** epoch ms the interaction happened */
  occurredAt: number;
};

/** The minimal person metadata a ranked row renders with. */
export type InteractionPerson = {
  id: string;
  name: string;
  initials: string;
  photoUri?: string;
  /** circle key the person currently sits in — drives the row's swipe-to-move. */
  circle: string;
};

/** A single ranked friend within a year, with their interaction count. */
export type FriendYearCount = {
  person: InteractionPerson;
  count: number;
};

/** One calendar year and its ranked top friends (already truncated to the limit). */
export type YearInteractions = {
  year: number;
  friends: FriendYearCount[];
};

/** Default number of friends surfaced per year. */
export const TOP_INTERACTIONS_LIMIT = 10;

/** Local calendar year an epoch-ms timestamp falls in. */
function yearOf(occurredAt: number): number {
  return new Date(occurredAt).getFullYear();
}

/**
 * Bucket interaction rows by calendar year and by person, count per person per
 * year, rank each year's people by count (desc), and take the top `limit`.
 *
 * - Years are returned most-recent-first.
 * - Rows whose `personId` isn't in `people` (hidden/deleted) are ignored, so a
 *   ranked row always has renderable metadata.
 * - Rows with a non-finite `occurredAt` are ignored (no year to bucket into).
 * - Ties (equal counts) are broken by display name (asc), then id (asc), so the
 *   ordering is deterministic regardless of input order.
 */
export function computeTopInteractionsByYear(
  rows: readonly InteractionRow[],
  people: readonly InteractionPerson[],
  limit: number = TOP_INTERACTIONS_LIMIT,
): YearInteractions[] {
  const byId = new Map(people.map((p) => [p.id, p]));

  // year -> (personId -> count)
  const perYear = new Map<number, Map<string, number>>();
  for (const row of rows) {
    if (!Number.isFinite(row.occurredAt)) continue;
    if (!byId.has(row.personId)) continue;
    const year = yearOf(row.occurredAt);
    let counts = perYear.get(year);
    if (!counts) {
      counts = new Map<string, number>();
      perYear.set(year, counts);
    }
    counts.set(row.personId, (counts.get(row.personId) ?? 0) + 1);
  }

  const years = [...perYear.keys()].sort((a, b) => b - a);

  return years.map((year) => {
    const counts = perYear.get(year)!;
    const friends: FriendYearCount[] = [...counts.entries()]
      .map(([personId, count]) => ({ person: byId.get(personId)!, count }))
      .sort(
        (a, b) =>
          b.count - a.count ||
          a.person.name.localeCompare(b.person.name) ||
          a.person.id.localeCompare(b.person.id),
      )
      .slice(0, limit);
    return { year, friends };
  });
}
