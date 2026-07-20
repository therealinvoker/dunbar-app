/**
 * Rank-based, fixed-capacity circle assignment.
 *
 * The closeness score is only a RANKING KEY here, never a cutoff. Every unlocked
 * contact is ranked by score (highest = closest) and filled into the four real
 * layers by cumulative quota:
 *
 *   Close         → top `close` unlocked                (default 20)
 *   Friends       → next up to cumulative `friends`     (default 50, i.e. ranks 21–50)
 *   Acquaintances → next up to cumulative `acquaintances` (default 200, ranks 51–200)
 *   Network       → every remaining unlocked contact
 *
 * Locked people (`circleLocked`) and RESERVED circles (the manual-only Inner ring
 * and the intake "New Friends" staging circle) are EXCLUDED from the ranking pool:
 * they are never moved and never consume a quota slot. The 20/50/200 quotas are
 * filled entirely from the unlocked pool, on top of wherever locked/reserved
 * people already sit. Because it's a full re-sort, an unlocked person can move UP
 * or DOWN a layer on every run as their rank shifts.
 *
 * Pure + deterministic: ties (equal scores) break by name then id, so repeated
 * runs on the same data always produce the same layering.
 */

import type { CircleKey } from '@/constants/theme';

/** Cumulative caps for the three ranked layers (Network takes the remainder). */
export type CircleQuota = {
  close: number;
  friends: number;
  acquaintances: number;
};

/**
 * The locked, tunable quotas: Close = top 20, Friends = cumulative 50,
 * Acquaintances = cumulative 200. Kept as a named constant so the caps are easy
 * to adjust in one place.
 */
export const CIRCLE_QUOTA: CircleQuota = {
  close: 20,
  friends: 50,
  acquaintances: 200,
};

/**
 * Circle keys that never enter the ranking pool and are never reassigned by the
 * quota sort: the innermost `inner` ring (a manual-only choice) and the intake
 * `new` ("New Friends") staging circle (freshly-added people awaiting triage /
 * the 7-day age-out). Preserving these keeps the existing intake behavior intact.
 */
export const QUOTA_RESERVED_CIRCLES: readonly CircleKey[] = ['inner', 'new'];

/** The minimal person shape the quota sort needs. */
export type QuotaPerson = {
  id: string;
  /** unified closeness score — used purely as the ranking key */
  score: number;
  /** true when the user pinned this person's circle; excluded + never moved */
  circleLocked: boolean;
  /** the person's current circle key (used to honor reserved circles) */
  circle: CircleKey;
  /** optional display name — only used as a stable tie-break after score */
  name?: string;
};

/**
 * Compute the target circle for every UNLOCKED, non-reserved person by rank/quota.
 *
 * Returns a `Map<personId, CircleKey>` containing ONLY the people the quota sort
 * is responsible for (unlocked and not in a reserved circle). Locked and reserved
 * people are intentionally absent from the map — callers must leave them exactly
 * where they are.
 */
export function assignCirclesByQuota(
  people: readonly QuotaPerson[],
  quota: CircleQuota = CIRCLE_QUOTA,
  reserved: readonly CircleKey[] = QUOTA_RESERVED_CIRCLES,
): Map<string, CircleKey> {
  const reservedSet = new Set(reserved);
  const pool = people.filter((p) => !p.circleLocked && !reservedSet.has(p.circle));

  // Score DESC, then a deterministic tie-break (name ASC, then id ASC) so the
  // layering is stable across runs regardless of the input order.
  const ranked = [...pool].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const an = a.name ?? '';
    const bn = b.name ?? '';
    if (an !== bn) return an < bn ? -1 : 1;
    if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    return 0;
  });

  const result = new Map<string, CircleKey>();
  ranked.forEach((p, index) => {
    const rank = index + 1; // 1-based cumulative rank
    let circle: CircleKey;
    if (rank <= quota.close) circle = 'close';
    else if (rank <= quota.friends) circle = 'friends';
    else if (rank <= quota.acquaintances) circle = 'acquaintances';
    else circle = 'network';
    result.set(p.id, circle);
  });
  return result;
}

/**
 * Whether the one-time foreground circle-sort rescue should run.
 *
 * It runs when the quota sort has never run on this install (`alreadySorted`
 * false) OR — crucially — even if the one-time flag was ALREADY set (possibly
 * prematurely, e.g. an early first-import sort, or people that later aged out of
 * the intake circle into Network), whenever a stranded state is DETECTABLE:
 * there ARE people the quota sort is responsible for (the unlocked, non-reserved
 * pool) yet every one of them sits in the terminal "Network" circle — i.e.
 * nobody was placed into a real ranked ring, which is exactly what empties the
 * Today feed.
 *
 * `poolCircles` are the current circle keys of the QUOTA POOL ONLY (unlocked and
 * not in a reserved circle). A healthy quota-sorted install always has people in
 * real rings (ranks 1–20 → Close, etc.), so "every pool member in Network" can
 * only mean an unsorted/stranded install — never a re-shuffle of a healthy one.
 */
export function shouldRunCircleRescue(
  alreadySorted: boolean,
  poolCircles: readonly CircleKey[],
  terminalKey: CircleKey = 'network',
): boolean {
  if (poolCircles.length === 0) return false; // nobody for the quota sort to place
  if (!alreadySorted) return true; // never sorted → run the one-time rescue
  // Flag was set, but detect the stranded bad state: everyone still in Network.
  return poolCircles.every((c) => c === terminalKey);
}
