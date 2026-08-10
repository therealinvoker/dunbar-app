import { useSyncExternalStore } from 'react';

import { withinPostSyncGrace } from '@/lib/sync-recency';

/**
 * Don't nag on EVERY open when the Mac is simply asleep or off: raise the "couldn't reach your Mac"
 * notice at most once per this window. Deliberately the same cadence as the throttled info pill this
 * replaces (`paired-callhome.ts`), so the app is no noisier than before — only more useful when it
 * does speak. Reset by {@link resetSyncUnreachable} on any pass that reached the Mac, so a fresh
 * failure after a good sync is reported promptly instead of being swallowed by a stale cooldown.
 */
export const SYNC_UNREACHABLE_COOLDOWN_MS = 10 * 60_000;

/**
 * A live "couldn't reach your Mac" notice. `id` increases on every raise so a repeat still re-shows.
 * `retry` re-runs a full call-home pass; it is bound by the trigger hook (`use-paired-call-home`),
 * which owns the review navigation a pass needs — the notice UI only has to call it.
 */
export type SyncUnreachableNotice = {
  id: number;
  retry: () => void;
};

// Module-level store, mirroring the success-toast / sync-status stores. A root-mounted
// <SyncUnreachableNotice /> subscribes once, so a background sync that failed while the user was on
// any screen still surfaces its recovery actions wherever they end up.
let notice: SyncUnreachableNotice | null = null;
// `null` means "not raised in this stretch" — an explicit state rather than a `0` sentinel, so the
// cooldown compares two real instants or none at all and can never swallow the FIRST report.
let lastRaisedAt: number | null = null;
let nextId = 1;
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

function getSnapshot(): SyncUnreachableNotice | null {
  return notice;
}

/**
 * Report that a background sync couldn't reach the paired Mac, offering the user a way out. Throttled
 * to {@link SYNC_UNREACHABLE_COOLDOWN_MS} so a normally-off Mac can't make the app nag on every open.
 * `now` is injectable for deterministic tests.
 */
export function noteSyncUnreachable(retry: () => void, now: number = Date.now()): void {
  // FALSE-NEGATIVE GUARD: if a sync SUCCEEDED very recently (e.g. a pairing/converge that pulled +
  // hydrated thousands of rows), the Mac is provably present — its single-threaded LAN server is just
  // still busy finishing that merge, so a probe fired in this window can time out even though we JUST
  // reached it. Swallow the notice strictly inside the post-success grace. A genuine unreachable case
  // (no recent successful sync) has `lastSuccessfulSyncAt === 0`, so it still warns exactly as before.
  if (withinPostSyncGrace(now)) return;
  if (lastRaisedAt !== null && now - lastRaisedAt < SYNC_UNREACHABLE_COOLDOWN_MS) return;
  lastRaisedAt = now;
  notice = { id: nextId++, retry };
  emit();
}

/**
 * Take the notice down without touching the cooldown — the user read it and chose to move on (or went
 * off to re-pair). The next failure still honours the throttle, so dismissing can't turn into nagging.
 */
export function dismissSyncUnreachable(): void {
  if (!notice) return;
  notice = null;
  emit();
}

/**
 * Clear the notice AND the throttle. Used both when a pass actually reached the Mac (the problem is
 * gone) and when the user taps "Try again" (an explicit attempt deserves an honest answer: if it fails
 * again the notice must come straight back rather than being suppressed by the cooldown it just set).
 */
export function resetSyncUnreachable(): void {
  lastRaisedAt = null;
  if (!notice) return;
  notice = null;
  emit();
}

/** Reactive current unreachable notice (or null). */
export function useSyncUnreachable(): SyncUnreachableNotice | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
