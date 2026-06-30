import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Pill } from '@/components/Pill';
import { RhythmBar } from '@/components/RhythmBar';
import { Muted, Title } from '@/components/Text';
import { circleMeta } from '@/data/mock';
import { addTouchpoint } from '@/data/repository';
import type { Person } from '@/data/types';

type Props = { person: Person };

export function PersonCard({ person }: Props) {
  const router = useRouter();
  const circle = circleMeta(person.circle);

  return (
    <Card style={styles.card}>
      <Pressable
        style={styles.header}
        onPress={() => router.push(`/person/${person.id}`)}>
        <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} />
        <View style={styles.headerText}>
          <Title>{person.name}</Title>
          <Muted style={styles.meta}>
            <Muted style={[styles.cadence, { color: circle.color }]}>{person.cadence}</Muted>
            {`  ·  ${circle.label} ${circle.limit}`}
          </Muted>
        </View>
        {person.note ? <Pill label={person.note} tone={person.noteTone ?? 'neutral'} /> : null}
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
          onPress={() => addTouchpoint(person.id, 'text')}
        />
        <Button
          label="Call"
          variant="outline"
          style={styles.action}
          onPress={() => addTouchpoint(person.id, 'call')}
        />
        <Button
          label="Plan"
          variant="outline"
          style={styles.action}
          onPress={() => addTouchpoint(person.id, 'plan')}
        />
      </View>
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
    marginTop: 1,
  },
  cadence: {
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
