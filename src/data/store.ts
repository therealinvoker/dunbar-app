import { addDatabaseChangeListener } from '@/data/native-sqlite';

import { expoDb } from '@/data/db';

let version = 0;
const listeners = new Set<() => void>();

/**
 * Per-device BOOKKEEPING tables: rows written purely as local sync/import housekeeping, never carried
 * in the synced snapshot (`paired_desktop` — see `paired-desktop.ts`; `import_events` — the sync/import
 * history). A write here says NOTHING about whether the user changed data a device sync must carry, so
 * it must not advance {@link userDataVersion}. This is load-bearing for the paired call-home digest
 * short-circuit: `updatePairedDesktopConnection` stamps `last_synced_at` on EVERY pass (and the native
 * change listener fires on that same row), so if those writes moved the user-data signal the phone
 * would re-pull the whole ~17MB snapshot every idle sync instead of skipping it (see `paired-callhome.ts`).
 */
const BOOKKEEPING_TABLES = new Set(['paired_desktop', 'import_events']);

/**
 * Monotonic count of USER-DATA row changes seen by the native change listener, EXCLUDING
 * {@link BOOKKEEPING_TABLES}. Distinct from {@link version} (which drives UI re-renders and is also
 * bumped by explicit `bumpVersion()` bookkeeping calls): this is the "did the user actually change
 * something a sync must carry?" signal the paired call-home pairs with a payload digest to decide
 * whether an unchanged remote can be skipped. Only advanced by real row writes to non-bookkeeping
 * tables, so a paired-desktop bookkeeping write can never dirty it — and NOT advanced by the
 * device-sync's own snapshot apply (see {@link runWhileApplyingSyncSnapshot}), which rewrites
 * user-data rows to equal the union it just pulled but is not a user edit a future sync must carry.
 */
let userDataVersion = 0;

/**
 * Depth of nested {@link runWhileApplyingSyncSnapshot} scopes currently open. While > 0, the native
 * change listener still fires the coalesced UI emit but does NOT advance {@link userDataVersion}: the
 * rows being written are the device-sync's OWN apply of the merged snapshot, not a user edit.
 *
 * This is the crux of the paired call-home digest probe. `applyMergedSnapshot` upserts EVERY people /
 * touchpoint / circle row to make the local DB equal the pulled union — unconditionally, even when the
 * merge result already matches — so on a converged, idle sync the apply still writes thousands of rows.
 * Each write fires the native change listener SYNCHRONOUSLY (expo-modules-core delivers events
 * synchronously; on iOS the SQLite `update_hook` runs inline on the JS thread during the `*Sync`
 * writes), so WITHOUT this guard every idle sync advances `userDataVersion`, the call-home's
 * `lastMergedVersion === versionBefore` gate never holds again, `knownDigest` stays `undefined`, and the
 * phone re-pulls the whole ~17MB snapshot forever instead of issuing the cheap `/sync-digest.json`
 * probe. Bracketing the apply's synchronous transaction with this depth suppresses exactly its own
 * churn while leaving genuine user edits (which happen OUTSIDE the scope) counted.
 */
let syncSnapshotApplyDepth = 0;

// Notification batching. The DB is opened with `enableChangeListener: true`, so a
// bulk write (e.g. a merge repointing k touchpoints) fires the native change
// listener once PER ROW — each a separate `emit()` — on top of any explicit
// `bumpVersion()`. During a batch we coalesce all of that into a single deferred
// emit: `emit()` just records that a change is `pending` and the outermost
// `runBatched` fires exactly one real emit when it unwinds. The depth counter
// makes nesting reentrant; on web/no-DB it still works (there's simply no native
// listener to coalesce).
let batchDepth = 0;
let pending = false;
// Trailing-debounce timer for `emitSoon`. High-frequency write sources (the
// native per-row change listener, rapid circle moves) schedule through this so
// a burst collapses into ONE re-render — on a large list (thousands of people)
// each re-render reloads + re-buckets everyone, so an un-coalesced burst
// saturates the JS thread and freezes the UI.
let softTimer: ReturnType<typeof setTimeout> | null = null;
const SOFT_EMIT_MS = 140;

