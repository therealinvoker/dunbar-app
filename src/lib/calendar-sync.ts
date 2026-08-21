import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { useSyncExternalStore } from 'react';

import { initDatabaseSync } from '@/data/init';
import {
  type CalendarMeeting,
  countCalendarPeople,
  getSetting,
  recomputeAllScores,
  recomputeCalendarPeople,
  recordCalendarMeetings,
  setSetting,
} from '@/data/repository';
import { hasConnectedGoogleAccounts, syncGoogleCalendars } from '@/lib/calendar-google-sync';
import { notifyImportComplete } from '@/lib/circle-resort';
import { getCalendarAccess, requestCalendarAccess, scanCalendarWindow } from '@/lib/contacts';
import { runMeetingGuessEnrichment } from '@/lib/meeting-guess-run';
import { DAY_MS } from '@/lib/rhythm';

/**
 * Durable, resumable calendar import.
 *
 * The scan is broken into small, bounded "steps" so it can run a slice at a time
 * — in the foreground for instant progress, and via a registered background task
 * when the app is minimised or fully closed. Progress survives termination
 * because the cursors below live in the SQLite `settings` table, and re-scanning
 * is idempotent (meetings are deduped by id), so a step can be safely repeated.
 *
 * Each step does two things:
 *   1. Forward sync — pick up events created since the last run.
 *   2. One backfill chunk — walk one more window further into history.
 */

const TASK_NAME = 'dunbar-calendar-sync';

const YEAR_MS = 365 * DAY_MS;
/** How far back into history we backfill. */
const LOOKBACK_YEARS = 10;
/** History scanned per backfill step (kept under iOS's event-query span cap). */
const BACKFILL_WINDOW_MS = YEAR_MS;
/** Safety cap on foreground step loops (LOOKBACK_YEARS worth of windows + slack). */
const MAX_FOREGROUND_STEPS = 40;
/** How often the OS may wake us to make background progress, in minutes. */
const BACKGROUND_INTERVAL_MIN = 15;

// Persisted cursors (settings table).
const KEY_PERM = 'cal_perm'; // 'granted' once the user has approved access
/**
 * Forward sync upper bound (ms). Exported ONLY so `seed.ts`'s default can be pinned to it — the
 * cursor is otherwise module-private, and a reader outside this file would be a bug.
 */
export const KEY_SYNC_THROUGH = 'cal_sync_through';
/** Oldest point scanned so far (ms). Exported for the same single reason as {@link KEY_SYNC_THROUGH}. */
export const KEY_BACKFILL_THROUGH = 'cal_backfill_through';
const KEY_BACKFILL_DONE = 'cal_backfill_done'; // '1' when history is fully covered

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

export type CalendarSyncStatus = 'idle' | 'running' | 'done' | 'error';

export type CalendarSyncState = {
  status: CalendarSyncStatus;
  /** overall backfill coverage, 0..1 */
  fraction: number;
  /** people currently sourced from the calendar */
  imported: number;
  /** true when the user hasn't granted calendar access */
  needsPermission: boolean;
  /** true when the platform has no calendar (e.g. web) */
  unavailable: boolean;
};

const INITIAL: CalendarSyncState = {
  status: 'idle',
  fraction: 0,
  imported: 0,
  needsPermission: false,
  unavailable: false,
};

