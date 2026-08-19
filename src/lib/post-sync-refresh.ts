/**
 * Re-hydrate the module-level caches a device sync writes THROUGH.
 *
 * WHY THIS EXISTS. `applyMergedSnapshot` upserts merged rows straight into SQLite, bypassing the
 * writers that normally keep the app's in-memory stores in step. A `bumpVersion()` alone only tells
 * subscribers to re-render — it does not repopulate a cache, so a subscriber re-reads and gets the
 * SAME pre-sync value back. That is exactly how "a circle deleted on the desktop still shows on
 * mobile" happened: `@/data/circles` kept serving its pre-sync list, and because the JSON-merge path
 * never reloads the bundle, the stale list survived every subsequent sync until the app was
 * relaunched. `refreshCirclesCache()` fixed the circle registry; this module covers the rest.
 *
 * It is a CORRECTNESS concern, not cosmetics. A stale cache is writable: `reorderCircles` re-sequenced
 * a tombstoned row still sitting in the circles cache, stamping a fresh `updatedAt` that beat the
 * delete in `resolveCircleRegistry` and RESURRECTED the deleted circle on both devices at the next
 * merge. Any writer that persists derived state read from a stale cache can corrupt the merge the same
 * way, so every synced-table cache has to be refreshed before subscribers are told to re-read.
 *
 * WHAT'S COVERED. The stores below all follow one pattern: a module-level `let`, hydrated once at
 * startup by a `load…Sync()` that reads `settings` via `getSettingSync`, and exposed through
 * `useSyncExternalStore` over a PRIVATE listener set — so they are NOT subscribed to the DB store and
 * never hear about a sync. `settings` rides every snapshot, so each of them can be changed by a peer.
 * Calling their existing loaders re-reads the just-merged rows; no store needs to change to support
 * this, and the loaders are the same ones `resetDatabaseSync` already calls after swapping the DB
 * underneath the app.
 *
 * DELIBERATELY NOT COVERED:
 *   - `app_run_count` (`use-onboarding-hints`) — a per-device launch counter. `incrementAppRunCount`
 *     already stamped THIS launch; re-reading after a merge would adopt the peer's count and replay or
 *     suppress first-run hints on the wrong device.
 *   - `getPreferredEmailClientSync` / `getSettingSync` / `getCadenceDaysSync` — these read the DB on
 *     every call (cadence reads through the circles registry, refreshed separately), so they are never
 *     stale to begin with.
 *   - `listPeople` / `findDuplicateCandidatesShared` — keyed by the store `version`, so the
 *     `bumpVersion()` that follows this call already invalidates them. Both ALSO sit behind a
 *     change-clock gate in the repository (`tryFoldCirclePatches`, `serveFromReadSet`), and a merged
 *     snapshot writes person rows, so those gates independently refuse to serve the pre-sync answer.
 */

import { loadUserContactIdSync } from '@/hooks/use-linked-contact';
import { loadNameOrderSync } from '@/hooks/use-name-order';
import { loadSelfPersonIdSync } from '@/hooks/use-self-person';
import { loadCircleThemeSync, loadThemePrefSync } from '@/hooks/use-theme';
import { loadUserDisplayNameSync } from '@/hooks/use-user-display-name';
import { loadUserProfileSync } from '@/hooks/use-user-profile';

/** Every settings-backed store loader a merged snapshot can invalidate, with the setting it owns. */
const REFRESHERS: readonly { label: string; load: () => void }[] = [
  { label: 'theme-pref', load: loadThemePrefSync },
  { label: 'circle-theme', load: loadCircleThemeSync },
  { label: 'name-order', load: loadNameOrderSync },
  { label: 'user-display-name', load: loadUserDisplayNameSync },
  { label: 'linked-contact-id', load: loadUserContactIdSync },
  { label: 'user-profile', load: loadUserProfileSync },
  { label: 'self-person-id', load: loadSelfPersonIdSync },
];

/**
 * Re-read every settings-backed store from the just-merged database.
 *
 * Call from the sync apply AFTER the write transaction commits and BEFORE `bumpVersion()`, so the
 * bump's re-render finds fresh values rather than the pre-sync ones. Each loader is a handful of
 * indexed single-row `settings` lookups (~13 in total), which is negligible next to the merge itself.
 *
 * Best-effort per store: a loader that throws must never fail an already-committed sync, so the
 * failure is logged and the remaining stores still refresh. The loaders update their cached snapshot
 * WITHOUT notifying their own listeners — that is intentional and matches `refreshCirclesCache`; the
 * caller's `bumpVersion()` is what drives the re-render, and these stores are then read fresh.
 */
export function refreshCachesAfterSync(): void {
  for (const { label, load } of REFRESHERS) {
    try {
      load();
    } catch (err) {
      console.warn(`[sync] post-sync cache refresh failed for ${label}`, err);
    }
  }
}