function fire(): void {
  // A real (immediate or coalesced) bump supersedes any pending soft emit so we
  // never double-fire for the same logical change.
  if (softTimer) {
    clearTimeout(softTimer);
    softTimer = null;
  }
  version += 1;
  listeners.forEach((l) => l());
}

function emit(): void {
  if (batchDepth > 0) {
    pending = true;
    return;
  }
  fire();
}

/** Coalesced emit: schedules a single trailing bump, resetting on each call. */
function emitSoon(): void {
  if (batchDepth > 0) {
    pending = true;
    return;
  }
  if (softTimer) clearTimeout(softTimer);
  softTimer = setTimeout(() => {
    softTimer = null;
    fire();
  }, SOFT_EMIT_MS);
}

if (expoDb) {
  // Debounced UI bump on ANY write (Settings' "last synced" row needs to refresh on a bookkeeping
  // write too), but the USER-DATA counter advances only for non-bookkeeping tables so a `paired_desktop`
  // write can never dirty the paired call-home's change-detection signal — and never while a device-sync
  // snapshot apply is in flight (see {@link runWhileApplyingSyncSnapshot}), so the sync's own rewrite of
  // user-data rows can't be mistaken for a local edit and defeat the digest probe.
  addDatabaseChangeListener((event) => {
    if (!BOOKKEEPING_TABLES.has(event.tableName) && syncSnapshotApplyDepth === 0) userDataVersion += 1;
    emitSoon();
  });
}

export function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function getVersion(): number {
  return version;
}

/**
 * The USER-DATA change signal (see {@link userDataVersion}): advances only on real writes to
 * non-bookkeeping tables. The paired call-home reads this — NOT {@link getVersion} — to tell whether
 * anything a sync must carry changed since the last merge, so its per-pass `last_synced_at` bookkeeping
 * write can't fool it into re-pulling an unchanged snapshot.
 */
export function getUserDataVersion(): number {
  return userDataVersion;
}

/** Manual invalidation for environments without a change listener (e.g. web). */
export function bumpVersion(): void {
  emit();
}

/**
 * Coalesced invalidation for high-frequency callers (e.g. rapid circle moves).
 * Schedules a single trailing bump so a burst of writes triggers ONE reload
 * instead of one per write. Works with or without the native change listener
 * (so web still refreshes). A synchronous `bumpVersion()` in the meantime
 * supersedes the pending soft emit.
 */
export function bumpVersionSoon(): void {
  emitSoon();
}

/**
 * Run `fn` with change notifications coalesced into a single version bump. Any
 * native per-row change events or `bumpVersion()` calls made while `fn` runs are
 * recorded as one `pending` change and flushed as exactly ONE `emit()` when the
 * outermost batch completes — so a merge that touches many rows re-renders
 * subscribers just once instead of once per row. Reentrant (nested calls share
 * the outermost flush) and always ends the batch even if `fn` throws. Returns
 * whatever `fn` returns.
 */
export function runBatched<T>(fn: () => T): T {
  batchDepth += 1;
  try {
    return fn();
  } finally {
    batchDepth -= 1;
    if (batchDepth === 0 && pending) {
      pending = false;
      emit();
    }
  }
}

/**
 * Run `fn` — the device-sync's apply of a merged snapshot — with {@link userDataVersion} bumps
 * suppressed for the rows it writes. The native change listener fires synchronously per row
 * (expo-modules-core EventEmitter; iOS `update_hook` inline on the JS thread), so bracketing the apply's
 * synchronous transaction suppresses exactly its own churn while genuine user edits — made OUTSIDE this
 * scope — still advance the counter. Without this, the sync's own apply would look like a local edit and
 * withhold the digest from the paired call-home probe on every pass (see {@link syncSnapshotApplyDepth}).
 *
 * UI notifications (`emitSoon`) are deliberately NOT suppressed, so the screen still refreshes after a
 * sync. Reentrant (nested scopes share the same suppression) and always closes the scope even if `fn`
 * throws. Returns whatever `fn` returns.
 */
export function runWhileApplyingSyncSnapshot<T>(fn: () => T): T {
  syncSnapshotApplyDepth += 1;
  try {
    return fn();
  } finally {
    syncSnapshotApplyDepth -= 1;
  }
}
