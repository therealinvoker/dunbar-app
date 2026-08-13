import type { CircleKey } from '@/constants/theme';
import type { Cadence } from '@/data/types';
import { BUILTIN_CIRCLE_ORDER, circleRank, INTAKE_CIRCLE_KEY } from '@/lib/circles';

export const DAY_MS = 24 * 60 * 60 * 1000;

/** How many days each cadence allows between reach-outs. */
export const CADENCE_DAYS: Record<Cadence, number> = {
  Weekly: 7,
  Monthly: 30,
  Quarterly: 90,
  Yearly: 365,
};

/**
 * Closeness rank for a circle key, given the ordered circle keys (closest
 * first). Unknown keys sort last. Defaults to the built-in order so callers
 * without a dynamic registry (and existing tests) behave exactly as before.
 */
function rankOf(circle: CircleKey, rank: Record<string, number>): number {
  const r = rank[circle];
  return r === undefined ? Number.MAX_SAFE_INTEGER : r;
}

/**
 * A reach-out becomes a nudge once rhythm progress crosses this line; below the
 * approaching line a relationship is comfortably in rhythm.
 */
export const NUDGE_THRESHOLD = 0.85;
export const APPROACHING_THRESHOLD = 0.5;

export type RhythmInput = {
  circle: CircleKey;
  cadence: Cadence;
  /** whole days since the last logged touchpoint */
  lastContactDays: number;
  /**
   * User-configured days between reach-outs; the single source of truth when
   * present. `0` means "Never" (no reach-outs). Only `undefined` falls back to
   * the categorical cadence mapping.
   */
  intervalDays?: number;
  /**
   * Deterministic stagger fraction in [0,1) added to progress so a batch of
   * placeholder-anchored people (imported the same day) fan out across the
   * interval instead of all coming due together. 0/omitted for real anchors.
   */
  phase?: number;
};

export function cadenceToIntervalDays(cadence: Cadence): number {
  return CADENCE_DAYS[cadence];
}

/**
 * The effective reach-out interval: the user's custom value (including an
 * explicit `0` = Never), else the categorical cadence. `<= 0` means Never.
 */
export function rhythmIntervalDays(input: RhythmInput): number {
  return input.intervalDays !== undefined
    ? input.intervalDays
    : cadenceToIntervalDays(input.cadence);
}

/** Whole days between a past timestamp and now (never negative). */
export function daysSince(timestampMs: number, now: number = Date.now()): number {
  return Math.max(0, Math.floor((now - timestampMs) / DAY_MS));
}

/**
 * Cadence-normalized progress toward the next reach-out WITHOUT the deterministic
 * nudge-stagger `phase`: raw `lastContactDays / interval`, clamped at 0, with
 * "Never" (interval <= 0) pinned to 0. This is the phase-FREE basis for every
 * ELIGIBILITY / tier decision — "is this person due? overdue? cadence-satisfied?"
 * — mirroring the phase-free intent of `isOverdue`/`daysOverdue`.
 *
 * `phase` exists ONLY to fan out a same-day import batch's nudge ORDERING; it
 * must never decide WHETHER someone is due. Letting it leak into a due/overdue
 * threshold is what pushed a recently-added placeholder (e.g. 5 days into a
 * 90-day cadence, base 0.06) over the 0.85 nudge line purely by its id hash,
 * surfacing an "In rhythm" contact as a Today nudge. `rhythmProgress`
 * (phase-included) stays reserved for the SORT comparators, where the stagger
 * still rotates near-ties among genuinely-due people.
 */
export function rhythmProgressBase(input: RhythmInput): number {
  const interval = rhythmIntervalDays(input);
  if (interval <= 0) return 0; // Never ⇒ never due
  return Math.max(0, input.lastContactDays / interval);
}

