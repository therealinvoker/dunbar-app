import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';

import { withinPostSyncGrace } from '@/lib/sync-recency';

/**
 * DURABLE cap on the AUTOMATIC (passive) "couldn't reach your Mac" notice: raise it at most once per
 * this window across the whole install, INCLUDING cold starts. A phone that lives away from its Mac
 * would otherwise re-nag on every launch, because the passive probes fire on mount and on every
 * background→active foreground. Fifteen days is the user-requested cadence: long enough that a Mac
 * that is simply off/away for a stretch never turns the app into a repeat-offender, short enough that
 * a genuinely-broken pairing is still surfaced periodically.
 *
 * This SUBSUMES the old in-memory ~10-minute cooldown (`SYNC_UNREACHABLE_COOLDOWN_MS`, now removed):
 * that cooldown reset on every cold JS start, so it never survived a relaunch — the exact bug this
 * fixes. The 15-day cap is strictly stricter, so nothing the 10-minute window used to swallow can now
 * slip through.
 */
export const SYNC_UNREACHABLE_MIN_INTERVAL_MS = 15 * 24 * 60 * 60_000;

/**
 * DEVICE-LOCAL storage key holding the epoch-ms instant the passive notice was last shown. Persisted
 * to `AsyncStorage` (never the synced `settings` table) because "when did THIS phone last warn that it
 * couldn't reach its Mac" is inherently per-device state — routing it through the sync snapshot (which
 * union-merges `settings` across devices, see `@/lib/db-merge`) would let one device's throttle clock
 * leak onto another. Mirrors the device-local precedent in `@/lib/active-circle-memory` /
 * `@/lib/where-card-memory`.
 */
export const SYNC_UNREACHABLE_LAST_SHOWN_STORAGE_KEY = 'dunbar.sync.unreachableLastShownAt';

/** The tiny async KV surface this module needs — satisfied by `AsyncStorage`; faked in tests. */
type UnreachableKVStore = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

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
let nextId = 1;
const listeners = new Set<() => void>();

// Where the durable last-shown timestamp lives. Swappable in tests.
let store: UnreachableKVStore = AsyncStorage;

// The persisted last-shown instant, mirrored in memory once hydrated. `null` means "never shown on
// this install" — an explicit state (not a `0` sentinel) so the FIRST failure is never swallowed.
let persistedLastShownAt: number | null = null;

// Cold-start async-load ordering. `AsyncStorage` is async, but the mount probe can call
// `noteSyncUnreachable` synchronously before the read resolves. Rather than decide the 15-day gate
// against an unloaded value (and risk a false raise on every cold start), we DEFER any note that
// arrives before hydration finishes and re-evaluate it the instant the persisted value lands.
let hydrated = false;
let hydrating: Promise<void> | null = null;
let pending: { retry: () => void; now: number; explicit: boolean } | null = null;

// One-shot bypass for an EXPLICIT user "Try again": the passive 15-day cap governs the app nagging on
// its own, but a user who deliberately retries deserves an honest answer if it fails again — even
// inside the window — and that answer must NOT advance (or reset) the durable clock. Armed by
// `retrySyncUnreachable`, consumed by the very next `noteSyncUnreachable`/`resetSyncUnreachable`.
let explicitRetryArmed = false;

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

