/**
 * Runtime Rhythm-reminder scheduler.
 *
 * Mirrors the birthday scheduler (`@/lib/birthday-notifications`): it
 * (re)schedules a SINGLE grouped daily "catch-up" reminder on app foreground —
 * and, so the content keeps up to date even if the app isn't opened, via a
 * lightweight registered background task (mirroring `calendar-sync`). All the
 * decision logic (who's in scope, who is due/overdue) lives in the pure
 * `@/lib/rhythm-reminders` module (which reuses the shared `isDrifting` rhythm
 * math); this file only does the I/O: read settings, read people, and talk to
 * expo-notifications.
 *
 * Model + rationale: rather than one notification per due person (spammy), we
 * schedule ONE repeating daily reminder at the user's chosen hour whose content
 * reflects how many in-scope people are currently drifting ("N people are due
 * for a catch-up"), name-dropping the most urgent one or two. Because Dunbar has
 * no true continuous background execution, the content reflects the latest KNOWN
 * drifting set: each foreground/background sync re-schedules it, and cancels it
 * entirely when nobody in scope is due so it never fires "0 people". Tapping it
 * opens Today, the reconnect surface.
 */

import * as BackgroundTask from 'expo-background-task';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';

import { initDatabaseSync } from '@/data/init';
import { getSetting, listPeople } from '@/data/repository';
import { parseScope } from '@/lib/circle-scope';
import { RHYTHM_REMINDER_ID } from '@/lib/notification-routing';
import { hasNotificationPermission } from '@/lib/notifications';
import { buildRhythmReminder } from '@/lib/rhythm-reminder-copy';
import {
  RHYTHM_DEFAULT_HOUR,
  type RhythmReminderSettings,
  selectDueForRhythm,
} from '@/lib/rhythm-reminders';

const isNative = Platform.OS === 'ios' || Platform.OS === 'android';

const TASK_NAME = 'dunbar-rhythm-sync';
/** Drifting sets move slowly; waking a couple times a day to refresh is plenty. */
const BACKGROUND_INTERVAL_MIN = 720;

/** Settings keys backing the Rhythm reminders preferences. */
export const RHYTHM_ENABLED_SETTING = 'rhythm_reminders_enabled';
export const RHYTHM_HOUR_SETTING = 'rhythm_reminder_hour';
export const RHYTHM_SCOPE_SETTING = 'rhythm_scope';

/** Read + normalise the persisted rhythm-reminder settings. */
export async function readRhythmSettings(): Promise<RhythmReminderSettings> {
  const enabled = (await getSetting(RHYTHM_ENABLED_SETTING)) === '1';
  const hourRaw = Number(await getSetting(RHYTHM_HOUR_SETTING));
  const hour =
    Number.isInteger(hourRaw) && hourRaw >= 0 && hourRaw <= 23 ? hourRaw : RHYTHM_DEFAULT_HOUR;
  const scope = parseScope(await getSetting(RHYTHM_SCOPE_SETTING));
  return { enabled, hour, scope };
}

/** Cancel the grouped rhythm reminder if one is scheduled. */
export async function cancelRhythmReminder(): Promise<void> {
  if (!isNative) return;
  try {
    await Notifications.cancelScheduledNotificationAsync(RHYTHM_REMINDER_ID);
  } catch {
    // nothing scheduled
  }
}

/**
 * (Re)schedule the grouped daily rhythm reminder to match the current settings +
 * data. Disabled ⇒ cancels it (and the background task). Never prompts for
 * permission (silent); when permission isn't granted it clears any stale
 * reminder and no-ops. Nobody in scope currently drifting ⇒ cancels it (never
 * fires "0 people") but keeps the background task so it can re-appear once
 * someone comes due. Safe to call from the foreground or the background task,
 * and safe to repeat.
 */
export async function syncRhythmNotifications(): Promise<boolean> {
  if (!isNative) return false;
  try {
    const settings = await readRhythmSettings();
    if (!settings.enabled) {
      await cancelRhythmReminder();
      await unregisterRhythmSyncTask();
      return false;
    }
    if (!(await hasNotificationPermission())) {
      await cancelRhythmReminder();
      return false;
    }

    const people = await listPeople();
    const due = selectDueForRhythm(people, settings);
    const content = buildRhythmReminder(due.map((p) => p.name));

    // Replace the previous reminder every sync so its count/names stay current.
    await cancelRhythmReminder();
    // Keep the background task registered while enabled so the reminder can
    // re-appear once someone drifts, even if nobody is due right now.
    await registerRhythmSyncTask();

    if (!content) return false;

    await Notifications.scheduleNotificationAsync({
      identifier: RHYTHM_REMINDER_ID,
      content: { title: content.title, body: content.body },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DAILY,
        hour: settings.hour,
        minute: 0,
      },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Background task body. Runs headless when the OS wakes the app, so it must
 * initialise the database itself and never prompt. One refresh per wake-up.
 */
TaskManager.defineTask(TASK_NAME, async () => {
  try {
    initDatabaseSync();
    await syncRhythmNotifications();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

/** Register the periodic background refresh (idempotent; skipped where restricted). */
export async function registerRhythmSyncTask(): Promise<void> {
  try {
    const status = await BackgroundTask.getStatusAsync();
    if (status === BackgroundTask.BackgroundTaskStatus.Restricted) return;
    if (await TaskManager.isTaskRegisteredAsync(TASK_NAME)) return;
    await BackgroundTask.registerTaskAsync(TASK_NAME, { minimumInterval: BACKGROUND_INTERVAL_MIN });
  } catch {
    // Background scheduling is best-effort; foreground rescheduling still works.
  }
}

/** Stop the background refresh (called when the feature is turned off). */
export async function unregisterRhythmSyncTask(): Promise<void> {
  try {
    if (await TaskManager.isTaskRegisteredAsync(TASK_NAME)) {
      await BackgroundTask.unregisterTaskAsync(TASK_NAME);
    }
  } catch {
    // ignore
  }
}
