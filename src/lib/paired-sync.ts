/**
 * Paired call-home — the PURE decision layer (no DB, no network, no live peer).
 *
 * Given the dry-run merge a call-home computed (`computeDeviceMerge`), decide whether to do nothing,
 * silently auto-apply, or route the user to a review prompt — per the plan's §4 step 3 + §10
 * "minimal prompting" decision. Kept pure + injectable so it's unit-testable WITHOUT a live desktop:
 *
 *   - **Empty delta** → `noop` (silent).
 *   - **Un-paired / first run** → `full-preview` (the existing `import.tsx` summary/confirm).
 *   - **Paired + circle-structure conflicts** → `prompt-conflicts` (existing CircleConflictResolver /
 *     CircleStructureChoice).
 *   - **Paired + data-enrichment suggestions** (Assistant family/relationships) → `prompt-enrichment`
 *     (the existing review surface).
 *   - **Paired + otherwise** → `auto-apply` the unambiguous union silently.
 *
 * Also holds the ECHO/LOOP guard (§7): a "syncing in progress" flag so an apply/converge pass can't
 * re-trigger another outbound sync of the just-applied data.
 */

import type { CircleConflict, DbSnapshot } from './db-merge';

/** The action a call-home should take after its dry-run merge. */
export type SyncDecision =
  /** merged union equals local — nothing to do (silent) */
  | 'noop'
  /** un-paired or first run — show the FULL preview/confirm (reuse the import.tsx summary) */
  | 'full-preview'
  /** paired, non-empty, no human decision needed — commit the union silently */
  | 'auto-apply'
  /** paired + true circle-structure conflicts — route to CircleConflictResolver / CircleStructureChoice */
  | 'prompt-conflicts'
  /** paired + Assistant enrichment (family/relationships) — route to the existing review surface */
  | 'prompt-enrichment';

/** The signals the decision is a pure function of. */
export type SyncDecisionInput = {
  /** whether the phone remembers a paired desktop (drives silent auto-apply vs. full preview) */
  paired: boolean;
  /** whether the dry-run merge changes nothing locally (merged === local) */
  emptyDelta: boolean;
  /**
   * whether the merge surfaced a BLOCKING circle conflict that genuinely needs a human — i.e. the two
   * devices disagree AND the disagreement can't be auto-resolved to a single pinned side. A one-sided
   * move (exactly one device pinned the friend to a new circle) is NOT blocking: it auto-resolves to
   * the mover's side (see {@link hasBlockingCircleConflict}). Callers pass this via that helper, not the
   * raw `conflicts.length`, so a desktop-only circle move auto-applies instead of prompting.
   */
  hasConflicts: boolean;
  /** whether the merge brings NEW Assistant family/relationship rows to review */
  hasEnrichment: boolean;
};

/**
 * Pure selective-apply decision. Priority is deliberate:
 *   1. A BLOCKING circle conflict on a paired device is decided FIRST — before the empty-delta
 *      short-circuit — because a true conflict (both devices pinned the same friend to different
 *      circles) must NEVER be silently resolved, even when the deterministic merge happens to land on
 *      the local circle (which reads as an empty delta). Previously `emptyDelta` ran first and could
 *      hide such a conflict as a `noop`, quietly keeping the local circle.
 *   2. An empty delta then short-circuits to `noop` (nothing to apply, nothing to ask).
 *   3. An un-paired device always gets the full preview.
 *   4. A paired device with only enrichment routes to that review; otherwise it auto-applies the
 *      unambiguous union silently.
 *
 * A one-sided circle move is deliberately NOT a blocking conflict (see {@link hasBlockingCircleConflict}),
 * so a desktop-only move flows through to `auto-apply` and the phone silently adopts the mover's circle.
 */
export function decideSyncAction(input: SyncDecisionInput): SyncDecision {
  if (input.paired && input.hasConflicts) return 'prompt-conflicts';
  if (input.emptyDelta) return 'noop';
  if (!input.paired) return 'full-preview';
  if (input.hasEnrichment) return 'prompt-enrichment';
  return 'auto-apply';
}

/**
 * True when the merge surfaced a circle disagreement that genuinely needs a HUMAN — i.e. it can't be
 * auto-resolved to a single pinned side. This is the signal the call-home feeds to
 * {@link decideSyncAction}'s `hasConflicts`, in place of the raw `conflicts.length`.
 *
 * A {@link CircleConflict} carries a `suggested` side that is non-null EXACTLY when one — and only one —
 * device pinned the friend (`circleLocked`). That is a one-sided move (e.g. the user moved a friend to
 * a new circle on the desktop): there is a single unambiguous winner (the mover's side), the merge has
 * already resolved to it, and forcing a prompt for it would strand a desktop-only move behind a review
 * screen — or, when it resolves back to the phone's own circle, drop it as a silent `noop`. So a
 * one-sided move is NOT blocking.
 *
 * A conflict is blocking only when `suggested` is null: neither side pinned (a pure auto-score
 * divergence the user should confirm) or BOTH sides pinned different circles (a true user-vs-user
 * conflict). Those still route to the resolver and are never silently resolved.
 */
