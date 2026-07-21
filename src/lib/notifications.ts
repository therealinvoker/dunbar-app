import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import {
  countPeopleInCircle,
  getDailyNudgeNotificationData,
  getSetting,
  setSetting,
} from '@/data/repository';
import { firstNameOf } from '@/lib/broadcast';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';
import { buildNewContactsNotification } from '@/lib/new-contacts-copy';
import { WEEKLY_NEW_CONTACTS_ID } from '@/lib/notification-routing';
import { buildNudgeTitle, NUDGE_BODY, NUDGE_FALLBACK_TITLE } from '@/lib/nudge-copy';

const isNative = Platform.OS === 'ios' || Platform.OS === 'android';
const DAILY_NUDGE_ID = 'dunbar-daily-nudge';

/** Settings key holding the last single-person nudge variant index (for no-repeat rotation). */
const LAST_NUDGE_VARIANT_SETTING = 'last_nudge_variant';

/** The daily nudge's resolved content: title + optional deep-link payload. */
type NudgeContent = {
  title: string;
  /** Present only in the zero-due fallback: focus the Today deck on this person. */
  data?: { focusPerson: string };
};

/** Rotate a single-person title, persisting the chosen variant for no-repeat. */
async function buildRotatingSingle(name: string): Promise<string> {
  const lastRaw = await getSetting(LAST_NUDGE_VARIANT_SETTING);
  const parsed = lastRaw !== undefined ? Number(lastRaw) : NaN;
  const lastVariantIndex = Number.isFinite(parsed) ? parsed : undefined;
  const { title, variantIndex } = buildNudgeTitle([name], { lastVariantIndex });
  if (variantIndex >= 0) await setSetting(LAST_NUDGE_VARIANT_SETTING, String(variantIndex));
  return title;
}

/**
 * Build the daily nudge content from the SAME rhythm-section set Today renders
 * (`getDailyNudgeNotificationData` → `selectDailyNudgeTargets`), so the count
 * matches "due today" (e.g. 3) and never the larger drifting/reconnect backlog.
 *  - ≥1 due → name-drop the due people (count-based copy, rotating for a single).
 *  - 0 due but a high-signal reconnect candidate exists → name that ONE person
 *    and embed their id so the tap deep-links to their Today card.
 *  - otherwise → the generic fallback title (no name-drop, no deep link).
 * Falls back to the generic title on any read error.
 */
async function resolveNudgeContent(): Promise<NudgeContent> {
  try {
    const { dueNames, fallbackPerson } = await getDailyNudgeNotificationData();
    if (dueNames.length > 0) {
      const names = dueNames.map((n) => firstNameOf(n));
      const lastRaw = await getSetting(LAST_NUDGE_VARIANT_SETTING);
      const parsed = lastRaw !== undefined ? Number(lastRaw) : NaN;
      const lastVariantIndex = Number.isFinite(parsed) ? parsed : undefined;
      const { title, variantIndex } = buildNudgeTitle(names, { lastVariantIndex });
      // Only persist a real rotating variant so the next single-person nudge can
      // exclude it; the 0/2/3+ cases return a sentinel we don't store.
      if (variantIndex >= 0) await setSetting(LAST_NUDGE_VARIANT_SETTING, String(variantIndex));
      return { title };
    }
    if (fallbackPerson) {
      const title = await buildRotatingSingle(firstNameOf(fallbackPerson.name));
      return { title, data: { focusPerson: fallbackPerson.id } };
    }
    return { title: NUDGE_FALLBACK_TITLE };
  } catch {
    return { title: NUDGE_FALLBACK_TITLE };
  }
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (!isNative) return false;
  try {
    const { status } = await Notifications.requestPermissionsAsync();
    return status === 'granted';
  } catch {
    return false;
  }
}

/**
 * Read the current notification permission WITHOUT prompting — safe for silent
 * foreground/background rescheduling (the birthday scheduler uses this so it
 * never surfaces a permission dialog outside the explicit enable flow).
 */
export async function hasNotificationPermission(): Promise<boolean> {
  if (!isNative) return false;
  try {
    const { status } = await Notifications.getPermissionsAsync();
    return status === 'granted';
  } catch {
    return false;
  }
}

/** Coarse notification permission state, read WITHOUT prompting. */
export type NotificationPermissionStatus = 'granted' | 'denied' | 'undetermined';

/**
 * Read the raw notification permission status without prompting. Distinguishes
 * the never-asked (`undetermined`) case from an explicit `denied`, so callers can
 * decide whether a first-time prompt is appropriate (see
 * `primeBirthdayNotifications`). Treats web / any failure as `denied`.
 */
