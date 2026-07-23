import { addDatabaseChangeListener } from '@/data/native-sqlite';

import { expoDb } from '@/data/db';

let version = 0;
const listeners = new Set<() => void>();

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
  // Debounced: a bulk or rapid sequence of row writes coalesces into one bump.
  addDatabaseChangeListener(() => emitSoon());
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
