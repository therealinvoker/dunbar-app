import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  clamp,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Card } from '@/components/Card';
import { Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import { TodayConnectCard } from '@/components/TodayConnectCard';
import { type Palette, Spacing } from '@/constants/theme';
import type { Person } from '@/data/types';
import { usePeople, useTodayData } from '@/hooks/use-dunbar-data';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { selectReconnectFeed } from '@/lib/rhythm';

/** Horizontal travel / velocity thresholds for committing a page flip. */
const FLING_VELOCITY = 600;

/** How many reconnect-feed cards to reveal per just-in-time extension. */
const FEED_BATCH = 6;
/** Extend the feed once the user is within this many pages of the last one. */
const FEED_LOOKAHEAD = 2;
/** Only mount the heavy card for pages within this window of the current page. */
const RENDER_WINDOW = 2;

const EMPTY: ReadonlySet<string> = new Set();
const NO_PEOPLE: Person[] = [];

function todayLabel(): string {
  return new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  });
}

/** Stable per-calendar-day key so the deck snapshot recomputes fresh daily. */
function dayKey(): string {
  return new Date().toDateString();
}

type DeckItem =
  | { key: string; kind: 'person'; person: Person }
  | { key: 'caught-up'; kind: 'caughtUp' }
  | { key: 'all-done'; kind: 'end' };

