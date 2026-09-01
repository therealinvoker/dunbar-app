import { useLocalSearchParams } from 'expo-router';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  clamp,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { RhythmEditorButton } from '@/components/RhythmEditorButton';
import { RhythmNudgeDialog } from '@/components/RhythmNudgeDialog';
import { Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import {
  CELEBRATE_FADE_MS,
  CELEBRATE_HOLD_MS,
  TODAY_CARD_HEIGHT,
  TodayConnectCard,
} from '@/components/TodayConnectCard';
import { TodayCarousel } from '@/components/TodayCarousel';
import { lightCardLift, type Palette, Spacing } from '@/constants/theme';
import { recordSkip } from '@/data/repository';
import type { Person } from '@/data/types';
import { useAssistant } from '@/hooks/use-assistant';
import { useCaughtUpStoreReview } from '@/hooks/use-caught-up-store-review';
import { usePeople, useSetting, useTodayData } from '@/hooks/use-dunbar-data';
import { useSelfPersonId } from '@/hooks/use-self-person';
import { useColors, useIsDark, useThemedStyles } from '@/hooks/use-theme';
import {
  BIRTHDAY_ENABLED_SETTING,
  BIRTHDAY_SCOPE_SETTING,
  type BirthdayScope,
  isBirthdayEnabled,
  parseScope,
  selectBirthdaysToday,
} from '@/lib/birthdays';
import { desktopRailInset } from '@/lib/desktop-shell';
import { isReachedOutToday } from '@/lib/format';
import { rhythmIntervalDays, selectFeedEligibleIds, selectReconnectFeed } from '@/lib/rhythm';
import { REACH_OUT_NUDGE_LABEL } from '@/lib/rhythm-nudge';
import { trackReachOutRecorded } from '@/lib/analytics';
// TEMPORARY (cold-start / bottom-nav diagnostic): log this tab's first commit +
// the span since the last tab press. No-op when `UNDO_DEBUG` is off.
import { noteScreenMount } from '@/lib/undo-debug';

/** Horizontal travel / velocity thresholds for committing a page flip. */
const FLING_VELOCITY = 600;

/** How many reconnect-feed cards to reveal per just-in-time extension. */
const FEED_BATCH = 6;
/**
 * Extend the feed once the user is within this many pages of the last one.
 * Widened from the old 2 so the tail — the terminal "up to date" card and the
 * first fresh reconnect cards after it — is materialized well BEFORE the user
 * swipes onto it, instead of popping in at the very end (each card also kicks
 * off its own avatar load on mount, so growing sooner starts that work sooner).
 * Kept strictly below FEED_BATCH so a single grow always clears the look-ahead
 * window and the feed can't grow on every settle (no runaway extension).
 */
const FEED_LOOKAHEAD = 4;
/**
 * How far AHEAD of the current page the heavy card window pre-mounts. Widened
 * from the old ±2 so the trailing cards — including the terminal "up to date"
 * card — mount several pages EARLY rather than popping in as the user reaches
 * them (the reported late/slow-loading carousel cards). Only the FORWARD edge
 * grows: the high-water mark below still retains every already-loaded card
 * behind the active page (the swipe-back fix), so nothing loaded is dropped.
 * Still a bounded window (not the whole deck), so a huge reconnect feed stays
 * light ahead of the user — the trade is a few extra mounted cards ahead.
 */
const RENDER_AHEAD = 4;
/**
 * How far a single drag may travel before React re-renders to advance the
 * mounted window mid-fling. Kept small (and ≤ RENDER_AHEAD) so a long
 * multi-page drag wakes React often enough that the pre-mounted forward window
 * stays ahead of the finger, while a normal one-page swipe still defers all
 * re-rendering to the gesture end.
 */
const RENDER_WINDOW = 2;
/**
 * Max pager dots shown at once. The reconnect feed can grow to hundreds of
 * cards, so beyond this the strip becomes an iOS-style sliding window: the
 * active dot moves, the strip re-centers on it, and the windowed edges shrink
 * to signal there are more pages just out of view.
 */
const MAX_DOTS = 7;

/**
 * Max birthday cards to lead the daily deck with. Birthdays are date-critical
 * (only valid today) so they bypass the normal ~3/day nudge cap, but this keeps
 * a user with an unusually crowded birthday day from flooding the whole deck.
 */
const BIRTHDAY_DECK_CAP = 6;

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

/**
 * The ids of people whose birthday is TODAY, gated by the Settings ▸ Birthdays
 * master enable toggle AND the per-circle `birthday_scope` — see
 * `selectBirthdaysToday`. Kept as a module-level helper so the "now" read stays
 * out of the render body (mirrors `dayKey`). Returns the shared empty set when
 * nothing qualifies so callers can keep a stable reference.
 */
function birthdayTodayIdSet(
  people: Person[],
  enabled: boolean,
  scope: BirthdayScope,
): ReadonlySet<string> {
  if (!enabled || people.length === 0) return EMPTY;
  const candidates = people.flatMap((p) =>
    p.birthday
      ? [{ id: p.id, name: p.name, circle: p.circle, month: p.birthday.month, day: p.birthday.day }]
      : [],
  );
  const matches = selectBirthdaysToday(candidates, enabled, scope, Date.now());
  return matches.length > 0 ? new Set(matches.map((b) => b.id)) : EMPTY;
}

type DeckItem =
  | { key: string; kind: 'person'; person: Person; birthday?: boolean }
  | { key: 'caught-up'; kind: 'caughtUp' }
  | { key: 'all-done'; kind: 'end' };

type PagerDotProps = {
  /** this dot's position within the rendered strip (0..slots-1) */
  slot: number;
  /** total pages currently in the deck (daily + caught-up + loaded feed + end) */
  total: number;
  /** how many dot slots are rendered — `min(total, MAX_DOTS)` */
  slots: number;
  /** first deck page the strip currently represents (0 unless windowed) */
  windowStart: number;
  /** live page — written by the pan gesture on the UI thread */
  reportedPage: SharedValue<number>;
  activeColor: string;
  idleColor: string;
  /** JS-thread active flag: drives the test hook + the static fallback style */
  active: boolean;
  /** JS-thread windowed-edge flag: the shrunk end dot signalling "more pages" */
  shrunk: boolean;
};

/**
 * One pager dot. Its live styling is computed on the UI thread from the shared
 * page value so a drag re-centers the window and moves the active dot without a
 * React re-render (the pan gesture defers `setPage` to gesture end). The static
 * `active`/`shrunk` props — computed from the settled React page — provide the
 * matching resting style and the `testID` the tests assert position from.
 */
function PagerDot({
  slot,
  total,
  slots,
  windowStart,
  reportedPage,
  activeColor,
  idleColor,
  active,
  shrunk,
}: PagerDotProps) {
  const style = useAnimatedStyle(() => {
    // Recompute the window on the UI thread from the live page so mid-drag the
    // strip slides and the active dot tracks the reconnect feed page.
    const page = reportedPage.value;
    let start = 0;
    if (total > slots) {
      const half = Math.floor(slots / 2);
      start = Math.min(Math.max(page - half, 0), total - slots);
    }
    const represented = start + slot;
    const isActive = represented === page;
    const isEdge =
      (slot === 0 && start > 0) || (slot === slots - 1 && start + slots < total);
    return {
      backgroundColor: isActive ? activeColor : idleColor,
      width: isActive ? 22 : isEdge ? 5 : 8,
      height: isEdge ? 5 : 8,
    };
  });
  return (
    <Animated.View
      testID={active ? 'pager-dot-active' : 'pager-dot'}
      style={[
        pagerDotStyles.dot,
        {
          backgroundColor: active ? activeColor : idleColor,
          width: active ? 22 : shrunk ? 5 : 8,
          height: shrunk ? 5 : 8,
        },
        style,
      ]}
    />
  );
}

const pagerDotStyles = StyleSheet.create({
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
});

type ClassicTodayProps = {
  /**
   * The Cards/Stream segmented control, injected by the `today.tsx` tab wrapper and rendered inside
   * this view's header (both the phone and desktop-web layouts) so switching views is available from
   * the deck itself. Optional so the component still renders standalone in tests.
   */
  viewToggle?: ReactNode;
};

export default function ClassicToday({ viewToggle }: ClassicTodayProps) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const isDark = useIsDark();
  const insets = useSafeAreaInsets();
  const { width: W } = useWindowDimensions();
  // Deep-link target from a tapped daily notification's zero-due fallback:
  // `/(tabs)/today?focusPerson=<id>` positions the pager on that person's card.
  const { focusPerson } = useLocalSearchParams<{ focusPerson?: string }>();
  const { nudges } = useTodayData();
  // The person the user designated as themselves is a real board row (it shows in
  // the "You" column on Circles), but must never be a reach-out recommendation.
  // `useTodayData`'s nudges already drop it (see `excludeSelfPerson`); do the same
  // for the `allPeople`-derived surfaces here (reconnect feed + today's birthdays)
  // so the "You" card can't slip into either deck.
  const rawPeople = usePeople();
  const selfPersonId = useSelfPersonId();
  const allPeople = useMemo(
    () => (selfPersonId ? rawPeople.filter((p) => p.id !== selfPersonId) : rawPeople),
    [rawPeople, selfPersonId],
  );
  // Settings ▸ Birthdays gate for the leading birthday cards: the master enable
  // toggle (default ON) AND the per-circle `birthday_scope`, both read reactively
  // so toggling either updates the deck live (see `setSetting`'s `bumpVersion`).
  // A friend whose home circle has birthdays turned off is gated out here — the
  // same `birthday_scope` the notification scheduler + Insights birthdays filter
  // honour. The raw scope blob is parsed inside a memo so its object identity is
  // stable across renders (only re-parsed when the stored value changes),
  // keeping the birthday-set memo below from recomputing every render. See
  // `selectBirthdaysToday`.
  const birthdayEnabled = isBirthdayEnabled(useSetting(BIRTHDAY_ENABLED_SETTING));
  const birthdayScopeRaw = useSetting(BIRTHDAY_SCOPE_SETTING);
  const birthdayScope = useMemo(() => parseScope(birthdayScopeRaw), [birthdayScopeRaw]);
  // The Assistant launcher for the Today "Get started" card. The card body IS
  // the explanation, so open in normal (circle) mode and skip the intro sheet
  // (it still records the intro as seen for the other surfaces).
  const { startAssistant, dialog: assistantDialog } = useAssistant();

  // The screen's persistent bottom-left button opens this dialog. Both live at
  // the screen root (like `assistantDialog`) rather than inside a card, so
  // neither is torn down by the deck's virtualization as the user pages.
  const [remindersDialogOpen, setRemindersDialogOpen] = useState(false);

  // First-commit stamp for the tab-press → screen-mount span (diagnostic only).
  useEffect(() => {
    noteScreenMount('today');
  }, []);

  // Live lookup by id so a card always renders current data — e.g. a circle
  // reassignment shows immediately — even though the deck's membership and order
  // are frozen for the day (below) so nothing shifts or vanishes under the user.
  const liveById = useMemo(() => {
    const m = new Map<string, Person>();
    for (const p of allPeople) m.set(p.id, p);
    return m;
  }, [allPeople]);

  const today = dayKey();

  // Ids of people whose birthday is TODAY and who clear the Settings ▸ Birthdays
  // gate (enabled + in-scope circle). Recomputed on a real data change, a
  // settings change (enable OR per-circle scope), or a calendar-day rollover
  // (`today` in the deps). These date-critical people lead the daily deck and
  // bypass the ~3/day nudge cap.
  const birthdayTodayIds = useMemo(
    () => birthdayTodayIdSet(allPeople, birthdayEnabled, birthdayScope),
    // `today` (the calendar-day key) is a deliberate dep so the birthday set
    // recomputes at midnight rollover even though `allPeople` is unchanged.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allPeople, birthdayEnabled, birthdayScope, today],
  );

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

  // The reconnect ORDER computed from CURRENT data (all eligible people, most-due
  // first), memoized by the people identity so it recomputes only on a real data
  // change. The frozen snapshot below adopts this; keeping it a memo (not an
  // inline call) means `selectReconnectFeed` runs at most once per data change.
  const liveFeedOrder = useMemo(
    () => (allPeople.length > 0 ? selectReconnectFeed(allPeople).map((p) => p.id) : NO_IDS),
    [allPeople],
  );

  // Freeze the full reconnect ORDER for the day so a mid-session rhythm shift —
  // including a circle change that alters someone's cadence — never reorders or
  // vanishes a card; we page through this order lazily and hydrate display live.
  // Recompute the snapshot on day rollover OR while it is still EMPTY: an empty
  // snapshot has no cards to preserve, so refreshing it from live data can't
  // disrupt the user and — critically — a snapshot captured during an early,
  // still-empty/stranded moment (before circle assignment ran, or under an
  // older bundle that returned no feed) can no longer stay stuck empty for the
  // rest of the calendar day and mask a now-populated feed.
  const feedSnap = useRef<{ day: string; ids: string[] } | null>(null);
  // eslint-disable-next-line react-hooks/refs -- deliberate per-day frozen reconnect order cached in a ref; recomputed on day change or while empty
  if ((feedSnap.current?.day !== today || feedSnap.current.ids.length === 0) && liveFeedOrder.length > 0) {
    // eslint-disable-next-line react-hooks/refs -- deliberate per-day frozen reconnect order cached in a ref; recomputed on day change or while empty
    feedSnap.current = { day: today, ids: liveFeedOrder };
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

  // People currently showing the rewarding "Reached out ✓" state before their
  // card fades out and retires. Transient and tied to the day like `actioned`.
  // A card enters on its FIRST reach-out signal — the synchronous Call/Email
  // callback OR the async store refresh after an in-app Text — renders the
  // success state, and a per-id timer then retires it right as the card's fade
  // lands. This is the single, channel-agnostic trigger for the celebration.
  const [celebrating, setCelebrating] = useState<{ day: string; ids: Set<string> }>(() => ({
    day: today,
    ids: new Set(),
  }));
  const celebratingIds: ReadonlySet<string> = celebrating.day === today ? celebrating.ids : EMPTY;
  // One pending fade→retire timer per celebrating id; cleared on unmount/rollover.
  const celebrateTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const startCelebration = useCallback(
    (id: string) => {
      // The timer ref is the idempotency guard: a second signal for the same
      // card (e.g. Call fires `onReached` AND the store refresh trips the derived
      // check) is a no-op, so the success+fade plays exactly once.
      if (celebrateTimers.current.has(id)) return;
      setCelebrating((prev) => {
        const base = prev.day === today ? prev.ids : new Set<string>();
        if (base.has(id)) return prev.day === today ? prev : { day: today, ids: base };
        const ids = new Set(base);
        ids.add(id);
        return { day: today, ids };
      });
      const timer = setTimeout(() => {
        celebrateTimers.current.delete(id);
        // Retire from the deck exactly as the fade completes, then drop the
        // now-unmounted card from the celebrating set.
        markActioned(id);
        setCelebrating((prev) => {
          if (prev.day !== today || !prev.ids.has(id)) return prev;
          const ids = new Set(prev.ids);
          ids.delete(id);
          return { day: today, ids };
        });
      }, CELEBRATE_HOLD_MS + CELEBRATE_FADE_MS);
      celebrateTimers.current.set(id, timer);
    },
    [today, markActioned],
  );

  // Clear any in-flight fade→retire timers when the deck unmounts.
  useEffect(() => {
    const timers = celebrateTimers.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, []);

  // Ids already reached out to TODAY when the deck first loaded this day — e.g.
  // an app reload after an earlier reach-out (whose touchpoint anchor survives).
  // These are excluded outright and NEVER celebrated: the success+fade is only
  // for reach-outs made in this session. Frozen per day like the deck snapshots.
  const reachedBaseline = useRef<{ day: string; ids: Set<string> } | null>(null);
  // eslint-disable-next-line react-hooks/refs -- deliberate per-day baseline of already-reached ids cached in a ref; recomputed only on day change
  if (reachedBaseline.current?.day !== today && allPeople.length > 0) {
    const ids = new Set<string>();
    for (const p of allPeople) {
      if (isReachedOutToday(p.lastContactAt, p.hasRealContact)) ids.add(p.id);
    }
    // eslint-disable-next-line react-hooks/refs -- deliberate per-day baseline of already-reached ids cached in a ref; recomputed only on day change
    reachedBaseline.current = { day: today, ids };
  }
  // eslint-disable-next-line react-hooks/refs -- read the frozen baseline snapshot; recomputed only on day change
  const baselineIds = reachedBaseline.current?.day === today ? reachedBaseline.current.ids : EMPTY;
  // Memoize into a plain Set (mirrors `dailyExclude`) so it's a value, not a ref
  // alias, and can be used inside the deck filters without a per-use ref read.
  // eslint-disable-next-line react-hooks/refs -- baselineIds derives from the frozen baseline ref, memoized by value
  const baselineReached = useMemo(() => new Set(baselineIds), [baselineIds]);
  // Skip = record a NEUTRAL touchpoint that resets this person's rhythm clock.
  // Optimistically retire the card this session (markActioned) AND persist the
  // reset: once `usePeople` refreshes, the person's anchor is now, so they fall
  // below the nudge threshold and drop out of the daily nudges, the reconnect
  // feed, drifting, and the daily notification — resurfacing only when their own
  // cadence elapses. A Skip bumps no stat and is deliberately retired via the
  // `actioned` path here, so it NEVER plays the "Reached out ✓" celebrate (that
  // is only for real reach-outs). On a same-day reload the reset anchor lands the
  // person in the reached-out baseline, which excludes (never celebrates) them.
  const skipPerson = useCallback(
    (id: string) => {
      markActioned(id);
      void recordSkip(id);
    },
    [markActioned],
  );

  // Today's daily contacts: frozen membership, hydrated live, minus actioned,
  // skipped, and anyone ALREADY reached out to today at load (the baseline).
  // eslint-disable-next-line react-hooks/refs -- dailyIds derives from the frozen daily snapshot ref, memoized by value
  const dailyExclude = useMemo(() => new Set(dailyIds), [dailyIds]);
  // Live-exclude anyone whose CURRENT effective rhythm is "Never" (interval <= 0)
  // — e.g. just moved to the Network circle — even though membership is frozen.
  // A card reached out to IN THIS SESSION is deliberately KEPT here so it can
  // play the success+fade before retiring: the transition (any channel) trips
  // `startCelebration`, and its timer later adds the id to `actioned` — which is
  // what finally drops it. Only the pre-load baseline is excluded up front, so a
  // reload after an earlier reach-out still hides those without re-celebrating.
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
            !baselineReached.has(p.id) &&
            // A birthday-today person leads the deck as a birthday card, so drop
            // them here to avoid a duplicate normal nudge card for the same id.
            !birthdayTodayIds.has(p.id) &&
            rhythmIntervalDays(p) > 0,
        ),
    [dailyIds, liveById, actionedIds, baselineReached, birthdayTodayIds],
  );

  // Today's birthday cards: the in-scope birthday-today people, hydrated live,
  // minus anyone actioned this session or already reached out to at load (the
  // baseline). Unlike `remainingDaily` these are NOT filtered by rhythm interval
  // — a birthday matters regardless of cadence (even "Never") — and they lead
  // the deck. Capped so an unusually crowded birthday day can't flood it.
  const birthdayPeople = useMemo(
    () =>
      [...birthdayTodayIds]
        .map((id) => liveById.get(id))
        .filter(
          (p): p is Person => !!p && !actionedIds.has(p.id) && !baselineReached.has(p.id),
        )
        .slice(0, BIRTHDAY_DECK_CAP),
    [birthdayTodayIds, liveById, actionedIds, baselineReached],
  );

  // The infinite "reconnect feed" revealed past the caught-up card: the frozen
  // order minus today's nudges, anyone actioned this session, and anyone since
  // deleted. `selectFeedEligibleIds` also live-excludes anyone now on a "Never"
  // rhythm (interval <= 0), e.g. just moved to Network, since the frozen order
  // can't reflect that shift — EXCEPT high-signal blend people (kept as reconnect
  // candidates despite that "Never" cadence, see selectReconnectFeed) — and it
  // guarantees the feed never sits empty while eligible people exist: it trusts
  // the whole order when it's the stranded-install fallback set, and relaxes the
  // already-reached-today baseline if that exclusion alone would empty the feed.
  // Today's nudges AND today's birthday people are both shown on the LEFT of the
  // caught-up card, so exclude both from the reconnect feed to prevent a birthday
  // person appearing twice (a leading birthday card AND a reconnect card).
  const dailyExcludeWithBirthdays = useMemo(
    () => (birthdayTodayIds.size === 0 ? dailyExclude : new Set([...dailyExclude, ...birthdayTodayIds])),
    [dailyExclude, birthdayTodayIds],
  );
  const feedEligibleIds = useMemo(
    () =>
      // eslint-disable-next-line react-hooks/refs -- feedOrder derives from the frozen reconnect-order ref, memoized by value
      selectFeedEligibleIds(feedOrder, liveById, dailyExcludeWithBirthdays, actionedIds, baselineReached),
    [feedOrder, dailyExcludeWithBirthdays, actionedIds, liveById, baselineReached],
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

  // The unified, channel-agnostic celebration trigger. Any mounted card whose
  // live anchor now reads "reached out today" but isn't celebrating yet has just
  // transitioned — synchronously for Call/Email (whose `onReached` also fires),
  // or asynchronously for an in-app Text once `usePeople()` refreshes. Because
  // the filters keep in-session reached-out cards, they surface here (never the
  // pre-load baseline, which the filters drop) and we kick them into the
  // success+fade. Once celebrating, they fall out of this list (no re-trigger).
  const pendingCelebration = useMemo(() => {
    const ids: string[] = [];
    // Birthday cards lead the deck and celebrate/retire exactly like daily cards;
    // they already exclude the pre-load baseline, so no extra guard is needed.
    for (const p of birthdayPeople) {
      if (!celebratingIds.has(p.id) && isReachedOutToday(p.lastContactAt, p.hasRealContact)) {
        ids.push(p.id);
      }
    }
    for (const p of remainingDaily) {
      if (!celebratingIds.has(p.id) && isReachedOutToday(p.lastContactAt, p.hasRealContact)) {
        ids.push(p.id);
      }
    }
    for (const p of feedVisible) {
      // Never celebrate a person who was ALREADY reached out to today before this
      // session (the baseline): the success+fade is only for in-session reach-outs.
      // They can appear in the feed via the baseline-relax fallback (see
      // selectFeedEligibleIds), so exclude them here explicitly.
      if (
        !celebratingIds.has(p.id) &&
        !baselineReached.has(p.id) &&
        isReachedOutToday(p.lastContactAt, p.hasRealContact)
      ) {
        ids.push(p.id);
      }
    }
    return ids;
  }, [birthdayPeople, remainingDaily, feedVisible, celebratingIds, baselineReached]);

  useEffect(() => {
    for (const id of pendingCelebration) startCelebration(id);
  }, [pendingCelebration, startCelebration]);

  // Deck assembly. The caught-up card is a MERGED "all caught up + assistant"
  // slide carrying two CTAs — a primary one that advances the pager into the
  // reconnect feed, and a secondary one that opens the info assistant (the exact
  // same launcher the old standalone promo used). The lazily-extending reconnect
  // feed follows it; the gentle end card only appears once the ENTIRE eligible
  // database is genuinely exhausted (basically never on a real contact list).
  //
  // Placement depends on whether there is a daily run:
  //  • NON-EMPTY daily run — today's remaining daily contacts, then the merged
  //    caught-up card, then the feed.
  //  • EMPTY daily run ("all caught up") — the merged caught-up card leads
  //    (page 0) and the pages immediately to its right are the reconnect people,
  //    already tier-sorted so the high-signal cards lead the feed.
  // The LEFT-of-caught-up daily run: today's birthday cards LEAD (date-critical),
  // then the normal daily nudges. Birthday ids are already removed from
  // `remainingDaily`, so nobody appears twice.
  const leftItems: DeckItem[] = useMemo(
    () => [
      ...birthdayPeople.map(
        (person): DeckItem => ({ key: person.id, kind: 'person', person, birthday: true }),
      ),
      ...remainingDaily.map((person): DeckItem => ({ key: person.id, kind: 'person', person })),
    ],
    [birthdayPeople, remainingDaily],
  );
  const dailyEmpty = leftItems.length === 0;
  const caughtUpItem: DeckItem = { key: 'caught-up', kind: 'caughtUp' };
  const feedItems = feedVisible.map(
    (person): DeckItem => ({ key: person.id, kind: 'person', person }),
  );
  let deck: DeckItem[];
  let caughtUpIndex: number;
  if (dailyEmpty) {
    deck = [caughtUpItem, ...feedItems];
    caughtUpIndex = 0;
  } else {
    deck = [...leftItems, caughtUpItem, ...feedItems];
    // The merged caught-up card follows the full daily run (birthdays + nudges).
    caughtUpIndex = leftItems.length;
  }
  if (feedExhausted) deck.push({ key: 'all-done', kind: 'end' });
  const N = deck.length;

  const [page, setPage] = useState(0);

  // DESKTOP WEB ONLY state. On web the deck is a one-card-at-a-time Prev/Next
  // carousel (no swipe pager, no scroll), so we track the current deck index in
  // React. Declared unconditionally so the hook order is identical on both
  // platforms — only the returned tree differs (see the `Platform.OS === 'web'`
  // branch below). Stays inert on native.
  const isWeb = Platform.OS === 'web';
  const [webIndex, setWebIndex] = useState(0);

  // High-water mark of the furthest page the native swipe pager's mount window
  // has reached, so it RETAINS every card the user has already reached (the same
  // fix as the desktop-web carousel). Declared here — before the day-rollover
  // effect that resets it — and the forward-window derivation + growth live
  // below once `safePage` exists. See `mountPagesUpTo`.
  const [maxMountedPage, setMaxMountedPage] = useState(RENDER_AHEAD);

  const tx = useSharedValue(0);
  const startTx = useSharedValue(0);
  const reportedPage = useSharedValue(0);
  // The page React last mounted the render window around; lets a long
  // multi-page drag wake React just often enough to keep cards mounted.
  const mountedPage = useSharedValue(0);

  // Reset to the first card when a new calendar day rolls the deck over.
  const prevDay = useRef(today);
  useEffect(() => {
    if (prevDay.current !== today) {
      prevDay.current = today;
      setPage(0);
      setWebIndex(0);
      setFeedCount(FEED_BATCH);
      // Drop the retained-mount high-water mark so the fresh day's deck starts
      // from the leading window rather than keeping yesterday's cards mounted.
      setMaxMountedPage(RENDER_AHEAD);
      // Drop any mid-flight celebrations from yesterday's deck.
      for (const t of celebrateTimers.current.values()) clearTimeout(t);
      celebrateTimers.current.clear();
      setCelebrating({ day: today, ids: new Set() });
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
    // No end card while the feed can still grow, so the last deck index is the
    // last loaded feed card (wherever the assistant promo now sits relative to
    // it). Extend once the user is within FEED_LOOKAHEAD of that last page.
    const lastFeedPage = N - 1;
    if (page >= lastFeedPage - FEED_LOOKAHEAD) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- grow the lazily-hydrated feed window as the user pages toward the end
      setFeedCount((c) => Math.min(feedEligibleIds.length, c + FEED_BATCH));
    }
  }, [page, feedExhausted, feedEligibleIds.length, N]);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-20, 20])
        .failOffsetY([-18, 18])
        .onStart(() => {
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          startTx.value = tx.value;
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          mountedPage.value = Math.round(-tx.value / W);
        })
        .onUpdate((e) => {
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          tx.value = clamp(startTx.value + e.translationX, -(N - 1) * W, 0);
          const live = Math.round(-tx.value / W);
          if (live !== reportedPage.value) {
            // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
            reportedPage.value = live;
            // Live page tracking stays on the UI thread (the dots read
            // `reportedPage` directly). React only wakes mid-drag every
            // RENDER_WINDOW pages of a LONG drag — kept ≤ RENDER_AHEAD so the
            // re-render advances the (wider) forward mount window before the
            // finger can out-run it. A normal one-page swipe defers all
            // re-rendering to onEnd, so nothing mounts while the finger is down.
            if (Math.abs(live - mountedPage.value) >= RENDER_WINDOW) {
              // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
              mountedPage.value = live;
              runOnJS(setPage)(live);
            }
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
    [N, W, tx, startTx, reportedPage, mountedPage],
  );

  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: tx.value }] }));

  const safePage = Math.min(page, N - 1);

  // Retain every card the user has already reached in the native swipe pager
  // (state declared above). A symmetric ±window band alone dropped cards
  // BEHIND the current page: swiping forward then back re-mounted them,
  // re-running each card's avatar reload / entrance animation / local state (the
  // reported "loaded cards disappear and reload as you swipe back"). We mount
  // every page from 0 up to `mountPagesUpTo` = max(high-water, forward window):
  // the forward edge pre-mounts RENDER_AHEAD pages ahead so the trailing cards
  // (incl. the terminal "up to date" card) are ready several pages EARLY and a
  // long drag never out-runs the mounted band, while retreating never unmounts
  // an already-seen card. Bounded by how far the user has actually paged (the
  // feed itself grows lazily); reset with the deck on a day rollover (above).
  const mountPagesUpTo = Math.max(maxMountedPage, safePage + RENDER_AHEAD);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- monotonic high-water mark; grows the retained-mount window as the user pages forward (mirrors the lazy-feed lookahead effects)
    if (mountPagesUpTo > maxMountedPage) setMaxMountedPage(mountPagesUpTo);
  }, [mountPagesUpTo, maxMountedPage]);

  // Bounded position indicator across the whole loaded deck. When the deck fits
  // within MAX_DOTS the strip maps 1:1 to pages; past that it becomes a sliding
  // window centered on the active page (clamped at the ends), with the windowed
  // edges shrunk to hint at more pages. These JS-thread values seed the resting
  // style + test hooks; each dot's worklet re-derives the same math live from
  // the shared page so a drag re-centers the window without a React re-render.
  const dotCount = Math.min(N, MAX_DOTS);
  const dotWindowStart =
    N > dotCount ? Math.min(Math.max(safePage - Math.floor(dotCount / 2), 0), N - dotCount) : 0;
  const dots = Array.from({ length: dotCount }, (_, slot) => {
    const represented = dotWindowStart + slot;
    return {
      slot,
      active: represented === safePage,
      shrunk:
        (slot === 0 && dotWindowStart > 0) ||
        (slot === dotCount - 1 && dotWindowStart + dotCount < N),
    };
  });

  // DESKTOP WEB ONLY. The carousel's current index, clamped to the loaded deck.
  const safeWebIndex = Math.min(webIndex, Math.max(0, N - 1));

  // Reaching the caught-up card is the App Store review prompt's first ask; all gating lives in the hook.
  useCaughtUpStoreReview((isWeb ? safeWebIndex : safePage) === caughtUpIndex);

  // DESKTOP WEB ONLY. Jump the carousel to a deck index, clamped to the loaded
  // deck bounds. Powers the ‹ › controls, arrow keys, clickable dots, the merged
  // caught-up CTA, and the deep-link focus jump. Growing the lazy feed to reveal
  // a target beyond the loaded slice is handled by the caller (focus effect) /
  // the web lookahead effect below.
  const goToWebIndex = useCallback(
    (target: number) => {
      setWebIndex(Math.max(0, Math.min(N - 1, target)));
    },
    [N],
  );

  // DESKTOP WEB ONLY. Keep the carousel index valid when the deck shrinks (a card
  // was actioned) — the index analogue of the native page clamp.
  useEffect(() => {
    if (!isWeb) return;
    const max = Math.max(0, N - 1);
    if (webIndex > max) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clamp the carousel index after the deck shrinks
      setWebIndex(max);
    }
  }, [isWeb, webIndex, N]);

  // DESKTOP WEB ONLY. The index analogue of the native page-lookahead effect:
  // grow the lazily-hydrated reconnect feed once the carousel is within
  // FEED_LOOKAHEAD of the loaded end, so advancing never dead-ends while eligible
  // people remain and we never build the whole list up front.
  useEffect(() => {
    if (!isWeb || feedExhausted) return;
    const lastIndex = N - 1;
    if (webIndex >= lastIndex - FEED_LOOKAHEAD) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- grow the lazy feed as the carousel nears the loaded end
      setFeedCount((c) => Math.min(feedEligibleIds.length, c + FEED_BATCH));
    }
  }, [isWeb, webIndex, feedExhausted, feedEligibleIds.length, N]);

  // DESKTOP WEB ONLY. Left/Right arrow-key navigation. Bound to the document only
  // on web (native has no keyboard), and ignored while focus is in a text input /
  // textarea / contentEditable so typing is never hijacked.
  useEffect(() => {
    if (!isWeb || typeof document === 'undefined') return;
    // Capture the document so the cleanup never dereferences a global that may
    // have gone away (e.g. between renders / in tests) after this effect ran.
    const doc = document;
    const onKeyDown = (event: KeyboardEvent) => {
      const el = event.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || el?.isContentEditable) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setWebIndex((i) => Math.max(0, i - 1));
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setWebIndex((i) => Math.min(N - 1, i + 1));
      }
    };
    doc.addEventListener('keydown', onKeyDown);
    return () => doc.removeEventListener('keydown', onKeyDown);
  }, [isWeb, N]);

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
    // DESKTOP WEB: no pager — reset the carousel to the first deck item so the
    // user can loop through it again.
    if (isWeb) {
      setWebIndex(0);
      return;
    }
    // First reconnect-feed card: it sits directly after the merged caught-up
    // card, so one past its index — index 1 when the daily deck is empty
    // (caught-up leads), otherwise one past the full daily run (birthday cards +
    // normal nudges).
    const leftCount = birthdayPeople.length + remainingDaily.length;
    const firstFeedPage = leftCount === 0 ? 1 : leftCount + 1;
    setPage(firstFeedPage);
    // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
    reportedPage.value = firstFeedPage;
    // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
    tx.value = withTiming(-firstFeedPage * W, { duration: 240 });
  }, [
    dailyExclude,
    today,
    birthdayPeople.length,
    remainingDaily.length,
    reportedPage,
    tx,
    W,
    isWeb,
  ]);

  // Programmatically advance the pager to a target page — powers the merged
  // caught-up card's "swipe to find more friends" CTA, which jumps the user
  // straight into the reconnect feed (the first card just past the caught-up
  // slide). Clamped to the deck bounds so an empty feed can't overscroll.
  const goToPage = useCallback(
    (target: number) => {
      const clamped = Math.max(0, Math.min(N - 1, target));
      setPage(clamped);
      // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
      reportedPage.value = clamped;
      // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
      tx.value = withTiming(-clamped * W, { duration: 240 });
    },
    [N, W, reportedPage, tx],
  );

  // Deep-link focus: when a notification taps through with `?focusPerson=<id>`
  // (the daily nudge's zero-due, high-signal fallback), position the pager on
  // that person's card once the deck has loaded far enough. The person lives
  // either in the left-of-caught-up daily run or (the fallback case) in the
  // reconnect feed; if they sit beyond the lazily-loaded feed slice we grow it
  // first and jump on the next pass. If they no longer exist / aren't in the
  // deck, we fall back to the default page (do nothing). Runs once per id.
  const focusHandledFor = useRef<string | null>(null);
  useEffect(() => {
    const target = typeof focusPerson === 'string' && focusPerson.length > 0 ? focusPerson : null;
    if (!target || focusHandledFor.current === target) return;
    if (allPeople.length === 0) return; // wait for data to load

    const leftIdx = leftItems.findIndex(
      (it) => it.kind === 'person' && it.person.id === target,
    );
    if (leftIdx >= 0) {
      focusHandledFor.current = target;
      // DESKTOP WEB jumps the carousel to the card's deck index; native jumps the
      // swipe pager to that page. In the left-of-caught-up daily run the deck
      // index IS the item index.
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot deep-link jump to the focused card; guarded by focusHandledFor
      if (isWeb) goToWebIndex(leftIdx);
      else goToPage(leftIdx);
      return;
    }

    const feedIdx = feedEligibleIds.indexOf(target);
    if (feedIdx >= 0) {
      if (feedIdx >= feedCount) {
        // Grow the lazy feed window to include the target, then jump on the next
        // pass (once the target sits within the loaded deck).
        setFeedCount((prev) => Math.max(prev, Math.min(feedEligibleIds.length, feedIdx + 1)));
        return;
      }
      focusHandledFor.current = target;
      // The feed card's deck index is one past the caught-up card plus its feed
      // offset — the same index on both platforms.
      if (isWeb) goToWebIndex(caughtUpIndex + 1 + feedIdx);
      else goToPage(caughtUpIndex + 1 + feedIdx);
      return;
    }

    // Not in the deck (deleted / not eligible): fall back to the default page.
    focusHandledFor.current = target;
  }, [
    focusPerson,
    allPeople.length,
    leftItems,
    feedEligibleIds,
    feedCount,
    caughtUpIndex,
    goToPage,
    isWeb,
    goToWebIndex,
  ]);

  // One deck item's card body. Shared verbatim by the native swipe pager and the
  // desktop-web Prev/Next carousel so the cards themselves never diverge — only
  // the container (pager vs carousel) and the caught-up card's PRIMARY CTA (swipe
  // → advance) branch by platform.
  const renderCardContent = (item: DeckItem) => {
    if (item.kind === 'person') {
      return (
        <TodayConnectCard
          person={item.person}
          celebrating={celebratingIds.has(item.person.id)}
          birthdayToday={item.birthday}
          onReached={(channel) => {
            startCelebration(item.person.id);
            trackReachOutRecorded(channel, item.person.circle);
          }}
          onSkip={() => skipPerson(item.person.id)}
        />
      );
    }
    if (item.kind === 'caughtUp') {
      return (
        <Card style={[styles.messageCard, !isDark && styles.cardLight]}>
          <Display style={styles.messageTitle}>{"Great job, you're up to date."}</Display>
          <Button
            // DESKTOP WEB advances the carousel to the first reconnect card;
            // native swipes the pager into the feed.
            label={
              isWeb
                ? 'Find more friends to connect with'
                : 'Swipe to find more friends to connect with'
            }
            trailingArrow
            onPress={() => {
              if (isWeb) goToWebIndex(caughtUpIndex + 1);
              else goToPage(caughtUpIndex + 1);
            }}
            style={styles.mergedPrimaryBtn}
          />
          <Muted
            style={styles.mergedBirthdayHint}
            accessibilityLabel="Missing a birthday, phone number or mailing address? Use Dunbar Assistant to reach out and fill in the blanks. It sends a secure link where they can share the missing details, then updates their contact for you automatically.">
            {'Missing a birthday, phone number or mailing address?\nUse Dunbar Assistant to reach out and fill in the blanks — it sends a secure link where they can share the missing details, then updates their contact for you automatically.'}
          </Muted>
          <Button
            // ✦ sparkle prefix marks this as an Assistant/AI CTA — the same
            // inline-glyph treatment the app's other Assistant CTAs use (e.g.
            // the birthday "✦ Assistant" footer, Insights "✦ Ask friends to
            // fill the gaps"): a leading ✦ + space, in the label's own colour.
            label="✦ Use Dunbar Assistant"
            variant="outline"
            onPress={() => startAssistant({ skipIntro: true })}
            style={styles.mergedSecondaryBtn}
          />
        </Card>
      );
    }
    return (
      <Card style={[styles.messageCard, !isDark && styles.cardLight]}>
        <Display style={styles.messageTitle}>{"That's everyone for now."}</Display>
        <Muted style={styles.messageHint}>
          {"You've reached out to everyone in your circles. Beautiful work."}
        </Muted>
        <Button label="Start from the beginning" onPress={restartFeed} style={styles.restartBtn} />
      </Card>
    );
  };

  // Entry to the Reach-out Nudge editor, a slice of Settings ▸ Notifications
  // (same stored flag, same circle registry, same rows). Screen chrome, NOT card
  // content: it hangs off the header rather than the deck, so it neither
  // contributes to the fixed card height nor blinks in and out as the user pages.
  // Icon-only, which is why `label` is passed rather than defaulted — it is the
  // button's only name, spoken by screen readers and (on web) shown on hover.
  // Named from the same constant as the dialog it opens, so the two can't drift.
  const rhythmEditorButton = (
    <RhythmEditorButton
      colors={c}
      label={REACH_OUT_NUDGE_LABEL}
      onPress={() => setRemindersDialogOpen(true)}
      testID="today-rhythm-editor"
    />
  );

  // DESKTOP WEB ONLY branch. Same deck, same cards, same lazy-feed growth and
  // deep-link focus — but instead of the native swipe pager it renders the
  // `TodayCarousel`: a full-bleed horizontal card band that MIRRORS the Circles
  // column board. The resting card clears the translucent left nav rail, and
  // paging (the shared ‹ › chevrons, arrow keys, a dot jump) or a trackpad SWIPE
  // slides cards UNDERNEATH that rail. Sits after every hook above so the hook
  // order is identical on both platforms; only the returned tree differs. The
  // carousel is controlled by `safeWebIndex` — chevrons / dots / swipe-settle all
  // flow through `goToWebIndex`, Next at the loaded end grows `feedCount` (never a
  // dead-end), and `focusPerson` / the caught-up CTA jump by deck index. Today's
  // hierarchy is preserved by the deck order itself: birthdays → daily nudges →
  // caught-up/assistant → reconnect feed.
  if (isWeb) {
    // Left-justify the Today header to the CONTENT column (the region to the RIGHT
    // of the desktop nav rail), matching every other tab page. The header is
    // rendered here as a direct child of the root — NOT inside the carousel's
    // centred header slot — so it reuses the exact same `railInset + Spacing.xl`
    // content gutter the other pages apply (see where.tsx `contentLeftInset` and
    // Screen.tsx `railInsetStyle`), rather than centring on the resting card. On
    // standalone web (no rail) `railInset` is 0, so it left-aligns to the normal
    // `Spacing.xl` gutter like every other page. The carousel below stays
    // full-bleed (it paints `c.bg` under the rail and insets its own cards via
    // `railInset`) so cards can still slide beneath the translucent rail.
    const railInset = desktopRailInset();
    return (
      <View style={[styles.root, { paddingTop: insets.top + Spacing.lg }]}>
        <View
          testID="today-web-header"
          style={[styles.webHeader, { paddingLeft: railInset + Spacing.xl }]}>
          <Eyebrow>{todayLabel()}</Eyebrow>
          <Display style={styles.headline}>
            Friendships to nourish <DisplayEm>today</DisplayEm>
          </Display>
          <Muted style={styles.subhead}>
            {!dailyEmpty
              ? 'Your daily connects — swipe, or use ‹ › and the arrow keys.'
              : "You're all caught up — swipe, or use ‹ › and the arrow keys to meet a new friend."}
          </Muted>
          <View style={styles.headerControls}>
            {viewToggle}
            {rhythmEditorButton}
          </View>
        </View>

        <View style={styles.webCarousel}>
          <TodayCarousel
            count={N}
            activeIndex={safeWebIndex}
            onActiveIndexChange={goToWebIndex}
            renderItem={(index) => {
              const item = deck[index];
              return item ? renderCardContent(item) : null;
            }}
            // Key by the deck item so React REMOUNTS a fresh card when the shown
            // person changes (advance / backfill / dot jump); without this a reused
            // instance keeps the handled person's faded-out `celebrating` state and
            // the backfilled person would render invisible.
            itemKey={(index) => deck[index]?.key ?? `empty-${index}`}
            colors={c}
            isDark={isDark}
            railInset={railInset}
            // Pre-mount the same forward look-ahead as the native pager
            // (RENDER_AHEAD) so the trailing cards — including the terminal "up
            // to date" card — are already rendered several cards early, not
            // mounted only after the swipe settles (the perceived slow load).
            renderWindow={RENDER_AHEAD}
            canGrowPastEnd={!feedExhausted}
            onRequestGrow={() =>
              setFeedCount((count) => Math.min(feedEligibleIds.length, count + FEED_BATCH))
            }
          />
        </View>

        {assistantDialog}
        <RhythmNudgeDialog
          visible={remindersDialogOpen}
          onClose={() => setRemindersDialogOpen(false)}
        />
      </View>
    );
  }

  return (
    <View style={[styles.root, { paddingTop: insets.top + Spacing.lg }]}>
      <View style={styles.header}>
        <Eyebrow>{todayLabel()}</Eyebrow>
        <Display style={styles.headline}>
          Friendships to nourish <DisplayEm>today</DisplayEm>
        </Display>
        <Muted style={styles.subhead}>
          {!dailyEmpty
            ? 'Swipe through your daily connects — a quick note is plenty.'
            : "You're all caught up — swipe left to meet a new friend."}
        </Muted>
        <View style={styles.headerControls}>
          {viewToggle}
          {rhythmEditorButton}
        </View>
      </View>

      <View style={styles.pagerContainer}>
        <GestureDetector gesture={pan}>
          <Animated.View style={[styles.pagerRow, { width: W * N }, rowStyle]}>
            {deck.map((item, i) => (
              <View key={item.key} style={[styles.page, { width: W }]}>
                <View style={styles.pageInner}>
                  {/* Virtualize FORWARD only: mount every page the user has
                      reached (≤ the high-water mark) plus the RENDER_AHEAD pages
                      ahead, so the trailing cards (incl. the terminal "up to
                      date" card) are ready early while the infinite feed stays
                      light AHEAD (thousands of contacts) and already-seen cards
                      behind stay mounted — swiping back never re-loads them. */}
                  {i > mountPagesUpTo ? null : renderCardContent(item)}
                </View>
              </View>
            ))}
          </Animated.View>
        </GestureDetector>
      </View>

      <View
        style={styles.dots}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {/* Position indicator across the WHOLE loaded deck (daily + caught-up +
            reconnect feed). The feed can grow to hundreds of cards, so the strip
            is capped at MAX_DOTS and windows past that: it re-centers on the
            active page and shrinks its edge dots to signal more pages exist. */}
        {dots.map((dot) => (
          <PagerDot
            key={dot.slot}
            slot={dot.slot}
            total={N}
            slots={dotCount}
            windowStart={dotWindowStart}
            reportedPage={reportedPage}
            activeColor={c.accent}
            idleColor={c.faintest}
            active={dot.active}
            shrunk={dot.shrunk}
          />
        ))}
      </View>

      {assistantDialog}
      <RhythmNudgeDialog
        visible={remindersDialogOpen}
        onClose={() => setRemindersDialogOpen(false)}
      />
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
    // Row that keeps the Cards/Stream view toggle and the rhythm-editor (settings)
    // chip side by side under the header, rather than stacked. Both children carry
    // the same top margin, so `center` aligns them cleanly despite their slightly
    // different heights.
    headerControls: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    // DESKTOP WEB header: left-justified to the CONTENT column like every other
    // tab page (Where/Insights/Circles). `paddingHorizontal` supplies the normal
    // gutter; the call site overrides `paddingLeft` with `railInset + Spacing.xl`
    // so the title clears the desktop nav rail and shares the same left content
    // margin as those pages, instead of centring on the resting card.
    webHeader: {
      paddingHorizontal: Spacing.xl,
      gap: Spacing.xs,
    },
    // Fills the column below the web header so the full-bleed carousel (its root
    // is `height: 100%`) sizes to the remaining height — the web analogue of the
    // native `pagerContainer`. `minHeight: 0` lets it shrink in the flex column.
    webCarousel: {
      flex: 1,
      minHeight: 0,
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
      // Match the friend cards' fixed height (`TODAY_CARD_HEIGHT`) so the
      // caught-up / all-done message cards render the SAME size as their
      // neighbours in the carousel peek layout — no shorter/taller box as you
      // page between them. Content is centered vertically within that height.
      height: TODAY_CARD_HEIGHT,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 12,
      // Content is vertically CENTERED inside a fixed height, so this padding is
      // never visible spacing — it only caps how much content can fit before it
      // spills past the card's rounded background. Measured in a headless browser
      // against a real web export at 375pt (iPhone SE): the caught-up stack is
      // 410pt tall, so a 12pt cap leaves 26pt of headroom for larger text sizes.
      // The 40 this once carried would clip it by ~30pt, which is why it moved.
      paddingVertical: Spacing.md,
      paddingHorizontal: Spacing.xl,
    },
    // Light-only lift so the caught-up / all-done card separates from the Today
    // background; shared with every other tab surface. Dark mode is untouched.
    cardLight: lightCardLift(c),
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
    mergedPrimaryBtn: {
      // Clear breathing room between the heading and the primary swipe CTA.
      marginTop: Spacing.xl,
      // Form-fit + centered: hug the label and sit centered in the card rather
      // than stretching full-bleed. `width: 'auto'` overrides the Button's
      // web-only `width: '100%'` cap so it sizes to its content on desktop too;
      // `alignSelf: 'center'` centers it on both web and native.
      alignSelf: 'center',
      width: 'auto',
    },
    mergedBirthdayHint: {
      // Separate the assistant section from the primary CTA above it; centered
      // with a comfortable line height so the multi-line explanation wraps cleanly.
      marginTop: Spacing.xl,
      textAlign: 'center',
      fontSize: 13,
      lineHeight: 20,
    },
    mergedSecondaryBtn: {
      // Match the primary CTA: content-width and centered on both platforms.
      alignSelf: 'center',
      width: 'auto',
      // Breathing room between the explanatory hint and the Assistant CTA.
      marginTop: Spacing.md,
    },
    // Now the last thing in the native column again, so it carries the screen's
    // bottom padding itself. No `insets.bottom` here — `TabBar` is in normal flow
    // and already pads itself by the safe area, so the screen's content box ends
    // above it and this is ordinary spacing.
    dots: {
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: 7,
      paddingTop: Spacing.lg,
      paddingBottom: Spacing.xl,
    },
  });
