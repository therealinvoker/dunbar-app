/**
 * Runtime birthday-reminder scheduler.
 *
 * Mirrors the weekly "new contacts" notification: it (re)schedules a small set
 * of upcoming, in-scope birthday reminders on app foreground — and, so the
 * window keeps advancing even if the app isn't opened, via a lightweight
 * registered background task (mirroring `calendar-sync`). All the decision logic
 * (who's in scope, which occurrences to schedule) lives in the pure
 * `@/lib/birthdays` module; this file only does the I/O: read settings, read
 * people, and talk to expo-notifications.
 */

import * as BackgroundTask from 'expo-background-task';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';

import { initDatabaseSync } from '@/data/init';
import { getSetting, listBirthdayPeople, setSetting } from '@/data/repository';
import { buildBirthdaysNotification } from '@/lib/birthday-copy';
import {
  BIRTHDAY_DEFAULT_HOUR,
  BIRTHDAY_ENABLED_SETTING,
  BIRTHDAY_HOUR_SETTING,
  BIRTHDAY_SCOPE_SETTING,
  type BirthdaySettings,
  groupUpcomingBirthdaysByDay,
  isBirthdayEnabled,
  parseScope,
} from '@/lib/birthdays';
import {
  BIRTHDAY_NOTIFICATION_STEM,
  groupedBirthdayNotificationId,
} from '@/lib/notification-routing';
import {
  getNotificationPermissionStatus,
  hasNotificationPermission,
  requestNotificationPermission,
} from '@/lib/notifications';

const isNative = Platform.OS === 'ios' || Platform.OS === 'android';

const TASK_NAME = 'dunbar-birthday-sync';
/** Birthdays move slowly; waking a couple times a day to advance the window is plenty. */
const BACKGROUND_INTERVAL_MIN = 720;

/** Settings key holding the epoch-ms of the last foreground prime (throttle cursor). */
export const BIRTHDAY_LAST_PRIME_SETTING = 'birthday_last_prime';

/**
 * Foreground {@link primeBirthdayNotifications} runs at most this often. Priming
 * cancels + reschedules the WHOLE birthday-notification window via many native
 * calls (measured >10s on a large address book) — the single heaviest cold-start
 * maintenance step. It only needs to advance the window about once a day (the
 * registered background task advances it too), so a persisted cursor turns every
 * extra foreground/relaunch within the window into a no-op instead of re-paying
 * that cost on the startup JS thread.
 */
export const BIRTHDAY_PRIME_THROTTLE_MS = 24 * 60 * 60 * 1000;

/**
 * PURE: whether a foreground birthday-prime is due, given the last-prime cursor
 * and now. An absent/unparseable cursor always allows a prime (first run /
 * corrupted). Mirrors `shouldPullInfoRequests` in `info-request-sync.ts`.
 */
export function shouldPrimeBirthdays(
  lastPrime: number | undefined,
  now: number,
  throttleMs: number = BIRTHDAY_PRIME_THROTTLE_MS,
): boolean {
  if (lastPrime === undefined || !Number.isFinite(lastPrime)) return true;
  return now - lastPrime >= throttleMs;
}

/**
 * Settings keys backing the Birthday reminders preferences. The canonical
 * definitions now live in the pure `@/lib/birthdays` module (so non-notification
 * surfaces can read the same gate without pulling in the native scheduler);
 * re-exported here so existing callers keep importing them from this module.
 */
export { BIRTHDAY_ENABLED_SETTING, BIRTHDAY_HOUR_SETTING, BIRTHDAY_SCOPE_SETTING };

/** Read + normalise the persisted birthday-reminder settings. */
export async function readBirthdaySettings(): Promise<BirthdaySettings> {
  const enabled = isBirthdayEnabled(await getSetting(BIRTHDAY_ENABLED_SETTING));
  const hourRaw = Number(await getSetting(BIRTHDAY_HOUR_SETTING));
  const hour =
    Number.isInteger(hourRaw) && hourRaw >= 0 && hourRaw <= 23 ? hourRaw : BIRTHDAY_DEFAULT_HOUR;
  const scope = parseScope(await getSetting(BIRTHDAY_SCOPE_SETTING));
  return { enabled, hour, scope };
}

/**
 * Cancel every scheduled birthday reminder. Filters on the shared
 * `dunbar-birthday` STEM so it clears BOTH the current coalesced one-per-day
 * reminders (`dunbar-birthdays-<date>`) AND any stale legacy per-person
 * reminders (`dunbar-birthday-<id>`) left by a prior install — both get swept
 * on the next sync.
 */
export async function cancelAllBirthdayNotifications(): Promise<void> {
  if (!isNative) return;
  try {
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    await Promise.all(
      scheduled
        .filter((n) => n.identifier?.startsWith(BIRTHDAY_NOTIFICATION_STEM))
        .map((n) => Notifications.cancelScheduledNotificationAsync(n.identifier)),
    );
  } catch {
    // Nothing scheduled / listing failed — treat as already clear.
  }
}

/**
 * (Re)schedule the in-scope upcoming birthday reminders to match the current
 * settings + data. Disabled ⇒ cancels everything (and the background task).
 * Never prompts for permission (silent); when permission isn't granted it
 * clears any stale reminders and no-ops. Safe to call from the foreground or the
 * background task, and safe to repeat.
 */
