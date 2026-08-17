// ─────────────────────────────────────────────────────────────────────────────
// TEMPORARY: shared diagnostic buffer for the Circles swipe-move "Undo" bug.
//
// Component-level instrumentation kept missing the real code path, so this module
// is the SINGLE source of truth for the diagnostic: a ring buffer + counters that
// BOTH the data layer (`src/data/repository.ts`) and the UI (`circles.tsx`,
// `_layout.tsx`) write into, and one root-mounted HUD reads. Because every circle
// mutation goes through the repository, the repo-layer counters capture EVERY move
// regardless of which UI path (swipe card, picker, board, undo) triggered it — so
// nothing can be missed this round.
//
// It is NON-BEHAVIORAL: every export is a pure side effect (a counter bump + a log
// push). It never claims a touch responder and never alters gesture recognition.
// Flip `UNDO_DEBUG` to false to make the whole thing inert (all `note*` helpers
// early-return and the HUD renders nothing). Delete this file + its call-sites to
// remove the diagnostic entirely.
//
// The on-screen HUD has since been removed; the SAME buffer is now streamed to a
// laptop log server over the LAN (see the "LAN debug forwarder" section at the
// bottom of this file, and `scripts/debug-log-server.mjs`). Nothing here changed
// behaviorally — the forwarder is a pure, fire-and-forget side effect hooked into
// the existing `emit()`/`noteEvent` path.
// ─────────────────────────────────────────────────────────────────────────────

import { Platform } from 'react-native';
import * as Updates from 'expo-updates';
import Constants from 'expo-constants';

/**
 * Master switch. When false every helper is a no-op — no `Date.now()`, no string work, no ring-buffer
 * write, no stall-watchdog timer and no LAN POST to {@link DEBUG_LOG_URL}.
 *
 * SHIPPED OFF. In the app bundle this evaluates to `false`, so the whole diagnostic (which the 1.4.19
 * build left armed, POSTing over the LAN and running the heartbeat timer) is inert on device. It is
 * left ON only under Jest — where `JEST_WORKER_ID` is always set and a real device never is — so the
 * diagnostic's own suites keep exercising the armed forwarder/watchdog/`PERF` paths exactly as they did
 * when the flag was a plain `true`. This is the "flip the flag off" the shipped app needs without
 * silencing the tests that cover the scaffolding. Delete this file + its call-sites to remove the
 * diagnostic entirely.
 */
// ⚠️ TEMPORARY PERF PROBE ({@link BUILD_MARKER}) — ARMED ON for an on-device capture.
// This ships on 1.4.21 (the people-list freeze-fix code) with the diagnostic ON so
// the numbers are POST-FIX and directly comparable to the Aug 12 pre-fix baseline.
// While `true`, every device running THIS bundle forwards PERF / noteScanCause /
// jsblock over the LAN to DEBUG_LOG_URL. REVERT with the rest of the probe commit —
// restore the Jest-only form so the shipped app is dark again:
//   typeof process !== 'undefined' &&
//   !!(process as { env?: Record<string, string | undefined> }).env?.JEST_WORKER_ID
export const UNDO_DEBUG = true;

/**
 * Stable tag stamped on every forwarded record (session-start + each batch) so a
 * captured session can ALWAYS be attributed to this exact diagnostic bundle and
 * never confused with the clean 1.4.21 (dark) build again. Bump the suffix if a
 * new probe is cut. Purely additive metadata — the `lines` shapes are unchanged,
 * so scan/duration parsing stays apples-to-apples with the Aug 12 baseline.
 */
export const BUILD_MARKER = 'perf-probe-1.4.21';

export type UndoDebugEvent = { at: number; line: string };

/**
 * Cumulative counters shown in the HUD header. The first three are DATA-LAYER
 * writes (impossible to miss — every circle mutation lands here); the rest are
 * UI-layer signals routed in from `circles.tsx`, plus the global root touch count.
 */
