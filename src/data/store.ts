import { addDatabaseChangeListener } from '@/data/native-sqlite';
import { recordCountedTable } from '@/lib/user-data-version-record';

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
 * would re-pull the whole ~23.9MB snapshot every idle sync instead of skipping it (see `paired-callhome.ts`).
 */
const BOOKKEEPING_TABLES = new Set([
  'paired_desktop',
  'import_events',
  // The per-device shared-circle relay-consumption watermark (see `shared_circle_op_cursors` in
  // `data/schema.ts`). The foreground poll advances it on its own schedule with no user-data change
  // behind it, and it never crosses to the paired desktop. Housed in its OWN table PRECISELY so it can
  // be classified here by table name — the only thing the native change hook reports — instead of
  // depending on a synchronous scope or the async-delivery suppression credit to catch its write, which
  // a late-delivered iOS change event outlasted once the credit had drained ("phantom +N on an idle
  // foreground"). A genuine `shared_circles` edit (rename, roster) is a DIFFERENT table and still counts.
  'shared_circle_op_cursors',
  // The per-device relay OUTBOX (see `shared_circle_outbox` in `data/schema.ts`). Enqueue/clear
  // shadows a write to a table that DOES count (`shared_circle_contributions` /
  // `shared_circle_evictions`), so counting it again would double-report one user edit — and the
  // retry-driven clear that lands minutes later, once the relay answers, carries no user change at
  // all. Same reasoning, and the same table-name classification, as the op cursor above.
  'shared_circle_outbox',
]);

/**
 * Per-device BOOKKEEPING KEYS inside the otherwise-synced `settings` table — the key-level counterpart to
 * {@link BOOKKEEPING_TABLES}. The list, the admission bar and the reasoning live in
 * `data/device-local-settings.ts`, which is dependency-free so the snapshot BODY builders on both ends can
 * read the same set without opening a database; re-exported here because the store is where every existing
 * caller looks for it.
 *
 * A key-level set is needed because {@link BOOKKEEPING_TABLES} is TABLE-granular and `settings` as a whole
 * must keep syncing (themes, name order, the user's profile and the shared-circle triad all live there and
 * are genuinely shared). It also can't be enforced in the change listener: the native update hook reports
 * only a table name, never the row or key that changed, so the only place that knows a write is device-local
 * is the write itself — hence {@link runWhileWritingDeviceLocalSetting}, applied by
 * `setSetting`/`deleteSetting`.
 */
export { isDeviceLocalSettingKey } from '@/data/device-local-settings';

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
 * phone re-pulls the whole ~23.9MB snapshot forever instead of issuing the cheap `/sync-digest.json`
 * probe. Bracketing the apply's synchronous transaction with this depth suppresses exactly its own
 * churn while leaving genuine user edits (which happen OUTSIDE the scope) counted.
 */
let syncSnapshotApplyDepth = 0;

/**
 * Depth of nested {@link runWhileWritingDeviceLocalSetting} scopes currently open. While > 0, a write to
 * the otherwise-synced `settings` table does NOT advance {@link userDataVersion}: the row being written
 * is per-device bookkeeping (see `data/device-local-settings.ts`), not a user edit a sync must carry.
 */
let deviceLocalSettingWriteDepth = 0;

/**
 * Depth of nested {@link runWhileStampingInfoRequestPollCursor} scopes currently open. While > 0, a write
 * to the otherwise-synced `info_requests` table does NOT advance {@link userDataVersion}: the only column
 * being written is `checked_at`, this device's round-robin poll cursor, not a user edit a sync must carry.
 *
 * WHY A THIRD SCOPE rather than adding `info_requests` to {@link BOOKKEEPING_TABLES}: that set is
 * TABLE-granular, and this table carries REAL user data the Mac reads — `answer_json`, `status` and
 * `received_at`, written when a friend answers an info request. Listing the table would stop an arriving
 * ANSWER dirtying the gate too, which is exactly the change that must trigger a push. Only the cursor
 * column is device-local, and the native update hook reports a table name and nothing else, so — as with
 * the per-key `settings` carve-out — the only place that knows which column moved is the write itself.
 *
 * `markInfoRequestsChecked` already declined to call `bumpVersion()` for this reason, but the explicit
 * bump was never the path that mattered: the native change listener fires once PER ROW regardless, so up
 * to 200 stamped rows a cycle (21 observed in real captures) advanced the counter anyway. Same shape as
 * the `settings` cursor leak — an author suppressed the explicit bump and the implicit path leaked.
 */
