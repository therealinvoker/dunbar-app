import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { PersonCard } from '@/components/PersonCard';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { CircleColors, type CircleKey, type Palette, Radius, RING_KEYS, Spacing } from '@/constants/theme';
import { addNewFriendToCircle, undoAddNewFriendToCircle } from '@/data/repository';
import type { NewFriend } from '@/data/types';
import { useNewFriends, useTodayData } from '@/hooks/use-dunbar-data';
import { useThemedStyles } from '@/hooks/use-theme';

const UNDO_MS = 5000;

const COUNT_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six'];

const CIRCLE_ORDER: readonly CircleKey[] = RING_KEYS;

function countWord(n: number): string {
  return COUNT_WORDS[n] ?? String(n);
}

function todayLabel(): string {
  return new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  });
}

export default function Today() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const { nudges, alsoThisWeek } = useTodayData();
  const newFriends = useNewFriends();

  const count = nudges.length;

  const [undo, setUndo] = useState<{ friend: NewFriend; circle: CircleKey } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
  }, []);

  const dismissUndo = () => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = null;
    setUndo(null);
  };

  const addToCircle = (friend: NewFriend, circle: CircleKey) => {
    void addNewFriendToCircle(friend.id, circle);
    setUndo({ friend, circle });
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  };

  const handleUndo = () => {
    if (undo) void undoAddNewFriendToCircle(undo.friend);
    dismissUndo();
  };

  return (
    <View style={styles.root}>
    <Screen tabBarPadding contentStyle={styles.content}>
      <View style={styles.headerText}>
        <Eyebrow>{todayLabel()}</Eyebrow>
        <Display style={styles.headline}>
          {count === 0 ? (
            <>
              You&apos;re all caught up <DisplayEm>today</DisplayEm>.
            </>
          ) : (
            <>
              {countWord(count)} {count === 1 ? 'person' : 'people'} on your{' '}
              <DisplayEm>mind</DisplayEm> today.
            </>
          )}
        </Display>
      </View>
      <Muted style={styles.subhead}>A quick note is plenty to stay close.</Muted>

      <View style={styles.cards}>
        {nudges.map((p) => (
          <PersonCard key={p.id} person={p} />
        ))}
      </View>

      {alsoThisWeek.length > 0 ? (
        <>
          <Eyebrow style={styles.sectionLabel}>Also worth a hello this week</Eyebrow>
          <Card padded={false} style={styles.alsoCard}>
            {alsoThisWeek.map((p, i) => (
              <Pressable
                key={p.id}
                onPress={() => router.push(`/person/${p.id}`)}
                style={[styles.alsoRow, i > 0 && styles.alsoDivider]}>
                <Avatar id={p.id} initials={p.initials} photoUri={p.photoUri} size={32} />
                <Title style={styles.alsoName}>{p.name}</Title>
                <Muted style={styles.alsoMeta}>
                  {p.cadence} · {p.lastContactDays}d ago
                </Muted>
              </Pressable>
            ))}
          </Card>
        </>
      ) : null}

      {newFriends.length > 0 ? (
        <>
          <View style={styles.newHeader}>
            <Eyebrow>New friends</Eyebrow>
            <Muted>{newFriends.length} this year</Muted>
          </View>
          <View style={styles.cards}>
            {newFriends.map((n) => (
              <Card key={n.id} style={styles.newRow}>
                <View style={styles.newHeaderRow}>
                  <Avatar id={n.id} initials={n.initials} size={38} />
                  <View style={styles.newText}>
                    <Title style={styles.newName}>{n.name}</Title>
                    <Muted style={styles.newMeta}>{n.meta}</Muted>
                  </View>
                </View>
                <Muted style={styles.addLabel}>Add to a circle</Muted>
                <View style={styles.circlePicker}>
                  {CIRCLE_ORDER.map((key) => (
                    <Pressable
                      key={key}
                      onPress={() => addToCircle(n, key)}
                      style={styles.circleBtn}>
                      <Body numberOfLines={1} style={styles.circleBtnText}>
                        {CircleColors[key].shortLabel}
                      </Body>
                    </Pressable>
                  ))}
                </View>
              </Card>
            ))}
          </View>
        </>
      ) : null}
    </Screen>

      {undo ? (
        <View style={styles.snackbar}>
          <Body style={styles.snackbarText} numberOfLines={1}>
            Added {undo.friend.name} to {CircleColors[undo.circle].label}
          </Body>
          <Pressable onPress={handleUndo} hitSlop={8}>
            <Body style={styles.snackbarAction}>Undo</Body>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  root: {
    flex: 1,
  },
  snackbar: {
    position: 'absolute',
    left: Spacing.lg,
    right: Spacing.lg,
    bottom: 104,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: Radius.lg,
    backgroundColor: c.ink,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  snackbarText: {
    flex: 1,
    color: c.bg,
    fontSize: 13.5,
  },
  snackbarAction: {
    color: c.accentSoft,
    fontSize: 14,
    fontWeight: '700',
  },
  content: {
    gap: 0,
  },
  headerText: {
    gap: Spacing.xs,
  },
  headline: {
    marginTop: 2,
  },
  subhead: {
    marginTop: 10,
    marginBottom: Spacing.lg,
  },
  cards: {
    gap: 12,
  },
  sectionLabel: {
    marginTop: Spacing.xxl,
    marginBottom: 10,
  },
  alsoCard: {
    overflow: 'hidden',
  },
  alsoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  alsoDivider: {
    borderTopWidth: 1,
    borderTopColor: c.border,
  },
  alsoName: {
    flex: 1,
    fontSize: 14,
  },
  alsoMeta: {
    color: c.faint,
  },
  newHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: Spacing.xxl,
    marginBottom: 10,
  },
  newRow: {
    gap: 12,
    paddingVertical: 13,
    paddingHorizontal: 13,
  },
  newHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  newText: {
    flex: 1,
    gap: 2,
  },
  newName: {
    fontSize: 14,
  },
  newMeta: {
    fontSize: 12,
  },
  addLabel: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: c.faintest,
  },
  circlePicker: {
    flexDirection: 'row',
    gap: 6,
  },
  circleBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 8,
    borderRadius: Radius.sm,
    borderWidth: 1,
    borderColor: c.borderStrong,
    backgroundColor: c.surface,
  },
  circleBtnText: {
    fontSize: 10.5,
    fontWeight: '600',
    color: c.ink,
  },
  });