export type UndoDebugCounters = {
  /** `repository.setCircle` calls (bump-immediately manual move). */
  setCircle: number;
  /** `repository.setCircleQuiet` calls (swipe move + undo revert path). */
  setCircleQuiet: number;
  /** `repository.removeFromCircle` calls (de-circle to Network). */
  removeFromCircle: number;
  /** `onMoveCommit` entered → a swipe genuinely committed. */
  commits: number;
  /** The undo HANDLER (`cancelPendingMove`) actually ran. */
  taps: number;
  /** Raw touchStart landed on the real `PendingMoveRow` confirm strip. */
  touches: number;
  /** `PendingMoveRow` mounted (the strip carrying the ONLY undo handler). */
  rowMounts: number;
  /** Raw touchStart landed on a `CircleContactCard` reveal band (decorative Undo). */
  revealTouches: number;
  /** Passive touchStart reaching the React root (proves touches hit the JS tree). */
  rootTouches: number;
};

const counters: UndoDebugCounters = {
  setCircle: 0,
  setCircleQuiet: 0,
  removeFromCircle: 0,
  commits: 0,
  taps: 0,
  touches: 0,
  rowMounts: 0,
  revealTouches: 0,
  rootTouches: 0,
};

/** Ring buffer of the last few events (newest last). */
const events: UndoDebugEvent[] = [];
const MAX_EVENTS = 10;
const subs = new Set<() => void>();

/**
 * Monotonic store version, bumped on EVERY `emit()`. The HUD reads this through
 * `useSyncExternalStore(subscribe, getVersion)` so it re-renders on each change
 * even under the React Compiler — the counters/events objects are read AFTER the
 * version, so the compiler can't hoist their (previously reference-stable) reads.
 */
let version = 0;

function emit(): void {
  version += 1;
  subs.forEach((fn) => fn());
  // Additive, non-behavioral: fan the same change out to the LAN forwarder. It
  // batches on a timer and swallows every error, so it can never affect the UI.
  scheduleForward();
}

/** Current store version. Changes on every counter/event mutation. */
export function getVersion(): number {
  return version;
}

/** Push one line into the ring buffer and notify subscribers. */
export function noteEvent(line: string): void {
  if (!UNDO_DEBUG) return;
  const at = Date.now();
  events.push({ at, line });
  while (events.length > MAX_EVENTS) events.shift();
  // Queue the line for the next LAN batch (see the forwarder section below). The
  // ring buffer above is trimmed for the display; the forwarder keeps every line
  // that hasn't been flushed yet so nothing is lost between flushes. The stamp
  // rides along in a parallel array so a batch says WHEN each of its lines
  // happened, not merely which window it fell in — see `flushForward`.
  if (forwardingEnabled) {
    pendingLines.push(line);
    pendingLineAt.push(at);
  }
  emit();
}

/** Subscribe to buffer/counter changes; returns an unsubscribe fn. */
export function subscribe(fn: () => void): () => void {
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
}

/**
 * Snapshot accessors for the HUD (kept read-only for callers). Both return a
 * FRESH copy each call so the reference changes every render — belt-and-braces
 * against any memoization that reads them from a stable module-level reference
 * (the original frozen-HUD bug).
 */
export function getUndoDebugEvents(): readonly UndoDebugEvent[] {
  return events.slice();
}
export function getUndoDebugCounters(): Readonly<UndoDebugCounters> {
  return { ...counters };
}

// ── Data-layer notes ─────────────────────────────────────────────────────────
// Called at the TOP of the three repository circle mutations, so EVERY circle
// write is captured with the fn name, the id (first 4 chars) and the target
// circle — regardless of which UI path triggered it. Timestamp comes from the
// ring-buffer event (`at`).

type RepoWriteFn = 'setCircle' | 'setCircleQuiet' | 'removeFromCircle';
const REPO_TAG: Record<RepoWriteFn, string> = {
  setCircle: 'sc',
  setCircleQuiet: 'scq',
  removeFromCircle: 'rfc',
};