export async function getNotificationPermissionStatus(): Promise<NotificationPermissionStatus> {
  if (!isNative) return 'denied';
  try {
    const { status } = await Notifications.getPermissionsAsync();
    if (status === 'granted') return 'granted';
    if (status === 'undetermined') return 'undetermined';
    return 'denied';
  } catch {
    return 'denied';
  }
}

/** Cancel any previously-scheduled daily nudge. */
export async function cancelDailyNudge(): Promise<void> {
  if (!isNative) return;
  try {
    await Notifications.cancelScheduledNotificationAsync(DAILY_NUDGE_ID);
  } catch {
    // nothing scheduled
  }
}

/**
 * Schedule a single repeating daily local notification at `hour`. Re-scheduling
 * replaces the previous one. No-ops gracefully without permission / on web.
 */
export async function scheduleDailyNudge(hour: number): Promise<boolean> {
  if (!isNative) return false;
  try {
    const granted = await requestNotificationPermission();
    if (!granted) return false;

    // Name-drop the rhythm-section due people (or, when none, one high-signal
    // reconnect person + a deep-link payload). Falls back gracefully.
    const { title, data } = await resolveNudgeContent();

    await cancelDailyNudge();
    await Notifications.scheduleNotificationAsync({
      identifier: DAILY_NUDGE_ID,
      content: {
        title,
        body: NUDGE_BODY,
        ...(data ? { data } : {}),
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DAILY,
        hour,
        minute: 0,
      },
    });
    return true;
  } catch {
    return false;
  }
}

/** Apply the current rhythm settings: schedule when enabled & not paused. */
export async function syncDailyNudge(opts: {
  enabled: boolean;
  paused: boolean;
  hour: number;
}): Promise<boolean> {
  if (!opts.enabled || opts.paused) {
    await cancelDailyNudge();
    return false;
  }
  return scheduleDailyNudge(opts.hour);
}

/**
 * Read rhythm settings from the database and apply the daily nudge schedule.
 * The per-circle "Reach-out rhythm" now governs cadence, so the only global
 * gate is `paused` — nudges run whenever the user hasn't paused.
 */
export async function syncDailyNudgeFromSettings(): Promise<boolean> {
  const paused = (await getSetting('paused')) === '1';
  const hour = Number((await getSetting('daily_reachout_hour')) ?? '9');
  return syncDailyNudge({ enabled: true, paused, hour });
}

// ── Weekly "new contacts to sort" notification ──────────────────────────────
// A repeating local notification every Sunday at 10:00 summarizing how many
// newly-added contacts are waiting in the intake ("New") circle. Because Dunbar
// only diffs contacts on foreground (no true background execution), the content
// reflects the latest KNOWN count: each foreground diff re-schedules it with the
// current count, and cancels it entirely at zero so it never fires "0 new".

/** Cancel any previously-scheduled weekly new-contacts notification. */
export async function cancelWeeklyNewContacts(): Promise<void> {
  if (!isNative) return;
  try {
    await Notifications.cancelScheduledNotificationAsync(WEEKLY_NEW_CONTACTS_ID);
  } catch {
    // nothing scheduled
  }
}

/**
 * (Re)schedule the weekly Sunday-10:00 new-contacts notification for `count`
 * waiting contacts. A non-positive count cancels it (never fires "0 new"). Uses
 * the existing notification permission flow; no-ops gracefully without
 * permission / on web. Re-scheduling replaces the previous one.
 */
export async function scheduleWeeklyNewContacts(count: number): Promise<boolean> {
  if (!isNative) return false;
  const content = buildNewContactsNotification(count);
  if (!content) {
    await cancelWeeklyNewContacts();
    return false;
  }
  try {
    const granted = await requestNotificationPermission();
    if (!granted) return false;

    await cancelWeeklyNewContacts();
    await Notifications.scheduleNotificationAsync({
      identifier: WEEKLY_NEW_CONTACTS_ID,
      content: {
        title: content.title,
        body: content.body,
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
        weekday: 1, // 1 = Sunday
        hour: 10,
        minute: 0,
      },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Sync the weekly new-contacts notification to the live intake-circle count:
 * schedule/update it when there are contacts to sort, cancel it when there are
 * none. Called on each foreground diff (see `syncNewContacts`).
 */
export async function syncWeeklyNewContacts(): Promise<boolean> {
  return scheduleWeeklyNewContacts(countPeopleInCircle(INTAKE_CIRCLE_KEY));
}