export function hasBlockingCircleConflict(conflicts: CircleConflict[]): boolean {
  return conflicts.some((conflict) => conflict.suggested === null);
}

/** Stable per-row key for each snapshot table (id for most; the natural key for keyed tables). */
type Keyed<T> = { rows: T[] | undefined; keyOf: (row: T) => string };

/** True when two same-keyed row lists differ in membership or any row's content (order-independent). */
function tablesDiffer<T>({ rows: aRows, keyOf }: Keyed<T>, bRows: T[] | undefined): boolean {
  const a = aRows ?? [];
  const b = bRows ?? [];
  if (a.length !== b.length) return true;
  const byKey = new Map<string, T>();
  for (const row of a) byKey.set(keyOf(row), row);
  for (const row of b) {
    const match = byKey.get(keyOf(row));
    if (match === undefined) return true;
    // Content compare via JSON — the rows are flat SQLite records (primitives/null), so this is a
    // faithful deep-equality for the shapes we store.
    if (JSON.stringify(match) !== JSON.stringify(row)) return true;
  }
  return false;
}

/**
 * True when applying `merged` would change the local DB at all — i.e. the delta is non-empty. Compares
 * every table in the {@link DbSnapshot} by its natural key, so a merge that only re-serves the local
 * union (the common "already up to date" open) reads as empty and stays silent. Pure + CPU-only;
 * acceptable on open (not a tight timer) per §4.
 *
 * The table list must stay EXHAUSTIVE over the snapshot, and it is the mirror of `snapshotsDiffer` in
 * `sync-devices.ts` — a table missing here is a table whose incoming rows are dropped on the floor,
 * because `noop` is the branch that does not commit. Add any new snapshot table to both.
 */
export function hasSnapshotDelta(local: DbSnapshot, merged: DbSnapshot): boolean {
  return (
    tablesDiffer({ rows: local.people, keyOf: (r) => r.id }, merged.people) ||
    tablesDiffer({ rows: local.touchpoints, keyOf: (r) => r.id }, merged.touchpoints) ||
    tablesDiffer({ rows: local.circles, keyOf: (r) => r.key }, merged.circles) ||
    tablesDiffer({ rows: local.settings, keyOf: (r) => r.key }, merged.settings) ||
    tablesDiffer({ rows: local.suppressed, keyOf: (r) => r.key }, merged.suppressed) ||
    tablesDiffer({ rows: local.contactPoints, keyOf: (r) => r.id }, merged.contactPoints) ||
    tablesDiffer({ rows: local.relationships, keyOf: (r) => r.id }, merged.relationships) ||
    // Tags are unambiguous data with no human decision in them, so an incoming one must reach the
    // `auto-apply` branch — the ONLY branch that commits. Omitting this table read a tags-only pass as
    // an empty delta, resolved it to `noop`, and returned without ever calling `commit`; the `noop` then
    // memoised the digest as merged, so the next probe matched and skipped the pull too. Keyed by row id.
    tablesDiffer({ rows: local.personTags, keyOf: (r) => r.id }, merged.personTags) ||
    // Registry adoption (same-user AUTO-JOIN) IS a real delta: without these, a sync whose ONLY change
    // is the phone adopting a shared circle's registry + roster (key included) would read as an empty
    // delta and no-op — the phone would never auto-join. Keyed by row id (both tables' primary key).
    tablesDiffer({ rows: local.sharedCircles, keyOf: (r) => r.id }, merged.sharedCircles) ||
    tablesDiffer({ rows: local.sharedCircleMembers, keyOf: (r) => r.id }, merged.sharedCircleMembers)
  );
}

/**
 * True when the merge brings NEW family/relationship rows the phone didn't already have — the
 * Assistant "Discover" enrichment the plan (§6) routes to a review prompt rather than auto-applying.
 * Detected by relationship ids present in `merged` but absent from `local` (the deterministic
 * `rel_<person>_<name>_<relationship>` ids make this a stable "incoming fact" signal).
 */
export function hasEnrichmentDelta(local: DbSnapshot, merged: DbSnapshot): boolean {
  const localIds = new Set((local.relationships ?? []).map((r) => r.id));
  return (merged.relationships ?? []).some((r) => !localIds.has(r.id));
}

// ── Echo/loop guard (§7) ─────────────────────────────────────────────────────

/**
 * A single "syncing in progress" flag. The call-home applies the remote union AND drives the
 * closed-loop converge (which writes locally + serves our union back). Those writes bump the reactive
 * store and could, in principle, be mistaken for a fresh local change that warrants another outbound
 * sync. This flag lets the trigger skip re-entrant runs so an apply/converge pass never re-triggers a
 * sync of the just-applied data. Module-scoped (one phone, one call-home at a time).
 */
let syncing = false;

/** True while a call-home pass (pull → apply → converge) is running. */
export function isPairedSyncing(): boolean {
  return syncing;
}

/** Mark a call-home pass as started. Returns false if one is already running (caller should bail). */
export function beginPairedSync(): boolean {
  if (syncing) return false;
  syncing = true;
  return true;
}

/** Mark the call-home pass as finished so the next open (or manual sync) can run. */
export function endPairedSync(): void {
  syncing = false;
}