export function noteRepoWrite(fn: RepoWriteFn, id: string, circle: string): void {
  if (!UNDO_DEBUG) return;
  counters[fn] += 1;
  noteEvent(`${REPO_TAG[fn]} #${counters[fn]} ${id.slice(0, 4)}→${circle}`);
}

// ── UI-layer notes (routed in from circles.tsx) ──────────────────────────────

/** `onMoveCommit` entered — a swipe-move actually committed (copy path flagged). */
export function noteCommit(id: string, to: string, copy: boolean): void {
  if (!UNDO_DEBUG) return;
  counters.commits += 1;
  noteEvent(`COMMIT #${counters.commits} ${id.slice(0, 4)} to=${to}${copy ? ' (copy)' : ''}`);
}

/** The undo handler (`cancelPendingMove`) actually ran. */
export function noteTap(): void {
  if (!UNDO_DEBUG) return;
  counters.taps += 1;
}

/** Raw touchStart on the real `PendingMoveRow` confirm strip. */
export function noteStripTouch(): void {
  if (!UNDO_DEBUG) return;
  counters.touches += 1;
  noteEvent(`TOUCH #${counters.touches} hit strip`);
}

/** `PendingMoveRow` mounted — the strip carrying the ONLY undo handler. */
export function noteRowMount(id: string): void {
  if (!UNDO_DEBUG) return;
  counters.rowMounts += 1;
  noteEvent(`ROW mount #${counters.rowMounts} ${id.slice(0, 4)}`);
}

/** Raw touchStart on a `CircleContactCard` reveal band (decorative Undo, no handler). */
export function noteRevealTouch(): void {
  if (!UNDO_DEBUG) return;
  counters.revealTouches += 1;
  noteEvent(`REVEAL touch #${counters.revealTouches}`);
}

/**
 * Passive touchStart reaching the React root (set on the root-layout wrapper via
 * `onTouchStartCapture`). Proves whether ANY touch is reaching the React tree
 * during the undo attempts — rules out a frozen JS thread / OS-level touch loss /
 * a full-screen overlay. Deliberately does NOT log a line per touch (it would
 * flood the buffer); it only bumps the counter and refreshes the HUD.
 */
export function noteRootTouch(): void {
  if (!UNDO_DEBUG) return;
  counters.rootTouches += 1;
  emit();
}

// ── Cold-start / bottom-nav performance probes (TEMPORARY) ───────────────────
// Purely additive, on-device diagnostics for the bottom-nav / cold-start lag.
// They REUSE the same `noteEvent` → LAN-forwarder path as the undo diagnostic
// (nothing new to read on the laptop), and every helper early-returns when
// `UNDO_DEBUG` is off — no `Date.now()`, no string work, no forwarding — so they
// are inert in production and add no measurable overhead. Lines are prefixed so
// the laptop log greps cleanly:
//   NAV …    tab-press → screen-mount spans (answers "button vs screen")
//   PERF …   synchronous JS-thread occupancy around a named chunk (in ms)
//   PROBE …  the paired-sync reachability probe start/end (confirms it's async)

/**
 * Wall-clock (ms) of the last bottom-tab press, stamped by `noteTabPress`. Each
 * tab screen reports how long after this it first committed (`noteScreenMount`),
 * so a slow tap and a slow destination can be told apart. Module-level so the
 * single TabBar writer and every screen reader share ONE source of truth; 0
 * until the first press of the session.
 */
let lastTabPressAt = 0;

/**
 * Stamp the tab-press instant and log `NAV press <routeName>` — called BEFORE
 * `navigation.emit`/`navigate` in the TabBar. If a large gap elapses before this
 * line even appears in the log, the JS thread was busy when the user tapped
 * ("button slow to respond"); see `noteScreenMount` for the other half.
 */
export function noteTabPress(routeName: string): void {
  if (!UNDO_DEBUG) return;
  lastTabPressAt = Date.now();
  noteEvent(`NAV press ${routeName}`);
}

