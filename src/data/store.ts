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

/**
 * Rows written inside a suppression scope whose change events have NOT arrived yet.
 *
 * THIS IS THE FIX for the assumption both scopes above were built on. They are SYNCHRONOUS depth
 * counters, so they only suppress an event that fires inline with the write. On iOS that is false: a
 * device reported `fg=6790; def=17412` for one plain foreground — 17,412 bumps landed AFTER the apply's
 * scope had closed, and inline + deferred (24,202) matched the row count the snapshot apply rewrites. A
 * depth counter structurally cannot cover an event delivered on a later tick, so every sync's own apply
 * dirtied the gate, `knownDigest` was withheld forever, and the phone re-pulled ~17MB every pass.
 *
 * So instead of trying to be open at the right MOMENT, a scope now leaves behind a CREDIT: the number of
 * rows it wrote whose events it did not already see. A later non-bookkeeping event spends a credit
 * instead of advancing {@link userDataVersion}. That works identically whether events are delivered
 * inline (credit is zero, the depth counter did the job, nothing changes) or a tick later (the credit
 * absorbs exactly the apply's own churn).
 *
 * The row count comes from SQLite's own `total_changes()`, read across the scope's SYNCHRONOUS body — so
 * it is exact and, because JS is single-threaded and the body cannot yield, no user edit can contaminate
 * it. That is what keeps a genuine concurrent edit from being swallowed: an edit made outside the scope
 * is not in the count, so its event finds no credit to spend and correctly advances the counter.
 *
 * Credit is also EXPIRED once events stop arriving (see {@link scheduleCreditDrain}), so a credit that
 * is never claimed — a row whose event SQLite coalesced away, or a bookkeeping row that inflated
 * `total_changes()` — cannot sit around waiting to swallow a real edit minutes later.
 */
let suppressionCredit = 0;

/**
 * Cumulative rows written inside outermost suppression scopes. Unlike {@link suppressionCredit} this is
 * never spent or expired — it is the audit trail the call-home reads to bound how much of a pass's
 * counter movement the pass itself could have caused (see {@link getSuppressedRowTotal}).
 */
let suppressedRowTotal = 0;

/**
 * Every non-bookkeeping change event ever seen, suppressed or not. Distinct from
 * {@link userDataVersion}, which is the subset that counted as a user edit. Used to tell whether a
 * scope's events were delivered inline (so no credit is owed) and to detect that a burst has drained.
 */
let userDataEventCount = 0;

/** Pending credit-expiry turn, and the event count when it was scheduled (to detect "still arriving"). */
let creditDrainTimer: ReturnType<typeof setTimeout> | null = null;
let creditDrainEventMark = 0;

/**
 * How long the credit waits for its events before being written off as never coming.
 *
 * Not a sleep the drain waits out — the timer RE-ARMS on every event, so a burst of 24k spread across
 * many ticks keeps it alive indefinitely and expiry only ever fires after the burst has genuinely gone
 * quiet. The interval only sets how long "quiet" has to last, and it is the one number here that is a
 * judgement call, so it is sized by which way each error goes: too short cuts a legitimate burst short
 * and the gate withholds (a wasted pull — expensive, correct), too long leaves unclaimed credit around
 * to absorb a real edit (a push delayed until the next local write — cheap, briefly wrong). Seconds is
 * comfortably longer than the tick-scale gaps within one delivery burst and far shorter than the idle
 * gap before a user's next edit.
 */
const SUPPRESSION_CREDIT_GRACE_MS = 2000;

/**
 * Read SQLite's cumulative row-change counter, or null when unavailable.
 *
 * `total_changes()` counts exactly the rows an INSERT/UPDATE/DELETE modified — the same rows the update
 * hook fires for — which is why it is the right basis for the credit. Guarded on every access because
 * the web build's host client is a different object with no `getFirstSync`; there, this returns null,
 * no credit is ever granted, and behaviour is exactly what it is today (web has no change listener at
 * all, so there is nothing to suppress).
 */
function readTotalRowChanges(): number | null {
  const handle = expoDb as { getFirstSync?: (sql: string) => unknown } | null;
  if (!handle || typeof handle.getFirstSync !== 'function') return null;
  try {
    const row = handle.getFirstSync('SELECT total_changes() AS n') as { n?: unknown } | null;
    return typeof row?.n === 'number' ? row.n : null;
  } catch {
    return null;
  }
}

/**
 * (Re)arm the credit-expiry check. Activity-debounced rather than a countdown the caller waits out: the
 * mark is refreshed by every event, so when the timer fires having seen more events it simply re-arms.
 * Expiry therefore happens only after {@link SUPPRESSION_CREDIT_GRACE_MS} of genuine quiet, no matter how
 * long the burst takes or how it is chunked across ticks.
 */
function scheduleCreditDrain(): void {
  creditDrainEventMark = userDataEventCount;
  if (creditDrainTimer) return;
  creditDrainTimer = setTimeout(() => {
    creditDrainTimer = null;
    // Events still flowing — this turn tells us nothing, so wait for another quiet one.
    if (userDataEventCount !== creditDrainEventMark) {
      scheduleCreditDrain();
      return;
    }
    suppressionCredit = 0;
  }, SUPPRESSION_CREDIT_GRACE_MS);
  if (typeof creditDrainTimer === 'object' && typeof creditDrainTimer.unref === 'function') {
    creditDrainTimer.unref();
  }
}

/**
 * Run `fn` inside a suppression scope, then credit whatever it wrote but did not already see delivered.
 *
 * Shared by both scopes so the async-delivery correction is applied uniformly: whichever one is open,
 * the accounting is the same and neither can regress the other. `open`/`close` move that scope's own
 * depth counter, which still does the whole job on a platform that delivers events inline.
 */
