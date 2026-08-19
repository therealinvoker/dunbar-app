import { useSyncExternalStore } from 'react';

import { getSettingSync, setSetting } from '@/data/repository';

/** Settings key: persisted count of app launches (cold starts). */
const APP_RUN_COUNT_KEY = 'app_run_count';

/**
 * First-run visual hints (the Circles carousel + friend-card swipe wiggles, and
 * future cues like the friend-detail picker button and Today-card circle button)
 * replay on each of the first `FIRST_RUN_LIMIT` app launches, then stop. A small,
 * forgiving window so the cues reinforce the gestures without nagging. Any hint
 * can gate on the same signal via `useFirstRunHints()` / `shouldShowFirstRunHints()`.
 */
export const FIRST_RUN_LIMIT = 10;

// Module-level store mirroring the persisted launch count so any screen can
// react to it without a context, and so the "first-run" signal is shared
// app-wide. Initialized synchronously from the SQLite settings table at startup:
// bumped once per cold start via `incrementAppRunCount()` (from the init path),
// or reloaded read-only via `loadAppRunCountSync()` (from the DB-reset path).
// Mirrors the theme / name-order preference stores in `use-theme.ts` /
// `use-name-order.ts`.
let runCount = 0;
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

/** Read the persisted launch count, coercing a missing/garbage value to 0. */
function readPersistedRunCount(): number {
  const n = Number(getSettingSync(APP_RUN_COUNT_KEY));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Snapshot: true while still within the first `FIRST_RUN_LIMIT` launches. */
function getSnapshot(): boolean {
  return runCount <= FIRST_RUN_LIMIT;
}

/**
 * Load the persisted launch count into the store WITHOUT incrementing it. Used
 * by the DB-reset path so the store reflects the wiped value (a reset drops the
 * settings table, so the app returns to its first-run state). Safe before the
 * first render.
 */
export function loadAppRunCountSync(): void {
  runCount = readPersistedRunCount();
}

/**
 * Bump the persisted launch counter once, on cold start. Reads the stored count,
 * increments, updates the reactive store, and persists. Call EXACTLY once per
 * app launch, from the init path — never from the reset path — so runs aren't
 * double-counted.
 */
export function incrementAppRunCount(): void {
  runCount = readPersistedRunCount() + 1;
  emit();
  void setSetting(APP_RUN_COUNT_KEY, String(runCount));
}

/**
 * Reset the persisted launch counter to 0 so the first-run hints replay for the
 * next `FIRST_RUN_LIMIT` launches — a user-facing "replay the tips" control that
 * does NOT touch the user's SQLite data. Mirrors `incrementAppRunCount()`: update
 * the reactive store, notify subscribers so `useFirstRunHints()` consumers
 * re-read, and persist. The next cold start bumps this to run 1, reopening the
 * window.
 */
export function resetAppRunCount(): void {
  runCount = 0;
  emit();
  void setSetting(APP_RUN_COUNT_KEY, '0');
}

/**
 * Cold starts on THIS device, as counted at startup. Exposed so other per-device
 * "how new is this install?" gates can reuse the count without a second settings
 * key or a DB read — the store review policy's day-one guard reads it (see
 * `STORE_REVIEW_MIN_APP_RUNS`). 0 before the first `incrementAppRunCount()`.
 */
export function getAppRunCount(): number {
  return runCount;
}

/**
 * Non-reactive gate for worklet/render-time checks: whether first-run hints
 * should still play this launch (i.e. we're within the first `FIRST_RUN_LIMIT`
 * runs). Reads the current in-memory count set at startup.
 */
export function shouldShowFirstRunHints(): boolean {
  return runCount <= FIRST_RUN_LIMIT;
}

/**
 * Reactive gate: true while within the first `FIRST_RUN_LIMIT` launches, false
 * afterwards. Any first-run hint can subscribe to this to decide whether to play.
 */
export function useFirstRunHints(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
