/**
 * The dynamic circle registry — pure model + helpers, no I/O.
 *
 * Circles used to be a fixed enum (`inner … network`). They are now a runtime
 * registry: the built-in five plus any circle the user adds. This module owns
 * the shape (`CircleDef`), the built-in seed data, and the pure ordering /
 * neighbour / ranking helpers every consumer (pager, pickers, rhythm) reads.
 * The database-backed source of truth lives in `@/data/circles`; the reactive,
 * theme-resolved views live in `@/hooks/use-theme`.
 */

import { CIRCLE_QUOTA } from './circle-sort';

/**
 * A single circle in the registry. `position` orders circles on the
 * closest → most-distant axis. Built-ins leave `color`/`tint` unset and follow
 * the active named ring palette (Earthtone / Bright); user-added circles store
 * a concrete `color` (and a derived/stored `tint`) that is theme-independent.
 */
export type CircleDef = {
  /** stable key stored in `people.circle` */
  key: string;
  label: string;
  shortLabel: string;
  /** order on the closest → most-distant axis (ascending) */
  position: number;
  /** stored ring color for user circles; undefined for built-ins (theme-driven) */
  color?: string;
  /** stored pale wash for user circles; undefined derives it from `color`/theme */
  tint?: string;
  /** days between reach-outs; 0 = never (no nudges) */
  cadenceDays: number;
  /** optional soft cap surfaced in pickers */
  softLimit?: number;
  isBuiltin: boolean;
  /** the unsorted, terminal "Network" group: always sits last, no cadence */
  isTerminal: boolean;
};

/** The built-in circle keys, closest → most distant. */
export const BUILTIN_CIRCLE_ORDER = [
  'inner',
  'close',
  'friends',
  'acquaintances',
  'network',
] as const;

/**
 * The built-in five, preserving the historical labels, order, and default
 * cadences (Inner weekly … Acquaintances yearly, Network never). Colors are
 * theme-driven, so they are intentionally omitted here.
 *
 * `softLimit` here is display-only UI copy (the "up to N" target label in
 * pickers). For the three ranked rings it reads straight from `CIRCLE_QUOTA`
 * (the real cumulative caps in `circle-sort.ts`) so the copy can never drift
 * from the actual assignment behavior. `inner` (a manual-only ring outside the
 * quota) and `network` (the unbounded remainder) are not part of that ranked
 * target sequence, so their labels keep their own standalone values.
 */
export const BUILTIN_CIRCLES: readonly CircleDef[] = [
  { key: 'inner', label: 'Inner', shortLabel: 'Inner', position: 0, cadenceDays: 7, softLimit: 5, isBuiltin: true, isTerminal: false },
  { key: 'close', label: 'Close', shortLabel: 'Close', position: 1, cadenceDays: 30, softLimit: CIRCLE_QUOTA.close, isBuiltin: true, isTerminal: false },
  { key: 'friends', label: 'Friends', shortLabel: 'Friends', position: 2, cadenceDays: 90, softLimit: CIRCLE_QUOTA.friends, isBuiltin: true, isTerminal: false },
  { key: 'acquaintances', label: 'Acquaintances', shortLabel: 'Acquaintance', position: 3, cadenceDays: 365, softLimit: CIRCLE_QUOTA.acquaintances, isBuiltin: true, isTerminal: false },
  { key: 'network', label: 'Network', shortLabel: 'Network', position: 4, cadenceDays: 0, softLimit: 1500, isBuiltin: true, isTerminal: true },
];

/** The innermost circle key — the closest ring. */
export const INNER_CIRCLE_KEY = 'inner';

/** The special terminal (unsorted) circle key. */
export const TERMINAL_CIRCLE_KEY = 'network';

/** The special intake circle key — newly-added device contacts land here. */
export const INTAKE_CIRCLE_KEY = 'new';

/**
 * The intake ("New Friends") circle: a special built-in that holds newly-added
 * device contacts until the user files them into a ring. Pinned FIRST (leftmost)
 * and, like the terminal group, kept out of the reorderable rings. Seeded via
 * `ensureIntakeCircle` (see `@/data/circles`) — not the initial built-in seed —
 * so existing installs pick it up (and get the label reconciled)
 * non-destructively on upgrade. The KEY stays `'new'`; only the human-readable
 * title changed. The compact `shortLabel` stays "New" for space-constrained UI.
 */