let infoRequestPollCursorWriteDepth = 0;

/**
 * Rows written inside a suppression scope whose change events have NOT arrived yet.
 *
 * THIS IS THE FIX for the assumption both scopes above were built on. They are SYNCHRONOUS depth
 * counters, so they only suppress an event that fires inline with the write. On iOS that is false: a
 * device reported `fg=6790; def=17412` for one plain foreground — 17,412 bumps landed AFTER the apply's
 * scope had closed, and inline + deferred (24,202) matched the row count the snapshot apply rewrites. A
 * depth counter structurally cannot cover an event delivered on a later tick, so every sync's own apply
 * dirtied the gate, `knownDigest` was withheld forever, and the phone re-pulled ~23.9MB every pass.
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
 * hook fires for — which is why it is a good basis for the credit. Guarded on every access because
 * the web build's host client is a different object with no `getFirstSync`; there, this returns null.
 *
 * NOT trusted on its own. A device that had just applied a ~24k-row snapshot reported
 * `suppressed rows counted so far: 1` for the whole session, i.e. this measurement contributed ~nothing
 * across the largest write the app ever makes. Whatever the platform reason, a safety bound that can
 * silently read zero is not a safety bound, so callers now DECLARE the row count they are about to write
 * and this only ever raises that floor (see {@link withSuppressionScope}).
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
 *
 * `declaredRows` is what the CALLER knows it is about to write — `applyMergedSnapshot` has the merged
 * arrays in hand, a device-local settings write is one row — and it is the primary source of the count.
 * `total_changes()` can only RAISE it (a trigger, a cascade, a delete the caller didn't tally), never
 * lower it, so an unavailable or non-advancing platform counter degrades to "exactly what the caller
 * declared" instead of to zero. That is the difference between a bound and a starved bound: the device
 * that motivated this had a whole session's suppressed-row total of 1 across a 24k-row apply, which made
 * `reseatMergedWatermark`'s budget ~0 and pinned its watermark at 0 forever.
 */
