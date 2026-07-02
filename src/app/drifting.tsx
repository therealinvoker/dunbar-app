import { useRouter } from 'expo-router';
import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { CircleColors, type Palette, Spacing } from '@/constants/theme';
import type { Person } from '@/data/types';
import { useDrifting } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { daysOverdue } from '@/lib/rhythm';

export default function Drifting() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const people = useDrifting();

  return (
    <Screen contentStyle={styles.content}>
      {/* Swipe-down hint: the sheet is dismissed by dragging down, so show the
          little grabber line at the top instead of a Close button. */}
      <View style={styles.grabber} />

      <Eyebrow>Losing rhythm</Eyebrow>
      <Display style={styles.headline}>
        {people.length === 0 ? (
          <>
            No one is <DisplayEm>drifting</DisplayEm>.
          </>
        ) : (
          <>
            {people.length} {people.length === 1 ? 'friend is' : 'friends are'}{' '}
            <DisplayEm>drifting</DisplayEm>.
          </>
        )}
      </Display>
      <Muted style={styles.subhead}>
        People you&apos;re due or overdue to reach out to, most urgent first. Tap someone
        to reconnect.
      </Muted>

      {people.length === 0 ? (
        <Card style={styles.emptyCard}>
          <Muted style={styles.emptyText}>
            Everyone&apos;s in rhythm right now. We&apos;ll flag people here as soon as a
            reach-out slips.
          </Muted>
        </Card>
      ) : (
        <View style={styles.cards}>
          {people.map((p) => (
            <DriftingRow key={p.id} person={p} onOpen={() => router.push(`/person/${p.id}`)} />
          ))}
        </View>
      )}
    </Screen>
  );
}

type RowProps = { person: Person; onOpen: () => void };

const DriftingRow = memo(function DriftingRow({ person, onOpen }: RowProps) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const displayName = useDisplayName();
  const overdue = daysOverdue({
    circle: person.circle,
    cadence: person.cadence,
    lastContactDays: person.lastContactDays,
    intervalDays: person.intervalDays,
  });
  const overdueLabel = overdue > 0 ? `${overdue}d overdue` : 'Due now';

  return (
    <Card style={styles.row}>
      <Pressable style={styles.headerRow} onPress={onOpen}>
        <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={38} />
        <View style={styles.headerText}>
          <Title style={styles.name}>{displayName(person.name)}</Title>
          <Muted style={styles.meta} numberOfLines={1}>
            {CircleColors[person.circle].label} · {person.cadence}
          </Muted>
        </View>
        <Body style={[styles.overdue, { color: c.accent }]}>{overdueLabel}</Body>
      </Pressable>
    </Card>
  );
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    content: {
      gap: 0,
      // Modal sheet: sit near the top of the sheet (it doesn't underlap the
      // status bar), matching the person detail sheet.
      paddingTop: Spacing.sm,
    },
    grabber: {
      alignSelf: 'center',
      width: 40,
      height: 5,
      borderRadius: 3,
      marginBottom: Spacing.md,
      backgroundColor: c.borderStrong,
    },
    headline: {
      marginTop: 4,
    },
    subhead: {
      marginTop: 10,
      marginBottom: Spacing.lg,
    },
    emptyCard: {
      marginTop: Spacing.sm,
    },
    emptyText: {
      fontSize: 13.5,
      lineHeight: 20,
    },
    cards: {
      gap: 12,
    },
    row: {
      paddingVertical: 13,
      paddingHorizontal: 13,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    headerText: {
      flex: 1,
      gap: 2,
    },
    name: {
      fontSize: 14,
    },
    meta: {
      fontSize: 12,
    },
    overdue: {
      fontSize: 12.5,
      fontWeight: '700',
    },
  });
