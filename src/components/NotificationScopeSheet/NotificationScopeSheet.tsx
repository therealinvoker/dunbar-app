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
import { isCircleIncluded, parseScope, serializeScope } from '@/lib/circle-scope';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';
import { requestNotificationPermission } from '@/lib/notifications';

/** Reminder-time options offered (local hour, 0-23). */
const HOUR_OPTIONS = [8, 9, 10, 12, 18, 20] as const;

function formatHour(hour: number): string {
  const period = hour < 12 ? 'am' : 'pm';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}${period}`;
}

type Props = {
  /** Small kicker above the headline, e.g. "Birthdays". */
  eyebrow: string;
  /** Emphasised headline word, e.g. "reminders". */
  headline: string;
  /** One-line description under the headline. */
  subhead: string;
  /**
   * Settings key holding the master enable flag. Omit to hide the master
   * toggle entirely — e.g. the Insights ▸ Birthdays circle FILTER, which only
   * needs the per-circle scope, not an enable flag or reminder time.
   */
  enabledSetting?: string;
  /** Enable value used when nothing is stored (Birthdays default on). */
  enabledDefault?: boolean;
  /** Row title for the master toggle, e.g. "Birthday reminders". */
  enableTitle?: string;
  /** Row subtitle for the master toggle. */
  enableSub?: string;
  /** Human phrase used in the "notifications are off" alert, e.g. "birthday reminders". */
  permissionLabel?: string;
  /** Settings key holding the reminder hour. Omit to hide the reminder-time chips. */
  hourSetting?: string;
  /** Settings key holding the per-circle scope blob. */
  scopeSetting: string;
  /** Default hour used when nothing valid is stored. */
  defaultHour?: number;
  /** Prefix for each circle toggle's accessibility label, e.g. "Birthday reminders". */
  scopeLabelPrefix: string;
  /** Hint under the "Which circles" label; falls back to the default reminder copy. */
  scopeHint?: string;
  /** Called after any setting write so the caller can reschedule. */
  onChange: () => void;
  /**
   * Dismiss handler. When provided (e.g. rendered inside a `Modal`), the Close
   * control calls this; otherwise it falls back to `router.back()` for the
   * route-based bottom-sheet usage.
   */
  onClose?: () => void;
};

/**
 * Shared bottom-sheet body for a reminder category's per-circle selection: the
 * (optional) master enable + reminder-time chips plus the per-circle scope
 * toggles. The Birthday notification sub-screen renders it with all three; the
 * Insights ▸ Birthdays FILTER renders it scope-only (no `enabledSetting` /
 * `hourSetting`). Kept generic so any future reminder category can reuse it.
 * Dismissible via the shared `SheetHeader` (grabber + Close).
 */
export function NotificationScopeSheet({
  eyebrow,
  headline,
  subhead,
  enabledSetting,
  enabledDefault,
  enableTitle,
  enableSub,
  permissionLabel,
  hourSetting,
  scopeSetting,
  defaultHour = 9,
  scopeLabelPrefix,
  scopeHint,
  onChange,
  onClose,
}: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const circles = useCircles();

  const showEnable = enabledSetting != null;
  const showHour = hourSetting != null;

  // Hooks run unconditionally (empty key ⇒ getSetting resolves undefined); the
  // resulting values are only consumed when their section is shown.
  const enabled = (useSetting(enabledSetting ?? '') ?? (enabledDefault ? '1' : '0')) === '1';

  const hourRaw = Number(useSetting(hourSetting ?? ''));
  const hour = Number.isInteger(hourRaw) && hourRaw >= 0 && hourRaw <= 23 ? hourRaw : defaultHour;
  const scope = parseScope(useSetting(scopeSetting));

  // Scope toggles cover the real circles the user manages: the rings plus the
  // terminal Network group. The transient intake ("New") inbox isn't shown (it's
  // not user-managed) and is out of scope by default.
  const scopeCircles = circles.filter((v) => v.key !== INTAKE_CIRCLE_KEY);

  // Master enable: turning it ON requests notification permission first (the only
  // prompt in this flow); denial keeps the toggle off and points to iOS Settings.
  const setEnabled = async (next: boolean) => {
    if (!enabledSetting) return;
    if (next) {
      const granted = await requestNotificationPermission();
      if (!granted) {
        Alert.alert(
          'Notifications are off',
          `Turn on notifications for Dunbar in your iPhone Settings to get ${permissionLabel ?? 'these reminders'}.`,
        );
        return;
      }
    }
    await setSetting(enabledSetting, next ? '1' : '0');
    onChange();
  };

  const setHour = (next: number) => {
    if (!hourSetting) return;
    void setSetting(hourSetting, String(next));
    onChange();
  };

  const toggleCircle = (key: string, currentlyIncluded: boolean) => {
    void setSetting(scopeSetting, serializeScope({ ...scope, [key]: !currentlyIncluded }));
    onChange();
  };

  return (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <SheetHeader onClose={onClose ?? (() => router.back())} style={styles.header} />

        <Eyebrow>{eyebrow}</Eyebrow>
        <Display style={styles.headline}>
          <DisplayEm>{headline}</DisplayEm>.
        </Display>
        <Muted style={styles.subhead}>{subhead}</Muted>

        {showEnable ? (
          <Card padded={false} style={[styles.group, styles.masterCard]}>
            <View style={styles.row}>
              <View style={styles.rowText}>
                <Title style={styles.rowTitle}>{enableTitle}</Title>
                <Muted style={styles.rowSub}>{enableSub}</Muted>
              </View>
              <Toggle value={enabled} onValueChange={setEnabled} accessibilityLabel={enableTitle ?? ''} />
            </View>
          </Card>
        ) : null}

        {showHour ? (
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
                      style={[styles.chip, active && { backgroundColor: c.accent, borderColor: c.accent }]}>
                      <Body style={[styles.chipText, active && { color: c.white }]}>{formatHour(h)}</Body>
                    </Pressable>
                  );
                })}
              </View>
            </Card>
          </>
        ) : null}

        <Eyebrow style={styles.sectionLabel}>Which circles</Eyebrow>
        <Muted style={styles.scopeHint}>
          {scopeHint ?? 'On for every circle except Network by default. New circles start on.'}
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
                  accessibilityLabel={`${scopeLabelPrefix} for ${circle.label}`}
                />
              </View>
            );
          })}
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
    masterCard: {
      marginTop: Spacing.sm,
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