export const INTAKE_CIRCLE: CircleDef = {
  key: INTAKE_CIRCLE_KEY,
  label: 'New Friends',
  shortLabel: 'New',
  position: -1,
  cadenceDays: 0,
  isBuiltin: true,
  isTerminal: false,
};

/**
 * The timestamp the "Added N days ago" card label should read for a PLACEHOLDER
 * (non-real-contact) person. For someone in the intake ("New") circle this is when
 * they ENTERED intake (`enteredNewAt`) — so a contact re-filed into intake reads its
 * time-in-intake rather than its original import age — falling back to the add date
 * when the intake-entry stamp is missing (legacy rows). People in any other circle
 * always keep their true add date. Pure; both the web board and the native card read
 * it so the label stays consistent across surfaces.
 */
export function addedLabelTimestamp(p: {
  circle: string;
  enteredNewAt?: number | null;
  createdAt?: number | null;
  lastContactAt: number;
}): number {
  const added = p.createdAt ?? p.lastContactAt;
  return p.circle === INTAKE_CIRCLE_KEY ? p.enteredNewAt ?? added : added;
}

/**
 * Sort circles on the closest → most-distant axis: by `position`, with the
 * intake ("New") circle forced first and any terminal ("Network") circle forced
 * last so the intake inbox always anchors the front and the unsorted inbox the
 * end, even if a stored position is stale. Returns a new array; input is not
 * mutated.
 */
export function sortCircles(defs: readonly CircleDef[]): CircleDef[] {
  return [...defs].sort((a, b) => {
    const ra = a.key === INTAKE_CIRCLE_KEY ? -1 : a.isTerminal ? 1 : 0;
    const rb = b.key === INTAKE_CIRCLE_KEY ? -1 : b.isTerminal ? 1 : 0;
    if (ra !== rb) return ra - rb;
    if (a.position !== b.position) return a.position - b.position;
    return a.key.localeCompare(b.key);
  });
}

/** Ordered keys, closest → most distant (terminal last). */
export function orderedKeys(defs: readonly CircleDef[]): string[] {
  return sortCircles(defs).map((d) => d.key);
}

/**
 * Filter an ordered key list down to the circles that should be VISIBLE as
 * pages. The intake ("New") circle is only shown while it has ≥1 member; every
 * other circle is always visible. Order is otherwise preserved, so intake — when
 * shown — stays pinned first. Pure so the pager's show/hide rule is unit-tested.
 */
export function visibleCircleOrder(
  orderedKeys: readonly string[],
  counts: Record<string, number>,
): string[] {
  return orderedKeys.filter((k) => k !== INTAKE_CIRCLE_KEY || (counts[k] ?? 0) > 0);
}

/**
 * Whether two visible-page orders name the same circles in the same sequence.
 *
 * Both surfaces rebuild their order from live data (`visibleCircleOrder` on the pager, the
 * board's `effectiveOrder`), so a sync that only rewrites ROW data still yields a brand-new
 * array with identical contents. Their realign effects key off that array, and re-snapping
 * the viewport when nothing actually reordered can only undo a scroll/swipe that is still in
 * flight — so both use this to skip the realign outright. Compared by KEY and position, never
 * by identity or `position`, matching how the rest of the active-ring machinery works.
 */
export function sameCircleOrder(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((key, i) => key === b[i]);
}

/**
 * The non-terminal ring circles (everything the user can be "filed" into as a
 * ring). Excludes both the terminal ("Network") group and the intake ("New")
 * circle, so add/reorder/insert logic only ever sees the true rings.
 */
export function ringCircles(defs: readonly CircleDef[]): CircleDef[] {
  return sortCircles(defs).filter((d) => !d.isTerminal && d.key !== INTAKE_CIRCLE_KEY);
}

/**
 * The neighbouring circle key one step in a direction along the ordered axis,
 * or null at the end. `closer` = one step inward (left), `distant` = one step
 * outward (right).
 */
export function neighborKey(
  keys: readonly string[],
  key: string,
  direction: 'closer' | 'distant',
): string | null {
  const i = keys.indexOf(key);
  if (i === -1) return null;
  const j = direction === 'closer' ? i - 1 : i + 1;
  return j >= 0 && j < keys.length ? keys[j]! : null;
}

/**
 * The circle `steps` away from `fromKey` along the ordered axis, clamped to the
 * ends. Negative steps move closer (inward / left); positive move more distant
 * (outward / right). Returns `fromKey` when it isn't in the list. Drives the
 * multi-part far-swipe: a longer drag maps to more steps, capped at the ends.
 */