export async function syncBirthdayNotifications(): Promise<boolean> {
  if (!isNative) return false;
  try {
    const settings = await readBirthdaySettings();
    if (!settings.enabled) {
      await cancelAllBirthdayNotifications();
      await unregisterBirthdaySyncTask();
      return false;
    }
    if (!(await hasNotificationPermission())) {
      await cancelAllBirthdayNotifications();
      return false;
    }

    const people = await listBirthdayPeople();
    const groups = groupUpcomingBirthdaysByDay(people, settings, Date.now());

    // Replace the whole set: cancel the previous batch, then schedule the fresh
    // window. Birthdays are coalesced to ONE notification per day (all the
    // people sharing that morning), each a one-shot DATE trigger (not a standing
    // yearly one) so we stay well under iOS's pending-notification cap; the
    // window advances on each sync.
    await cancelAllBirthdayNotifications();
    for (const group of groups) {
      const content = buildBirthdaysNotification(group.names);
      // Carry the day's first celebrant so a tap deep-links to Today focused on
      // that person's leading birthday card (see `routeForNotificationResponse`).
      // Coalesced days list everyone in the body; we focus the soonest-selected
      // (first) id — the rest still lead the Today deck as birthday cards.
      const focusPerson = group.ids[0];
      await Notifications.scheduleNotificationAsync({
        identifier: groupedBirthdayNotificationId(group.dateKey),
        content: {
          title: content.title,
          body: content.body,
          ...(focusPerson ? { data: { focusPerson } } : {}),
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: new Date(group.occurrenceMs),
        },
      });
    }

    await registerBirthdaySyncTask();
    return true;
  } catch {
    return false;
  }
}

/**
 * Foreground launch entry point. Because Birthday reminders now default ON for
 * fresh/reset installs (see `isBirthdayEnabled`), the very first foreground would
 * otherwise never schedule anything: `syncBirthdayNotifications` is deliberately
 * silent and no-ops while OS permission is still `undetermined`. So here — and
 * ONLY here — we request permission once, on the first foreground where the
 * feature is enabled and permission hasn't been decided yet. iOS surfaces its
 * system dialog a single time (the status flips to granted/denied afterwards), so
 * every later foreground short-circuits and this is naturally non-nagging. If the
 * user grants it we schedule; if they deny, the setting stays on and we simply
 * schedule nothing (graceful). Reuses the existing permission + schedule path
 * rather than duplicating it. Safe to call on every foreground.
 */
export async function primeBirthdayNotifications(): Promise<void> {
  if (!isNative) return;
  // COLD-START THROTTLE: skip the heavy cancel-and-reschedule when we've already
  // primed within BIRTHDAY_PRIME_THROTTLE_MS. The FIRST run on a fresh install has
  // no cursor and so always runs — which is also where the one-time permission
  // prompt happens — and a genuine day-later foreground falls through and advances
  // the window. Fail-open: if the cursor can't be read, prime anyway.
  try {
    const raw = await getSetting(BIRTHDAY_LAST_PRIME_SETTING);
    const last = raw !== undefined ? Number(raw) : undefined;
    if (!shouldPrimeBirthdays(Number.isFinite(last as number) ? (last as number) : undefined, Date.now())) {
      return;
    }
  } catch {
    // Unreadable cursor → fall through and prime (best-effort).
  }
  try {
    const settings = await readBirthdaySettings();
    if (settings.enabled && (await getNotificationPermissionStatus()) === 'undetermined') {
      // One-time OS prompt; the result is honoured by the sync below.
      await requestNotificationPermission();
    }
  } catch {
    // Best-effort: still run the silent sync so an already-granted install schedules.
  }
  await syncBirthdayNotifications();
  // Stamp the cursor AFTER the sync so a crash mid-sync simply retries next
  // foreground rather than skipping a whole throttle window.
  try {
    await setSetting(BIRTHDAY_LAST_PRIME_SETTING, String(Date.now()));
  } catch {
    // Non-fatal: worst case we prime again on the next foreground.
  }
}

/**
 * Background task body. Runs headless when the OS wakes the app, so it must
 * initialise the database itself and never prompt. One reschedule per wake-up.
 */
TaskManager.defineTask(TASK_NAME, async () => {
  try {
    initDatabaseSync();
    await syncBirthdayNotifications();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

/** Register the periodic background reschedule (idempotent; skipped where restricted). */
export async function registerBirthdaySyncTask(): Promise<void> {
  try {
    const status = await BackgroundTask.getStatusAsync();
    if (status === BackgroundTask.BackgroundTaskStatus.Restricted) return;
    if (await TaskManager.isTaskRegisteredAsync(TASK_NAME)) return;
    await BackgroundTask.registerTaskAsync(TASK_NAME, { minimumInterval: BACKGROUND_INTERVAL_MIN });
  } catch {
    // Background scheduling is best-effort; foreground rescheduling still works.
  }
}

/** Stop the background reschedule (called when the feature is turned off). */
export async function unregisterBirthdaySyncTask(): Promise<void> {
  try {
    if (await TaskManager.isTaskRegisteredAsync(TASK_NAME)) {
      await BackgroundTask.unregisterTaskAsync(TASK_NAME);
    }
  } catch {
    // ignore
  }
}
