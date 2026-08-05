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
 * Per-device BOOKKEEPING KEYS inside the otherwise-synced `settings` table — the key-level counterpart
 * to {@link BOOKKEEPING_TABLES}.
 *
 * Needed because the exclusion above is TABLE-granular and `settings` as a whole must keep syncing
 * (themes, name order, the user's profile and the shared-circle triad all live there and are genuinely
 * shared). It also can't be enforced in the change listener: the native update hook reports only a table
 * name, never the row or key that changed, so the only place that knows a write is device-local is the
 * write itself — hence {@link runWhileWritingDeviceLocalSetting}, applied by `setSetting`/`deleteSetting`.
 *
 * ADMISSION BAR — a key belongs here only when BOTH hold, because wrongly excluding a genuinely shared
 * key would silently keep real changes out of the gate:
 *   1. It is per-device BY CONSTRUCTION: a cursor into, or a count of, something that exists only on this
 *      device (its launch history, its address book, its calendar, its notification rotation). The value
 *      is meaningless on the peer, which is why nothing cross-device reads any of them — each is
 *      module-private to the one module that owns it.
 *   2. It advances on a schedule the USER DID NOT DRIVE — a cold start, a timer, a throttle window — so
 *      it can dirty the gate when no user edit happened at all. That is the failure this set prevents.
 *
 * `app_run_count` is the key that made this necessary: `incrementAppRunCount` writes it once per cold
 * start from `initDatabaseSync()`, which runs BEFORE the first call-home, so the launch baseline the
 * re-hydrated digest is paired with (`LAUNCH_USER_DATA_VERSION` in `paired-callhome.ts`) was already
 * stale by the time that pass ran — making the first pass after EVERY cold start withhold `knownDigest`
 * and re-pull the whole ~17.7MB snapshot by construction. `post-sync-refresh.ts` independently documents
 * it as per-device: adopting a peer's count would replay or suppress first-run hints on the wrong device.
 *
 * The rest are throttle/progress cursors that advance off timers during the foreground maintenance block
 * — the same block that races the call-home — so each could dirty the gate on a pass where the user
 * changed nothing.
 *
 * DELIBERATELY NOT HERE: one-shot flags driven by a user action (`cal_perm`, `cal_backfill_done`,
 * `connected_cal_google`, `anon_id`) — they fail bar 2, and `setSetting`'s identical-value guard already
 * makes re-asserting them free. Also `contact_snapshot_ids`: it is per-device, but it now only writes
 * when the address book's membership actually moved, and that same change imports `people` rows which
 * MUST dirty the gate — so excluding it would buy nothing and only widen the carve-out.
 *
 * NOTE this only governs the change-detection GATE. These rows still ride the sync snapshot exactly as
 * before; `mergeSettings` resolves them local-wins, so a device never adopts a peer's cursor.
 *
 * See {@link DEVICE_LOCAL_SETTING_PREFIXES} for the same bar applied to keys that embed a runtime id.
 */
const DEVICE_LOCAL_SETTING_KEYS = new Set([
  // Count of cold starts on THIS device, gating the first-run hint window.
  'app_run_count',
  // Throttle cursor for THIS device's address-book auto-import.
  'contacts_last_sync',
  // Throttle cursor for THIS device's answered-info-request poll.
  'info_requests_last_pull',
  // Interval cursor for THIS device's Google-calendar sync attempt.
  'cal_google_synced_at',
  // Resume cursors for THIS device's calendar walk (forward bound / oldest point scanned).
  'cal_sync_through',
  'cal_backfill_through',
  // Which nudge title THIS device last used, so the next one doesn't repeat it.
  'last_nudge_variant',
]);

/**
 * The same admission bar as {@link DEVICE_LOCAL_SETTING_KEYS}, for key FAMILIES whose exact key isn't
 * knowable ahead of time because it embeds a runtime id.
 *
 * Kept as an explicit prefix list rather than a loose pattern so it stays as auditable as the exact-match
 * set: a prefix admits only keys that a single module builds by concatenating its own constant with an id
 * it owns.
 */