export function circleAtDistance(
  keys: readonly string[],
  fromKey: string,
  steps: number,
): string {
  const i = keys.indexOf(fromKey);
  if (i === -1) return fromKey;
  const j = Math.max(0, Math.min(keys.length - 1, i + steps));
  return keys[j]!;
}

/**
 * Horizontal travel (px) before a card-swipe release commits a move — the first
 * circle step. Shared by the live contact-card gesture and the guided-tour demo
 * card so both use the exact same commit geometry.
 */
export const COMMIT_THRESHOLD = 10;

/**
 * Extra travel (px) for EACH circle beyond the first in a multi-part far-swipe:
 * the first circle commits at `COMMIT_THRESHOLD`, then +`FAR_SWIPE_BAND` per
 * further circle. Shared by the live gesture and the tour demo card.
 */
export const FAR_SWIPE_BAND = 30;

/**
 * Larger swipe-band geometry for the Insights sliders (Birthdays, Top friends,
 * Drifting). Those flat rows aren't packed into the tightly-tuned Circles pager,
 * so the tiny Circles thresholds (10 / 30) crossed circles far too easily there.
 * These make each circle step take a clearly longer, more deliberate drag while
 * leaving the Circles tab's own carefully-tuned values untouched — the Insights
 * surfaces pass these into `useCircleSwipeMove`; Circles passes nothing. Tuned to
 * roughly the midpoint between the Circles values and the original (48 / 84)
 * Insights band, which users found reached too far.
 */
export const INSIGHTS_COMMIT_THRESHOLD = 28;
export const INSIGHTS_FAR_SWIPE_BAND = 56;

/**
 * How many circle steps a horizontal drag of `absDx` px selects for the
 * multi-part far-swipe. The FIRST step costs `firstPx` (a deliberate commit
 * threshold so a small nudge doesn't move anyone); each ADDITIONAL step costs
 * the smaller `stepPx`, so reaching a distant circle doesn't require an
 * unreasonably long slide across the screen. Returns 0 below the threshold.
 * Worklet-safe (used directly inside the pan gesture on the UI thread).
 */
export function farSwipeSteps(absDx: number, firstPx: number, stepPx: number): number {
  'worklet';
  if (absDx < firstPx) return 0;
  if (stepPx <= 0) return 1;
  return 1 + Math.floor((absDx - firstPx) / stepPx);
}

/**
 * The progressive far-swipe targets for a card in `fromKey`, split by direction:
 * `rightTargets[k]` is the circle k+1 steps MORE DISTANT (outward), and
 * `leftTargets[k]` the circle k+1 steps CLOSER (inward). A longer horizontal
 * drag selects a deeper index, so a single swipe can reach circles beyond the
 * immediate neighbour. Empty on the side with no room (or when `fromKey` isn't
 * in the list). Pure so both the Circles card and the birthdays row derive the
 * exact same reachable targets from one implementation.
 */
export function farSwipeTargets<K extends string>(
  orderKeys: readonly K[],
  fromKey: K,
): { rightTargets: K[]; leftTargets: K[] } {
  const i = orderKeys.indexOf(fromKey);
  if (i === -1) return { rightTargets: [], leftTargets: [] };
  return {
    rightTargets: orderKeys.slice(i + 1),
    leftTargets: orderKeys.slice(0, i).reverse(),
  };
}

/** A key → order-index rank map (closest = 0), for urgency/diversity ordering. */
export function circleRank(keys: readonly string[]): Record<string, number> {
  const rank: Record<string, number> = {};
  keys.forEach((k, i) => {
    rank[k] = i;
  });
  return rank;
}

/**
 * Next sequential position for a brand-new circle placed just before the
 * terminal group (so it lands as the most-distant *ring*). Callers that need a
 * specific slot re-sequence positions with `resequence` instead.
 */
export function nextRingPosition(defs: readonly CircleDef[]): number {
  const rings = ringCircles(defs);
  return rings.length ? (rings[rings.length - 1]!.position ?? 0) + 1 : 0;
}

/**
 * Re-sequence positions so the ordered ring circles get 0..n-1 and the terminal
 * circle sits just after them. Used after inserting a new circle at an arbitrary
 * slot so stored positions stay dense and consistent. Returns new defs.
 */