/**
 * Raw progress toward the next reach-out. 0 = just connected, 1 = exactly due,
 * >1 = overdue. Not clamped, so it can be used for sorting urgency. Adds the
 * deterministic `phase` stagger on top of the phase-free {@link rhythmProgressBase}
 * — use this ONLY for ordering/tiebreaks, never for eligibility (see
 * `rhythmProgressBase`).
 */
export function rhythmProgress(input: RhythmInput): number {
  const interval = rhythmIntervalDays(input);
  if (interval <= 0) return 0; // Never ⇒ never due
  const phase = input.phase && input.phase > 0 ? input.phase : 0;
  return rhythmProgressBase(input) + phase;
}

/**
 * Progress clamped to 0..1 for bar rendering. Phase-FREE (built on
 * `rhythmProgressBase`) so the bar agrees with the phase-free status note
 * (`deriveNote`/`rhythmStatus`): a person shown "In rhythm" never renders a
 * near-full bar just because their id-hash stagger happened to be large.
 */
export function displayProgress(input: RhythmInput): number {
  return Math.min(1, rhythmProgressBase(input));
}

/**
 * Whether the reach-out interval has fully elapsed since the anchor — i.e.
 * genuinely past due. Deliberately phase-FREE: it compares raw elapsed days to
 * the interval and does NOT add the deterministic `phase` stagger that
 * `rhythmProgress` layers on for placeholder anchors. That stagger exists ONLY
 * to fan out nudge *ordering* for same-day import batches; letting it leak into
 * a truthful "overdue" boolean is what made two never-contacted people with
 * identical elapsed time (e.g. both "added 26 days ago" on a 90-day circle)
 * disagree — one tinted overdue, one not — purely by an id hash. Overdue iff
 * whole days since the anchor >= the effective interval; "Never" (interval <= 0)
 * is never overdue.
 */
export function isOverdue(input: RhythmInput): boolean {
  const interval = rhythmIntervalDays(input);
  if (interval <= 0) return false; // Never ⇒ never overdue
  return input.lastContactDays >= interval;
}

/**
 * Whether a live `Person` is OVERDUE on their circle's reach-out cadence — i.e.
 * last contacted (or, for a never-contacted person, ADDED) longer ago than that
 * circle's cadence interval. A thin, intent-named wrapper over `isOverdue` that
 * reads the fields the repository already stamps on every person: `intervalDays`
 * is the person's circle cadence (`cadenceDays[circle]`, see `rowToPerson`) and
 * `lastContactDays` is whole days since the anchor. For a never-contacted
 * placeholder the anchor is the import/add stamp (`lastContactAt ≈ createdAt`,
 * `contactAnchorReal = 0`), so "overdue" means "added longer ago than the
 * cadence" — a person added 26 days ago in a 90-day circle is NOT overdue,
 * while one added 100+ days ago is. People on a "Never" cadence (interval <= 0)
 * are never overdue. Phase-free (see `isOverdue`) so people with the same
 * effective data always agree. Used to tint an overdue card with its circle
 * color in the Circles view (native + web) without recomputing cadence anywhere.
 */
export function isPersonOverdue(person: {
  circle: CircleKey;
  cadence: Cadence;
  lastContactDays: number;
  intervalDays?: number;
}): boolean {
  return isOverdue(person);
}

/** Whole days a person is past due (0 when still in rhythm or Never). */
export function daysOverdue(input: RhythmInput): number {
  const interval = rhythmIntervalDays(input);
  if (interval <= 0) return 0; // Never ⇒ never overdue (guard against 0-interval)
  return Math.max(0, input.lastContactDays - interval);
}

export type RhythmStatus = 'in-rhythm' | 'approaching' | 'due' | 'overdue';

export function rhythmStatus(input: RhythmInput): RhythmStatus {
  // Status is an ELIGIBILITY decision (drives the card note + tone), so read the
  // phase-free base — never the id-hash stagger. This keeps "In rhythm / Coming
  // due / It's been a while" honest to the elapsed cadence, matching every other
  // eligibility gate below.
  const p = rhythmProgressBase(input);
  if (p >= 1) return 'overdue';
  if (p >= NUDGE_THRESHOLD) return 'due';
  if (p >= APPROACHING_THRESHOLD) return 'approaching';
  return 'in-rhythm';
}