const DEVICE_LOCAL_SETTING_PREFIXES = [
  // `shared_circle_last_pull:<sharedCircleId>` — the per-circle throttle cursor for THIS device's relay
  // poll (`SHARED_CIRCLE_LAST_PULL_PREFIX` in `lib/shared-circles/sync.ts`). It is written with a FRESH
  // `Date.now()` every time the 3-minute window opens, so unlike a re-asserted flag the identical-value
  // guard in `setSetting` can never absorb it: any foreground more than 3 minutes after the previous one
  // dirtied the gate from inside the maintenance block that races the call-home, and the pass that
  // followed re-pulled the whole ~17.7MB snapshot instead of probing. Per-device by construction — a
  // peer's poll timestamp would wrongly suppress this device's own poll.
  'shared_circle_last_pull:',
];

/** Whether a `settings` write to `key` is per-device bookkeeping — see {@link DEVICE_LOCAL_SETTING_KEYS}. */
export function isDeviceLocalSettingKey(key: string): boolean {
  if (DEVICE_LOCAL_SETTING_KEYS.has(key)) return true;
  return DEVICE_LOCAL_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix));
}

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
 * The value {@link userDataVersion} holds before anything has been written. It is a monotonic counter
 * that starts here and only ever increments, so "the version at launch" is a CONSTANT.
 *
 * Exported because the paired call-home needs that launch baseline to pair a re-hydrated digest
 * against. Reading it from here rather than snapshotting `getUserDataVersion()` at import time keeps the
 * baseline independent of import ORDER: a snapshot means "whatever had been written by the time MY module
 * was evaluated", which any refactor could shift either side of startup's housekeeping writes — and the
 * failure is silent, because the only symptom is sync quietly getting expensive (or, in the other
 * direction, a local repair going unpushed). See `paired-callhome.ts`.
 */
export const INITIAL_USER_DATA_VERSION = 0;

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

/**
 * Depth of nested {@link runWhileWritingDeviceLocalSetting} scopes currently open. While > 0, a write to
 * the otherwise-synced `settings` table does NOT advance {@link userDataVersion}: the row being written
 * is per-device bookkeeping (see {@link DEVICE_LOCAL_SETTING_KEYS}), not a user edit a sync must carry.
 */
let deviceLocalSettingWriteDepth = 0;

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
  // user-data rows can't be mistaken for a local edit and defeat the digest probe. The same holds
  // key-by-key inside the synced `settings` table (see {@link DEVICE_LOCAL_SETTING_KEYS}) — which the
  // WRITE has to declare via its own scope, because this event carries only a table name, never the key.
  addDatabaseChangeListener((event) => {
    if (
      !BOOKKEEPING_TABLES.has(event.tableName) &&
      syncSnapshotApplyDepth === 0 &&
      deviceLocalSettingWriteDepth === 0
    ) {
      userDataVersion += 1;
    }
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

/**
 * Run `fn` — a `settings` write to one of {@link DEVICE_LOCAL_SETTING_KEYS} — without letting it advance
 * {@link userDataVersion}. The key-level analogue of {@link runWhileApplyingSyncSnapshot}, and reentrant
 * for the same reason.
 *
 * Correct because the native update hook fires SYNCHRONOUSLY during the write (expo-modules-core
 * delivers events synchronously; on iOS the SQLite hook runs inline on the JS thread during `*Sync`
 * calls), so bracketing the statement is enough to catch its own event and nothing else. Applied inside
 * `setSetting`/`deleteSetting` rather than at each call site, so every writer of a device-local key is
 * correct automatically and the allowlist stays the single place this is decided.
 *
 * The UI `version` bump still happens — these values drive real reactive readers (the first-run hint
 * window); only the sync change-detection signal is held back.
 */
export function runWhileWritingDeviceLocalSetting<T>(fn: () => T): T {
  deviceLocalSettingWriteDepth += 1;
  try {
    return fn();
  } finally {
    deviceLocalSettingWriteDepth -= 1;
  }
}
