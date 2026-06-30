import { useRouter } from 'expo-router';
import { memo, useCallback, useMemo, useState } from 'react';
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { CirclePicker } from '@/components/CirclePicker';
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
import { setCircle } from '@/data/repository';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useThemedStyles } from '@/hooks/use-theme';
import type { Person } from '@/data/types';

const ORDER: readonly CircleKey[] = CIRCLE_KEYS;

/** Lazy-load page size + scroll trigger for the (potentially huge) Network group. */
const PAGE_SIZE = 40;
const NEAR_BOTTOM = 400;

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
  const [moving, setMoving] = useState<Person | null>(null);
  // Only the unsorted Network group can be huge (thousands); reveal it in pages.
  const [networkVisible, setNetworkVisible] = useState(PAGE_SIZE);
  // Collapsible groups — all open by default; tap a header to minimize.
  const [collapsed, setCollapsed] = useState<Partial<Record<CircleKey, boolean>>>({});
  const toggle = useCallback(
    (key: CircleKey) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] })),
    [],
  );

  // Single pass: bucket everyone by circle and capture per-circle counts so we
  // don't filter the whole list once per ring + once per group on every render.
  const { byCircle, counts } = useMemo(() => {
    const map = {
      inner: [],
      close: [],
      friends: [],
      acquaintances: [],
      network: [],
    } as Record<CircleKey, Person[]>;
    for (const p of people) (map[p.circle] ?? map.network).push(p);
    const counts = {} as Record<CircleKey, number>;
    for (const k of CIRCLE_KEYS) counts[k] = map[k].length;
    return { byCircle: map, counts };
  }, [people]);

  // Outermost (acquaintances) -> innermost (inner); label each ring with its headcount.
  const rings = (['acquaintances', 'friends', 'close', 'inner'] as const).map((key) => ({
    label: String(counts[key]),
    r: RING_RADIUS[key],
    color: CircleColors[key].color,
  }));

  const networkMore = counts.network > networkVisible;

  const onOpen = useCallback((p: Person) => router.push(`/person/${p.id}`), [router]);
  const onMove = useCallback((p: Person) => setMoving(p), []);

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (!networkMore) return;
      const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
      if (contentOffset.y + layoutMeasurement.height >= contentSize.height - NEAR_BOTTOM) {
        setNetworkVisible((v) => v + PAGE_SIZE);
      }
    },
    [networkMore],
  );

  return (
    <Screen tabBarPadding contentStyle={styles.content} onScroll={onScroll}>
      <Eyebrow>Your circles</Eyebrow>
      <Display style={styles.headline}>
        {people.length} {people.length === 1 ? 'person' : 'people'}, four rhythms.
      </Display>
      <Body style={styles.body}>
        Your circles, made visible — closer rings ask for more often.
      </Body>
      <Muted style={styles.hint}>Tap to open · tap ⋮ to move someone</Muted>

      <View style={styles.diagram}>
        <CirclesDiagram rings={rings} size={320} labelOutset />
      </View>

      {ORDER.map((key) => {
        const meta = CircleColors[key];
        const members = byCircle[key];
        if (members.length === 0) return null;
        const isOpen = !collapsed[key];
        // Curated circles are bounded (a few hundred at most) so render them in
        // full; only the unsorted Network dump is paged as the user scrolls.
        const shown = key === 'network' ? members.slice(0, networkVisible) : members;
        return (
          <View key={key} style={styles.group}>
            <Pressable onPress={() => toggle(key)} style={styles.groupHeader} hitSlop={6}>
              <View style={[styles.dot, { backgroundColor: meta.color }]} />
              <Title style={styles.groupName}>{meta.label}</Title>
              <Muted style={styles.groupCount}>
                {members.length} · {CADENCE_WORD[key]}
              </Muted>
              <Body style={styles.chevron}>{isOpen ? '▾' : '▸'}</Body>
            </Pressable>
            {isOpen ? (
              <>
                <Card padded={false}>
                  {shown.map((p, i) => (
                    <CircleRow
                      key={p.id}
                      person={p}
                      showDivider={i > 0}
                      onOpen={onOpen}
                      onMove={onMove}
                    />
                  ))}
                </Card>
                {key === 'network' && networkMore ? (
                  <Muted style={styles.loadingMore}>Loading more…</Muted>
                ) : null}
              </>
            ) : null}
          </View>
        );
      })}

      <CirclePicker
        visible={moving !== null}
        name={moving?.name}
        current={moving?.circle}
        onCancel={() => setMoving(null)}
        onSelect={(circle) => {
          const target = moving;
          setMoving(null);
          if (target && circle !== target.circle) void setCircle(target.id, circle);
        }}
      />
    </Screen>
  );
}

type RowProps = {
  person: Person;
  showDivider: boolean;
  onOpen: (p: Person) => void;
  onMove: (p: Person) => void;
};

/**
 * Memoized so paging in more Network rows (or opening the move sheet) doesn't
 * re-render every already-rendered row — critical with thousands of people.
 */
const CircleRow = memo(function CircleRow({ person, showDivider, onOpen, onMove }: RowProps) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Pressable
      onPress={() => onOpen(person)}
      onLongPress={() => onMove(person)}
      delayLongPress={300}
      style={[styles.row, showDivider && styles.divider]}>
      <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={36} />
      <View style={styles.rowText}>
        <Title style={styles.rowName}>{person.name}</Title>
        <Muted style={styles.rowMeta}>
          <Muted style={{ color: circleMeta(person.circle).color, fontWeight: '600' }}>
            {person.cadence}
          </Muted>
          {`  ·  last ${person.lastContactDays}d ago`}
        </Muted>
      </View>
      <Pressable
        onPress={() => onMove(person)}
        hitSlop={12}
        style={styles.moveHandle}
        accessibilityLabel={`Move ${person.name} to another circle`}>
        <Body style={styles.moveDots}>⋮</Body>
      </Pressable>
    </Pressable>
  );
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  content: {
    gap: 0,
  },
  loadingMore: {
    textAlign: 'center',
    paddingVertical: Spacing.md,
    fontSize: 12.5,
    color: c.faint,
  },
  headline: {
    marginTop: Spacing.xs,
  },
  body: {
    marginTop: 4,
  },
  hint: {
    marginTop: 8,
    fontSize: 12,
    color: c.faint,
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
    flex: 1,
    fontSize: 13,
  },
  groupCount: {
    color: c.faint,
    fontWeight: '600',
  },
  chevron: {
    color: c.faintest,
    fontSize: 13,
    width: 16,
    textAlign: 'center',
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
  moveHandle: {
    paddingHorizontal: 6,
    paddingVertical: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  moveDots: {
    color: c.faint,
    fontSize: 20,
    fontWeight: '700',
    lineHeight: 22,
  },
  });
