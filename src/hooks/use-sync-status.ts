import { useSyncExternalStore } from 'react';

/**
 * Reactive "a device sync is running" flag — the state a non-blocking "Syncing…"
 * indicator subscribes to. Mirrors the module-level `useSuccessToast` store: a
 * single root-mounted subscriber renders while any sync is in flight.
 *
 * Reference-counted rather than a bare boolean so overlapping runs (a device
 * pair/sync and, in future, a calendar sync) keep the indicator up until the LAST
 * one ends — `begin`/`end` must be balanced (call `end` in a `finally`). The paired
 * call-home already serializes itself via its own re-entry guard, so today the count
 * only ever reaches 1, but the counter keeps the store correct if it's reused.
 */
let active = 0;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** Stable boolean snapshot, so `useSyncExternalStore` never loops on identity. */
function getSnapshot(): boolean {
  return active > 0;
}

/** Mark a sync as started. Emits only on the 0→1 edge (first concurrent run). */
export function beginSyncStatus(): void {
  active += 1;
  if (active === 1) emit();
}

/** Mark a sync as finished. Emits only on the 1→0 edge (last concurrent run). */
export function endSyncStatus(): void {
  if (active === 0) return;
  active -= 1;
  if (active === 0) emit();
}

/** Reactive "is a sync running right now" flag for the status indicator. */
export function useSyncStatus(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