/**
 * Log a tab screen's FIRST commit as `NAV mount <route> +<delta>ms`, where delta
 * is the time since the last tab press. A fast `NAV press` followed by a late
 * `NAV mount` means the destination screen was slow to mount. `+-1ms` marks a
 * mount with no preceding press this session (e.g. the cold-start default tab).
 */
export function noteScreenMount(route: string): void {
  if (!UNDO_DEBUG) return;
  const delta = lastTabPressAt > 0 ? Date.now() - lastTabPressAt : -1;
  noteEvent(`NAV mount ${route} +${delta}ms`);
}

/** Log one `PERF <line>` timing line (caller supplies label + ms + any extras). */
export function notePerf(line: string): void {
  if (!UNDO_DEBUG) return;
  noteEvent(`PERF ${line}`);
}

/**
 * TEMPORARY (Where first-mount attribution): log `PERF <label> +<delta>ms` where
 * delta is the span since the last tab press — the SAME clock `noteScreenMount`
 * uses. Lets a screen drop finer-grained breadcrumbs BETWEEN press and mount
 * (e.g. `where render-start`, `where render-end`) to split the mount window into
 * module-eval/navigation vs synchronous-render vs commit phases. Inert when
 * `UNDO_DEBUG` is off.
 */
export function notePerfSincePress(label: string): void {
  if (!UNDO_DEBUG) return;
  const delta = lastTabPressAt > 0 ? Date.now() - lastTabPressAt : -1;
  noteEvent(`PERF ${label} +${delta}ms`);
}

/** Keys already logged by {@link notePerfSincePressOnce}, so each fires once. */
const perfSincePressOnceSeen = new Set<string>();

/**
 * Like {@link notePerfSincePress}, but logs at most ONCE per `key` for the whole
 * session. The de-dupe lives HERE (not at the call site) so a component can call
 * it unconditionally DURING render for a first-render breadcrumb without tripping
 * the lint rules that forbid reading/mutating a ref or module flag in render.
 * Inert when `UNDO_DEBUG` is off.
 */
export function notePerfSincePressOnce(key: string, label: string): void {
  if (!UNDO_DEBUG) return;
  if (perfSincePressOnceSeen.has(key)) return;
  perfSincePressOnceSeen.add(key);
  notePerfSincePress(label);
}

/**
 * Wall-clock (ms) of the last circle-picker LAUNCHER press, stamped by
 * {@link notePickerPress}. The picker reports both of its later milestones as a
 * delta from this, so "the button was slow" and "the sheet was slow" can be told
 * apart — the same press/mount split `noteTabPress`/`noteScreenMount` gives the
 * bottom tabs. Module-level so every launcher (person card, Today deck) and the
 * one picker share ONE clock; 0 until the first press of the session.
 */
let lastPickerPressAt = 0;

/** ms since the last launcher press, or -1 when the picker opened without one. */
function sincePickerPress(): number {
  return lastPickerPressAt > 0 ? Date.now() - lastPickerPressAt : -1;
}

/**
 * Wall-clock (ms) of the last `PICKER close`, stamped by {@link notePickerClose}.
 * The window between a close and the native dismissal that follows it is where
 * the "tap the launcher twice to reopen" bug lives, so it gets its own clock.
 */
let lastPickerCloseAt = 0;

/** ms since the picker was last asked to close, or -1 if it never has been. */
function sincePickerClose(): number {
  return lastPickerCloseAt > 0 ? Date.now() - lastPickerCloseAt : -1;
}

/**
 * Stamp the launcher press instant and log `PICKER press` — called as the FIRST
 * thing in the launcher's press handler, before the `setPickerVisible(true)`
 * that opens the sheet. A long gap between the surrounding `rootTouches` bump
 * and this line means the JS thread was busy when the user tapped.
 *
 * `alreadyVisible` separates a press that OPENS from one that lands while the
 * picker is already up and therefore does nothing — without it a swallowed tap
 * and a tap that never happened look identical in the stream.
 */