export function resequence(defs: readonly CircleDef[]): CircleDef[] {
  const sorted = sortCircles(defs);
  return sorted.map((d, i) => ({ ...d, position: i }));
}

/**
 * Insert a new circle into the ordered list `afterKey` (null = innermost, at the
 * very front), keeping the terminal circle last, and return re-sequenced defs.
 */
export function insertCircle(
  defs: readonly CircleDef[],
  def: CircleDef,
  afterKey: string | null,
): CircleDef[] {
  const rings = ringCircles(defs);
  const terminals = sortCircles(defs).filter((d) => d.isTerminal);
  let index = afterKey === null ? 0 : rings.findIndex((d) => d.key === afterKey) + 1;
  if (index < 0) index = rings.length;
  const nextRings = [...rings];
  nextRings.splice(index, 0, def);
  // Assign positions by final array order (rings first, terminal last) — don't
  // route through `resequence`, whose sort would use the new def's stale
  // position and could reorder it against a same-position built-in.
  return [...nextRings, ...terminals].map((d, i) => ({ ...d, position: i }));
}

/**
 * Reorder the ring circles to match `orderedRingKeys` (closest → most distant),
 * keeping the terminal circle pinned last, and return re-sequenced defs (dense
 * 0..n positions). Ring keys not named in `orderedRingKeys` are appended in
 * their current order, and unknown keys are ignored, so a partial or stale list
 * still yields a complete, consistent registry. Drives drag-to-sort, which can
 * move a circle to an arbitrary slot (not just an adjacent swap).
 */
export function setRingOrder(
  defs: readonly CircleDef[],
  orderedRingKeys: readonly string[],
): CircleDef[] {
  const rings = ringCircles(defs);
  const terminals = sortCircles(defs).filter((d) => d.isTerminal);
  const byKey = new Map(rings.map((d) => [d.key, d]));
  const nextRings: CircleDef[] = [];
  const seen = new Set<string>();
  for (const key of orderedRingKeys) {
    const def = byKey.get(key);
    if (def && !seen.has(key)) {
      nextRings.push(def);
      seen.add(key);
    }
  }
  // Append any ring not named in the incoming order, preserving current order,
  // so a partial list can never drop a circle.
  for (const def of rings) {
    if (!seen.has(def.key)) nextRings.push(def);
  }
  return [...nextRings, ...terminals].map((d, i) => ({ ...d, position: i }));
}

/** Preset ring colors offered when adding a new circle (color + pale tint). */
export const CIRCLE_COLOR_PRESETS: readonly { color: string; tint: string }[] = [
  { color: '#C0714B', tint: '#EFD9CB' },
  { color: '#E23B3B', tint: '#F8D9D9' },
  { color: '#E8842B', tint: '#FBE3CC' },
  { color: '#C6A93B', tint: '#F1E8C6' },
  { color: '#3E9B54', tint: '#D4ECD6' },
  { color: '#1FA6A0', tint: '#CDECEA' },
  { color: '#2F6FE0', tint: '#D7E2F8' },
  { color: '#6E56C8', tint: '#E0D9F5' },
  { color: '#B14F9E', tint: '#F0D8EC' },
];

/** Parse `#rrggbb` into [r,g,b]; returns null for anything unparseable. */
function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * A pale wash derived from a ring color by mixing it heavily toward white —
 * used as the soft pill/background `tint` for a user-added circle that didn't
 * supply one. Falls back to the input when it can't be parsed.
 */