let state: CalendarSyncState = INITIAL;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function patch(next: Partial<CalendarSyncState>) {
  state = { ...state, ...next };
  emit();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot() {
  return state;
}

export type SyncStepResult = {
  granted: boolean;
  unavailable: boolean;
  /** backfill complete (forward sync always keeps running) */
  done: boolean;
  fraction: number;
  importedTotal: number;
};

/**
 * Run one bounded slice of the calendar import and persist progress. Safe to
 * call from anywhere (foreground loop or background task) and safe to repeat —
 * deduping makes re-scans idempotent. Never prompts for permission.
 */
export async function runCalendarSyncStep(): Promise<SyncStepResult> {
  const access = await getCalendarAccess();
  if (access.unavailable) {
    return { granted: false, unavailable: true, done: true, fraction: 0, importedTotal: 0 };
  }
  if (!access.granted) {
    return { granted: false, unavailable: false, done: false, fraction: 0, importedTotal: 0 };
  }

  const now = Date.now();
  const floor = now - LOOKBACK_YEARS * YEAR_MS;

  const syncThroughStr = await getSetting(KEY_SYNC_THROUGH);
  const backfillThroughStr = await getSetting(KEY_BACKFILL_THROUGH);
  const backfillDone = (await getSetting(KEY_BACKFILL_DONE)) === '1';

  const meetings: CalendarMeeting[] = [];

  // 1) Forward sync: catch events created/started since the last run.
  if (syncThroughStr) {
    const from = Number(syncThroughStr);
    if (now > from) meetings.push(...(await scanCalendarWindow(from, now)));
  }

  // 2) One backfill chunk, walking further back into history.
  let backfillThrough = backfillThroughStr ? Number(backfillThroughStr) : now;
  let nextBackfillDone = backfillDone;
  if (!backfillDone) {
    const chunkEnd = backfillThrough;
    const chunkStart = Math.max(floor, backfillThrough - BACKFILL_WINDOW_MS);
    meetings.push(...(await scanCalendarWindow(chunkStart, chunkEnd)));
    backfillThrough = chunkStart;
    if (chunkStart <= floor) nextBackfillDone = true;
  }

  const { newMeetings, affectedEmails } = await recordCalendarMeetings(meetings);
  await recomputeCalendarPeople(affectedEmails);
  // Fold the new meeting signal into the unified cross-source score. Only when
  // this slice actually found meetings, so empty backfill windows stay cheap.
  if (newMeetings > 0) {
    await recomputeAllScores();
    // Infer a low-confidence home city for friends who have meetings but no
    // address/city on file, so the Where roster can place them. Idempotent and
    // guarded (guesses only for home-less friends); best-effort, never throws.
    await runMeetingGuessEnrichment();
    // First source ever → auto-sort; a genuinely new source → re-sort prompt;
    // an already-connected calendar re-sync is a silent no-op (deduped inside).
    await notifyImportComplete('calendar');
  }

  // Advance + persist cursors so the next step (here or in the background)
  // resumes exactly where this one stopped.
  await setSetting(KEY_SYNC_THROUGH, String(now));
  await setSetting(KEY_BACKFILL_THROUGH, String(backfillThrough));
  if (nextBackfillDone) await setSetting(KEY_BACKFILL_DONE, '1');

  const fraction = nextBackfillDone ? 1 : clamp01((now - backfillThrough) / (now - floor));
  const importedTotal = await countCalendarPeople();
  return { granted: true, unavailable: false, done: nextBackfillDone, fraction, importedTotal };
}

/** Whether there's still history left to backfill (drives launch-time resume). */
export async function hasPendingCalendarSync(): Promise<boolean> {
  const granted = (await getSetting(KEY_PERM)) === 'granted';
  if (!granted) return false;
  return (await getSetting(KEY_BACKFILL_DONE)) !== '1';
}

/**
 * Kick off (or resume) the import from the foreground. Prompts for permission
 * if needed, registers the background task so work continues if the app is
 * closed, then drives steps to completion while publishing progress.
 */
export function startCalendarImport(): void {
  if (state.status === 'running') return;
  patch({ ...INITIAL, status: 'running' });

  void (async () => {
    const access = await requestCalendarAccess();
    if (access.unavailable) {
      patch({ status: 'error', unavailable: true, needsPermission: false });
      return;
    }
    if (!access.granted) {
      patch({ status: 'error', needsPermission: true });
      return;
    }
    await setSetting(KEY_PERM, 'granted');
    await registerCalendarSyncTask();

    try {
      for (let i = 0; i < MAX_FOREGROUND_STEPS; i++) {
        const r = await runCalendarSyncStep();
        if (r.unavailable) {
          patch({ status: 'error', unavailable: true });
          return;
        }
        if (!r.granted) {
          patch({ status: 'error', needsPermission: true });
          return;
        }
        patch({ fraction: r.fraction, imported: r.importedTotal });
        if (r.done) {
          patch({ status: 'done', fraction: 1 });
          return;
        }
        // Yield so the UI can paint between bounded steps.
        await new Promise((res) => setTimeout(res, 0));
      }
      // Foreground cap reached; the background task will finish the remainder.
      patch({ status: 'done' });
    } catch {
      patch({ status: 'error' });
    }
  })();
}

/**
 * Resume a previously-granted import silently (no prompt) — used on launch so a
 * scan interrupted by closing the app picks back up. No-ops when nothing is
 * pending or permission was never granted.
 */
export function resumeCalendarImport(): void {
  if (state.status === 'running') return;

  void (async () => {
    if (!(await hasPendingCalendarSync())) return;
    patch({ ...INITIAL, status: 'running' });
    await registerCalendarSyncTask();
    try {
      for (let i = 0; i < MAX_FOREGROUND_STEPS; i++) {
        const r = await runCalendarSyncStep();
        if (r.unavailable || !r.granted) {
          patch({ status: 'idle' });
          return;
        }
        patch({ fraction: r.fraction, imported: r.importedTotal });
        if (r.done) {
          patch({ status: 'done', fraction: 1 });
          return;
        }
        await new Promise((res) => setTimeout(res, 0));
      }
      patch({ status: 'done' });
    } catch {
      patch({ status: 'error' });
    }
  })();
}

/** Reset the UI banner back to idle (e.g. after the user dismisses it). */
export function resetCalendarSyncBanner(): void {
  if (state.status === 'running') return;
  patch({ ...INITIAL });
}

/** Subscribe to calendar-sync progress from any component. */
export function useCalendarSync(): CalendarSyncState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Background task body. Runs headless when the OS wakes the app, so it must
 * initialise the database itself and never prompt. One slice per wake-up; the
 * persisted cursors mean progress accrues across many wake-ups until done.
 */
TaskManager.defineTask(TASK_NAME, async () => {
  try {
    initDatabaseSync();
    const r = await runCalendarSyncStep();
    // Also pull connected Google accounts (refresh-token auto-sync) on each wake
    // so newly created events and second-account events surface without a manual
    // refresh. Best-effort — never blocks or fails the on-device step. `force`
    // bypasses the foreground interval gate (background wakes are already
    // OS-rate-limited to ~BACKGROUND_INTERVAL_MIN).
    await syncGoogleCalendars({ force: true }).catch(() => undefined);
    // Keep the task registered while Google accounts still need periodic syncing,
    // even once the on-device backfill is complete; only stop when neither path
    // has work left.
    if ((r.done || r.unavailable) && !(await hasConnectedGoogleAccounts())) {
      await unregisterCalendarSyncTask();
    }
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

/** Register the periodic background task (idempotent; skipped where restricted). */
export async function registerCalendarSyncTask(): Promise<void> {
  try {
    const status = await BackgroundTask.getStatusAsync();
    if (status === BackgroundTask.BackgroundTaskStatus.Restricted) return;
    if (await TaskManager.isTaskRegisteredAsync(TASK_NAME)) return;
    await BackgroundTask.registerTaskAsync(TASK_NAME, {
      minimumInterval: BACKGROUND_INTERVAL_MIN,
    });
  } catch {
    // Background scheduling is best-effort; foreground sync still works.
  }
}

/** Stop the background task (called once history is fully backfilled). */
export async function unregisterCalendarSyncTask(): Promise<void> {
  try {
    if (await TaskManager.isTaskRegisteredAsync(TASK_NAME)) {
      await BackgroundTask.unregisterTaskAsync(TASK_NAME);
    }
  } catch {
    // ignore
  }
}