export default function Today() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { width: W } = useWindowDimensions();
  const { nudges } = useTodayData();
  const allPeople = usePeople();

  // Freeze the day's nudge snapshot once data loads so logging a touchpoint
  // (which pushes a person back "in rhythm") doesn't re-filter the daily cards
  // out from under the user. Keyed by calendar day, so the next day / a relaunch
  // recomputes.
  const today = dayKey();
  const snapshot = useRef<{ day: string; daily: Person[] } | null>(null);
  if (snapshot.current?.day !== today && nudges.length > 0) {
    snapshot.current = { day: today, daily: nudges };
  }
  const frozenDaily = snapshot.current?.day === today ? snapshot.current.daily : NO_PEOPLE;

  // People actioned (successfully reached out to) this session — their card is
  // retired from the deck. Tied to the day so it resets alongside the snapshot.
  const [actioned, setActioned] = useState<{ day: string; ids: Set<string> }>(() => ({
    day: today,
    ids: new Set(),
  }));
  const actionedIds: ReadonlySet<string> = actioned.day === today ? actioned.ids : EMPTY;
  const markActioned = useCallback(
    (id: string) => {
      setActioned((prev) => {
        const base = prev.day === today ? prev.ids : new Set<string>();
        const ids = new Set(base);
        ids.add(id);
        return { day: today, ids };
      });
    },
    [today],
  );

  const remainingDaily = frozenDaily.filter((p) => !actionedIds.has(p.id));

  // The infinite "reconnect feed" revealed past the caught-up card: EVERYONE
  // worth reaching out to, most-due first, minus today's nudges, anyone actioned
  // this session, and people set to "Never". Ordered once (memoized) so a
  // 4000-contact database never re-sorts on every render.
  const frozenDailyIds = useMemo(() => frozenDaily.map((p) => p.id), [frozenDaily]);
  const feed = useMemo(
    () => selectReconnectFeed(allPeople, [...frozenDailyIds, ...actionedIds]),
    [allPeople, frozenDailyIds, actionedIds],
  );

  // How many feed cards are currently in the deck; grows just-in-time as the
  // user swipes toward the end, so we never materialize the whole list. Resets
  // with the day.
  const [feedCount, setFeedCount] = useState(FEED_BATCH);
  const feedVisible = feed.slice(0, feedCount);
  const feedExhausted = feedCount >= feed.length;

  // Deck: today's remaining daily contacts, the celebration card, then the
  // lazily-extending reconnect feed. The gentle end card only appears once the
  // ENTIRE eligible database is genuinely exhausted (basically never on a real
  // contact list).
  const deck: DeckItem[] = [
    ...remainingDaily.map((person): DeckItem => ({ key: person.id, kind: 'person', person })),
    { key: 'caught-up', kind: 'caughtUp' },
    ...feedVisible.map((person): DeckItem => ({ key: person.id, kind: 'person', person })),
  ];
  if (feedExhausted) deck.push({ key: 'all-done', kind: 'end' });
  const N = deck.length;
  const caughtUpIndex = remainingDaily.length;

  const [page, setPage] = useState(0);
  const tx = useSharedValue(0);
  const startTx = useSharedValue(0);
  const reportedPage = useSharedValue(0);

  // Reset to the first card when a new calendar day rolls the deck over.
  const prevDay = useRef(today);
  useEffect(() => {
    if (prevDay.current !== today) {
      prevDay.current = today;
      setPage(0);
      setFeedCount(FEED_BATCH);
      reportedPage.value = 0;
      tx.value = 0;
    }
  }, [today, reportedPage, tx]);

  // Keep the offset + page valid when the deck shrinks (a card was actioned) so
  // we never scroll past the (new) last card.
  useEffect(() => {
    const max = Math.max(0, N - 1);
    if (page > max) {
      setPage(max);
      reportedPage.value = max;
      tx.value = withTiming(-max * W, { duration: 220 });
    }
  }, [N, page, W, reportedPage, tx]);

  // Pull the next batch of reconnect-feed contacts just before the user reaches
  // the end, so the deck extends smoothly without ever building the whole list.
  useEffect(() => {
    if (feedExhausted) return;
    const lastFeedPage = remainingDaily.length + feedVisible.length;
    if (page >= lastFeedPage - FEED_LOOKAHEAD) {
      setFeedCount((c) => Math.min(feed.length, c + FEED_BATCH));
    }
  }, [page, feedExhausted, feed.length, remainingDaily.length, feedVisible.length]);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-20, 20])
        .failOffsetY([-18, 18])
        .onStart(() => {
          startTx.value = tx.value;
        })
        .onUpdate((e) => {
          tx.value = clamp(startTx.value + e.translationX, -(N - 1) * W, 0);
          const live = Math.round(-tx.value / W);
          if (live !== reportedPage.value) {
            reportedPage.value = live;
            runOnJS(setPage)(live);
          }
        })
        .onEnd((e) => {
          const current = -tx.value / W;
          let target = Math.round(current);
          if (e.velocityX < -FLING_VELOCITY) target = Math.ceil(current);
          else if (e.velocityX > FLING_VELOCITY) target = Math.floor(current);
          target = Math.max(0, Math.min(N - 1, target));
          tx.value = withTiming(-target * W, { duration: 240 });
          if (target !== reportedPage.value) reportedPage.value = target;
          runOnJS(setPage)(target);
        }),
    [N, W, tx, startTx, reportedPage],
  );

  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: tx.value }] }));

  const safePage = Math.min(page, N - 1);

  return (
    <View style={[styles.root, { paddingTop: insets.top + Spacing.lg }]}>
      <View style={styles.header}>
        <Eyebrow>{todayLabel()}</Eyebrow>
        <Display style={styles.headline}>
          Friendships to nourish <DisplayEm>today</DisplayEm>
        </Display>
        <Muted style={styles.subhead}>
          {remainingDaily.length > 0
            ? 'Swipe through your daily connects — a quick note is plenty.'
            : "You're all caught up — swipe left to meet a new friend."}
        </Muted>
      </View>

      <View style={styles.pagerContainer}>
        <GestureDetector gesture={pan}>
          <Animated.View style={[styles.pagerRow, { width: W * N }, rowStyle]}>
            {deck.map((item, i) => (
              <View key={item.key} style={[styles.page, { width: W }]}>
                <View style={styles.pageInner}>
                  {/* Virtualize: only mount the heavy card near the current page so
                      the infinite feed stays smooth with thousands of contacts. */}
                  {Math.abs(i - safePage) > RENDER_WINDOW ? null : item.kind === 'person' ? (
                    <TodayConnectCard
                      person={item.person}
                      onReached={() => markActioned(item.person.id)}
                    />
                  ) : item.kind === 'caughtUp' ? (
                    <Card style={styles.messageCard}>
                      <Display style={styles.messageTitle}>
                        {"Great job, you're all caught up!"}
                      </Display>
                      <Muted style={styles.messageHint}>
                        {'(swipe left for a new friend to connect with)'}
                      </Muted>
                    </Card>
                  ) : (
                    <Card style={styles.messageCard}>
                      <Display style={styles.messageTitle}>
                        {"That's everyone for now."}
                      </Display>
                      <Muted style={styles.messageHint}>
                        {"You've reached out to everyone in your circles. Beautiful work."}
                      </Muted>
                    </Card>
                  )}
                </View>
              </View>
            ))}
          </Animated.View>
        </GestureDetector>
      </View>

      <View style={[styles.dots, { paddingBottom: 96 + insets.bottom }]}>
        {/* Dots track the bounded daily run up to the caught-up card; the feed
            beyond it is infinite, so the caught-up dot stays lit while exploring. */}
        {deck.slice(0, caughtUpIndex + 1).map((item, i) => (
          <View
            key={item.key}
            style={[
              styles.dot,
              i === Math.min(safePage, caughtUpIndex)
                ? { backgroundColor: c.accent, width: 22 }
                : { backgroundColor: c.faintest },
            ]}
          />
        ))}
      </View>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: c.bg,
    },
    header: {
      paddingHorizontal: Spacing.xl,
      gap: Spacing.xs,
    },
    headline: {
      marginTop: 2,
    },
    subhead: {
      marginTop: 8,
      fontSize: 13,
    },
    pagerContainer: {
      flex: 1,
      overflow: 'hidden',
    },
    pagerRow: {
      flex: 1,
      flexDirection: 'row',
    },
    page: {
      flex: 1,
    },
    pageInner: {
      flex: 1,
      justifyContent: 'center',
      paddingHorizontal: Spacing.xl,
    },
    messageCard: {
      alignItems: 'center',
      gap: 12,
      paddingVertical: Spacing.xxxl,
      paddingHorizontal: Spacing.xl,
    },
    messageTitle: {
      textAlign: 'center',
    },
    messageHint: {
      textAlign: 'center',
      fontSize: 13,
    },
    dots: {
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: 7,
      paddingTop: Spacing.lg,
    },
    dot: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
  });
