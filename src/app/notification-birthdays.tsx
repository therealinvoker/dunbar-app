import { NotificationScopeSheet } from '@/components/NotificationScopeSheet';
import {
  BIRTHDAY_HOUR_SETTING,
  BIRTHDAY_SCOPE_SETTING,
  syncBirthdayNotifications,
} from '@/lib/birthday-notifications';
import { BIRTHDAY_DEFAULT_HOUR } from '@/lib/birthdays';

/**
 * Per-circle selection sub-screen for Birthday reminders (bottom-sheet modal).
 * Reached from the Birthdays row on the Notifications hub. Changing scope or the
 * reminder time reschedules the in-scope birthday reminders.
 */
export default function NotificationBirthdays() {
  return (
    <NotificationScopeSheet
      eyebrow="Birthdays"
      headline="Birthday reminders"
      subhead="Which circles get a morning birthday nudge, and when."
      hourSetting={BIRTHDAY_HOUR_SETTING}
      scopeSetting={BIRTHDAY_SCOPE_SETTING}
      defaultHour={BIRTHDAY_DEFAULT_HOUR}
      scopeLabelPrefix="Birthday reminders"
      onChange={() => void syncBirthdayNotifications()}
    />
  );
}