export function notePickerPress(alreadyVisible = false): void {
  if (!UNDO_DEBUG) return;
  if (alreadyVisible) {
    noteEvent('PICKER press ignored (visible=true)');
    return;
  }
  lastPickerPressAt = Date.now();
  noteEvent('PICKER press');
}

/** The picker's first visible commit: `PICKER open +<ms>ms n=<options>`. */
export function notePickerOpen(optionCount: number): void {
  if (!UNDO_DEBUG) return;
  noteEvent(`PICKER open +${sincePickerPress()}ms n=${optionCount}`);
}

/** The option list is computed, laid out and on screen: `PICKER ready +<ms>ms n=<options>`. */
export function notePickerReady(optionCount: number): void {
  if (!UNDO_DEBUG) return;
  noteEvent(`PICKER ready +${sincePickerPress()}ms n=${optionCount}`);
}

/** An option was tapped: `PICKER select <circle> +<ms>ms` (delta from the press that opened). */
export function notePickerSelect(circle: string): void {
  if (!UNDO_DEBUG) return;
  noteEvent(`PICKER select ${circle} +${sincePickerPress()}ms`);
}

/** Why the sheet is going away, and the start of the dismissal clock. */
export type PickerCloseReason = 'select' | 'backdrop' | 'cancel' | 'request';

/** The picker was asked to close: `PICKER close reason=<reason>`. */
export function notePickerClose(reason: PickerCloseReason): void {
  if (!UNDO_DEBUG) return;
  lastPickerCloseAt = Date.now();
  noteEvent(`PICKER close reason=${reason}`);
}

/**
 * The native sheet is actually GONE: `PICKER dismissed +<ms>ms`.
 *
 * The headline number for the reopen bug. On iOS a `<Modal>` keeps its children
 * mounted — including the full-screen backdrop that swallows taps — from the
 * moment `visible` goes false until this fires, so this delta IS the length of
 * the window in which a launcher tap cannot land.
 */
export function notePickerDismissed(): void {
  if (!UNDO_DEBUG) return;
  noteEvent(`PICKER dismissed +${sincePickerClose()}ms`);
}

/**
 * A tap that hit the closing sheet's backdrop instead of whatever was underneath
 * it: `PICKER ghost tap +<ms>ms after close`. This is the swallowed launcher
 * press caught in the act — if the user reports "I had to tap twice", there will
 * be one of these immediately before the `PICKER press` that finally worked.
 */
export function notePickerGhostTap(): void {
  if (!UNDO_DEBUG) return;
  noteEvent(`PICKER ghost tap +${sincePickerClose()}ms after close`);
}

/** Log one `PROBE <line>` line for the paired-sync reachability probe. */
export function noteProbe(line: string): void {
  if (!UNDO_DEBUG) return;
  noteEvent(`PROBE ${line}`);
}

/**
 * Time an async maintenance job WITHOUT changing its scheduling. Returns the
 * SAME value/promise `run()` produced, only attaching a passive observer that
 * logs `PERF maintenance <job> <ms>ms` when it settles — so it never alters the
 * job's own resolution, rejection, or concurrency. A no-op passthrough (zero
 * overhead) when the flag is off. Never throws beyond what `run()` itself throws.
 */
export function timeMaintenance<T>(job: string, run: () => T | Promise<T>): T | Promise<T> {
  if (!UNDO_DEBUG) return run();
  const t0 = Date.now();
  const out = run();
  if (out != null && typeof (out as { then?: unknown }).then === 'function') {
    // Observe settlement on a DERIVED promise (discarded) so the original `out`
    // still delivers its own result/rejection to the real awaiter untouched.
    (out as Promise<T>).then(
      () => notePerf(`maintenance ${job} ${Date.now() - t0}ms`),
      () => notePerf(`maintenance ${job} ${Date.now() - t0}ms (rejected)`),
    );
  } else {
    notePerf(`maintenance ${job} ${Date.now() - t0}ms`);
  }
  return out;
}

