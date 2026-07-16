import { Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Spacing } from '@/constants/theme';
import { useDisplayName } from '@/hooks/use-name-order';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import type { UpcomingBirthdayContact } from '@/lib/birthdays';
import { initialsFromName } from '@/lib/format';

type Props = {
  /** Upcoming birthdays, soonest first (see `selectUpcomingBirthdayContacts`). */
  birthdays: UpcomingBirthdayContact[];
  /** Open a person's detail page when their row is tapped. */
  onSelectFriend?: (personId: string) => void;
};

const MONTH_ABBR = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** "Jan 5" style short date for a 1-12 month / 1-31 day. */
export function birthdayDateLabel(month: number, day: number): string {
  const name = MONTH_ABBR[month - 1] ?? '';
  return name ? `${name} ${day}` : `${month}/${day}`;
}

/** "Today" / "Tomorrow" / "in N days" countdown for a whole-day offset. */
export function birthdayCountdownLabel(daysUntil: number): string {
  if (daysUntil <= 0) return 'Today';
  if (daysUntil === 1) return 'Tomorrow';
  return `in ${daysUntil} days`;
}

/**
 * Insights "Birthdays coming up": the contacts with a birthday in the next ~30
 * days, soonest first, each showing the date + a countdown. Presentational — the
 * window/order/countdown come from the pure `selectUpcomingBirthdayContacts`
 * helper; this only renders and routes taps. Shows an empty state when nobody
 * has an upcoming birthday.
 */
export function UpcomingBirthdays({ birthdays, onSelectFriend }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const displayName = useDisplayName();

  return (
    <View>
      <Eyebrow style={styles.sectionLabel}>Birthdays coming up</Eyebrow>

      {birthdays.length === 0 ? (
        <Muted style={styles.empty}>
          No birthdays in the next month. Birthdays appear here once your contacts sync brings them in.
        </Muted>
      ) : (
        <View style={styles.rows}>
          {birthdays.map((b) => {
            const name = displayName(b.name);
            const date = birthdayDateLabel(b.month, b.day);
            const countdown = birthdayCountdownLabel(b.daysUntil);
            return (
              <Pressable
                key={b.id}
                onPress={() => onSelectFriend?.(b.id)}
                accessibilityRole="button"
                accessibilityLabel={`${name}'s birthday ${countdown}, ${date}`}
              >
                <Card style={styles.row}>
                  <Avatar id={b.id} initials={initialsFromName(b.name)} size={38} />
                  <View style={styles.rowText}>
                    <Title style={styles.name} numberOfLines={1}>
                      {name}
                    </Title>
                    <Muted style={styles.rowMeta} numberOfLines={1}>
                      {date}
                    </Muted>
                  </View>
                  <Body style={[styles.countdown, { color: c.accent }]}>{countdown}</Body>
                </Card>
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    sectionLabel: {
      marginTop: Spacing.xxl,
      marginBottom: 10,
    },
    empty: {
      marginTop: 4,
    },
    rows: {
      gap: 10,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 11,
      paddingHorizontal: 13,
    },
    rowText: {
      flex: 1,
      gap: 2,
    },
    name: {
      fontSize: 14,
    },
    rowMeta: {
      fontSize: 12,
      color: c.faint,
    },
    countdown: {
      fontSize: 13,
      fontWeight: '700',
    },
  });
