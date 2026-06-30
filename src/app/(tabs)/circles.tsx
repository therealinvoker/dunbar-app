import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { CirclesDiagram } from '@/components/CirclesDiagram';
import { Screen } from '@/components/Screen';
import { Body, Display, Eyebrow, Muted, Title } from '@/components/Text';
import {
  CIRCLE_KEYS,
  CircleColors,
  type CircleKey,
  type Palette,
  RING_KEYS,
  Spacing,
} from '@/constants/theme';
import { circleMeta } from '@/data/mock';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useThemedStyles } from '@/hooks/use-theme';

const ORDER: readonly CircleKey[] = CIRCLE_KEYS;

/** Ring radii for the four curated circles. Network is not drawn as a ring. */
const RING_RADIUS: Record<(typeof RING_KEYS)[number], number> = {
  acquaintances: 1,
  friends: 0.72,
  close: 0.48,
  inner: 0.28,
};

const CADENCE_WORD: Record<CircleKey, string> = {
  inner: 'weekly',
  close: 'monthly',
  friends: 'quarterly',
  acquaintances: 'yearly',
  network: 'unsorted',
};

export default function Circles() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const people = usePeople();

  const countFor = (key: CircleKey) => people.filter((p) => p.circle === key).length;

  // Outermost (acquaintances) -> innermost (inner); label each ring with its headcount.
  const rings = (['acquaintances', 'friends', 'close', 'inner'] as const).map((key) => ({
    label: String(countFor(key)),
    r: RING_RADIUS[key],
    color: CircleColors[key].color,
  }));

  return (
    <Screen tabBarPadding contentStyle={styles.content}>
      <Eyebrow>Your circles</Eyebrow>
      <Display style={styles.headline}>
        {people.length} {people.length === 1 ? 'person' : 'people'}, four rhythms.
      </Display>
      <Body style={styles.body}>
        Your circles, made visible — closer rings ask for more often.
      </Body>

      <View style={styles.diagram}>
        <CirclesDiagram rings={rings} size={320} labelOutset />
      </View>

      {ORDER.map((key) => {
        const meta = CircleColors[key];
        const members = people.filter((p) => p.circle === key);
        if (members.length === 0) return null;
        return (
          <View key={key} style={styles.group}>
            <View style={styles.groupHeader}>
              <View style={[styles.dot, { backgroundColor: meta.color }]} />
              <Title style={styles.groupName}>{meta.label}</Title>
              <Muted style={styles.groupCount}>
                {members.length} · {CADENCE_WORD[key]}
              </Muted>
            </View>
            <Card padded={false}>
              {members.map((p, i) => (
                <Pressable
                  key={p.id}
                  onPress={() => router.push(`/person/${p.id}`)}
                  style={[styles.row, i > 0 && styles.divider]}>
                  <Avatar id={p.id} initials={p.initials} photoUri={p.photoUri} size={36} />
                  <View style={styles.rowText}>
                    <Title style={styles.rowName}>{p.name}</Title>
                    <Muted style={styles.rowMeta}>
                      <Muted style={{ color: circleMeta(p.circle).color, fontWeight: '600' }}>
                        {p.cadence}
                      </Muted>
                      {`  ·  last ${p.lastContactDays}d ago`}
                    </Muted>
                  </View>
                </Pressable>
              ))}
            </Card>
          </View>
        );
      })}
    </Screen>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  content: {
    gap: 0,
  },
  headline: {
    marginTop: Spacing.xs,
  },
  body: {
    marginTop: 4,
  },
  diagram: {
    alignItems: 'center',
    marginVertical: Spacing.lg,
  },
  group: {
    gap: 10,
    marginTop: Spacing.lg,
  },
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dot: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  groupName: {
    fontSize: 13,
  },
  groupCount: {
    color: c.faint,
    fontWeight: '600',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  divider: {
    borderTopWidth: 1,
    borderTopColor: c.border,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  rowName: {
    fontSize: 14,
  },
  rowMeta: {
    fontSize: 12,
  },
  });