// ── LAN debug forwarder (TEMPORARY) ──────────────────────────────────────────
// Streams the SAME counters + event lines the HUD used to show to a laptop log
// server on the local network, so the diagnostic can be read on the Mac instead
// of on the phone screen. Purely additive and non-behavioral: it hooks the
// existing `emit()`/`noteEvent` path, batches on a timer, and swallows EVERY
// error (the server may be down or the phone off-Wi-Fi) — it never throws, never
// blocks the UI, and never alters any move/undo behavior.
//
// Payload shapes (each POST is one JSON object; the server also accepts arrays):
//   session-start: { type:'session-start', updateId, channel, runtimeVersion, platform, at }
//   batch:         { updateId, channel, runtimeVersion, at, counters:{…}, lines:[…] }
// EVERY payload carries the Expo Update ID so the laptop log confirms exactly
// which build produced it.

/**
 * The temporary LAN debug sink. An empty string disables forwarding entirely (no
 * timers, no network) without touching `UNDO_DEBUG`. Points at the developer's
 * Mac on the shared Wi-Fi; the app already has iOS Local Network permission from
 * paired-device sync, so no new prompt appears.
 *
 * RESOLVED AT RUNTIME, first non-empty wins, so the target can never again be a
 * stale IP baked into a shipped bundle:
 *   1. `EXPO_PUBLIC_DEBUG_LOG_URL` — inlined by Expo at bundle time.
 *   2. `expo.extra.debugLogUrl` — set per-publish in app config (this is how an
 *      instrumented probe build should point itself at the CURRENT Mac IP),
 *      read via expo-constants.
 *   3. The fallback below.
 *
 * WHY THE FALLBACK IS AN mDNS HOSTNAME AND NOT AN IP — DO NOT "FIX" IT BACK:
 * four consecutive capture attempts produced nothing because this fallback was a
 * raw LAN IP and the Mac's DHCP lease kept moving underneath it: 192.168.1.105 →
 * 192.168.1.59 (2026-08-16) → 192.168.1.87 (2026-08-17). Each move silently
 * pointed every on-device POST at a dead address, and because the forwarder
 * swallows all errors by design, the failure looked exactly like "the app never
 * emitted anything". A `.local` name is resolved fresh over Bonjour on each
 * lookup, so it survives a lease change; an IP baked into a shipped bundle
 * cannot. Bonjour is already proven in this exact environment — Dunbar's own
 * phone↔Mac LAN sync discovers the desktop by mDNS. Note the server must listen
 * dual-stack (see `scripts/debug-log-server.mjs`), because the phone may resolve
 * this name to IPv6 before IPv4.
 *
 * The env/extra overrides above still take precedence, so a one-off capture can
 * still be pinned to a literal address without editing this file.
 */
function resolveDebugLogUrl(): string {
  try {
    const fromEnv =
      typeof process !== 'undefined'
        ? (process as { env?: Record<string, string | undefined> }).env?.EXPO_PUBLIC_DEBUG_LOG_URL
        : undefined;
    if (typeof fromEnv === 'string' && fromEnv.length > 0) return fromEnv;
  } catch {
    // Ignore — fall through to app config / fallback.
  }
  try {
    const extra = Constants.expoConfig?.extra as { debugLogUrl?: unknown } | undefined;
    const fromExtra = extra?.debugLogUrl;
    if (typeof fromExtra === 'string' && fromExtra.length > 0) return fromExtra;
  } catch {
    // Ignore — fall through to fallback.
  }
  return 'http://Holmes-MacBook-Pro-624.local:19999/log';
}

export const DEBUG_LOG_URL = resolveDebugLogUrl();

/** How long new activity is coalesced before a batch is POSTed (rootTouches floods). */
const FLUSH_INTERVAL_MS = 700;

