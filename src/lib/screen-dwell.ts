/**
 * Screen DWELL tracker — turns the point-in-time `screen_view` stream into a "time split between the
 * tabs" measurement. `screen_view` says a user *reached* a screen; it never says how long they stayed,
 * so a per-tab time breakdown can only ever be approximated from gaps between consecutive views. This
 * accumulates that time DIRECTLY instead: it times the active screen and, on the next navigation (or an
 * explicit flush), emits one `screen_time { screen, seconds }` for the screen just left.
 *
 * The tracker is deliberately a pure state machine — no timers, no globals, no PostHog. The caller
 * injects `emit` (→ `captureEvent('screen_time', …)`) and drives it with `Date.now()` from
 * `@/lib/analytics`; the desktop shell + root layout own the POLICY of WHEN to pause (see below). This
 * keeps every threshold decision unit-testable with a fake clock.
 *
 * ── Pausing (why it isn't just enter→enter wall-clock) ───────────────────────────────
 * A tab left open while the user is elsewhere is NOT time-on-tab. So counting is paused — and the gap
 * discarded — whenever the user isn't actually looking at the current screen:
 *   - app backgrounded / window minimized (root layout, via `AppState`/visibility),
 *   - 60s with no interaction (root layout idle watcher, web/desktop only),
 *   - the desktop shell fronts the Assistant CHROME view over the (occluded) app webview — the shell
 *     times the Assistant itself, so the app view must stop counting the tab underneath it.
 * `pause()`/`resume()` bracket those windows; a `pause` while paused or a `resume` while running is a
 * no-op, so overlapping reasons (idle AND backgrounded) can't double-subtract or resurrect a segment.
 *
 * Sub-second dwells (a pass-through tab) and implausibly long ones (a guard that failed to pause for an
 * hour+) are dropped rather than emitted, so the series stays honest without a downstream filter.
 */

export type ScreenDwellEmit = (screen: string, seconds: number) => void;

/** Below this, a screen was passed through, not dwelt on — don't emit. */
const MIN_DWELL_SECONDS = 1;
/** Above this, a pause guard clearly failed (device left on) — drop rather than skew the split. */
const MAX_DWELL_SECONDS = 60 * 60;

export interface ScreenDwellTracker {
  /** Flush the current screen's accrued time, then begin timing `screen` (paused-aware). */
  enter(screen: string, now: number): void;
  /** Stop accruing (idle / backgrounded / app view occluded) WITHOUT ending the screen. */
  pause(now: number): void;
  /** Resume accruing the same screen after a pause. No-op if running or if no screen is active. */
  resume(now: number): void;
  /** Emit the active screen's total (when within [MIN,MAX]s) and clear it. */
  flush(now: number): void;
  /** Discard the active screen WITHOUT emitting (teardown / test isolation). */
  reset(): void;
  /** TEST-ONLY snapshot of internal state. */
  _state(): { screen: string | null; accruedMs: number; running: boolean; paused: boolean };
}

export function createScreenDwellTracker(emit: ScreenDwellEmit): ScreenDwellTracker {
  let screen: string | null = null;
  let accruedMs = 0;
  // Timestamp the current RUNNING segment began, or null when paused / between screens.
  let segmentStart: number | null = null;
  // Sticky "the user isn't looking" flag: set by pause(), cleared by resume(). `enter()` honours it so a
  // navigation that happens while backgrounded/occluded starts the next screen already paused.
  let paused = false;

  function accrue(now: number): void {
    if (segmentStart !== null) {
      accruedMs += Math.max(0, now - segmentStart);
      segmentStart = null;
    }
  }

  function flush(now: number): void {
    if (screen === null) return;
    accrue(now);
    const seconds = Math.round(accruedMs / 1000);
    if (seconds >= MIN_DWELL_SECONDS && seconds <= MAX_DWELL_SECONDS) emit(screen, seconds);
    screen = null;
    accruedMs = 0;
  }

  function enter(next: string, now: number): void {
    flush(now);
    screen = next;
    accruedMs = 0;
    segmentStart = paused ? null : now;
  }

  function pause(now: number): void {
    accrue(now);
    paused = true;
  }

  function resume(now: number): void {
    paused = false;
    if (screen !== null && segmentStart === null) segmentStart = now;
  }

  function reset(): void {
    screen = null;
    accruedMs = 0;
    segmentStart = null;
    paused = false;
  }

  return {
    enter,
    pause,
    resume,
    flush,
    reset,
    _state: () => ({ screen, accruedMs, running: segmentStart !== null, paused }),
  };
}
