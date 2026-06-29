import { useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Pill } from '@/components/Pill';
import { RhythmBar } from '@/components/RhythmBar';
import { Screen } from '@/components/Screen';
import { Body, Display, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Spacing } from '@/constants/theme';
import { circleMeta } from '@/data/mock';
import { addTouchpoint } from '@/data/repository';
import { usePerson } from '@/hooks/use-dunbar-data';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { daysOverdue, isOverdue } from '@/lib/rhythm';

export default function PersonDetail() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const person = usePerson(id);

  if (!person) {
    return (
      <Screen scroll={false}>
        <Body>Person not found.</Body>
      </Screen>
    );
  }

  const circle = circleMeta(person.circle);
  const rhythmInput = {
    circle: person.circle,
    cadence: person.cadence,
    lastContactDays: person.lastContactDays,
  };
  const overdue = isOverdue(rhythmInput);
  const overdueDays = daysOverdue(rhythmInput);

  return (
    <Screen contentStyle={styles.content}>
      <Pressable onPress={() => router.back()} style={styles.close}>
        <Body style={styles.closeText}>‹ Close</Body>
      </Pressable>

      <View style={styles.header}>
        <Avatar id={person.id} initials={person.initials} size={56} />
        <View style={styles.headerText}>
          <Display style={styles.name}>{person.name}</Display>
          <View style={styles.circleRow}>
            <Pill label={`${person.cadence} · ${circle.label} ${circle.limit}`} tone="warm" />
            <Body style={styles.change}>change</Body>
          </View>
        </View>
      </View>

      <Card style={styles.rhythmCard}>
        <View style={styles.rhythmHeader}>
          <Title style={styles.rhythmTitle}>{person.cadence} rhythm</Title>
          <Body style={[styles.rhythmStatus, { color: overdue ? c.accent : c.sageInk }]}>
            {overdue ? `${overdueDays} ${overdueDays === 1 ? 'day' : 'days'} overdue` : 'In rhythm'}
          </Body>
        </View>
        <RhythmBar progress={person.rhythmProgress} color={circle.color} />
        <Muted style={styles.rhythmSub}>
          Last connected {person.lastContactDays} days ago.
        </Muted>
      </Card>

      <Eyebrow style={styles.sectionLabel}>Reps this quarter</Eyebrow>
      <Card style={styles.repsCard}>
        <Rep value={person.reps.texts} label="texts" sub="maintenance" />
        <View style={styles.repDivider} />
        <Rep value={person.reps.calls} label="calls" sub="moderate" />
        <View style={styles.repDivider} />
        <Rep value={person.reps.inPerson} label="in person" sub="heavy lift" />
      </Card>

      <Eyebrow style={styles.sectionLabel}>Recent touchpoints</Eyebrow>
      <Card padded={false}>
        {person.touchpoints.length === 0 ? (
          <View style={styles.tpRow}>
            <Muted style={styles.tpDetail}>No touchpoints yet — log one below.</Muted>
          </View>
        ) : (
          person.touchpoints.map((t, i) => (
            <View key={t.id} style={[styles.tpRow, i > 0 && styles.divider]}>
              <View style={[styles.tpDot, { backgroundColor: circle.color }]} />
              <Body style={styles.tpKind}>{t.kind}</Body>
              <Muted style={styles.tpDetail}>· {t.detail}</Muted>
              <Muted style={styles.tpWhen}>{t.whenLabel}</Muted>
            </View>
          ))
        )}
      </Card>

      <View style={styles.actions}>
        <Button
          label="Text"
          variant="outline"
          style={styles.action}
          onPress={() => addTouchpoint(person.id, 'text')}
        />
        <Button
          label="Call"
          variant="outline"
          style={styles.action}
          onPress={() => addTouchpoint(person.id, 'call')}
        />
        <Button label="Plan" style={styles.action} onPress={() => addTouchpoint(person.id, 'plan')} />
      </View>
    </Screen>
  );
}

function Rep({ value, label, sub }: { value: number; label: string; sub: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.rep}>
      <Display style={styles.repValue}>{value}</Display>
      <Muted style={styles.repLabel}>{label}</Muted>
      <Muted style={styles.repSub}>{sub}</Muted>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  content: {
    gap: 0,
  },
  close: {
    alignSelf: 'flex-start',
    marginBottom: Spacing.lg,
  },
  closeText: {
    color: c.muted,
    fontSize: 15,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  headerText: {
    flex: 1,
    gap: 8,
  },
  name: {
    fontSize: 26,
    lineHeight: 30,
  },
  circleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  change: {
    color: c.muted,
    fontSize: 13,
  },
  rhythmCard: {
    gap: 10,
    marginTop: Spacing.xl,
  },
  rhythmHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  rhythmTitle: {
    fontSize: 15,
  },
  rhythmStatus: {
    fontSize: 13,
    fontWeight: '600',
  },
  rhythmSub: {
    marginTop: 2,
  },
  sectionLabel: {
    marginTop: Spacing.xl,
    marginBottom: 10,
  },
  repsCard: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 18,
  },
  rep: {
    flex: 1,
    alignItems: 'center',
    gap: 3,
  },
  repValue: {
    fontSize: 30,
    lineHeight: 34,
  },
  repLabel: {
    color: c.ink,
    fontWeight: '600',
    fontSize: 12.5,
  },
  repSub: {
    fontSize: 11,
    color: c.faint,
  },
  repDivider: {
    width: 1,
    height: 40,
    backgroundColor: c.border,
  },
  tpRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 15,
    paddingVertical: 13,
  },
  divider: {
    borderTopWidth: 1,
    borderTopColor: c.border,
  },
  tpDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  tpKind: {
    color: c.ink,
    fontSize: 14,
    fontWeight: '500',
  },
  tpDetail: {
    flex: 1,
  },
  tpWhen: {
    color: c.faint,
  },
  actions: {
    flexDirection: 'row',
    gap: 9,
    marginTop: Spacing.xl,
  },
  action: {
    flex: 1,
    paddingVertical: 12,
  },
  });
