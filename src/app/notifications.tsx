import { useRouter } from 'expo-router';
import { Alert, Pressable, StyleSheet, View } from 'react-native';

import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { SheetHeader } from '@/components/SheetHeader';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { Toggle } from '@/components/Toggle';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { setSetting } from '@/data/repository';
import { useSetting } from '@/hooks/use-dunbar-data';
import { useCircles, useColors, useThemedStyles } from '@/hooks/use-theme';
import {
  BIRTHDAY_ENABLED_SETTING,
  BIRTHDAY_HOUR_SETTING,
  BIRTHDAY_SCOPE_SETTING,
  syncBirthdayNotifications,
} from '@/lib/birthday-notifications';
import { BIRTHDAY_DEFAULT_HOUR, isCircleIncluded, parseScope, serializeScope } from '@/lib/birthdays';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';
import { requestNotificationPermission } from '@/lib/notifications';

/** Reminder-time options offered for birthday reminders (local hour, 0-23). */
const HOUR_OPTIONS = [8, 9, 10, 12, 18, 20] as const;

function formatHour(hour: number): string {
  const period = hour < 12 ? 'am' : 'pm';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}${period}`;
}

export default function Notifications() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const circles = useCircles();

  const enabled = (useSetting(BIRTHDAY_ENABLED_SETTING) ?? '0') === '1';
  const hourRaw = Number(useSetting(BIRTHDAY_HOUR_SETTING));
  const hour =
    Number.isInteger(hourRaw) && hourRaw >= 0 && hourRaw <= 23 ? hourRaw : BIRTHDAY_DEFAULT_HOUR;
  const scope = parseScope(useSetting(BIRTHDAY_SCOPE_SETTING));

  // Scope toggles cover the real circles the user manages: the rings plus the
  // terminal Network group. The transient intake ("New") inbox isn't shown (it's
  // not user-managed) and is out of scope by default.
  const scopeCircles = circles.filter((v) => v.key !== INTAKE_CIRCLE_KEY);

  const setEnabled = async (next: boolean) => {
    if (next) {
      const granted = await requestNotificationPermission();
      if (!granted) {
        Alert.alert(
          'Notifications are off',
          'Turn on notifications for Dunbar in your iPhone Settings to get birthday reminders.',
        );
        return;
      }
    }
    await setSetting(BIRTHDAY_ENABLED_SETTING, next ? '1' : '0');
    void syncBirthdayNotifications();
  };

  const setHour = (next: number) => {
    void setSetting(BIRTHDAY_HOUR_SETTING, String(next));
    void syncBirthdayNotifications();
  };

  const toggleCircle = (key: string, currentlyIncluded: boolean) => {
    void setSetting(BIRTHDAY_SCOPE_SETTING, serializeScope({ ...scope, [key]: !currentlyIncluded }));
    void syncBirthdayNotifications();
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
              value={enabled}
              onValueChange={setEnabled}
              accessibilityLabel="Birthday reminders"
            />
          </View>
        </Card>

        {enabled ? (
          <>
            <Eyebrow style={styles.sectionLabel}>Reminder time</Eyebrow>
            <Card padded={false} style={styles.group}>
              <View style={styles.timeRow}>
                {HOUR_OPTIONS.map((h) => {
                  const active = hour === h;
                  return (
                    <Pressable
                      key={h}
                      onPress={() => setHour(h)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      accessibilityLabel={`Remind at ${formatHour(h)}`}
                      style={[
                        styles.chip,
                        active && { backgroundColor: c.accent, borderColor: c.accent },
                      ]}>
                      <Body style={[styles.chipText, active && { color: c.white }]}>
                        {formatHour(h)}
                      </Body>
                    </Pressable>
                  );
                })}
              </View>
            </Card>

            <Eyebrow style={styles.sectionLabel}>Which circles</Eyebrow>
            <Muted style={styles.scopeHint}>
              On for every circle except Network by default. New circles start on.
            </Muted>
            <Card padded={false} style={styles.group}>
              {scopeCircles.map((circle, i) => {
                const included = isCircleIncluded(circle.key, scope);
                return (
                  <View key={circle.key} style={[styles.row, i > 0 && styles.divider]}>
                    <View style={[styles.dot, { backgroundColor: circle.color }]} />
                    <View style={styles.rowText}>
                      <Title style={styles.rowTitle}>{circle.label}</Title>
                    </View>
                    <Toggle
                      value={included}
                      onValueChange={() => toggleCircle(circle.key, included)}
                      accessibilityLabel={`Birthday reminders for ${circle.label}`}
                    />
                  </View>
                );
              })}
            </Card>
          </>
        ) : null}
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
    scopeHint: {
      fontSize: 12.5,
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
    dot: {
      width: 12,
      height: 12,
      borderRadius: Radius.pill,
    },
    timeRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      padding: 15,
    },
    chip: {
      minWidth: 52,
      alignItems: 'center',
      paddingVertical: 8,
      paddingHorizontal: 13,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    chipText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.inkSecondary,
    },
  });
