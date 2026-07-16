import { useRouter } from 'expo-router';
import { Alert, Pressable, StyleSheet, View } from 'react-native';

import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { SheetHeader } from '@/components/SheetHeader';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { Toggle } from '@/components/Toggle';
import { type Palette, Spacing } from '@/constants/theme';
import { setSetting } from '@/data/repository';
import { useSetting } from '@/hooks/use-dunbar-data';
import { useThemedStyles } from '@/hooks/use-theme';
import { BIRTHDAY_ENABLED_SETTING, syncBirthdayNotifications } from '@/lib/birthday-notifications';
import { isBirthdayEnabled } from '@/lib/birthdays';
import { requestNotificationPermission } from '@/lib/notifications';
import { RHYTHM_ENABLED_SETTING, syncRhythmNotifications } from '@/lib/rhythm-notifications';

/**
 * Notifications hub. Each category (Birthdays, Rhythm) is a single card with its
 * master enable toggle and — when on — a disclosure button into a dedicated
 * per-circle selection sub-screen (a bottom-sheet modal). Enabling a category
 * requests notification permission; the per-circle scope + reminder time live in
 * the sub-screens and reschedule on change.
 */
export default function Notifications() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();

  const birthdayEnabled = isBirthdayEnabled(useSetting(BIRTHDAY_ENABLED_SETTING));
  const rhythmEnabled = (useSetting(RHYTHM_ENABLED_SETTING) ?? '0') === '1';

  const setEnabled = async (
    setting: string,
    next: boolean,
    sync: () => void,
    label: string,
  ) => {
    if (next) {
      const granted = await requestNotificationPermission();
      if (!granted) {
        Alert.alert(
          'Notifications are off',
          `Turn on notifications for Dunbar in your iPhone Settings to get ${label}.`,
        );
        return;
      }
    }
    await setSetting(setting, next ? '1' : '0');
    sync();
  };

  return (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <SheetHeader onClose={() => router.back()} style={styles.header} />

        <Eyebrow>Dunbar</Eyebrow>
        <Display style={styles.headline}>
          <DisplayEm>Notifications</DisplayEm>.
        </Display>
        <Muted style={styles.subhead}>
          Gentle, on-device reminders. Nothing leaves your iPhone.
        </Muted>

        <Eyebrow style={styles.sectionLabel}>Birthdays</Eyebrow>
        <Card padded={false} style={styles.group}>
          <View style={styles.row}>
            <View style={styles.rowText}>
              <Title style={styles.rowTitle}>Birthday reminders</Title>
              <Muted style={styles.rowSub}>A morning nudge on a friend&apos;s birthday</Muted>
            </View>
            <Toggle
              value={birthdayEnabled}
              onValueChange={(next) =>
                setEnabled(BIRTHDAY_ENABLED_SETTING, next, syncBirthdayNotifications, 'birthday reminders')
              }
              accessibilityLabel="Birthday reminders"
            />
          </View>
          {birthdayEnabled ? (
            <Pressable
              onPress={() => router.push('/notification-birthdays')}
              accessibilityRole="button"
              accessibilityLabel="Choose birthday circles and time"
              style={[styles.row, styles.divider]}>
              <View style={styles.rowText}>
                <Title style={styles.rowTitle}>Circles &amp; time</Title>
                <Muted style={styles.rowSub}>Pick which circles, and when</Muted>
              </View>
              <Body style={styles.chevron}>›</Body>
            </Pressable>
          ) : null}
        </Card>

        <Eyebrow style={styles.sectionLabel}>Rhythm</Eyebrow>
        <Card padded={false} style={styles.group}>
          <View style={styles.row}>
            <View style={styles.rowText}>
              <Title style={styles.rowTitle}>Rhythm reminders</Title>
              <Muted style={styles.rowSub}>An evening nudge when people are due for a catch-up</Muted>
            </View>
            <Toggle
              value={rhythmEnabled}
              onValueChange={(next) =>
                setEnabled(RHYTHM_ENABLED_SETTING, next, syncRhythmNotifications, 'rhythm reminders')
              }
              accessibilityLabel="Rhythm reminders"
            />
          </View>
          {rhythmEnabled ? (
            <Pressable
              onPress={() => router.push('/notification-rhythm')}
              accessibilityRole="button"
              accessibilityLabel="Choose rhythm circles and time"
              style={[styles.row, styles.divider]}>
              <View style={styles.rowText}>
                <Title style={styles.rowTitle}>Circles &amp; time</Title>
                <Muted style={styles.rowSub}>Pick which circles, and when</Muted>
              </View>
              <Body style={styles.chevron}>›</Body>
            </Pressable>
          ) : null}
        </Card>
      </Screen>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: c.bg,
    },
    content: {
      gap: 0,
      paddingTop: Spacing.sm,
    },
    header: {
      marginBottom: Spacing.sm,
    },
    headline: {
      marginTop: 4,
    },
    subhead: {
      marginTop: 10,
      marginBottom: Spacing.sm,
    },
    sectionLabel: {
      marginTop: Spacing.xl,
      marginBottom: 10,
    },
    group: {
      overflow: 'hidden',
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 15,
      paddingVertical: 14,
    },
    divider: {
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    rowText: {
      flex: 1,
      gap: 3,
    },
    rowTitle: {
      fontSize: 15,
    },
    rowSub: {
      fontSize: 12.5,
    },
    chevron: {
      color: c.faintest,
      fontSize: 22,
      marginTop: -2,
    },
  });
