import { NotificationScopeSheet } from '@/components/NotificationScopeSheet';
import {
  RHYTHM_ENABLED_SETTING,
  RHYTHM_HOUR_SETTING,
  RHYTHM_SCOPE_SETTING,
  syncRhythmNotifications,
} from '@/lib/rhythm-notifications';
import { RHYTHM_DEFAULT_HOUR } from '@/lib/rhythm-reminders';

/**
 * Rhythm reminders settings sub-screen (bottom-sheet modal): the master enable
 * toggle plus the per-circle scope and reminder time. Reached directly from the
 * "Rhythm" row in Settings ▸ Notifications. Rhythm stays opt-in (default off);
 * enabling requests permission; changing the toggle, scope, or time reschedules
 * the grouped daily catch-up reminder.
 */
export default function NotificationRhythm() {
  return (
    <NotificationScopeSheet
      eyebrow="Rhythm"
      headline="Rhythm reminders"
      subhead="An evening nudge when people are due for a catch-up — which circles, and when."
      enabledSetting={RHYTHM_ENABLED_SETTING}
      enabledDefault={false}
      enableTitle="Rhythm reminders"
      enableSub="An evening nudge when people are due for a catch-up"
      permissionLabel="rhythm reminders"
      hourSetting={RHYTHM_HOUR_SETTING}
      scopeSetting={RHYTHM_SCOPE_SETTING}
      defaultHour={RHYTHM_DEFAULT_HOUR}
      scopeLabelPrefix="Rhythm reminders"
      onChange={() => void syncRhythmNotifications()}
    />
  );
}