/** A short status note + tone for cards, derived live from rhythm. */
export function deriveNote(input: RhythmInput): { note: string; tone: 'warm' | 'calm' } | null {
  switch (rhythmStatus(input)) {
    case 'overdue':
      return { note: "It's been a while", tone: 'warm' };
    case 'due':
      return { note: 'Coming due', tone: 'warm' };
    case 'approaching':
      return { note: 'On track', tone: 'calm' };
    default:
      return { note: 'In rhythm', tone: 'calm' };
  }
}

type Sortable = RhythmInput & { id: string };

/** Rhythm input plus whether the last-contact anchor is a REAL reach-out. */
type ContactAware = RhythmInput & { hasRealContact?: boolean };

/**
 * Progress delta below which two same-circle people are treated as a near-tie
 * and broken by a day-salted hash so the winner rotates across calendar days.
 */
const NEAR_TIE_EPSILON = 0.1;

/**
 * Whether a person is "cadence-satisfied" for the reconnect feed: they've had a
 * REAL reach-out AND are still comfortably in rhythm (progress below the
 * approaching line) — recently contacted, not due or coming due soon. A
 * never-contacted-yet person (placeholder anchor, `hasRealContact` false) is
 * never satisfied: they still await a first hello, so they belong up front with
 * the people who need attention. Pure; drives the feed's two-tier order.
 */
export function isCadenceSatisfied(input: ContactAware): boolean {
  if (!input.hasRealContact) return false;
  // Phase-free: the needs-attention vs cadence-satisfied tier split is an
  // eligibility decision, so the id-hash stagger must not flip a recently-added
  // person's tier. `rhythmProgress` (phase-included) stays only in the
  // within-tier ORDER comparator (see `selectReconnectFeed`).
  return rhythmProgressBase(input) < APPROACHING_THRESHOLD;
}

/**
 * Minimum closeness `score` for a high-signal "Never"-cadence person to be
 * blended into the reconnect feed despite having no reach-out cadence. Mirrors
 * the "friends" band of the closeness `SCORE_THRESHOLDS` in `repository.ts`
 * (>= 40): only genuinely strong relationships are surfaced as reconnect
 * candidates — never score-0 / low-signal noise. Kept here (not imported) so
 * this pure selection layer has no dependency back on the repository; keep the
 * two in sync if the "friends" band ever moves.
 */
export const SIGNAL_BLEND_MIN_SCORE = 40;

/**
 * Whether a person is a high-signal contact worth blending into the reconnect
 * feed even though their cadence is "Never" (interval <= 0) — e.g. someone the
 * quota sort parked on the no-cadence Network circle, or any custom "Never"
 * circle. Blended by SIGNAL (closeness `score`), NOT by the Network circle key:
 * under the rank/quota model "Network" is the LOWEST-ranked overflow, so keying
 * the blend on that circle would surface the wrong people (or nobody at all for
 * a book with < ~200 contacts, which has no Network circle). The intake ("new")
 * staging circle is always excluded — its members are triaged elsewhere.
 *
 * People with a real cadence (interval > 0) are already eligible on their own,
 * so this only ever ADDS otherwise-excluded "Never" people; it never reclassifies
 * a real-circle person out of their rhythm-based ordering.
 */
export function isSignalBlendCandidate(input: {
  circle: CircleKey;
  score?: number;
  intervalDays?: number;
  cadence?: Cadence;
}): boolean {
  if (input.circle === INTAKE_CIRCLE_KEY) return false;
  const interval =
    input.intervalDays !== undefined
      ? input.intervalDays
      : input.cadence !== undefined
        ? cadenceToIntervalDays(input.cadence)
        : 0;
  return interval <= 0 && (input.score ?? 0) >= SIGNAL_BLEND_MIN_SCORE;
}