/** Coerce a stored value to a positive epoch-ms instant, or `null` for missing/garbage. */
function parseTimestamp(raw: string | null): number | null {
  if (raw == null) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Read the durable last-shown instant into memory. Idempotent (one in-flight read is shared) and
 * never rejects — an unreadable store hydrates to `null`, i.e. "treat as never shown", which fails
 * OPEN so a genuine unreachable case is still reported rather than silently suppressed. Kicked off at
 * module load and again on demand so a note that arrives pre-hydration still resolves promptly.
 */
function hydrate(): Promise<void> {
  if (hydrating) return hydrating;
  hydrating = (async () => {
    let raw: string | null = null;
    try {
      raw = await store.getItem(SYNC_UNREACHABLE_LAST_SHOWN_STORAGE_KEY);
    } catch {
      raw = null;
    }
    persistedLastShownAt = parseTimestamp(raw);
    hydrated = true;
    drainPending();
  })();
  return hydrating;
}

/** Re-run the one note that arrived before hydration, now that the persisted value is loaded. */
function drainPending(): void {
  if (!pending) return;
  const { retry, now, explicit } = pending;
  pending = null;
  evaluate(retry, now, explicit);
}

/** Persist the new last-shown instant. Best-effort — a write failure only costs the next cap check. */
async function persist(now: number): Promise<void> {
  try {
    await store.setItem(SYNC_UNREACHABLE_LAST_SHOWN_STORAGE_KEY, String(now));
  } catch {
    // Best-effort; a lost write just means the next passive failure may re-raise sooner.
  }
}

/** Apply the 15-day gate (passive only) and raise when allowed. Assumes hydration has completed. */
function evaluate(retry: () => void, now: number, explicit: boolean): void {
  if (
    !explicit &&
    persistedLastShownAt !== null &&
    now - persistedLastShownAt < SYNC_UNREACHABLE_MIN_INTERVAL_MS
  ) {
    return;
  }
  notice = { id: nextId++, retry };
  if (!explicit) {
    // Only the PASSIVE path advances the durable clock. An explicit retry re-shows without touching
    // it, so retrying can neither defeat the cap (by resetting it) nor be silenced by it.
    persistedLastShownAt = now;
    void persist(now);
  }
  emit();
}

/**
 * Report that a background sync couldn't reach the paired Mac, offering the user a way out. This is the
 * PASSIVE path (mount + foreground probes via `use-paired-call-home`) and is capped to at most one
 * raise per {@link SYNC_UNREACHABLE_MIN_INTERVAL_MS}, DURABLY across cold starts. `now` is injectable
 * for deterministic tests.
 */
export function noteSyncUnreachable(retry: () => void, now: number = Date.now()): void {
  // Consume any armed explicit-retry bypass up front so it can't leak to a later passive probe.
  const explicit = explicitRetryArmed;
  explicitRetryArmed = false;

  // FALSE-NEGATIVE GUARD: if a sync SUCCEEDED very recently (e.g. a pairing/converge that pulled +
  // hydrated thousands of rows), the Mac is provably present — its single-threaded LAN server is just
  // still busy finishing that merge, so a probe fired in this window can time out even though we JUST
  // reached it. Swallow the notice strictly inside the post-success grace. A genuine unreachable case
  // (no recent successful sync) has `lastSuccessfulSyncAt === 0`, so it still warns exactly as before.
  if (withinPostSyncGrace(now)) return;

  // COLD-START RACE GUARD: the durable clock may not have loaded yet. Deciding the cap now could raise
  // a notice we would have suppressed, so defer to the moment hydration resolves (see `drainPending`).
  if (!hydrated) {
    pending = { retry, now, explicit };
    void hydrate();
    return;
  }

  evaluate(retry, now, explicit);
}

/**
 * Take the notice down without touching the durable clock — the user read it and chose to move on (or
 * went off to re-pair). The next passive failure still honours the 15-day cap, so dismissing can't
 * turn into nagging.
 */
export function dismissSyncUnreachable(): void {
  if (!notice) return;
  notice = null;
  emit();
}

/**
 * Take the card down AND arm a one-shot bypass for the imminent EXPLICIT retry pass. The user tapped
 * "Try again", so if that pass fails again the notice must come straight back rather than be silenced
 * by the 15-day cap — but the bypass deliberately does NOT advance or reset the durable clock, so a
 * user retry can neither be swallowed by the cap nor be used to defeat it.
 */
export function retrySyncUnreachable(): void {
  explicitRetryArmed = true;
  if (!notice) return;
  notice = null;
  emit();
}

/**
 * Clear the visible notice when a pass actually REACHED the Mac (the problem is gone). Deliberately
 * does NOT clear the durable 15-day clock: the user asked to be nagged at most once per window, and a
 * Mac that reappears then vanishes again inside that window must not reopen the nag. Also disarms any
 * in-flight explicit-retry bypass, since the retry just succeeded.
 */
export function resetSyncUnreachable(): void {
  explicitRetryArmed = false;
  if (!notice) return;
  notice = null;
  emit();
}

/** Reactive current unreachable notice (or null). */
export function useSyncUnreachable(): SyncUnreachableNotice | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

// Start loading the durable clock at module load so it is (almost always) hydrated by the time the
// mount probe fires; the race guard in `noteSyncUnreachable` covers the narrow window where it isn't.
void hydrate();

// --- Test-only seams -------------------------------------------------------------------------------
// These mirror the reset helpers other module-store tests expose (e.g. `resetSyncRecencyForTests`),
// letting a suite drive the durable clock deterministically without a running app.

/** Swap in a fake KV store (a map-backed stand-in for `AsyncStorage`). */
export function __setUnreachableStoreForTests(fake: UnreachableKVStore): void {
  store = fake;
}

/**
 * Reset to a known-cold, fully-hydrated state: no notice, no pending/explicit state, and no persisted
 * timestamp (also removed from the fake store). `hydrated` is forced true so synchronous test calls to
 * `noteSyncUnreachable` decide immediately, the way a warm app does.
 */
export function __resetSyncUnreachableForTests(): void {
  notice = null;
  pending = null;
  explicitRetryArmed = false;
  persistedLastShownAt = null;
  hydrated = true;
  hydrating = Promise.resolve();
  void store.removeItem(SYNC_UNREACHABLE_LAST_SHOWN_STORAGE_KEY);
  emit();
}

/**
 * Simulate a cold JS start: wipe every in-memory value (as a fresh bundle would) but LEAVE the
 * persisted store intact, then re-hydrate from it. Await the returned promise to model the app after
 * the durable read has landed. Used to prove the 15-day cap survives a relaunch.
 */
export function __coldStartForTests(): Promise<void> {
  notice = null;
  pending = null;
  explicitRetryArmed = false;
  persistedLastShownAt = null;
  hydrated = false;
  hydrating = null;
  emit();
  return hydrate();
}
