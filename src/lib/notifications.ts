import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { getSetting, listDrifting, setSetting } from '@/data/repository';
import { firstNameOf } from '@/lib/broadcast';
import { buildNudgeTitle, NUDGE_BODY, NUDGE_FALLBACK_TITLE } from '@/lib/nudge-copy';

const isNative = Platform.OS === 'ios' || Platform.OS === 'android';
const DAILY_NUDGE_ID = 'dunbar-daily-nudge';

/** Settings key holding the last single-person nudge variant index (for no-repeat rotation). */
const LAST_NUDGE_VARIANT_SETTING = 'last_nudge_variant';

/**
 * Build the personalized nudge title from whoever is due for a reach-out today,
 * name-dropping their first names. Reuses the SAME "drifting" selection the
 * Insights count and drifting list use (`listDrifting` → `selectDrifting`,
 * i.e. rhythm progress ≥ NUDGE_THRESHOLD), ordered by urgency. Rotates the
 * single-person variant without back-to-back repeats by persisting the chosen
 * index. Falls back to a generic (never name-dropping) title if nobody is due
 * or anything goes wrong reading the data.
 */
async function resolveNudgeTitle(): Promise<string> {
  try {
    const due = await listDrifting();
    const names = due.map((p) => firstNameOf(p.name));
    const lastRaw = await getSetting(LAST_NUDGE_VARIANT_SETTING);
    const parsed = lastRaw !== undefined ? Number(lastRaw) : NaN;
    const lastVariantIndex = Number.isFinite(parsed) ? parsed : undefined;

    const { title, variantIndex } = buildNudgeTitle(names, { lastVariantIndex });
    // Only persist a real rotating variant so the next single-person nudge can
    // exclude it; the 0/2/3+ cases return a sentinel we don't store.
    if (variantIndex >= 0) {
      await setSetting(LAST_NUDGE_VARIANT_SETTING, String(variantIndex));
    }
    return title;
  } catch {
    return NUDGE_FALLBACK_TITLE;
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

    // Name-drop whoever is due for a reach-out today (falls back gracefully).
    const title = await resolveNudgeTitle();

    await cancelDailyNudge();
    await Notifications.scheduleNotificationAsync({
      identifier: DAILY_NUDGE_ID,
      content: {
        title,
        body: NUDGE_BODY,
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
