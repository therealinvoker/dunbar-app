import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Pill } from '@/components/Pill';
import { RhythmBar } from '@/components/RhythmBar';
import { Muted, Title } from '@/components/Text';
import { addTouchpoint } from '@/data/repository';
import { useDisplayName } from '@/hooks/use-name-order';
import { useReachOut } from '@/hooks/use-reach-out';
import { useCircleMap, useColors } from '@/hooks/use-theme';
import type { Channel, Person } from '@/data/types';

type Props = {
  person: Person;
  /** Shows a subtle "Reached out" state instead of removing the card. */
  reachedOut?: boolean;
  /** Called after a touchpoint is logged so the parent can keep the card visible. */
  onReachOut?: (channel: Channel) => void;
};

export function PersonCard({ person, reachedOut = false, onReachOut }: Props) {
  const router = useRouter();
  const c = useColors();
  const displayName = useDisplayName();
  const circleMap = useCircleMap();
  const circle = circleMap[person.circle] ?? { color: '#9C948A', label: person.circle };

  // Text/Call launch the native composer (with add-a-number-on-the-fly) and
  // only log + mark "reached out" when the launch actually succeeds.
  const { reachOut, reachOutCompose, dialog } = useReachOut(person, onReachOut);

  // Plan isn't a native channel — keep the existing "log a plan" behavior and
  // keep the card visible via onReachOut, matching the previous Today flow.
  const logPlan = () => {
    void addTouchpoint(person.id, 'plan');
    onReachOut?.('plan');
  };

  return (
    <Card style={styles.card}>
      <Pressable
        style={styles.header}
        onPress={() => router.push(`/person/${person.id}`)}>
        <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} />
        <View style={styles.headerText}>
          <Title>{displayName(person.name)}</Title>
          <View style={styles.meta}>
            <View style={[styles.metaDot, { backgroundColor: circle.color }]} />
            <Muted style={[styles.metaLabel, { color: c.inkSecondary }]}>{circle.label}</Muted>
          </View>
        </View>
        {reachedOut ? (
          <Pill label="Reached out ✓" tone="calm" />
        ) : person.note ? (
          <Pill label={person.note} tone={person.noteTone ?? 'neutral'} />
        ) : null}
      </Pressable>

      <Muted style={styles.lastContact}>
        Last contact {person.lastContactDays} days ago · {person.channelLabel}
      </Muted>
      <RhythmBar progress={person.rhythmProgress} color={circle.color} />

      <View style={styles.actions}>
        <Button
          label="Text"
          variant="outline"
          style={styles.action}
          onPress={() => reachOut('text')}
          onLongPress={() => reachOutCompose('text')}
        />
        <Button
          label="Call"
          variant="outline"
          style={styles.action}
          onPress={() => reachOut('call')}
        />
        <Button
          label="Plan"
          variant="outline"
          style={styles.action}
          onPress={logPlan}
        />
      </View>

      {dialog}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 13,
  },
  headerText: {
    flex: 1,
    gap: 2,
  },
  meta: {
    marginTop: 3,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  metaDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  metaLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  lastContact: {
    marginTop: 2,
  },
  actions: {
    flexDirection: 'row',
    gap: 9,
    marginTop: 2,
  },
  action: {
    flex: 1,
    paddingVertical: 9,
  },
});