// Keep unit suites hermetic: under Jest we skip the real timers + network by
// default so unrelated suites don't emit LAN traffic or leave open sockets. The
// forwarder's own test opts back in via `__setForwardingEnabledForTests`. A real
// device never sets JEST_WORKER_ID, so this is inert in production.
const IS_JEST =
  typeof process !== 'undefined' &&
  !!(process as { env?: Record<string, string | undefined> }).env?.JEST_WORKER_ID;

let forwardingEnabled = UNDO_DEBUG && DEBUG_LOG_URL.length > 0 && !IS_JEST;

/** Event lines noted since the last flush (kept whole, unlike the trimmed HUD ring buffer). */
let pendingLines: string[] = [];
/** Wall-clock stamp of each queued line, index-aligned with `pendingLines`. */
let pendingLineAt: number[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let sessionStarted = false;

type BuildTag = {
  updateId: string | null;
  channel: string | null;
  runtimeVersion: string | null;
};
let buildTag: BuildTag | null = null;

/**
 * Read the running build's identity from `expo-updates`, defensively. In dev
 * clients / Expo Go these accessors can be null OR throw, so each read is wrapped
 * and the whole thing can never blow up. Cached after the first successful read.
 * `updateId` falls back to `'embedded'` when the accessor returns nothing (an
 * embedded, non-OTA bundle) and to `null` only when the read throws.
 */
function getBuildTag(): BuildTag {
  if (buildTag) return buildTag;
  let updateId: string | null;
  try {
    const raw = Updates.updateId;
    updateId = typeof raw === 'string' && raw.length > 0 ? raw : 'embedded';
  } catch {
    updateId = null;
  }
  let channel: string | null;
  try {
    channel = typeof Updates.channel === 'string' && Updates.channel.length > 0 ? Updates.channel : null;
  } catch {
    channel = null;
  }
  let runtimeVersion: string | null;
  try {
    runtimeVersion =
      typeof Updates.runtimeVersion === 'string' && Updates.runtimeVersion.length > 0
        ? Updates.runtimeVersion
        : null;
  } catch {
    runtimeVersion = null;
  }
  buildTag = { updateId, channel, runtimeVersion };
  return buildTag;
}

/** Fire-and-forget POST. Swallows sync throws AND async rejections — never throws. */
function post(record: unknown): void {
  try {
    void fetch(DEBUG_LOG_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(record),
    }).catch(() => {
      // Server down / off-LAN — expected. Diagnostics must never surface here.
    });
  } catch {
    // `fetch` unavailable or a synchronous failure — swallow it.
  }
}

/** POST the one-time session-start record so the FIRST laptop line confirms the build. */
function emitSessionStart(): void {
  if (sessionStarted) return;
  sessionStarted = true;
  const tag = getBuildTag();
  post({
    type: 'session-start',
    buildMarker: BUILD_MARKER,
    updateId: tag.updateId,
    channel: tag.channel,
    runtimeVersion: tag.runtimeVersion,
    platform: Platform.OS,
    at: Date.now(),
  });
}

/**
 * Flush one batch: the current counter snapshot + every line noted since last
 * flush, each with its own stamp in `lineAt`.
 *
 * The per-line stamps matter more than they look. A batch's `at` is only the
 * moment it was POSTed, so a window holding a long stall recorded the stall's
 * length nowhere: every line inside it collapsed to one timestamp, and where the
 * time actually went could only be INFERRED (by reconstructing this timer's own
 * lateness against `FLUSH_INTERVAL_MS`). `lineAt` makes the gap read directly off
 * the log — the pair of adjacent lines it falls between names the culprit.
 */
function flushForward(): void {
  flushTimer = null;
  const lines = pendingLines;
  const lineAt = pendingLineAt;
  pendingLines = [];
  pendingLineAt = [];
  const tag = getBuildTag();
  post({
    buildMarker: BUILD_MARKER,
    updateId: tag.updateId,
    channel: tag.channel,
    runtimeVersion: tag.runtimeVersion,
    at: Date.now(),
    counters: { ...counters },
    lines,
    lineAt,
  });
}

