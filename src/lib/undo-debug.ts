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
// ─────────────────────────────────────────────────────────────────────────────

/** Master switch. When false every helper is a no-op and the HUD renders null. */
export const UNDO_DEBUG = true;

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
}

/** Current store version. Changes on every counter/event mutation. */
export function getVersion(): number {
  return version;
}

/** Push one line into the ring buffer and notify subscribers (the HUD). */
export function noteEvent(line: string): void {
  if (!UNDO_DEBUG) return;
  events.push({ at: Date.now(), line });
  while (events.length > MAX_EVENTS) events.shift();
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
