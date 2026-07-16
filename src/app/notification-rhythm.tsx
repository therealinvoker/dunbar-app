import { NotificationScopeSheet } from '@/components/NotificationScopeSheet';
import {
  RHYTHM_HOUR_SETTING,
  RHYTHM_SCOPE_SETTING,
  syncRhythmNotifications,
} from '@/lib/rhythm-notifications';
import { RHYTHM_DEFAULT_HOUR } from '@/lib/rhythm-reminders';

/**
 * Per-circle selection sub-screen for Rhythm reminders (bottom-sheet modal).
 * Reached from the Rhythm row on the Notifications hub. Changing scope or the
 * reminder time reschedules the grouped daily catch-up reminder.
 */
export default function NotificationRhythm() {
  return (
    <NotificationScopeSheet
      eyebrow="Rhythm"
      headline="Rhythm reminders"
      subhead="Which circles count toward your daily catch-up nudge, and when."
      hourSetting={RHYTHM_HOUR_SETTING}
      scopeSetting={RHYTHM_SCOPE_SETTING}
      defaultHour={RHYTHM_DEFAULT_HOUR}
      scopeLabelPrefix="Rhythm reminders"
      onChange={() => void syncRhythmNotifications()}
    />
  );
}