/** Stable string hash → [0,1). Deterministic; used for day-salted near-tie breaks. */
export function hashUnit(key: string): number {
  let h = 2166136261; // FNV-1a
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

/**
 * Order people by how much they need a reach-out: closer circles first, then
 * most overdue. Used as the shared comparator for drifting (and as the fill
 * pass base for nudges, which layers day rotation on top).
 */
function byUrgency(a: Sortable, b: Sortable, rank: Record<string, number>): number {
  const rankDiff = rankOf(a.circle, rank) - rankOf(b.circle, rank);
  if (rankDiff !== 0) return rankDiff;
  return rhythmProgress(b) - rhythmProgress(a);
}

/**
 * Within one circle: higher progress wins, but near-ties (|Δ| < epsilon) break
 * via a day-salted hash so the same face doesn't monopolize every day.
 */
function byProgressWithDayRotation(a: Sortable, b: Sortable, dayKey: string): number {
  const progA = rhythmProgress(a);
  const progB = rhythmProgress(b);
  if (Math.abs(progA - progB) < NEAR_TIE_EPSILON) {
    return hashUnit(b.id + dayKey) - hashUnit(a.id + dayKey);
  }
  return progB - progA;
}

/** Urgency with same-circle near-tie day rotation (for nudge fill pass). */
function byUrgencyWithDay(
  a: Sortable,
  b: Sortable,
  dayKey: string,
  rank: Record<string, number>,
): number {
  const rankDiff = rankOf(a.circle, rank) - rankOf(b.circle, rank);
  if (rankDiff !== 0) return rankDiff;
  return byProgressWithDayRotation(a, b, dayKey);
}

export type SelectNudgesOptions = {
  /** Freeze "today" for tests; defaults to `new Date()`. */
  now?: Date;
  /** Explicit calendar day key; defaults to `now.toDateString()`. */
  dayKey?: string;
  /**
   * Circle keys ordered closest → most distant. Drives the diversity + urgency
   * ordering so custom circles slot in at their real position. Defaults to the
   * built-in five.
   */
  circleOrder?: readonly string[];
};

/**
 * The day's ~3 reach-out nudges: due-or-overdue people, diversified across
 * circles then filled by urgency. A Skip records a neutral touchpoint that
 * resets the rhythm anchor to now, so a skipped person naturally falls below
 * the nudge threshold (progress → 0) and drops out here until their own
 * cadence interval elapses again.
 *
 * Selection:
 *  1. Diversity — one most-urgent person per circle (inner→network) until
 *     `limit` or no more circles with due people.
 *  2. Fill — remaining slots from leftover due people by urgency (closer
 *     circle, then higher progress), excluding already picked ids.
 *  3. Near-tie rotation — within a circle, progress within 0.1 of each other
 *     breaks via a stable day-salted hash so #1 rotates across days.
 */
export function selectNudges<T extends Sortable>(
  people: T[],
  limit = 3,
  options?: SelectNudgesOptions,
): T[] {
  const dayKey =
    options?.dayKey ?? (options?.now ?? new Date()).toDateString();
  const order = options?.circleOrder ?? BUILTIN_CIRCLE_ORDER;
  const rank = circleRank(order);
  // Eligibility is phase-FREE: a person is "due" only once the elapsed cadence
  // itself crosses the threshold, so the deterministic id-hash `phase` (a nudge-
  // ordering stagger) can no longer push a recently-added placeholder — e.g. 5
  // days into a 90-day Friends cadence (base 0.06) — over the 0.85 line and into
  // Today. The phase-aware `rhythmProgress` is used only in the ordering
  // comparators below, so same-day due placeholders still fan out in a stable
  // staggered order.
  const due = people.filter((p) => rhythmProgressBase(p) >= NUDGE_THRESHOLD);
  const picked: T[] = [];
  const pickedIds = new Set<string>();

  // Diversity pass: one most-urgent person per circle, closest first.
  for (const circle of order) {
    if (picked.length >= limit) break;
    const candidates = due.filter((p) => p.circle === circle && !pickedIds.has(p.id));
    if (candidates.length === 0) continue;
    candidates.sort((a, b) => byProgressWithDayRotation(a, b, dayKey));
    const best = candidates[0]!;
    picked.push(best);
    pickedIds.add(best.id);
  }

  // Fill pass: remaining slots by pure urgency (with near-tie day rotation).
  if (picked.length < limit) {
    const remaining = due
      .filter((p) => !pickedIds.has(p.id))
      .sort((a, b) => byUrgencyWithDay(a, b, dayKey, rank));
    for (const person of remaining) {
      if (picked.length >= limit) break;
      picked.push(person);
      pickedIds.add(person.id);
    }
  }

  return picked;
}

/**
 * The single source of truth behind BOTH Today's rhythm section and the daily
 * notification, so their counts can never diverge:
 *  - `due`: the day's rhythm nudges — exactly `selectNudges` (the small "due
 *    today" set that renders BEFORE the caught-up card, e.g. 3), NOT the full
 *    drifting backlog (which is what wrongly produced "33").
 *  - `fallback`: when NOBODY is due, the single top high-signal reconnect person
 *    — the first `isSignalBlendCandidate` in `selectReconnectFeed` order (the
 *    high-signal intersection tier), deterministic by score. Null when there's
 *    no such candidate. The notification names + deep-links to this person.
 * Pure so both the repository (Today + notifications) and tests share it.
 */
export function selectDailyNudgeTargets<
  T extends Sortable & { hasRealContact?: boolean; score?: number },
>(people: T[], options?: SelectNudgesOptions): { due: T[]; fallback: T | null } {
  const due = selectNudges(people, 3, options);
  if (due.length > 0) return { due, fallback: null };
  const fallback = selectReconnectFeed(people).find((p) => isSignalBlendCandidate(p)) ?? null;
  return { due: [], fallback };
}

/** "Also worth a hello" — approaching due but not yet a nudge. */
export function selectAlsoThisWeek<T extends Sortable>(
  people: T[],
  excludeIds: Iterable<string> = [],
  limit = 4,
): T[] {
  const exclude = new Set(excludeIds);
  return people
    .filter((p) => {
      // Phase-free band membership (eligibility); phase stays only in the sort.
      const prog = rhythmProgressBase(p);
      return prog >= APPROACHING_THRESHOLD && prog < NUDGE_THRESHOLD && !exclude.has(p.id);
    })
    .sort((a, b) => rhythmProgress(b) - rhythmProgress(a))
    .slice(0, limit);
}

/**
 * The full "reconnect feed" order for the Today deck once daily nudges are done.
 * Two tiers, so the people who actually need attention lead and the ones already
 * handled sink to the back:
 *
 *  1. NEEDS ATTENTION (front) — overdue, due/coming-due-soon, or never contacted
 *     yet. Ordered most-overdue first (highest rhythm progress), then
 *     longest-since-contact, then a stable id tiebreak.
 *  2. SIGNAL BLEND (middle) — high-score people on a "Never" cadence (interval 0),
 *     e.g. parked on the Network circle (see `isSignalBlendCandidate`). They have
 *     no cadence, so they'd otherwise never surface in Today at all; we let the
 *     high-signal ones back in as reconnect candidates and, having no rhythm,
 *     order them by closeness `score` (higher = higher priority). Placed AFTER
 *     needs-attention and BEFORE cadence-satisfied so a batch of
 *     strong-but-uncategorized people never buries a genuinely-due friend nor
 *     gets buried under just-handled ones.
 *  3. CADENCE-SATISFIED (end) — a real reach-out AND comfortably in rhythm (see
 *     `isCadenceSatisfied`); e.g. "contacted yesterday" on a weekly/monthly
 *     cadence. Same within-tier order, so the ones CLOSEST to coming due lead and
 *     the just-contacted trail.
 *
 * People set to "Never" (interval <= 0) are omitted UNLESS they're a high-signal
 * blend candidate (tier 2 above); `excludeIds` (today's nudges + anyone already
 * actioned/shown) are always omitted. A skipped person isn't special-cased:
 * their reset anchor drops them into the cadence-satisfied tier (recently
 * "handled", in rhythm) so they sink to the back until due again. Nobody is
 * filtered by satisfaction — a satisfied friend still appears, just at the back.
 *
 * ALWAYS-SURFACE FALLBACK: if NOBODY qualifies through the tiers above (e.g. an
 * install still stranded with every contact unsorted on the "Never"-cadence
 * Network circle, which is exactly what emptied the Today feed), fall back to the
 * top-ranked, not-recently-contacted people by closeness `score` so Today is
 * never empty while contacts exist — rather than only strictly-due people. The
 * intake ("new") staging circle is still excluded. Pure + totally ordered so the
 * screen can page through it lazily instead of materializing a card per contact.
 */
export function selectReconnectFeed<
  T extends Sortable & { hasRealContact?: boolean; score?: number },
>(people: T[], excludeIds: Iterable<string> = []): T[] {
  const exclude = new Set(excludeIds);
  const visible = people.filter((p) => !exclude.has(p.id));
  const eligible = visible.filter(
    // Real-cadence people (interval > 0) are always eligible; "Never"-cadence
    // people only when they're a high-signal blend candidate.
    (p) => rhythmIntervalDays(p) > 0 || isSignalBlendCandidate(p),
  );

  if (eligible.length === 0) {
    // Nothing crosses the cadence/blend bar — surface a sensible set anyway so
    // Today isn't empty while people exist: top-ranked by score, longest-since-
    // contact next, excluding the intake staging circle.
    return visible
      .filter((p) => p.circle !== INTAKE_CIRCLE_KEY)
      .sort((a, b) => {
        const scoreDiff = (b.score ?? 0) - (a.score ?? 0);
        if (scoreDiff !== 0) return scoreDiff;
        const contactDiff = b.lastContactDays - a.lastContactDays;
        if (contactDiff !== 0) return contactDiff;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
  }

  return eligible.sort((a, b) => {
    // Three-tier split: needs-attention (0) → signal blend (1) →
    // cadence-satisfied (2). Lower tier sorts first.
    const tierDiff = reconnectTier(a) - reconnectTier(b);
    if (tierDiff !== 0) return tierDiff;
    // Signal blend tier has no cadence: order purely by closeness score
    // (higher first), then a stable id tiebreak.
    if (isSignalBlendCandidate(a) && isSignalBlendCandidate(b)) {
      const scoreDiff = (b.score ?? 0) - (a.score ?? 0);
      if (scoreDiff !== 0) return scoreDiff;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    }
    // Cadence tiers: most-overdue first, then longest-since-contact, then id.
    const progDiff = rhythmProgress(b) - rhythmProgress(a);
    if (progDiff !== 0) return progDiff;
    const contactDiff = b.lastContactDays - a.lastContactDays;
    if (contactDiff !== 0) return contactDiff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * Reconnect-feed tier for the three-tier sort: needs-attention (0), high-signal
 * blend (1), then cadence-satisfied (2). Blend candidates are their own middle
 * tier — they have no cadence, so neither the overdue front nor the in-rhythm
 * back describes them.
 */
function reconnectTier<T extends Sortable & { hasRealContact?: boolean; score?: number }>(
  p: T,
): number {
  if (isSignalBlendCandidate(p)) return 1;
  return isCadenceSatisfied(p) ? 2 : 0;
}

/** A live person shape the feed-eligibility filter needs (rhythm + blend fields). */
export type FeedEligible = RhythmInput & { score?: number };

/** Whether a live person still clears the feed's cadence/blend bar on their own. */
function clearsFeedBar(p: FeedEligible): boolean {
  return rhythmIntervalDays(p) > 0 || isSignalBlendCandidate(p);
}

/**
 * The ids to actually SHOW in the reconnect feed, given the frozen reconnect
 * ORDER (`order`), a LIVE lookup for each id, and the three exclusion sets the
 * Today deck maintains (today's nudges, session-actioned, and the already-
 * reached-today baseline). Kept pure + here (not inline in `today.tsx`) so the
 * "feed can never sit empty while eligible people exist" contract is unit-tested.
 *
 * Two safeguards keep the feed populated for a healthy, populated book:
 *
 *  1. STRANDED-FALLBACK ORDER — when NOBODY in the frozen order clears the
 *     cadence/blend bar (an install still stranded with everyone on the "Never"
 *     Network circle), the per-person cadence check is bypassed so the feed
 *     trusts the always-surface fallback order wholesale rather than re-emptying
 *     the very set that exists to fill it.
 *  2. BASELINE-RELAX — the "already reached out today" baseline is subtracted so
 *     just-contacted people don't clutter the feed, but if that exclusion alone
 *     drains the feed to empty (e.g. a diligent user who reached out to everyone
 *     in their real circles today, atop a low-signal Network overflow), it is
 *     relaxed so the feed still surfaces reconnect candidates. Callers must still
 *     suppress the success celebration for baseline people (they were reached
 *     before this session), which `today.tsx` does independently.
 *
 * `today's nudges` and `session-actioned` are ALWAYS excluded (they belong to
 * the daily run / were just handled), never relaxed.
 */
export function selectFeedEligibleIds<T extends FeedEligible>(
  order: readonly string[],
  liveById: ReadonlyMap<string, T>,
  excludeDaily: ReadonlySet<string>,
  excludeActioned: ReadonlySet<string>,
  excludeBaseline: ReadonlySet<string>,
): string[] {
  if (order.length === 0) return [];
  const feedFallback = !order.some((id) => {
    const live = liveById.get(id);
    return !!live && clearsFeedBar(live);
  });
  const pick = (applyBaseline: boolean): string[] =>
    order.filter((id) => {
      const live = liveById.get(id);
      return (
        !excludeDaily.has(id) &&
        !excludeActioned.has(id) &&
        (!applyBaseline || !excludeBaseline.has(id)) &&
        !!live &&
        (feedFallback || clearsFeedBar(live))
      );
    });
  const strict = pick(true);
  return strict.length > 0 ? strict : pick(false);
}

/**
 * Whether a relationship has drifted — due or overdue for a reach-out. The
 * single shared definition behind both the drifting COUNT and the drifting
 * LIST, so the Insights stat and the list it opens can never disagree. A Skip
 * resets the rhythm anchor (progress → 0), so a skipped person is naturally not
 * drifting everywhere this is surfaced — the drifting list, its count, and the
 * daily notification name-drop (`listDrifting`) — until their cadence elapses.
 */
export function isDrifting(input: RhythmInput): boolean {
  // Phase-free "due or overdue" (eligibility), so the drifting list, its count,
  // and the daily notification name-drop can't include a recently-added
  // placeholder floated over the line by its id-hash stagger. Matches the
  // nudge `due` gate and `isOverdue`; phase stays only in the ORDER comparators.
  return rhythmProgressBase(input) >= NUDGE_THRESHOLD;
}

/**
 * Everyone who is drifting (due or overdue), most-urgent first — the full set
 * the Insights "drifting" count reflects, ordered like the daily nudges
 * (closest circle first, then most overdue).
 */
export function selectDrifting<T extends Sortable>(
  people: T[],
  circleOrder: readonly string[] = BUILTIN_CIRCLE_ORDER,
): T[] {
  const rank = circleRank(circleOrder);
  return people.filter((p) => isDrifting(p)).sort((a, b) => byUrgency(a, b, rank));
}

/** Count of relationships that are due or overdue (drifting away). */
export function driftingCount(people: RhythmInput[]): number {
  return people.filter((p) => isDrifting(p)).length;
}
