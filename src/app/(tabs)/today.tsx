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

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import { TodayConnectCard } from '@/components/TodayConnectCard';
import { type Palette, Spacing } from '@/constants/theme';
import { skipPersonToday } from '@/data/repository';
import type { Person } from '@/data/types';
import { usePeople, useSkippedTodayIds, useTodayData } from '@/hooks/use-dunbar-data';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { isReachedOutToday } from '@/lib/format';
import { rhythmIntervalDays, selectReconnectFeed } from '@/lib/rhythm';

/** Horizontal travel / velocity thresholds for committing a page flip. */
const FLING_VELOCITY = 600;

/** How many reconnect-feed cards to reveal per just-in-time extension. */
const FEED_BATCH = 6;
/** Extend the feed once the user is within this many pages of the last one. */
const FEED_LOOKAHEAD = 2;
/** Only mount the heavy card for pages within this window of the current page. */
const RENDER_WINDOW = 2;

const EMPTY: ReadonlySet<string> = new Set();
const NO_IDS: string[] = [];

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

  // Live lookup by id so a card always renders current data — e.g. a circle
  // reassignment shows immediately — even though the deck's membership and order
  // are frozen for the day (below) so nothing shifts or vanishes under the user.
  const liveById = useMemo(() => {
    const m = new Map<string, Person>();
    for (const p of allPeople) m.set(p.id, p);
    return m;
  }, [allPeople]);

  const today = dayKey();

  // Freeze the day's nudge ids so logging a touchpoint (which pushes a person
  // back "in rhythm") or changing a circle doesn't re-filter the daily cards out
  // from under the user. Keyed by calendar day, so the next day recomputes.
  const dailySnap = useRef<{ day: string; ids: string[] } | null>(null);
  // eslint-disable-next-line react-hooks/refs -- deliberate per-day frozen snapshot cached in a ref; recomputed only on day change
  if (dailySnap.current?.day !== today && nudges.length > 0) {
    // eslint-disable-next-line react-hooks/refs -- deliberate per-day frozen snapshot cached in a ref; recomputed only on day change
    dailySnap.current = { day: today, ids: nudges.map((p) => p.id) };
  }
  // eslint-disable-next-line react-hooks/refs -- read the frozen daily snapshot; falls back to a stable empty array until data loads
  const dailyIds = dailySnap.current?.day === today ? dailySnap.current.ids : NO_IDS;

  // Freeze the full reconnect ORDER (all eligible people, most-due first) once
  // the DB has loaded. Because the order is frozen, a mid-session rhythm shift —
  // including a circle change that alters someone's cadence — never reorders or
  // vanishes a card; we page through this order lazily and hydrate display live.
  const feedSnap = useRef<{ day: string; ids: string[] } | null>(null);
  // eslint-disable-next-line react-hooks/refs -- deliberate per-day frozen reconnect order cached in a ref; recomputed only on day change
  if (feedSnap.current?.day !== today && allPeople.length > 0) {
    // eslint-disable-next-line react-hooks/refs -- deliberate per-day frozen reconnect order cached in a ref; recomputed only on day change
    feedSnap.current = { day: today, ids: selectReconnectFeed(allPeople).map((p) => p.id) };
  }
  // eslint-disable-next-line react-hooks/refs -- read the frozen reconnect order; falls back to a stable empty array until data loads
  const feedOrder = feedSnap.current?.day === today ? feedSnap.current.ids : NO_IDS;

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

  // People the user skipped earlier today, persisted so the skip survives an app
  // reload (a reach-out already survives via its logged touchpoint; a skip logs
  // nothing, so it needs its own persisted marker). The record is stamped with
  // the local day and expires at day rollover, so a skipped contact returns on a
  // FUTURE day per their rhythm — this is NOT permanent hiding (that's `hidden`).
  const skippedIds = useSkippedTodayIds();
  const skippedSet = useMemo(() => new Set(skippedIds), [skippedIds]);
  // Skip = optimistically retire the card this session AND persist it, so the
  // source of truth survives reload without waiting on the async re-read.
  const skipPerson = useCallback(
    (id: string) => {
      markActioned(id);
      void skipPersonToday(id);
    },
    [markActioned],
  );

  // Today's daily contacts: frozen membership, hydrated live, minus actioned and
  // anyone reached out to today.
  // eslint-disable-next-line react-hooks/refs -- dailyIds derives from the frozen daily snapshot ref, memoized by value
  const dailyExclude = useMemo(() => new Set(dailyIds), [dailyIds]);
  // Live-exclude anyone whose CURRENT effective rhythm is "Never" (interval <= 0)
  // — e.g. just moved to the Network circle — even though membership is frozen.
  // Retire anyone reached out to TODAY straight from the store (`isReachedOutToday`
  // reads the live last-contact anchor): `addTouchpoint` sets a real anchor of
  // `now` on every send path, so a card retires whether the reach-out came from
  // this card's Call/Email (which also fire `onReached`) or the new in-app Text
  // compose sheet (which only logs a touchpoint) — it can't regress per-channel.
  // Rhythm progress is deliberately NOT used to retire (a touchpoint only pushes
  // it back, never past "Never"), so the freeze still holds for un-actioned cards.
  const remainingDaily = useMemo(
    () =>
      // eslint-disable-next-line react-hooks/refs -- dailyIds derives from the frozen daily snapshot ref, memoized by value
      dailyIds
        .map((id) => liveById.get(id))
        .filter(
          (p): p is Person =>
            !!p &&
            !actionedIds.has(p.id) &&
            !skippedSet.has(p.id) &&
            !isReachedOutToday(p.lastContactAt, p.hasRealContact) &&
            rhythmIntervalDays(p) > 0,
        ),
    [dailyIds, liveById, actionedIds, skippedSet],
  );

  // The infinite "reconnect feed" revealed past the caught-up card: the frozen
  // order minus today's nudges, anyone actioned this session, and anyone since
  // deleted. Also live-exclude anyone now on a "Never" rhythm (interval <= 0),
  // e.g. just moved to Network, since the frozen order can't reflect that shift.
  const feedEligibleIds = useMemo(
    () =>
      // eslint-disable-next-line react-hooks/refs -- feedOrder derives from the frozen reconnect-order ref, memoized by value
      feedOrder.filter((id) => {
        const live = liveById.get(id);
        return (
          !dailyExclude.has(id) &&
          !actionedIds.has(id) &&
          !skippedSet.has(id) &&
          !!live &&
          !isReachedOutToday(live.lastContactAt, live.hasRealContact) &&
          rhythmIntervalDays(live) > 0
        );
      }),
    [feedOrder, dailyExclude, actionedIds, skippedSet, liveById],
  );

  // How many feed cards are currently in the deck; grows just-in-time as the
  // user swipes toward the end, so we never materialize the whole list. Resets
  // with the day.
  const [feedCount, setFeedCount] = useState(FEED_BATCH);
  const feedVisible = useMemo(
    () =>
      feedEligibleIds
        .slice(0, feedCount)
        .map((id) => liveById.get(id))
        .filter((p): p is Person => !!p),
    [feedEligibleIds, feedCount, liveById],
  );
  const feedExhausted = feedCount >= feedEligibleIds.length;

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
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clamp current page after the deck shrinks
      setPage(max);
      // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
      reportedPage.value = max;
      // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
      tx.value = withTiming(-max * W, { duration: 220 });
    }
  }, [N, page, W, reportedPage, tx]);

  // Pull the next batch of reconnect-feed contacts just before the user reaches
  // the end, so the deck extends smoothly without ever building the whole list.
  useEffect(() => {
    if (feedExhausted) return;
    const lastFeedPage = remainingDaily.length + feedVisible.length;
    if (page >= lastFeedPage - FEED_LOOKAHEAD) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- grow the lazily-hydrated feed window as the user pages toward the end
      setFeedCount((c) => Math.min(feedEligibleIds.length, c + FEED_BATCH));
    }
  }, [page, feedExhausted, feedEligibleIds.length, remainingDaily.length, feedVisible.length]);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-20, 20])
        .failOffsetY([-18, 18])
        .onStart(() => {
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          startTx.value = tx.value;
        })
        .onUpdate((e) => {
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          tx.value = clamp(startTx.value + e.translationX, -(N - 1) * W, 0);
          const live = Math.round(-tx.value / W);
          if (live !== reportedPage.value) {
            // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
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
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          tx.value = withTiming(-target * W, { duration: 240 });
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          if (target !== reportedPage.value) reportedPage.value = target;
          runOnJS(setPage)(target);
        }),
    [N, W, tx, startTx, reportedPage],
  );

  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: tx.value }] }));

  const safePage = Math.min(page, N - 1);

  // "Start from the beginning": re-freeze the reconnect order fresh from current
  // data and clear ONLY the feed's session retirements — daily-nudge retirements
  // stay, and daily nudges + "Never"-interval people remain excluded — then page
  // back to the first reconnect card so the user can loop through the deck again.
  const restartFeed = useCallback(() => {
    feedSnap.current = null;
    setActioned((prev) => {
      const kept = new Set<string>();
      for (const id of prev.ids) if (dailyExclude.has(id)) kept.add(id);
      return { day: today, ids: kept };
    });
    setFeedCount(FEED_BATCH);
    const firstFeedPage = remainingDaily.length + 1;
    setPage(firstFeedPage);
    // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
    reportedPage.value = firstFeedPage;
    // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
    tx.value = withTiming(-firstFeedPage * W, { duration: 240 });
  }, [dailyExclude, today, remainingDaily.length, reportedPage, tx, W]);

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
                      onSkip={() => skipPerson(item.person.id)}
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
                      <Button
                        label="Start from the beginning"
                        onPress={restartFeed}
                        style={styles.restartBtn}
                      />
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
    restartBtn: {
      marginTop: Spacing.md,
      alignSelf: 'stretch',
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