export function deriveTint(color: string, mix = 0.82): string {
  const rgb = parseHex(color);
  if (!rgb) return color;
  const blend = rgb.map((c) => Math.round(c + (255 - c) * mix));
  return `#${blend.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * A translucent `rgba()` form of a `#rrggbb` color at `alpha` (0..1). Unlike
 * `deriveTint` (which blends toward white and reads bright on dark backgrounds),
 * this overlays the raw color at low opacity so it adapts to whatever base
 * palette sits behind it — subtle in both light and dark themes. Falls back to
 * the input when it can't be parsed.
 */
export function withAlpha(color: string, alpha: number): string {
  const rgb = parseHex(color);
  if (!rgb) return color;
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`;
}

/**
 * Alpha-composite `over` onto opaque `base` at weight `t` (0..1) and return a
 * SOLID `#rrggbb` — i.e. the flattened result of painting `over` at opacity `t`
 * on top of `base`, with no residual transparency. Unlike `withAlpha` (which
 * leaves an `rgba()` wash whose faintness depends on whatever sits behind it),
 * this bakes the blend into an opaque color so it reads as a real filled tint.
 * Falls back to `over` when either input can't be parsed.
 */
export function mixHex(base: string, over: string, t: number): string {
  const a = parseHex(base);
  const b = parseHex(over);
  if (!a || !b) return over;
  const w = Math.max(0, Math.min(1, t));
  const blend = a.map((c, i) => Math.round(c + (b[i]! - c) * w));
  return `#${blend.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The SOLID overdue-card background for a circle: a real filled tint of the
 * circle's ring `color`, never a translucent wash. In light mode the saturated
 * ring color is baked ~a third of the way over the light surface, giving a
 * clearly-visible pastel that still carries dark ink text; in dark mode the same
 * ring color is baked over the dark surface, yielding a visibly tinted dark card
 * that keeps light text legible. Deliberately more saturated than the circle's
 * pale avatar `tint` token so the avatar disc still separates from the card.
 * Returns an opaque `#rrggbb`; shared by the native card and the web board so
 * both surfaces render the identical overdue tint.
 */
export const OVERDUE_TINT_MIX_LIGHT = 0.35;
export const OVERDUE_TINT_MIX_DARK = 0.34;
export function overdueCardTint(circleColor: string, surface: string, isDark: boolean): string {
  return mixHex(surface, circleColor, isDark ? OVERDUE_TINT_MIX_DARK : OVERDUE_TINT_MIX_LIGHT);
}

/** A URL/DB-safe stable key for a user-created circle. */
export function makeCircleKey(now: number = Date.now()): string {
  return `circle_${now}_${Math.random().toString(36).slice(2, 7)}`;
}

/** The person fields that decide whether a circle reference is orphaned. */
export type CircleMemberRef = {
  id: string;
  circle: string;
  /**
   * Present so callers can pass their person rows straight through. DELIBERATELY
   * NOT consulted by {@link orphanCirclePersonIds} — see its doc comment.
   */
  circleLocked?: number | null;
  circleUpdatedAt?: number | null;
};

/**
 * The ids of people who must be repointed to the terminal (Network) group because
 * the circle they sit in is genuinely gone. Pure so the "orphans get repointed"
 * guarantee is unit-testable, and shared by the two places that enforce it: the
 * device-sync apply (`applyMergedSnapshot`) and the startup heal
 * (`healOrphanedCircleMembers`). Deterministic: order follows `people`.
 *
 * A person is orphaned when their `circle` key is:
 *   - ABSENT from the registry entirely (the circle row is simply gone), or
 *   - present-but-TOMBSTONED with NO manual move (`circleUpdatedAt`) stamped AFTER
 *     the tombstone's `deletedAt`.
 *
 * A move stamped after the tombstone REVIVES the circle in `resolveCircleRegistry`,
 * so such a person is left alone and lands in a live circle — the two rules stay
 * consistent by keying off the same stamp.
 *
 * `circleLocked` is deliberately NOT an exemption. The lock protects a manual
 * placement from AUTO-SORTING; it cannot protect against the circle ceasing to
 * exist. A locked person in a deleted circle has nowhere valid to be, so leaving
 * them pinned to a dead key strands them off every board and keeps a tombstoned
 * circle looking referenced. They are repointed to Network like anyone else; the
 * lock itself (and their `circleUpdatedAt`) is preserved, so the next auto-sort
 * still won't move them.
 */
export function orphanCirclePersonIds(
  people: readonly CircleMemberRef[],
  circles: readonly { key: string; deletedAt: number | null }[],
): string[] {
  const deletedAtByKey = new Map(circles.map((c) => [c.key, c.deletedAt]));
  return people
    .filter((p) => {
      // Circle row is simply gone from the registry → genuinely orphaned.
      if (!deletedAtByKey.has(p.circle)) return true;
      const deletedAt = deletedAtByKey.get(p.circle) ?? null;
      // Live circle → keep the person where they are.
      if (deletedAt == null) return false;
      // A move stamped after the tombstone is a deliberate, newer placement that
      // revives the circle — never orphan it.
      if (p.circleUpdatedAt != null && p.circleUpdatedAt > deletedAt) return false;
      // Truly deleted circle with only stale referents → repoint to Network.
      return true;
    })
    .map((p) => p.id);
}
