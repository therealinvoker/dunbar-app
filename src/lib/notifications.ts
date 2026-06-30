import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { getSetting } from '@/data/repository';

const isNative = Platform.OS === 'ios' || Platform.OS === 'android';
const DAILY_NUDGE_ID = 'dunbar-daily-nudge';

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

    await cancelDailyNudge();
    await Notifications.scheduleNotificationAsync({
      identifier: DAILY_NUDGE_ID,
      content: {
        title: 'A few people are on your mind today',
        body: 'A quick note is plenty to stay close.',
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