function withSuppressionScope<T>(open: () => void, close: () => void, fn: () => T): T {
  // Only the OUTERMOST scope accounts. A nested scope's rows are inside its parent's `total_changes()`
  // span too, so measuring at every level would credit the same row once per level and leave surplus
  // credit behind to absorb genuine edits.
  const outermost = syncSnapshotApplyDepth + deviceLocalSettingWriteDepth === 0;
  const changesBefore = outermost ? readTotalRowChanges() : null;
  const eventsBefore = userDataEventCount;
  open();
  try {
    return fn();
  } finally {
    close();
    const changesAfter = outermost ? readTotalRowChanges() : null;
    if (changesBefore !== null && changesAfter !== null) {
      suppressedRowTotal += changesAfter - changesBefore;
      // Rows this scope wrote, minus the ones whose events already arrived inline while it was open.
      // Inline delivery makes this zero, so nothing about that path changes.
      const outstanding = changesAfter - changesBefore - (userDataEventCount - eventsBefore);
      if (outstanding > 0) {
        suppressionCredit += outstanding;
        scheduleCreditDrain();
      }
    }
  }
}

/** Cumulative non-bookkeeping change events seen. Exposed for the async-delivery regression tests. */
export function getUserDataEventCount(): number {
  return userDataEventCount;
}

/**
 * Every row ever written inside an outermost suppression scope, as measured by `total_changes()`.
 *
 * The paired call-home uses the DELTA of this across a sync pass as the upper bound on how much of any
 * {@link userDataVersion} movement that pass could legitimately have caused itself — see
 * `reseatMergedWatermark` in `paired-callhome.ts`. Measured synchronously across a scope body that
 * cannot yield, so it counts the sync's own rows and nothing else, no matter when the events land.
 */
export function getSuppressedRowTotal(): number {
  return suppressedRowTotal;
}

/**
 * Resolve once the change-event stream has been quiet for {@link SUPPRESSION_CREDIT_GRACE_MS}.
 *
 * Activity-debounced, not a sleep: the deadline is pushed out by every arriving event, so a burst of
 * 24k spread over many ticks keeps this pending and it settles only when delivery has genuinely
 * finished. Callers use it to read a version that is settled rather than mid-burst. Never rejects, and
 * resolves immediately-ish on a platform that delivers nothing at all (web), where there is no burst to
 * wait for.
 */
export function whenChangeEventsSettle(): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      const mark = userDataEventCount;
      const timer = setTimeout(() => {
        if (userDataEventCount === mark) resolve();
        else check();
      }, SUPPRESSION_CREDIT_GRACE_MS);
      if (typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
    };
    check();
  });
}

/** Rows written under suppression still awaiting their change event. Exposed for tests + diagnostics. */
export function getSuppressionCredit(): number {
  return suppressionCredit;
}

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
    if (!BOOKKEEPING_TABLES.has(event.tableName)) {
      userDataEventCount += 1;
      if (syncSnapshotApplyDepth > 0 || deviceLocalSettingWriteDepth > 0) {
        // Inline delivery: the open scope covers it, and the scope's own accounting sees this event so
        // it will not also hand out a credit for the same row.
      } else if (suppressionCredit > 0) {
        // Deferred delivery: this is a scope's own write arriving a tick late. Spend its credit rather
        // than mistaking the sync's rewrite for a local edit (see {@link suppressionCredit}).
        suppressionCredit -= 1;
        scheduleCreditDrain();
      } else {
        userDataVersion += 1;
      }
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
 * suppressed for the rows it writes. Without this, the sync's own apply would look like a local edit and
 * withhold the digest from the paired call-home probe on every pass (see {@link syncSnapshotApplyDepth}).
 *
 * Suppression is NOT just the depth counter. iOS delivers the change events a tick after this
 * synchronous body returns, which the counter cannot cover, so the scope also credits the rows it wrote
 * and the listener spends those credits when the events land — see {@link suppressionCredit} for the
 * device measurement that disproved the inline-delivery assumption this used to rest on. Genuine user
 * edits, made OUTSIDE this scope, are not in the row count and so still advance the counter under either
 * delivery mode.
 *
 * UI notifications (`emitSoon`) are deliberately NOT suppressed, so the screen still refreshes after a
 * sync. Reentrant (nested scopes share the same suppression) and always closes the scope even if `fn`
 * throws. Returns whatever `fn` returns.
 */
export function runWhileApplyingSyncSnapshot<T>(fn: () => T): T {
  return withSuppressionScope(
    () => {
      syncSnapshotApplyDepth += 1;
    },
    () => {
      syncSnapshotApplyDepth -= 1;
    },
    fn,
  );
}

/**
 * Run `fn` — a `settings` write to one of {@link DEVICE_LOCAL_SETTING_KEYS} — without letting it advance
 * {@link userDataVersion}. The key-level analogue of {@link runWhileApplyingSyncSnapshot}, and reentrant
 * for the same reason.
 *
 * Covers a deferred event the same way the apply scope does — the row it writes is credited and the
 * listener spends that credit whenever the event lands (see {@link suppressionCredit}), so a
 * device-local write cannot dirty the gate on a platform that delivers events off-tick. Applied inside
 * `setSetting`/`deleteSetting` rather than at each call site, so every writer of a device-local key is
 * correct automatically and the allowlist stays the single place this is decided.
 *
 * The UI `version` bump still happens — these values drive real reactive readers (the first-run hint
 * window); only the sync change-detection signal is held back.
 */
export function runWhileWritingDeviceLocalSetting<T>(fn: () => T): T {
  return withSuppressionScope(
    () => {
      deviceLocalSettingWriteDepth += 1;
    },
    () => {
      deviceLocalSettingWriteDepth -= 1;
    },
    fn,
  );
}