function withSuppressionScope<T>(open: () => void, close: () => void, fn: () => T, declaredRows: number): T {
  // Only the OUTERMOST scope accounts. A nested scope's rows are inside its parent's span too, so
  // accounting at every level would credit the same row once per level and leave surplus credit behind
  // to absorb genuine edits.
  const outermost =
    syncSnapshotApplyDepth + deviceLocalSettingWriteDepth + infoRequestPollCursorWriteDepth === 0;
  const changesBefore = outermost ? readTotalRowChanges() : null;
  const eventsBefore = userDataEventCount;
  let completed = false;
  open();
  try {
    const result = fn();
    completed = true;
    return result;
  } finally {
    close();
    const changesAfter = outermost ? readTotalRowChanges() : null;
    const measured = changesBefore !== null && changesAfter !== null ? changesAfter - changesBefore : 0;
    // A body that THREW did not write what it promised, so its declaration is void — crediting it anyway
    // would leave surplus credit behind to absorb the next genuine edit. Whatever it managed before
    // failing is still in `total_changes()`, so the measured floor covers a partial write on its own.
    const rows = outermost ? Math.max(measured, completed ? declaredRows : 0) : 0;
    if (rows > 0) {
      suppressedRowTotal += rows;
      // Rows this scope wrote, minus the ones whose events already arrived inline while it was open.
      // Inline delivery makes this zero, so nothing about that path changes.
      const outstanding = rows - (userDataEventCount - eventsBefore);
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

/**
 * Trailing-debounce timer + window for the BOOKKEEPING-ONLY refresh path (see {@link emitBookkeepingSoon}).
 *
 * A pure {@link BOOKKEEPING_TABLES} write — overwhelmingly the paired-desktop `last_synced_at` heartbeat
 * that `updatePairedDesktopConnection` stamps on EVERY foreground sync pass — carries no user data and
 * feeds only the Settings "last synced …" label ({@link usePairedDesktop}), which does not need
 * sub-second freshness. Routing it through the 140ms {@link emitSoon} was a measured people-list hog on
 * an 8.3k-person DB: the heartbeat bumps the store, the reload runs, and the fold cannot yet prove the
 * churn was irrelevant because iOS has not delivered the row's change event (640–840ms late) — so it
 * full-scans (`SCAN cause=events-in-flight tables=[paired_desktop…]`/`tables=[none] delta=1 seenAll=0`
 * in the device log). Debouncing this path just PAST that delivery latency does two things at once: the
 * heartbeat's own change event arrives and is classified BEFORE the bump fires, so the people reload
 * folds in O(1) instead of scanning, and a burst of heartbeats collapses into at most one refresh per
 * window. A concurrent non-bookkeeping event still takes the fast {@link emitSoon} path and supersedes
 * this timer (see {@link fire}), so nothing user-facing is ever delayed by it.
 */
let bookkeepingTimer: ReturnType<typeof setTimeout> | null = null;
const BOOKKEEPING_EMIT_MS = 1000;

/**
 * How long after a background→active transition every coalesced emit collapses into ONE bump — the
 * "single reconciliation pass" for a resume.
 *
 * A resume is not a burst of writes 140ms apart; it is a THUNDERING HERD spread over a second or two.
 * Every interval that iOS froze fires at once, the foreground maintenance battery starts, the paired
 * call-home stamps its heartbeat, the info-request and shared-circle polls tick — each landing far
 * enough apart that {@link SOFT_EMIT_MS}'s 140ms trailing debounce closes between them and fires a
 * SEPARATE bump. Every one of those bumps re-runs every mounted loader. The 2026-08-17 capture measured
 * the result as the worst single event of the session: a 1,325ms full scan and a 3,837ms JS-thread block
 * on resume, then another 2,739ms block two seconds later.
 *
 * Inside this window {@link emitSoon} arms exactly one timer for the END of the window and then stops
 * re-arming, so N writes produce ONE bump instead of N. It is deliberately a hair over the 640–840ms
 * iOS change-event delivery latency measured on this database, so the herd's own late-delivered events
 * land INSIDE the window and are classified before the single bump fires — the same reasoning as
 * {@link BOOKKEEPING_EMIT_MS}, which is why the reconciling reload folds instead of scanning.
 *
 * Nothing user-initiated is delayed: an explicit `bumpVersion()` calls {@link fire} directly, which
 * clears the pending timer and notifies immediately. The user cannot have touched anything yet anyway —
 * this window covers the interval between the app becoming active and the first frame being interactive.
 */
const RESUME_COALESCE_MS = 900;

/** When the current resume-coalescing window ends (epoch ms); 0 when not resuming. */
let resumeCoalesceUntil = 0;

/**
 * Open a resume-coalescing window (see {@link RESUME_COALESCE_MS}). Called from the root layout's
 * `AppState` listener on background→active, BEFORE the foreground battery it triggers.
 */
export function noteAppForegrounded(): void {
  resumeCoalesceUntil = Date.now() + RESUME_COALESCE_MS;
}

/** Test seam: forget any open resume-coalescing window. */
export function __resetResumeCoalescingForTest(): void {
  resumeCoalesceUntil = 0;
}

/**
 * SQLite's `total_changes()` as of the last {@link fire}, or null before the first one (and on any
 * platform without the counter). The baseline that tells a genuine write apart from the change-event
 * ECHO of one already rendered — see {@link isRedundantChangeEcho}.
 */
let lastFiredRowTotal: number | null = null;

/**
 * PURE: is an arriving row-change event merely the ECHO of writes a bump already covered?
 *
 * Every explicit writer (`setCircle`, `recordSkip`, `addTouchpoint`, …) writes its row and then calls
 * `bumpVersion()` in the SAME tick, so subscribers re-render against the finished write immediately.
 * iOS then delivers that row's native change event LATE — measured at 640–840ms after the write on an
 * 8.3k-person database — and the listener used to `emitSoon()` for it unconditionally. That second bump
 * carries NO new information, but the store has no way to say so, so it re-runs EVERY `useDbValue`
 * loader in the mounted tree (people, contact points, relationships, tags, meet-ups, place coords,
 * added locations, shared circles, …) and re-renders every screen a second time. On the person screen
 * that doubled the cost of one circle pick and was the residual ~800ms JS-thread block after each
 * `sc #<n>`: cascade one at the write, cascade two ~800ms later when the echo landed.
 *
 * `total_changes()` counts rows modified, so it is exactly the right discriminator: if it has not
 * advanced past the value captured at the last bump, no row exists that subscribers have not already
 * seen, and the event can be dropped. Anything that DID write — a background job that never bumps, a
 * sync apply, a peer merge — advances the counter and still notifies normally, so this can only ever
 * drop a duplicate, never a change. Degrades to "always notify" wherever the counter is unavailable
 * (the web/sql.js host), which is also where there is no native listener to double-fire.
 */
export function isRedundantChangeEcho(
  lastFiredTotal: number | null,
  currentTotal: number | null,
): boolean {
  if (lastFiredTotal === null || currentTotal === null) return false;
  return currentTotal <= lastFiredTotal;
}

// ── Runaway version-bump detector (pure diagnostic) ─────────────────────────────────────────────
// A write → bumpVersion → re-render → write FEEDBACK LOOP pegs the renderer at ~100% CPU while the
// screen looks merely "slow": every bump re-runs every `useDbValue` loader, which on desktop reads
// the whole people list back through the sql.js contextBridge (structured-clone per row), and if a
// version-triggered read leads to another write the cycle never ends. In a PRODUCTION web bundle
// React strips the warnings that would normally name this ("getSnapshot should be cached", "Maximum
// update depth exceeded"), so it runs silently. This watches the bump RATE and — WELL above any
// legitimate burst — emits ONE throttled warning carrying the offending call stack, so such a loop
// names itself in the launch logs instead of only showing up as CPU.
//
// It is strictly non-behavioral: it never changes whether/when a bump fires, and it stays silent in
// normal use — `emitSoon` coalesces real write bursts to ~1 bump / 140ms and explicit `bumpVersion`
// calls are per user action, both orders of magnitude below the threshold.
const RUNAWAY_BUMP_RATE_PER_SEC = 30;
const RUNAWAY_WARN_THROTTLE_MS = 5000;
let bumpWindowStartAt = 0;
let bumpWindowCount = 0;
let lastRunawayWarnAt = 0;

// ── writer-stack capture for the feedback-loop report ────────────────────────────────────────────
// The `use-dunbar-data.ts` loop-breaker halts the write→bump→reload loop at ~40 value-APPLIES, which —
// because one bump fans out to every mounted loader — is often only a handful of BUMPS, below the
// 30/sec threshold above. So that detector's stack usually never fires, and the loop-breaker's own
// Sentry report is stamped with the reporting shim's stack (useless: it can't see the writer). The one
// stack that names the culprit is the one at the BUMP site — the writer that triggered it. We capture
// it HERE, whenever bumps arrive in tight succession (a microtask loop, not a coalesced burst or spaced
// user actions), and hand it to the loop-breaker via {@link takeRunawayWriterStack}. Capture is gated
// on a sub-frame inter-bump gap so normal use never pays for a stack read.
const LOOP_BUMP_GAP_MS = 16; // ~one frame: successive bumps closer than this are a loop, not UI churn
let lastBumpAt = 0;
let loopBumpStack: string | null = null;

/** Swappable so tests can assert the contract without spying on the console. */
let reportRunawayBumps: (bumpsInWindow: number, stack: string) => void = (bumpsInWindow, stack) => {
  // eslint-disable-next-line no-console -- deliberate: the only channel a production desktop build has
  console.warn(
    `[store] Runaway version bumps: ${bumpsInWindow} within ~1s — a write → bumpVersion → ` +
      `re-render → write feedback loop is pegging the renderer. Offending call stack:\n${stack}`,
  );
};

function noteBumpForRunawayDetection(): void {
  const now = Date.now();
  // Tight-succession capture: a bump arriving within a frame of the previous one is a feedback loop,
  // not UI churn (coalesced bursts fire once; user actions are far apart). Record the WRITER's stack —
  // the live call chain here is `fire ← emit ← bumpVersion ← <repository writer> ← <consumer effect>` —
  // overwriting so the LATEST writer in the burst wins. Consumed + cleared by `takeRunawayWriterStack`.
  if (lastBumpAt !== 0 && now - lastBumpAt <= LOOP_BUMP_GAP_MS) {
    loopBumpStack = new Error('version bump feedback loop (writer stack)').stack ?? loopBumpStack;
  }
  lastBumpAt = now;
  if (now - bumpWindowStartAt >= 1000) {
    bumpWindowStartAt = now;
    bumpWindowCount = 0;
    // Bound staleness: a captured stack older than the current 1s window can't belong to a loop the
    // loop-breaker is reporting now, so drop it rather than mis-attribute a later, unrelated report.
    loopBumpStack = null;
  }
  bumpWindowCount += 1;
  if (
    bumpWindowCount > RUNAWAY_BUMP_RATE_PER_SEC &&
    now - lastRunawayWarnAt >= RUNAWAY_WARN_THROTTLE_MS
  ) {
    lastRunawayWarnAt = now;
    reportRunawayBumps(bumpWindowCount, new Error('runaway version bump').stack ?? '(no stack captured)');
  }
}

/** Test seam: replace the runaway reporter (default logs to the console). */
export function __setRunawayBumpReporter(fn: (bumpsInWindow: number, stack: string) => void): void {
  reportRunawayBumps = fn;
}

/**
 * The call stack captured at the most recent tight-succession version bump (see
 * {@link noteBumpForRunawayDetection}), or null when none is pending. Returns AND clears it, so the
 * `use-dunbar-data.ts` loop-breaker can re-home its Sentry report onto the WRITER that triggered the
 * feedback loop instead of its own reporting shim. Null in normal use — only a microtask loop fills it.
 */
export function takeRunawayWriterStack(): string | null {
  const stack = loopBumpStack;
  loopBumpStack = null;
  return stack;
}

/** Test seam: clear the runaway-bump detector's rolling-window state. */
export function __resetRunawayBumpDetector(): void {
  bumpWindowStartAt = 0;
  bumpWindowCount = 0;
  lastRunawayWarnAt = 0;
  lastBumpAt = 0;
  loopBumpStack = null;
}

function fire(): void {
  // A real (immediate or coalesced) bump supersedes any pending soft emit — and any pending
  // bookkeeping-only emit — so we never double-fire for the same logical change.
  if (softTimer) {
    clearTimeout(softTimer);
    softTimer = null;
  }
  if (bookkeepingTimer) {
    clearTimeout(bookkeepingTimer);
    bookkeepingTimer = null;
  }
  version += 1;
  // Baseline the echo filter BEFORE notifying: a listener that writes during its own re-render must
  // still get a bump for that write, so its rows have to land ABOVE this mark (see
  // {@link isRedundantChangeEcho}).
  lastFiredRowTotal = readTotalRowChanges();
  noteBumpForRunawayDetection();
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
  // Resume: one bump for the whole herd. Arm for the END of the window and then leave the timer alone,
  // so later arrivals join the same reconciliation instead of each pushing a trailing 140ms window out
  // (which is how a resume produced several full cascades). See {@link RESUME_COALESCE_MS}.
  const now = Date.now();
  if (now < resumeCoalesceUntil) {
    if (softTimer) return;
    softTimer = setTimeout(() => {
      softTimer = null;
      fire();
    }, resumeCoalesceUntil - now);
    return;
  }
  if (softTimer) clearTimeout(softTimer);
  softTimer = setTimeout(() => {
    softTimer = null;
    fire();
  }, SOFT_EMIT_MS);
}

/**
 * Coalesced emit for a BOOKKEEPING-ONLY write burst, on a longer window than {@link emitSoon} so the
 * write's own (late-delivered) change event is classified before the bump fires and the people reload
 * folds instead of full-scanning (see {@link BOOKKEEPING_EMIT_MS}).
 *
 * A faster path always wins: if a normal soft emit is already pending, that bump (≤140ms away) will
 * refresh everyone including this bookkeeping row, so we don't also arm the slow timer; and any
 * subsequent {@link emitSoon}/{@link fire} clears this timer. The window RE-ARMS on each bookkeeping
 * event (trailing debounce), so a steady heartbeat settles to one refresh per window rather than one
 * per event.
 */
function emitBookkeepingSoon(): void {
  if (batchDepth > 0) {
    pending = true;
    return;
  }
  // A normal (fast) refresh is already scheduled; it covers this row too, so don't arm the slow path.
  if (softTimer) return;
  if (bookkeepingTimer) clearTimeout(bookkeepingTimer);
  bookkeepingTimer = setTimeout(() => {
    bookkeepingTimer = null;
    fire();
  }, BOOKKEEPING_EMIT_MS);
}

if (expoDb) {
  // Debounced UI bump on ANY write (Settings' "last synced" row needs to refresh on a bookkeeping
  // write too), but the USER-DATA counter advances only for non-bookkeeping tables so a `paired_desktop`
  // write can never dirty the paired call-home's change-detection signal — and never while a device-sync
  // snapshot apply is in flight (see {@link runWhileApplyingSyncSnapshot}), so the sync's own rewrite of
  // user-data rows can't be mistaken for a local edit and defeat the digest probe. The same holds
  // key-by-key inside the synced `settings` table (see `data/device-local-settings.ts`) — which the
  // WRITE has to declare via its own scope, because this event carries only a table name, never the key.
  addDatabaseChangeListener((event) => {
    const isBookkeeping = BOOKKEEPING_TABLES.has(event.tableName);
    if (!isBookkeeping) {
      userDataEventCount += 1;
      if (
        syncSnapshotApplyDepth > 0 ||
        deviceLocalSettingWriteDepth > 0 ||
        infoRequestPollCursorWriteDepth > 0
      ) {
        // Inline delivery: the open scope covers it, and the scope's own accounting sees this event so
        // it will not also hand out a credit for the same row.
      } else if (suppressionCredit > 0) {
        // Deferred delivery: this is a scope's own write arriving a tick late. Spend its credit rather
        // than mistaking the sync's rewrite for a local edit (see {@link suppressionCredit}).
        suppressionCredit -= 1;
        scheduleCreditDrain();
      } else {
        userDataVersion += 1;
        // Attribute the movement to the table that caused it. Debug-gated inside, and only reachable for
        // events that already got past both suppression paths — see `countedTables` for why the per-job
        // attribution alone pointed the last fix at a job that never wrote.
        recordCountedTable(event.tableName);
      }
    }
    // Inside a batch the notification is already coalesced to the unwind, so take that path directly
    // rather than paying a `total_changes()` read per row of a bulk write.
    if (batchDepth > 0) {
      emitSoon();
      return;
    }
    // Drop the late echo of a write whose own `bumpVersion()` already refreshed every subscriber —
    // otherwise one circle pick pays the whole reload cascade twice (see {@link isRedundantChangeEcho}).
    if (isRedundantChangeEcho(lastFiredRowTotal, readTotalRowChanges())) return;
    // A pure per-device bookkeeping write (the paired-desktop `last_synced_at` heartbeat and friends)
    // refreshes only the Settings "last synced" label, so it takes the longer-debounced path: the delay
    // lets its late-delivered change event classify BEFORE the bump, so the people reload folds in O(1)
    // instead of full-scanning, and a heartbeat burst collapses to one refresh (see
    // {@link emitBookkeepingSoon}). Anything carrying user data keeps the fast path.
    if (isBookkeeping) {
      emitBookkeepingSoon();
      return;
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
 * ASYNC analogue of {@link runBatched}, for the cold-start maintenance cascade in
 * `app/_layout.tsx`.
 *
 * `runBatched` coalesces only a SYNCHRONOUS write burst — its batch closes at the
 * first `await`. The cascade `await`s between jobs, and each people-writing backfill
 * (age-out, circle sort, contact sync, and the fire-and-forget birthday / address /
 * thumbnail / photo backfills the contacts chain launches) makes real `people`
 * writes that each bump the version, so without coalescing every one fired its OWN
 * full `computePeople` recompute (N jobs → N ~600ms scans, blocking the cold-start
 * JS thread right as the first taps land).
 *
 * This holds every UI recompute — explicit `bumpVersion()` AND the native per-row
 * change events (delivered a tick+ late on iOS) — for the WHOLE async span of `fn`,
 * then flushes EXACTLY ONE bump when the outermost scope closes. Callers should
 * `await whenChangeEventsSettle()` as the last thing inside `fn` so the tail of the
 * write burst is absorbed here rather than firing extra recomputes after release.
 *
 * The single terminal bump is emitted in a `finally`, so the list ALWAYS reflects
 * the final on-disk state — the last write wins — even if `fn` throws or is
 * interrupted partway; the throw is re-raised after the bump. Shares the batch depth
 * with {@link runBatched} (the two nest correctly), and flushes nothing when `fn`
 * wrote nothing, so it never triggers a spurious recompute.
 */
export async function runCoalescedAsync<T>(fn: () => Promise<T>): Promise<T> {
  batchDepth += 1;
  try {
    return await fn();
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
 *
 * `rows` is the number of rows `fn` is about to write, which the caller knows exactly (the merged
 * snapshot's array lengths) and the platform's `total_changes()` demonstrably may not report. It is the
 * floor for both the credit and the reseat budget — pass it whenever it is known, because a scope that
 * declares nothing and lands on a platform where the counter doesn't move is accounted as zero rows and
 * silently starves `reseatMergedWatermark` (see {@link getSuppressedRowTotal}).
 */
export function runWhileApplyingSyncSnapshot<T>(fn: () => T, rows = 0): T {
  return withSuppressionScope(
    () => {
      syncSnapshotApplyDepth += 1;
    },
    () => {
      syncSnapshotApplyDepth -= 1;
    },
    fn,
    rows,
  );
}

/**
 * Run `fn` — a `settings` write to a key `data/device-local-settings.ts` classifies as per-device
 * bookkeeping — without letting it advance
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
    // One settings row, by construction: this wraps a single `setSetting`/`deleteSetting`. Declared so
    // the credit is granted even where `total_changes()` is unavailable (see `withSuppressionScope`).
    1,
  );
}

/**
 * Run `fn` — a write that touches ONLY the `checked_at` poll cursor on `info_requests` — without letting
 * it advance {@link userDataVersion}. The column-level analogue of
 * {@link runWhileWritingDeviceLocalSetting}, and reentrant for the same reason. See
 * {@link infoRequestPollCursorWriteDepth} for why this cannot be a {@link BOOKKEEPING_TABLES} entry.
 *
 * CALLER'S OBLIGATION, and it is the whole safety argument: `fn` must write NOTHING but `checked_at`.
 * Any other column on this table (`answer_json`, `status`, `received_at`) is user data the Mac reads, and
 * suppressing its arrival would keep an answered info request from ever triggering the push that carries
 * it. `markInfoRequestsChecked` is the sole caller and is a single-column `UPDATE ... SET checked_at`;
 * this schema has no triggers to widen it.
 *
 * SUPPRESSING THE TRIGGER IS NOT WITHHOLDING THE ROW. `info_requests` rides no snapshot — the full-database
 * push is its only transport — so the rows must still travel. They do: this changes only whether the
 * cursor write DIRTIES the change counter, never what a push contains. A push happening for any other
 * reason still carries every `info_requests` row, `checked_at` included.
 *
 * `declaredRows` is deliberately 0 — unlike the single-row settings write, the caller cannot know how many
 * of its tokens still exist, so the count is left to the `total_changes()` bracket in
 * {@link withSuppressionScope}. Declaring the token count would OVER-credit whenever a token had been
 * answered or expired away, and surplus credit is the one error that matters here: it would absorb the
 * change event of a real edit and delay a genuine push. A measured-only count can only ever credit rows
 * that actually changed; where the platform counter is unavailable it credits nothing and the gate simply
 * behaves as it does today.
 */
export function runWhileStampingInfoRequestPollCursor<T>(fn: () => T): T {
  return withSuppressionScope(
    () => {
      infoRequestPollCursorWriteDepth += 1;
    },
    () => {
      infoRequestPollCursorWriteDepth -= 1;
    },
    fn,
    0,
  );
}
