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

import type { DbSnapshot } from './db-merge';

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
  /** whether the merge surfaced any circle-structure conflicts (`MergeResult.conflicts`) */
  hasConflicts: boolean;
  /** whether the merge brings NEW Assistant family/relationship rows to review */
  hasEnrichment: boolean;
};

/**
 * Pure selective-apply decision. Priority is deliberate: an empty delta short-circuits everything;
 * an un-paired device always gets the full preview; a paired device auto-applies unless a genuine
 * human decision is needed, in which case circle conflicts take precedence over enrichment (the
 * resolver is the more consequential, non-destructive-to-defer prompt, and the same call-home can
 * surface enrichment on the next open once conflicts are settled).
 */
export function decideSyncAction(input: SyncDecisionInput): SyncDecision {
  if (input.emptyDelta) return 'noop';
  if (!input.paired) return 'full-preview';
  if (input.hasConflicts) return 'prompt-conflicts';
  if (input.hasEnrichment) return 'prompt-enrichment';
  return 'auto-apply';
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
 */
export function hasSnapshotDelta(local: DbSnapshot, merged: DbSnapshot): boolean {
  return (
    tablesDiffer({ rows: local.people, keyOf: (r) => r.id }, merged.people) ||
    tablesDiffer({ rows: local.touchpoints, keyOf: (r) => r.id }, merged.touchpoints) ||
    tablesDiffer({ rows: local.circles, keyOf: (r) => r.key }, merged.circles) ||
    tablesDiffer({ rows: local.settings, keyOf: (r) => r.key }, merged.settings) ||
    tablesDiffer({ rows: local.suppressed, keyOf: (r) => r.key }, merged.suppressed) ||
    tablesDiffer({ rows: local.contactPoints, keyOf: (r) => r.id }, merged.contactPoints) ||
    tablesDiffer({ rows: local.relationships, keyOf: (r) => r.id }, merged.relationships)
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
