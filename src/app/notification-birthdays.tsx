import { NotificationScopeSheet } from '@/components/NotificationScopeSheet';
import {
  BIRTHDAY_ENABLED_SETTING,
  BIRTHDAY_HOUR_SETTING,
  BIRTHDAY_SCOPE_SETTING,
  syncBirthdayNotifications,
} from '@/lib/birthday-notifications';
import { BIRTHDAY_DEFAULT_HOUR, BIRTHDAY_ENABLED_DEFAULT } from '@/lib/birthdays';

/**
 * Birthday reminders settings sub-screen (bottom-sheet modal): the master enable
 * toggle plus the per-circle scope and reminder time. Reached directly from the
 * "Birthdays" row in Settings ▸ Notifications. Enabling requests permission;
 * changing the toggle, scope, or time reschedules the in-scope reminders.
 */
export default function NotificationBirthdays() {
  return (
    <NotificationScopeSheet
      eyebrow="Birthdays"
      headline="Birthday reminders"
      subhead="A morning nudge on a friend's birthday — which circles, and when."
      enabledSetting={BIRTHDAY_ENABLED_SETTING}
      enabledDefault={BIRTHDAY_ENABLED_DEFAULT}
      enableTitle="Birthday reminders"
      enableSub="A morning nudge on a friend's birthday"
      permissionLabel="birthday reminders"
      hourSetting={BIRTHDAY_HOUR_SETTING}
      scopeSetting={BIRTHDAY_SCOPE_SETTING}
      defaultHour={BIRTHDAY_DEFAULT_HOUR}
      scopeLabelPrefix="Birthday reminders"
      onChange={() => void syncBirthdayNotifications()}
    />
  );
}
