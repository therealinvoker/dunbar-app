/**
 * Durable memory of the circle the user was last looking at.
 *
 * WHY THIS EXISTS. Installing a synced database ends in `reloadApp()`
 * (`@/lib/db-handoff`), which calls `Updates.reloadAsync()` on native and reloads the
 * webview on desktop. That is a full JS-bundle restart: every in-memory React value is
 * destroyed, including the by-key trackers the two surfaces use to survive an in-place
 * data refresh (`activeKeyRef` in `src/app/(tabs)/circles.tsx`, `scrollAnchorRef` in
 * `CirclesBoard.web.tsx`). Both come back `null` and the view lands on its first ring —
 * the reported "after syncing, both desktop and iPhone return to Inner circle". Those
 * in-place trackers are still correct and still needed; this module gives them a
 * durable SEED so they also survive the restart.
 *
 * WHY NOT THE `settings` TABLE. The remembered circle is per-device UI state. `settings`
 * rows travel in the sync snapshot (`readLocalSnapshot` in `@/lib/sync-devices`, and the
 * desktop's `readSnapshotJson`) and are UNION-merged by `@/lib/db-merge`, so a shared
 * value would make the phone and the desktop fight over one another's last-viewed ring —
 * the same class of bug, arriving from the other direction. Callers therefore inject a
 * DEVICE-LOCAL key/value store that the snapshot never reads: `AsyncStorage` on native,
 * `window.localStorage` on the desktop board (matching `COLUMN_GROUPS_STORAGE_KEY`, the
 * existing precedent for web-only board layout state). Nothing here touches the DB, so
 * the value cannot reach a snapshot regardless of `SYNC_SNAPSHOT_VERSION`.
 *
 * The store is injected rather than imported so the whole module is unit-testable
 * without a running app, and so each surface keeps the read shape it needs — the desktop
 * reads SYNCHRONOUSLY in a layout effect (no flash of the wrong column before paint),
 * which an async-only API could not offer.
 */

import type { CircleKey } from '@/constants/theme';
import { INNER_CIRCLE_KEY } from '@/lib/circles';

/**
 * Storage key holding the last-viewed circle KEY (never an index or a `position` —
 * tombstoned `circles` rows keep real positions that collide with live ones, so only the
 * key identifies a ring unambiguously).
 *
 * Shared verbatim by native `AsyncStorage` and desktop `localStorage`. They are separate
 * per-device stores that never meet, so one name is unambiguous.
 */
export const ACTIVE_CIRCLE_STORAGE_KEY = 'dunbar.circles.activeKey';

/** What a surface should do with the value it found in storage. */
export type ActiveCircleRestore = {
  /**
   * The circle to land on. `null` only when there are no live circles at all (an
   * unseeded registry), in which case the caller should leave the view alone.
   */
  key: CircleKey | null;
  /**
   * `true` when {@link key} came from durable memory and the view should be MOVED to it.
   * `false` when nothing usable was remembered and {@link key} is just the Inner
   * fallback — callers treat that as "leave the designed initial landing untouched",
   * which is already Inner (or the intake page in front of it) on a first run.
   */
  restored: boolean;
};

/** A device-local store read synchronously — satisfied by `window.localStorage`. */
export type SyncActiveCircleStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

/** A device-local store read asynchronously — satisfied by `AsyncStorage`. */
export type AsyncActiveCircleStore = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};

/**
 * The ring to fall back to when nothing usable is remembered: Inner when it is live,
 * else the leading live circle, else `null`. Preferring Inner BY KEY (rather than
 * "index 0") keeps the fallback honest when the intake "New" page is sitting in front of
 * it, and never depends on `position`, which tombstoned rows duplicate.
 */
export function fallbackCircleKey(liveKeys: readonly CircleKey[]): CircleKey | null {
  if (liveKeys.includes(INNER_CIRCLE_KEY)) return INNER_CIRCLE_KEY;
  return liveKeys[0] ?? null;
}

/**
 * Validate a raw stored value against the LIVE circle set. Pure — this is the piece both
 * surfaces share and the piece worth testing hardest.
 *
 * Anything that is not an exact match for a currently-live key is discarded and reported
 * as the Inner fallback: a missing value (first run), a malformed one (empty string,
 * whitespace, a non-string that a corrupted store handed back), or a key that no longer
 * names a live circle because it was deleted, tombstoned, or merged away. Membership is
 * checked BY KEY against `liveKeys`, never by index or `position`.
 */
export function resolveActiveCircle(
  stored: unknown,
  liveKeys: readonly CircleKey[],
): ActiveCircleRestore {
  if (typeof stored === 'string' && liveKeys.includes(stored)) {
    return { key: stored, restored: true };
  }
  return { key: fallbackCircleKey(liveKeys), restored: false };
}

/**
 * Read + validate the remembered circle from a synchronous store (the desktop board's
 * `localStorage`). Never throws: a store that denies access (private mode, disabled
 * storage) resolves to the fallback, which is exactly the pre-fix behavior.
 */
export function readActiveCircleSync(
  store: SyncActiveCircleStore | null | undefined,
  liveKeys: readonly CircleKey[],
): ActiveCircleRestore {
  let stored: string | null = null;
  try {
    stored = store?.getItem(ACTIVE_CIRCLE_STORAGE_KEY) ?? null;
  } catch {
    // Unreadable store → fall back; see doc above.
  }
  return resolveActiveCircle(stored, liveKeys);
}

/**
 * Read + validate the remembered circle from an asynchronous store (native
 * `AsyncStorage`). Never rejects — an unreadable store resolves to the fallback.
 */
export async function readActiveCircle(
  store: AsyncActiveCircleStore | null | undefined,
  liveKeys: readonly CircleKey[],
): Promise<ActiveCircleRestore> {
  let stored: string | null = null;
  try {
    stored = (await store?.getItem(ACTIVE_CIRCLE_STORAGE_KEY)) ?? null;
  } catch {
    // Unreadable store → fall back; see doc above.
  }
  return resolveActiveCircle(stored, liveKeys);
}

/**
 * Remember `key` in a synchronous store. Best-effort: a write failure (quota, private
 * mode) only costs the next restart its restore, so it is swallowed rather than surfaced.
 */
export function writeActiveCircleSync(
  store: SyncActiveCircleStore | null | undefined,
  key: CircleKey,
): void {
  if (!key) return;
  try {
    store?.setItem(ACTIVE_CIRCLE_STORAGE_KEY, key);
  } catch {
    // Best-effort; see doc above.
  }
}

/** Remember `key` in an asynchronous store. Best-effort — never rejects. */
export async function writeActiveCircle(
  store: AsyncActiveCircleStore | null | undefined,
  key: CircleKey,
): Promise<void> {
  if (!key) return;
  try {
    await store?.setItem(ACTIVE_CIRCLE_STORAGE_KEY, key);
  } catch {
    // Best-effort; see doc above.
  }
}