/**
 * Called on every `emit()`. Ensures the session-start line is sent once, then
 * arms a single coalescing timer so a burst of activity becomes ONE batch.
 */
function scheduleForward(): void {
  if (!forwardingEnabled) return;
  emitSessionStart();
  startStallWatchdog();
  if (flushTimer == null) {
    flushTimer = setTimeout(flushForward, FLUSH_INTERVAL_MS);
    // Don't let the batch timer keep a Node process alive (matters for tooling/
    // tests); no-op on the React Native timer, which returns a number.
    (flushTimer as unknown as { unref?: () => void }).unref?.();
  }
}

// ── JS-thread stall watchdog (TEMPORARY) ─────────────────────────────────────
// Every `PERF` probe in this app times a chunk of work someone SUSPECTED, so the
// one thing the log could never show is time spent where nobody thought to
// measure. That blind spot is exactly where the residual picker lag turned out to
// live: after a circle pick the instrumented work adds up to ~20ms, yet the
// thread was unavailable for another 2-3 seconds (the native `onDismiss` sat
// undelivered that whole time, and this module's own 700ms flush timer fired ~2s
// late). This watchdog measures that directly and cheaply: a timer that should
// tick evenly can only fall behind if the JS thread was busy elsewhere, so its
// lateness IS the stall, whatever caused it.

/** How often the watchdog checks in. Frequent enough to bracket a stall, cheap enough to ignore. */
const STALL_TICK_MS = 250;

/**
 * Lateness worth a line. Well above ordinary timer jitter and a normal render, so
 * a `PERF jsblock` line always means a genuinely dropped stretch of frames rather
 * than a busy moment.
 */
const STALL_REPORT_MS = 400;

let stallTimer: ReturnType<typeof setInterval> | null = null;
let lastStallTickAt = 0;

/**
 * PURE: how much later than scheduled this watchdog tick ran, floored at 0.
 *
 * A timer never fires EARLY, so anything above zero is time the JS thread owed
 * this callback and spent elsewhere. Floored because clock adjustments (and Jest's
 * fake timers) can otherwise produce a negative "stall".
 */
export function jsStallLateness(previousTickAt: number, tickAt: number): number {
  return Math.max(0, tickAt - previousTickAt - STALL_TICK_MS);
}

/** PURE: whether a lateness is big enough to be a dropped stretch of frames rather than jitter. */
export function isJsStall(lateness: number): boolean {
  return lateness >= STALL_REPORT_MS;
}

function stallTick(): void {
  const now = Date.now();
  const late = jsStallLateness(lastStallTickAt, now);
  lastStallTickAt = now;
  if (isJsStall(late)) notePerf(`jsblock ${late}ms`);
}

/**
 * Arm the watchdog once, on the first forwarded activity of the session. Idle when
 * forwarding is off, so it costs nothing in production and never ticks in Jest.
 */
function startStallWatchdog(): void {
  if (!forwardingEnabled || stallTimer != null) return;
  lastStallTickAt = Date.now();
  stallTimer = setInterval(stallTick, STALL_TICK_MS);
  (stallTimer as unknown as { unref?: () => void }).unref?.();
}

/**
 * TEST-ONLY: toggle the forwarder and reset its transient state. Production code
 * uses the module-level gating above (`UNDO_DEBUG && DEBUG_LOG_URL` off Jest);
 * this exists so the forwarder's own suite can drive the real flush path.
 */
export function __setForwardingEnabledForTests(enabled: boolean): void {
  forwardingEnabled = enabled;
  if (flushTimer != null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (stallTimer != null) {
    clearInterval(stallTimer);
    stallTimer = null;
  }
  pendingLines = [];
  pendingLineAt = [];
  sessionStarted = false;
  buildTag = null;
}
