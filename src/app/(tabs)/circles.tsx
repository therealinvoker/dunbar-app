import { useFocusEffect, useRouter } from 'expo-router';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  type FlatListProps,
  Keyboard,
  type ListRenderItemInfo,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  Gesture,
  GestureDetector,
  Pressable as GHPressable,
  type GestureType,
} from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  LinearTransition,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AlphabetIndexBar } from '@/components/AlphabetIndexBar';
import { Avatar } from '@/components/Avatar';
import { CirclesTour } from '@/components/CirclesTour';
import { RhythmPicker } from '@/components/RhythmPicker';
import { CirclesDiagram } from '@/components/CirclesDiagram';
import { CirclesWatermark } from '@/components/CirclesWatermark';
import { Body, Display, Muted, Title } from '@/components/Text';
import {
  BrightDarkColors,
  type CircleKey,
  type Palette,
  Radius,
  Spacing,
} from '@/constants/theme';
import {
  getSettingSync,
  hideContactWithUndo,
  mergePeopleWithUndo,
  setCircleQuiet,
  setSetting,
  undoHide,
  undoMerge,
} from '@/data/repository';
import { bumpVersionSoon } from '@/data/store';
import { advanceTourToSettings, resetTourPhase, useTourPhase } from '@/hooks/use-circles-tour-phase';
import { useCadenceDays, usePeople } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import {
  useCircleColors,
  useCircleMap,
  useCircles,
  useColors,
  useIsDark,
  useThemedStyles,
} from '@/hooks/use-theme';
import {
  COMMIT_THRESHOLD,
  FAR_SWIPE_BAND,
  farSwipeSteps,
  INTAKE_CIRCLE_KEY,
  TERMINAL_CIRCLE_KEY,
  visibleCircleOrder,
  withAlpha,
} from '@/lib/circles';
import { CIRCLES_TOUR_FLAG_KEY, shouldRunCirclesTour } from '@/lib/circles-tour';
import { cadenceLabel, formatPhonePretty, relativeDayLabel } from '@/lib/format';
import {
  CONNECTORS,
  filterAndRankByConnector,
  selectedConnectorLabels,
  type Connector,
} from '@/lib/network-filter';
import { edgeSwipeWidth, pageFromOffset } from '@/lib/pager';
import {
  circleListKey,
  insertPendingGhost,
  pendingHoldRemaining,
  pendingMoveLabel,
  removePendingMove,
  upsertPendingMove,
  type PendingMove,
} from '@/lib/pending-move';
import {
  buildSectionedRows,
  resolveLetterRowIndex,
  SECTION_HEADER_HEIGHT,
  type SectionedModel,
  type SectionRow,
} from '@/lib/section-index';
import { addSelection, toggleSelection } from '@/lib/selection';
import type { HideUndo, MergeUndo } from '@/data/repository';
import type { Person } from '@/data/types';

const UNDO_MS = 4000;
/** How long the source-circle confirm strip stays fully visible before dissolving. */
const PENDING_MOVE_HOLD_MS = 1400;
/** Fade + height collapse duration for the pending-move confirm strip. */
const PENDING_MOVE_FADE_MS = 350;
/**
 * How long the delete confirm strip stays fully visible before dissolving.
 * Longer than the move hold so there's comfortable time to tap Undo on a
 * destructive action.
 */
const PENDING_DELETE_HOLD_MS = 5000;
/**
 * How long the confirm strip shows an "Undoing…" loader after Undo is tapped —
 * covers the coalesced circle re-write + list reload so the strip only swaps
 * back to the real card once the person is actually back in their circle.
 */
const UNDO_SPINNER_MS = 450;
/**
 * How long paging is frozen after a contact move commits, covering the card
 * slide-off (~160ms) plus the coalesced reload, so a circle swipe can't fight
 * an in-flight move.
 */
const MOVE_SETTLE_MS = 280;
/**
 * Height reserved above the in-flow tab bar for bottom-anchored overlays
 * (merge selection bar, merge/delete undo snackbar). The tab bar no longer
 * overlays the screen, so this is just breathing room above the bar edge.
 */
const TAB_BAR_CLEARANCE = 12;
/**
 * Snackbar pill height (~padding + one line of text). Edge swipe strips inset
 * from the bottom by this plus a small clearance so they never cover Undo.
 */
const SNACKBAR_CLEARANCE = 56;
/**
 * Diameter of the decorative header bullseye. It's anchored to the header's
 * bottom-left corner so only its top-right quarter is revealed, so the visible
 * motif spans ~half this size up and to the right of that corner.
 */
const BULLSEYE_SIZE = 176;
/** Innermost ring radius (fraction of max); rings fan out evenly to 1.0 outward. */
const INNER_RING_RADIUS = 0.28;

/**
 * Ring radius (fraction of max) for the `i`-th ring counting from the innermost
 * (0) out to the outermost (`count-1`). Spreads evenly from the inner radius to
 * the full radius so any number of rings reads as clean concentric circles.
 */
function ringRadius(i: number, count: number): number {
  if (count <= 1) return 1;
  return INNER_RING_RADIUS + (1 - INNER_RING_RADIUS) * (i / (count - 1));
}
/** Fixed row geometry so the (potentially huge) lists can use getItemLayout. */
const CARD_HEIGHT = 66;
const CARD_GAP = 10;
const ROW_HEIGHT = CARD_HEIGHT + CARD_GAP;
/**
 * Above this many contacts a circle switches to the sectioned (A-Z speed
 * scroller) list — sticky letter headers plus a right-edge index bar. Smaller
 * circles render as the plain flat list, unchanged.
 */
const SECTION_THRESHOLD = 200;
/**
 * Height of the Network connector filter chip row (chips + vertical padding).
 * Used as the edge paging strips' top inset while the Network page is active so
 * an edge swipe starts below the row, not over its chips.
 */
const FILTER_ROW_HEIGHT = 44;
/** Fixed search-result row height for getItemLayout (thousands of contacts). */
const SEARCH_ROW_HEIGHT = 62;
/**
 * Rubber-band factor applied to drag past the first/last circle: only this
 * fraction of the overscroll distance is honoured, so the carousel resists the
 * pull (iOS-style) and springs back on release. Lower = stiffer edge.
 */
const OVERSCROLL_RESISTANCE = 0.22;
/**
 * Horizontal travel on a pending confirm strip (move or delete) that commits an
 * Undo — swipe the strip either way past this and it fires the same handler the
 * Undo button calls. Below it the strip springs back.
 */
const UNDO_SWIPE_THRESHOLD = 56;

/** Which surface started the current multi-select: the search results or a circle list. */
type SelectionSource = 'search' | 'circle';

/**
 * The single undo snackbar's payload. Circle moves commit immediately and use
 * an inline confirm strip (`pendingMoves`) instead of this toast. `merge`
 * reverses a multi-select merge (from search or a circle list); `delete`
 * reverses a Network right-swipe removal — both via a repository-captured snapshot.
 */
type Snack =
  | { kind: 'merge'; undo: MergeUndo; count: number }
  // `undo` is null for the instant window between the optimistic slide-off and
  // the deferred DB hide resolving; the payload is attached once it does (like
  // the merge toast). `id` lets Undo revert the optimistic removal directly.
  | { kind: 'delete'; id: string; undo: HideUndo | null; name: string };

export default function Circles() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const isDark = useIsDark();
  const circleColors = useCircleColors();
  // The live, ordered circle registry (built-ins + user-created). Everything
  // that used to key off the fixed CIRCLE_KEYS enum now derives from this, so a
  // new circle appears as its own page/dot/ring automatically.
  const circles = useCircles();
  const circleMap = useCircleMap();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const displayName = useDisplayName();
  const people = usePeople();
  // Per-circle effective reach-out interval (days), reactive to Settings changes.
  // Drives the header cadence label so it reflects the ACTUAL stored rhythm
  // (e.g. "Every 14 days") instead of a fixed per-circle word.
  const cadenceDays = useCadenceDays();
  const { width: W } = useWindowDimensions();
  /**
   * Every registry key in axis order (intake "New" first, terminal "Network"
   * last). Drives bucketing/counts below; the visible page `ORDER` is derived
   * from it once we know whether the intake circle has any members.
   */
  const allKeys = useMemo(() => circles.map((v) => v.key), [circles]);
  /**
   * The circles drawn as concentric closeness rings in the header diagram — the
   * full registry MINUS the intake circle, which is a transient triage inbox,
   * not a closeness ring. Keeps the diagram identical whether or not "New" is
   * currently showing.
   */
  const diagramCircles = useMemo(
    () => circles.filter((v) => v.key !== INTAKE_CIRCLE_KEY),
    [circles],
  );
  // Invisible left/right hit zones for paging; cards inset by the same amount
  // so edge swipes never land on a contact drag.
  const edgeWidth = edgeSwipeWidth(W);

  // One reusable undo snackbar for merge + Network delete. Circle moves commit
  // immediately via `setCircle` and show an inline confirm strip (`pendingMoves`);
  // strip state is registered before the circle write so the first paint includes Undo.
  const [snack, setSnack] = useState<Snack | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Swiped circle moves with an inline Undo strip still visible. Keyed by person
  // id so several can be pending at once; `setCircle` already ran on swipe commit.
  const [pendingMoves, setPendingMoves] = useState<Map<string, PendingMove>>(
    () => new Map(),
  );
  // Timers / dissolve callbacks read the latest map without re-binding closures.
  const pendingMovesRef = useRef(pendingMoves);
  useEffect(() => {
    pendingMovesRef.current = pendingMoves;
  }, [pendingMoves]);

  // Ids whose Undo was tapped and whose revert is in flight — the strip shows an
  // "Undoing…" loader until the reverted circle reload lands and it swaps back
  // to the real card.
  const [undoingIds, setUndoingIds] = useState<Set<string>>(() => new Set());

  // Network right-swipe deletes, keyed by person id, showing an inline
  // "Deleted · Undo" strip in the row's place. The actual DB hide is deferred
  // until the strip dissolves, so Undo (before then) just drops the strip and
  // the contact stays. Mirrors the pending-move confirm strip.
  const [pendingDeletes, setPendingDeletes] = useState<Map<string, PendingDelete>>(
    () => new Map(),
  );
  const deleteTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // Ids optimistically dropped from the visible lists the instant a Network
  // right-swipe commits, so the card leaves and its siblings glide up without
  // waiting on the deferred DB hide (and its re-fetch of every person). Mirrors
  // the optimistic `removedKeys` merge pattern in `duplicates.tsx`. Reconciled
  // below once the hide lands (the person drops out of `people`), and cleared on
  // Undo / a no-op hide so the card can reappear.
  const [removedIds, setRemovedIds] = useState<Set<string>>(() => new Set());

  const removeId = useCallback((id: string) => {
    setRemovedIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const restoreId = useCallback((id: string) => {
    setRemovedIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  // Multi-select merge shared by two surfaces: long-press a search result OR a
  // friend card in a circle list to enter selection mode, tap to toggle, then
  // merge 2+ into one contact. `selectionSource` records which surface started
  // it so the reset effect only tears the selection down when THAT surface
  // closes (search → when the query clears; circle → when a search opens).
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectionSource, setSelectionSource] = useState<SelectionSource>('search');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  // The circle whose reach-out rhythm popup is open (tapped from a page's
  // "Every X days" label). Null when closed.
  const [rhythmKey, setRhythmKey] = useState<CircleKey | null>(null);

  // Multi-select connector filter for the Network circle only. Empty = today's
  // default A-Z view; one or more chips = show Network people with a signal from
  // ANY selected connector, ranked by connection frequency (closeness score).
  const [connectorFilter, setConnectorFilter] = useState<Set<Connector>>(() => new Set());
  const toggleConnector = useCallback((connector: Connector) => {
    setConnectorFilter((prev) => {
      const next = new Set(prev);
      if (next.has(connector)) next.delete(connector);
      else next.add(connector);
      return next;
    });
  }, []);

  // Cross-circle search. Defer the heavy filter so each keystroke stays snappy.
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const q = deferredQuery.trim().toLowerCase();
  const searching = q.length > 0;
  const searchInputRef = useRef<TextInput>(null);
  // Tracks whether the search field holds focus (keyboard up). Used only to gate
  // the root's tap-to-dismiss responder so it intercepts taps on blank screen
  // areas ONLY while the keyboard is showing. When the keyboard is down the root
  // never claims a touch, leaving the pager/header pan gestures fully untouched.
  const [searchFocused, setSearchFocused] = useState(false);

  // Clear the query, blur the field, and drop the keyboard together — otherwise
  // clearing collapses the results while the input keeps focus and the keyboard
  // lingers with nothing to type into.
  const dismissSearch = useCallback(() => {
    setQuery('');
    searchInputRef.current?.blur();
    Keyboard.dismiss();
    setSelectionMode(false);
    setSelected(new Set());
  }, []);

  // First-run guided tour trigger. Onboarding is completed synchronously before
  // this screen mounts, and the one-time completion flag is read synchronously so
  // returning users never flash the tour. `useFocusEffect` re-reads the flag when
  // the tab regains focus so the Settings "Replay tips" reset re-arms the tour
  // even though this tab stays mounted. `tourMoveCount` / `tourUndoCount` let the
  // tour detect a REAL contact move/delete + Undo during its practice step.
  const [onboardingComplete] = useState(() => getSettingSync('onboarding_complete') === '1');
  const [tourFlag, setTourFlag] = useState(() => getSettingSync(CIRCLES_TOUR_FLAG_KEY));
  useFocusEffect(
    useCallback(() => {
      setTourFlag(getSettingSync(CIRCLES_TOUR_FLAG_KEY));
    }, []),
  );
  // Leaving the Circles tab must drop the keyboard. The search field is always
  // mounted and the tabs stay mounted, so a field left focused would otherwise
  // keep the keyboard up over the next tab. Blur + dismiss on screen blur (the
  // effect cleanup); nothing runs on focus, so typing is never interrupted.
  useFocusEffect(
    useCallback(() => {
      return () => {
        searchInputRef.current?.blur();
        Keyboard.dismiss();
      };
    }, []),
  );
  const tourActive = shouldRunCirclesTour(onboardingComplete ? '1' : undefined, tourFlag);
  const tourPhase = useTourPhase();
  const [tourMoveCount, setTourMoveCount] = useState(0);
  const [tourUndoCount, setTourUndoCount] = useState(0);
  // Suspend pending move/delete auto-dismiss while the tour waits on the user's
  // own Undo (the practice step), so a real strip stays live until they tap it.
  // Restored to normal timing the moment the tour advances / completes.
  const [holdUndoOpen, setHoldUndoOpen] = useState(false);
  const finishTour = useCallback(() => {
    void setSetting(CIRCLES_TOUR_FLAG_KEY, '1');
    setTourFlag('1');
    resetTourPhase();
    setHoldUndoOpen(false);
  }, []);
  // Hand off from the Circles portion into the Settings walkthrough: flip the
  // shared tour phase (so the Settings screen picks it up) and switch tabs.
  const enterSettings = useCallback(() => {
    setHoldUndoOpen(false);
    advanceTourToSettings();
    router.navigate('/(tabs)/settings');
  }, [router]);

  // The pager's horizontal offset. A single shared value drives both the swipe
  // gesture and the tappable page dots.
  const tx = useSharedValue(0);
  const startTx = useSharedValue(0);
  // The active page, held on the UI thread. The swipe/settle handlers write it
  // and the page indicator (dots + the active-ring highlight) reads it via
  // animated worklets — so the indicator tracks the swipe on the UI thread
  // without a per-frame React re-render of this heavy screen (five FlatLists).
  const reportedPage = useSharedValue(0);
  const pagerRef = useRef<GestureType | undefined>(undefined);
  // Per-page FlatList refs, keyed by circle key, so the A-Z index bar can scroll
  // the ACTIVE page's list to a tapped/scrubbed letter. Only the active page's
  // ref is ever driven (see the index bar's `onSelectLetter`).
  const listRefs = useRef<Record<string, FlatList<Person> | FlatList<SectionRow<Person>> | null>>(
    {},
  );
  // Non-zero during the brief window after a contact move commits, while the
  // card slides off and the coalesced reload lands. The pager reads this to
  // ignore paging until the move settles — paging mid-commit was piling gesture
  // + settle work onto the in-flight reload and helping tip the UI into a freeze.
  const settleSV = useSharedValue(0);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Drive the pager to a page index for the guided tour, mirroring the Today tab
  // precedent. Kept here (where the pager shared values are owned) so the tour
  // overlay never mutates shared values it doesn't own.
  const animateToPage = useCallback(
    (idx: number) => {
      // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
      reportedPage.value = idx;
      // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
      tx.value = withTiming(-idx * W, { duration: 280 });
    },
    [reportedPage, tx, W],
  );

  // Everyone still on screen: `people` minus the ids optimistically removed by a
  // Network swipe-delete that the DB hide hasn't dropped yet. Every downstream
  // view (per-circle lists, the header count, cross-circle search) reads this so
  // a swiped-away card vanishes everywhere at once, instantly.
  const visiblePeople = useMemo(
    () => (removedIds.size ? people.filter((p) => !removedIds.has(p.id)) : people),
    [people, removedIds],
  );

  // Single pass: bucket everyone by circle so we don't refilter per page.
  // Pending moves already live in `to` via `people`; we also keep a strip
  // placeholder in `from` at the swipe's original index so the row swaps
  // in place (no jump-to-top remount that leaves a mid-drag card hanging).
  const { byCircle, counts } = useMemo(() => {
    // Bucket by circle key from the live registry order. People whose stored
    // circle isn't in the registry fall into the terminal (unsorted) group.
    // Built over EVERY registry key (including the intake "New" circle) so its
    // count is known before we decide whether to show it as a page.
    const terminalKey = allKeys[allKeys.length - 1];
    const map: Record<string, Person[]> = {};
    for (const k of allKeys) map[k] = [];
    const byId = new Map(visiblePeople.map((p) => [p.id, p]));
    for (const p of visiblePeople) {
      (map[p.circle] ?? (terminalKey ? map[terminalKey] : undefined))?.push(p);
    }
    const counts: Record<string, number> = {};
    for (const k of allKeys) counts[k] = 0;
    for (const p of visiblePeople) {
      const k = map[p.circle] ? p.circle : terminalKey;
      if (k) counts[k] = (counts[k] ?? 0) + 1;
    }
    // Sort real members, then pin each confirm strip at the index captured on
    // swipe. Pull pending ids out first so a person still in `from` (before
    // setCircle lands) is not left at an alphabetical slot while the strip
    // expects `fromIndex`.
    const moves = [...pendingMoves.values()].sort((a, b) => a.fromIndex - b.fromIndex);
    for (const k of allKeys) {
      const pendingHere = moves.filter((m) => m.from === k);
      const pendingIds = new Set(pendingHere.map((m) => m.id));
      const rest = map[k].filter((p) => !pendingIds.has(p.id));
      // Sort here only for circles rendered as a flat list. Over-threshold
      // circles render through `buildSectionedRows`, which re-sorts by first name
      // regardless of incoming order, so a display-name `localeCompare` sort here
      // is pure waste — and on the ~4000-person Network circle that wasted Intl
      // sort (two `displayName()` formats + a collation compare per element) is
      // the dominant cost blocking the list from reflowing after a move commits
      // or its confirm strip dissolves. Mirrors `sectionedByKey`'s threshold
      // exactly so flat circles are always sorted and sectioned ones never are.
      if (counts[k] <= SECTION_THRESHOLD) {
        rest.sort((a, b) =>
          displayName(a.name).localeCompare(displayName(b.name), undefined, { sensitivity: 'base' }),
        );
      }
      let list = rest;
      for (const move of pendingHere) {
        const person = byId.get(move.id);
        const ghost: Person = person ?? {
          id: move.id,
          name: move.name,
          initials: '',
          circle: move.from,
          cadence: 'Monthly',
          channelLabel: '',
          lastContactDays: 0,
          lastContactAt: 0,
          hasRealContact: false,
          rhythmProgress: 0,
          touchpoints: [],
          reps: { texts: 0, calls: 0, inPerson: 0 },
        };
        list = insertPendingGhost(list, ghost, move.fromIndex);
      }
      map[k] = list;
    }
    return { byCircle: map, counts };
  }, [visiblePeople, displayName, pendingMoves, allKeys]);

  /**
   * Visible page order, left → right = closest → most distant. The intake
   * ("New") circle only appears — pinned FIRST — while it has members; when the
   * last new contact is triaged out it disappears from the pager entirely.
   */
  const ORDER = useMemo(() => visibleCircleOrder(allKeys, counts), [allKeys, counts]);
  const N = ORDER.length;

  // Sectioned (A-Z speed scroller) model per over-threshold circle, keyed by
  // circle key; null for circles at/under the threshold (they stay flat lists).
  // Sorted and sectioned strictly by GIVEN (first) name inside
  // `buildSectionedRows`, independent of the display-name order.
  const sectionedByKey = useMemo(() => {
    const out: Record<string, SectionedModel<Person> | null> = {};
    for (const key of ORDER) {
      out[key] =
        counts[key] > SECTION_THRESHOLD ? buildSectionedRows(byCircle[key] ?? [], getPersonName) : null;
    }
    return out;
  }, [byCircle, counts, ORDER]);

  // One stable `getItemLayout` per sectioned circle, closing over that model's
  // prefix-sum offsets. Rebuilt only when the models do (a membership change),
  // so scrolling never hands the FlatList a fresh closure — and each list keeps
  // a stable layout resolver across renders.
  const sectionedLayouts = useMemo(() => {
    const out: Record<string, NonNullable<FlatListProps<SectionRow<Person>>['getItemLayout']>> = {};
    for (const key of ORDER) {
      const offsets = sectionedByKey[key]?.offsets;
      if (!offsets) continue;
      out[key] = (_data, i) => ({
        length: offsets[i + 1]! - offsets[i]!,
        offset: offsets[i]!,
        index: i,
      });
    }
    return out;
  }, [sectionedByKey, ORDER]);

  // Network connector filter active? (any chip selected). When active the
  // Network page abandons the A-Z / sectioned path for a flat, frequency-ranked,
  // filtered list; when empty everything below stays on the default path.
  const networkFilterActive = connectorFilter.size > 0;
  // The Network circle's filtered + frequency-ranked members for the active chip
  // selection. Null while no chip is selected (the default A-Z view stands).
  // Derived from the already-bucketed Network list so pending move/delete ghosts
  // still flow through; `filterAndRankByConnector` returns a fresh array.
  const networkFiltered = useMemo(
    () =>
      networkFilterActive
        ? filterAndRankByConnector(byCircle[TERMINAL_CIRCLE_KEY] ?? [], connectorFilter)
        : null,
    [networkFilterActive, byCircle, connectorFilter],
  );
  // Labels of the selected connectors (display order) joined with "+" for the
  // filtered empty state, reflecting the AND (intersection) match semantics.
  const filterEmptyLabel = useMemo(
    () => selectedConnectorLabels(connectorFilter).join(' + '),
    [connectorFilter],
  );

  // Once the deferred hide lands and the person genuinely leaves `people`, forget
  // their id — the row stays gone because the source list no longer contains it,
  // so there's no flicker or re-add. Keys still present in `people` are kept
  // (bridging until the hide resolves); Undo / a no-op hide clears them directly.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- prune the optimistic removed-ids set to stay in lockstep with the reactive people list
    setRemovedIds((prev) => {
      if (prev.size === 0) return prev;
      const present = new Set(people.map((p) => p.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (present.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [people]);

  // Matches across every circle on name, note, email, or phone (case-insensitive).
  const results = useMemo(() => {
    if (!q) return [];
    return visiblePeople.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.contactNote ? p.contactNote.toLowerCase().includes(q) : false) ||
        (p.email ? p.email.toLowerCase().includes(q) : false) ||
        (p.phone ? p.phone.toLowerCase().includes(q) : false),
    );
  }, [visiblePeople, q]);

  const onOpen = useCallback(
    (p: Person) => {
      Keyboard.dismiss();
      router.push(`/person/${p.id}`);
    },
    [router],
  );

  const exitSelection = useCallback(() => {
    setSelectionMode(false);
    setSelected(new Set());
  }, []);

  // Long-press: enter selection mode (if not already) and select the pressed row.
  // Drop the keyboard so it can't cover the "Merge (N)" selection bar at the bottom.
  const enterSelection = useCallback((p: Person, source: SelectionSource) => {
    Keyboard.dismiss();
    setSelectionSource(source);
    setSelectionMode(true);
    setSelected((prev) => addSelection(prev, p.id));
  }, []);
  const enterSearchSelection = useCallback((p: Person) => enterSelection(p, 'search'), [enterSelection]);
  // Circle-card long-press: enter merge multi-select on the circle surface.
  // Moving a person to another circle stays available via swipe-to-move and the
  // person detail screen, so long-press is reserved for selecting + merging.
  const enterCircleSelection = useCallback((p: Person) => enterSelection(p, 'circle'), [enterSelection]);

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => toggleSelection(prev, id));
  }, []);

  const renderResult = useCallback(
    (info: ListRenderItemInfo<Person>) => (
      <SearchResultRow
        person={info.item}
        onOpen={onOpen}
        selectionMode={selectionMode && selectionSource === 'search'}
        selected={selected.has(info.item.id)}
        onToggle={toggleSelect}
        onLongPress={enterSearchSelection}
      />
    ),
    [onOpen, selectionMode, selectionSource, selected, toggleSelect, enterSearchSelection],
  );

  // Drop the confirm strip UI (DB already updated on swipe).
  const clearPendingStrip = useCallback((id: string) => {
    setPendingMoves((prev) => removePendingMove(prev, id));
  }, []);

  // Authoritative dissolve timers, keyed by person id and held in a ref so they
  // survive re-renders / FlatList row remounts. The PendingMoveRow only handles
  // the fade animation; the PARENT owns removal so a strip can never get stuck
  // open just because its row unmounted mid-fade. Reconciled on every change:
  // schedule removal for newly-pending ids (resuming from `committedAt`), and
  // cancel timers for ids that were undone / already removed.
  const dismissTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  useEffect(() => {
    const timers = dismissTimersRef.current;
    // While the tour holds Undo open, suspend auto-dismiss so the strip survives
    // until the user acts. Flipping `holdUndoOpen` false re-runs this effect and
    // schedules the (by-then elapsed) dismiss, restoring normal behavior.
    if (!holdUndoOpen) {
      for (const [id, move] of pendingMoves) {
        if (timers.has(id)) continue;
        const delay = pendingHoldRemaining(move.committedAt, PENDING_MOVE_HOLD_MS) + PENDING_MOVE_FADE_MS;
        timers.set(
          id,
          setTimeout(() => {
            timers.delete(id);
            clearPendingStrip(id);
          }, delay),
        );
      }
    }
    for (const id of [...timers.keys()]) {
      if (!pendingMoves.has(id)) {
        clearTimeout(timers.get(id));
        timers.delete(id);
      }
    }
  }, [pendingMoves, clearPendingStrip, holdUndoOpen]);

  useEffect(() => {
    const timers = dismissTimersRef.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, []);

  // Undo: reverse the already-committed move with the same fast, coalesced path
  // as a normal commit (quiet write + debounced reload), showing an "Undoing…"
  // loader on the strip until the person is back — then swap to the real card.
  const cancelPendingMove = useCallback((id: string) => {
    const move = pendingMovesRef.current.get(id);
    if (!move) return;
    setTourUndoCount((n) => n + 1);
    const timers = dismissTimersRef.current;
    const existing = timers.get(id);
    if (existing) clearTimeout(existing);
    setUndoingIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    void setCircleQuiet(move.id, move.from);
    bumpVersionSoon();
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        setUndoingIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        setPendingMoves((prev) => removePendingMove(prev, id));
      }, UNDO_SPINNER_MS),
    );
  }, []);

  // Swipe commit: register the Undo strip immediately (optimistic), then write
  // the new circle. The strip self-dissolves after a short hold.
  const onMoveCommit = useCallback(
    (id: string, from: CircleKey, name: string, target: CircleKey, fromIndex: number) => {
      setTourMoveCount((n) => n + 1);
      setPendingMoves((prev) =>
        upsertPendingMove(prev, {
          id,
          from,
          to: target,
          name,
          fromIndex,
          committedAt: Date.now(),
        }),
      );
      // Freeze paging for the settle window so a circle swipe can't pile onto the
      // move's in-flight reload; reset each move so a burst extends the window.
      // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
      settleSV.value = 1;
      if (settleTimer.current) clearTimeout(settleTimer.current);
      settleTimer.current = setTimeout(() => {
        settleSV.value = 0;
      }, MOVE_SETTLE_MS);
      // Quiet write + coalesced reload: a rapid burst of moves triggers ONE
      // full-list reload instead of one per swipe (the freeze after N swipes).
      void setCircleQuiet(id, target);
      bumpVersionSoon();
    },
    [settleSV],
  );

  useEffect(
    () => () => {
      if (settleTimer.current) clearTimeout(settleTimer.current);
    },
    [],
  );

  // Finish a pending delete: drop the confirm strip and run the deferred DB
  // hide, reverting the optimistic removal if nothing was hidden. Fired from the
  // parent's authoritative per-id timer (below), never the row.
  const commitPendingDelete = useCallback(
    (id: string) => {
      setPendingDeletes((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
      removeId(id);
      void hideContactWithUndo(id).then((undo) => {
        if (!undo) restoreId(id);
      });
    },
    [removeId, restoreId],
  );

  // Authoritative dissolve+commit timers, keyed by person id and held in a ref
  // so they survive re-renders / FlatList row remounts. Mirrors the move strips'
  // `dismissTimersRef`: the PendingDeleteRow only runs its fade, while the PARENT
  // owns the deferred hide — each hide is anchored to that delete's `committedAt`
  // (the same clock the fade resumes from), so a burst of rapid deletes each
  // dissolves and commits independently on its own ~5s schedule instead of
  // sharing a wall-clock timer that desyncs from the strip and leaves it stuck.
  // Reconciled on every change: schedule a hide for each newly-pending id, and
  // cancel timers for ids that were undone / already committed.
  useEffect(() => {
    const timers = deleteTimersRef.current;
    // Suspend the deferred hide while the tour holds Undo open (practice step),
    // so a swipe-delete strip stays live until the user undoes it. Normal timing
    // resumes when `holdUndoOpen` flips back false.
    if (!holdUndoOpen) {
      for (const [id, del] of pendingDeletes) {
        if (timers.has(id)) continue;
        const delay = pendingHoldRemaining(del.committedAt, PENDING_DELETE_HOLD_MS) + PENDING_MOVE_FADE_MS;
        timers.set(
          id,
          setTimeout(() => {
            timers.delete(id);
            commitPendingDelete(id);
          }, delay),
        );
      }
    }
    for (const id of [...timers.keys()]) {
      if (!pendingDeletes.has(id)) {
        clearTimeout(timers.get(id));
        timers.delete(id);
      }
    }
  }, [pendingDeletes, commitPendingDelete, holdUndoOpen]);

  useEffect(() => {
    const timers = deleteTimersRef.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, []);

  // Network right-swipe: swap the card for an inline "Deleted · Undo" strip and
  // DEFER the real hide until it dissolves — so Undo (tapped before then) just
  // drops the strip and the contact stays put. Registering the strip with a
  // `committedAt` anchor is all this does; the reconciling timer above owns the
  // per-id dissolve/commit. Mirrors the pending-move confirm strip.
  const onDelete = useCallback((p: Person) => {
    setTourMoveCount((n) => n + 1);
    const committedAt = Date.now();
    setPendingDeletes((prev) => {
      const next = new Map(prev);
      next.set(p.id, { id: p.id, name: p.name, committedAt });
      return next;
    });
  }, []);

  // Undo a pending delete before it dissolves: cancel the hide timer and drop
  // the strip. The contact was never removed, so it just reappears as a card.
  const cancelDelete = useCallback((id: string) => {
    setTourUndoCount((n) => n + 1);
    const timers = deleteTimersRef.current;
    const t = timers.get(id);
    if (t) clearTimeout(t);
    timers.delete(id);
    setPendingDeletes((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const handleUndo = useCallback(() => {
    if (snack?.kind === 'merge') void undoMerge(snack.undo);
    else if (snack?.kind === 'delete') {
      // Bring the optimistically-removed card back first, then reverse the DB
      // hide if it already landed (undo payload attached). If the hide is still
      // in flight, restoring the id is enough — the reconcile keeps it visible.
      restoreId(snack.id);
      if (snack.undo) void undoHide(snack.undo);
    }
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setSnack(null);
  }, [snack, restoreId]);

  // Merge the selected contacts immediately (no confirm) and offer Undo. The
  // survivor is chosen by the repository's most-complete-record precedence, so
  // merging across circles is fine — the survivor keeps its own circle (matching
  // duplicates.tsx). Optimistically drop every selected card the instant Merge is
  // tapped (reusing the Network-delete removal set) so the cards collapse away via
  // the cards' `LinearTransition` without waiting on the DB + re-fetch; the
  // survivor is un-removed once the merge resolves and the reactive store refresh
  // brings it back in place. Reverts the optimistic removal if nothing merged.
  const mergeSelected = useCallback(async () => {
    if (selected.size < 2) return;
    const ids = [...selected];
    setSelectionMode(false);
    setSelected(new Set());
    ids.forEach(removeId);
    const result = await mergePeopleWithUndo(ids);
    if (!result) {
      ids.forEach(restoreId);
      return;
    }
    restoreId(result.survivorId);
    setSnack({ kind: 'merge', undo: result.undo, count: ids.length });
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setSnack(null), UNDO_MS);
  }, [selected, removeId, restoreId]);

  // Delete the selected contact(s) from the long-press selection. Reuses the
  // exact per-row pending-delete + Undo strip flow as swipe-to-delete (`onDelete`
  // → PendingDeleteRow → the deferred `hideContactWithUndo` commit), so no new
  // delete mechanism is introduced and the inline "Deleted · Undo" affordance is
  // preserved. Unlike Merge (which needs 2+), Delete works for any 1+ selection —
  // so a single long-press → Delete removes just that contact.
  const deleteSelected = useCallback(() => {
    if (selected.size === 0) return;
    const targets = people.filter((p) => selected.has(p.id));
    setSelectionMode(false);
    setSelected(new Set());
    targets.forEach((p) => onDelete(p));
  }, [selected, people, onDelete]);

  // A selection only lives on the surface that started it: a search selection is
  // meaningful only while the search view is open, and a circle selection only
  // while the carousel is showing. When the query flips the visible surface,
  // drop the other surface's selection so a stale one can't reappear.
  useEffect(() => {
    if (!selectionMode) return;
    const stale =
      (selectionSource === 'search' && !searching) ||
      (selectionSource === 'circle' && searching);
    if (!stale) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset selection when its originating surface closes
    setSelectionMode(false);
    setSelected(new Set());
  }, [searching, selectionMode, selectionSource]);

  // Builds the carousel pan handlers. Reused for the pager row, the header, and
  // the left/right edge strips over each list (so paging wins near the screen
  // edges even when cards fill the middle).
  const makePagerPan = useCallback(
    () =>
      Gesture.Pan()
        // Demand a clear horizontal intent before paging, and bail on vertical
        // motion so the contact lists keep scrolling.
        .activeOffsetX([-24, 24])
        .failOffsetY([-16, 16])
        .onStart(() => {
          startTx.value = tx.value;
        })
        .onUpdate((e) => {
          // Ignore paging while a contact move is settling so the two don't fight.
          if (settleSV.value) return;
          const min = -(N - 1) * W;
          const raw = startTx.value + e.translationX;
          // Within bounds this is a plain 1:1 drag; past either edge only a
          // fraction of the extra travel is honoured, so the first/last circle
          // rubber-bands instead of dragging freely off-screen.
          let next = raw;
          if (raw > 0) next = raw * OVERSCROLL_RESISTANCE;
          else if (raw < min) next = min + (raw - min) * OVERSCROLL_RESISTANCE;
          tx.value = next;
          // Track the active page live on the UI thread as the drag crosses each
          // page midpoint — the dots + active-ring highlight read this directly,
          // so the indicator follows the swipe with no React re-render.
          // `pageFromOffset` clamps into [0, N-1], so an overscrolled offset
          // can't push the indicator past the edge.
          reportedPage.value = pageFromOffset(tx.value, W, N);
        })
        .onEnd((e) => {
          // Move still settling — leave the page where it is (no snap fight).
          if (settleSV.value) return;
          const min = -(N - 1) * W;
          const current = -tx.value / W;
          let target = Math.round(current);
          if (e.velocityX < -600) target = Math.ceil(current);
          else if (e.velocityX > 600) target = Math.floor(current);
          target = Math.max(0, Math.min(N - 1, target));
          const dest = -target * W;
          // Bounce back with a spring when releasing from an overscrolled edge
          // (offset beyond [min, 0]) for a natural rubber-band settle; a quick
          // timing settle keeps normal page-to-page snaps crisp.
          if (tx.value > 0 || tx.value < min) {
            tx.value = withSpring(dest, { damping: 18, stiffness: 200 });
          } else {
            tx.value = withTiming(dest, { duration: 240 });
          }
          reportedPage.value = target;
        }),
    [N, W, tx, startTx, reportedPage, settleSV],
  );

  // Row pan keeps the ref so contact-card drags can block it; header + edge
  // strips are separate detectors (no cards under them once lists are inset).
  // eslint-disable-next-line react-hooks/refs -- gesture ref is attached via withRef, not read during render
  const pagerPan = useMemo(() => makePagerPan().withRef(pagerRef), [makePagerPan]);
  const headerPan = useMemo(() => makePagerPan(), [makePagerPan]);
  const edgePanLeft = useMemo(() => makePagerPan(), [makePagerPan]);
  const edgePanRight = useMemo(() => makePagerPan(), [makePagerPan]);

  // Concentric rings for the header diagram, outermost → innermost. Labels are
  // intentionally blank so it reads as clean rings (counts live in the header
  // title). Built from EVERY circle including the terminal/unsorted Network, so
  // Network gets its own outermost ring (and any new circle adds a ring).
  const rings = useMemo(() => {
    const count = diagramCircles.length;
    return diagramCircles
      .map((v, i) => ({ label: '', r: ringRadius(i, count), color: v.color }))
      .reverse();
  }, [diagramCircles]);
  // Map the live carousel page → the matching ring index (outermost-first) on
  // the UI thread. Diagram rings are innermost-first, so a page maps to
  // outermost-first index `count - 1 - diagramIndex` (Network, the last ring
  // page, lights the outermost ring). The intake ("New") page has no ring, so it
  // maps to -1 (nothing highlighted). Tracks the swipe with no re-render.
  const ringIndexByPage = useMemo(() => {
    const count = diagramCircles.length;
    return ORDER.map((key) => {
      if (key === INTAKE_CIRCLE_KEY) return -1;
      const di = diagramCircles.findIndex((v) => v.key === key);
      return di === -1 ? -1 : count - 1 - di;
    });
  }, [ORDER, diagramCircles]);
  const activeRingSV = useDerivedValue(() => {
    const idx = ringIndexByPage[reportedPage.value];
    return idx === undefined ? -1 : idx;
  }, [ringIndexByPage]);

  // React mirror of the active page so the header can render the current
  // circle's title (which the old page dots used to indicate). Updated only
  // when the rounded page index changes, so it's a cheap, occasional re-render.
  const [activePageIdx, setActivePageIdx] = useState(0);
  useAnimatedReaction(
    () => Math.round(reportedPage.value),
    (cur, prev) => {
      if (cur !== prev) runOnJS(setActivePageIdx)(cur);
    },
  );

  // When the visible page count shrinks — e.g. the intake ("New") circle empties
  // and drops out of ORDER — keep the pager within bounds so it never rests on
  // blank space past the last page. Only corrects an offset scrolled past the
  // new end; a growing N (New reappearing at the front) leaves the offset alone.
  useEffect(() => {
    const min = -(N - 1) * W;
    if (tx.value < min) {
      // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
      tx.value = withTiming(min, { duration: 200 });
      // Nudge the shared page index into bounds; the useAnimatedReaction above
      // mirrors it back into `activePageIdx` (no direct setState in this effect).
      // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
      reportedPage.value = N - 1;
    }
  }, [N, W, tx, reportedPage]);

  // True only while a contact card is mid-swipe-reveal (finger down and dragging,
  // before it either commits to a pending strip or springs back). A card drives
  // this via `runOnJS` ONCE at gesture activation and ONCE at settle — never per
  // frame — so it stays off the pan hot path. The A-Z index bar hides while it's
  // set so the reveal/undo card underneath is never clipped by the band, matching
  // the committed-pending behaviour below. Only the active page has a draggable
  // card, so a single flag suffices.
  const [cardRevealActive, setCardRevealActive] = useState(false);

  const rowStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.value }],
  }));

  const renderCard = useCallback(
    (
      info: ListRenderItemInfo<Person>,
      circleKey: CircleKey,
      closerKey: CircleKey | null,
      distantKey: CircleKey | null,
    ) => {
      const pendingDel = pendingDeletes.get(info.item.id);
      if (pendingDel) {
        return (
          <PendingDeleteRow
            del={pendingDel}
            edgeInset={edgeWidth}
            pagerRef={pagerRef}
            onUndo={cancelDelete}
            holdOpen={holdUndoOpen}
          />
        );
      }
      const pending = pendingMoves.get(info.item.id);
      // Confirm strip only in the source circle; destination shows the normal card.
      if (pending && pending.from === circleKey) {
        return (
          <PendingMoveRow
            move={pending}
            undoing={undoingIds.has(pending.id)}
            edgeInset={edgeWidth}
            pagerRef={pagerRef}
            onUndo={cancelPendingMove}
            holdOpen={holdUndoOpen}
          />
        );
      }
      return (
        <CircleContactCard
          person={info.item}
          listIndex={info.index}
          closerKey={closerKey}
          distantKey={distantKey}
          orderKeys={ORDER}
          pagerRef={pagerRef}
          width={W}
          edgeInset={edgeWidth}
          onOpen={onOpen}
          onMove={onMoveCommit}
          onDelete={onDelete}
          onRevealActiveChange={setCardRevealActive}
          selectionMode={selectionMode && selectionSource === 'circle'}
          selected={selected.has(info.item.id)}
          onToggle={toggleSelect}
          onLongPress={enterCircleSelection}
        />
      );
    },
    [
      W,
      edgeWidth,
      ORDER,
      onOpen,
      onMoveCommit,
      onDelete,
      selectionMode,
      selectionSource,
      selected,
      toggleSelect,
      enterCircleSelection,
      pendingMoves,
      undoingIds,
      cancelPendingMove,
      pendingDeletes,
      cancelDelete,
      holdUndoOpen,
    ],
  );

  // One stable renderItem per circle. The neighbour circles (closer/distant) are
  // fixed by ORDER, so these closures never change identity across DB mutations —
  // handing each FlatList a stable renderItem so a bump doesn't force every
  // mounted cell to re-render (which is what froze the list on merge).
  const circleRenderers = useMemo(
    () =>
      ORDER.map((circleKey, index) => {
        const closerKey = index > 0 ? ORDER[index - 1] : null;
        const distantKey = index < N - 1 ? ORDER[index + 1] : null;
        return (info: ListRenderItemInfo<Person>) =>
          renderCard(info, circleKey, closerKey, distantKey);
      }),
    [renderCard, N, ORDER],
  );

  // A sectioned-list row: a sticky letter header, or a person row delegating to
  // the same card renderer as the flat list (so cards keep their drag/pending
  // behaviour). Named via useCallback so it isn't flagged as an anon component.
  const renderSectionRow = useCallback(
    (
      info: ListRenderItemInfo<SectionRow<Person>>,
      circleKey: CircleKey,
      closerKey: CircleKey | null,
      distantKey: CircleKey | null,
    ) => {
      const row = info.item;
      if (row.type === 'header') return <SectionHeader letter={row.letter} />;
      return renderCard(
        { item: row.person, index: info.index, separators: info.separators },
        circleKey,
        closerKey,
        distantKey,
      );
    },
    [renderCard],
  );

  // One stable renderItem per circle for the SECTIONED lists, mirroring
  // `circleRenderers` — the neighbour keys are fixed by ORDER so identity is
  // stable across DB bumps.
  const sectionedRenderers = useMemo(
    () =>
      ORDER.map((circleKey, index) => {
        const closerKey = index > 0 ? ORDER[index - 1] : null;
        const distantKey = index < N - 1 ? ORDER[index + 1] : null;
        return (info: ListRenderItemInfo<SectionRow<Person>>) =>
          renderSectionRow(info, circleKey, closerKey, distantKey);
      }),
    [renderSectionRow, N, ORDER],
  );

  // The circle the header title names, tracking the active page (replaces the
  // old page dots).
  const activeKey = ORDER[Math.min(Math.max(activePageIdx, 0), N - 1)] ?? ORDER[0];
  const activeLabel = circleMap[activeKey]?.label ?? activeKey;
  const activeColor = circleColors[activeKey]?.color ?? c.faint;
  // The active page's sectioned model (if it's an over-threshold circle). Drives
  // whether the right-edge paging strip yields the edge to the A-Z index bar.
  const activeSectioned = sectionedByKey[activeKey] ?? null;
  // The cadence/Message-all header now lives above the pager (a single global
  // row), so a page's list starts at the top of the pager and the edge strips
  // start there too. The Network filter row is still the first in-page element,
  // so when Network is the active page (and it has members, i.e. the row is
  // showing) the strips must start below the row rather than over its chips.
  const activeShowsFilterRow =
    activeKey === TERMINAL_CIRCLE_KEY && (counts[TERMINAL_CIRCLE_KEY] ?? 0) > 0;
  const edgeStripTop = activeShowsFilterRow ? FILTER_ROW_HEIGHT : 0;
  // The A-Z index bar owns the right edge only on a sectioned page that ISN'T
  // showing the flat filtered Network view (the filter hides the bar), so the
  // right paging strip yields the edge only then.
  const activeIndexBarShowing =
    !!activeSectioned && !(activeKey === TERMINAL_CIRCLE_KEY && networkFilterActive);
  // A pending move/delete strip or the undo snackbar means a full-bleed strip is
  // showing; it must read on top of the right-edge A-Z band rather than being
  // clipped by it. The band and the strips live in separate stacking contexts
  // (the bar is an absolute sibling of the FlatList, the strips are rows inside
  // it), so raising a row's z-index can't win — instead yield the band while a
  // strip is up, so the strip spans full width across the band area. Mirrors how
  // the right paging strip already yields the edge to the bar.
  const pendingOverlayActive = pendingMoves.size > 0 || pendingDeletes.size > 0 || !!snack;
  // Stable jump-to-section handler for the index bar (only the active page's bar
  // is mounted, so it always drives the active list). Kept out of the render body
  // so the memoized `AlphabetIndexBar` isn't handed a fresh closure — and so a
  // scrub can't churn this heavy screen.
  const handleSelectLetter = useCallback(
    (letter: string) => {
      if (!activeSectioned) return;
      const target = resolveLetterRowIndex(letter, activeSectioned.letterToRowIndex);
      if (target === null) return;
      listRefs.current[activeKey]?.scrollToIndex({ index: target, animated: false, viewPosition: 0 });
    },
    [activeSectioned, activeKey],
  );
  // A very faint translucent wash of the active circle color across the whole
  // header. Low alpha (lower still in dark mode) so it never reads bright over
  // a dark background — it just subtly tints whatever base palette is behind.
  const headerTint = withAlpha(activeColor, isDark ? 0.1 : 0.14);

  return (
    <View
      style={[styles.root, { paddingTop: insets.top + Spacing.lg }]}
      // Tap-to-dismiss: while the search field is focused, a tap that lands on a
      // blank (non-interactive) area bubbles up to the root and drops the
      // keyboard. Only blank taps reach here — buttons / cards / the text input
      // claim their own touch, and the lists dismiss their own taps via
      // `keyboardShouldPersistTaps="handled"`. Gated on focus so paging / header
      // pans are never intercepted while the keyboard is down; even while up, an
      // RNGH pan still wins mid-gesture via the default responder-termination
      // handoff (a stationary tap stays with the root and dismisses on release).
      onStartShouldSetResponder={() => searchFocused}
      onResponderRelease={() => {
        searchInputRef.current?.blur();
        Keyboard.dismiss();
      }}>
      {/* Browsing-only top matter: the circle title/bullseye and the active
          circle's cadence + Message-all row. Hidden while searching so the
          results view stays clean. Rendered ABOVE the (always-mounted) search
          field so the search bar sits directly below the cadence row and above
          the contact list. */}
      {!searching ? (
        <>
          <GestureDetector gesture={headerPan}>
            <View style={[styles.header, { backgroundColor: headerTint }]}>
              {/* Decorative bullseye anchored to the header's bottom-left corner
                  so only its top-right quarter is revealed; faint and
                  non-interactive behind the controls. */}
              <View style={styles.bullseye} pointerEvents="none">
                <CirclesDiagram
                  rings={rings}
                  size={BULLSEYE_SIZE}
                  edgePadding={4}
                  centerRadiusFactor={0.12}
                  centerLabel=""
                  activeIndexSV={activeRingSV}
                />
              </View>

              <View style={styles.headerTitleWrap}>
                <Display style={[styles.headerTitle, { color: activeColor }]}>{activeLabel}</Display>
              </View>
            </View>
          </GestureDetector>

          {/* Active circle's cadence + Message-all, lifted out of the pager so it
              stays put while pages slide and sits directly above the search
              field. Driven by the active page (`activeKey`) so it stays a single
              row, never duplicated per pager page. */}
          <View style={styles.pageHeader}>
            <Pressable
              onPress={() => setRhythmKey(activeKey)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`Change reach-out rhythm for ${activeLabel}`}
              style={styles.pageCadenceBtn}>
              <Muted style={styles.pageCadence}>
                {(cadenceDays[activeKey] ?? 0) > 0 ? cadenceLabel(cadenceDays[activeKey]) : 'No Rhythm'}
              </Muted>
            </Pressable>
            {(counts[activeKey] ?? 0) > 0 ? (
              <Pressable
                onPress={() =>
                  router.push({ pathname: '/message-circle', params: { circle: activeKey } })
                }
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`Message everyone in ${activeLabel}`}
                style={styles.messageAllBtn}>
                <Text style={styles.messageAllText}>Message all</Text>
              </Pressable>
            ) : null}
          </View>
        </>
      ) : null}

      {/* Cross-circle search — a SINGLE global control kept mounted in both the
          browsing and searching views (a stable sibling), so typing (which flips
          `searching`) never remounts the field or drops keyboard focus. */}
      <View style={[styles.searchWrap, { paddingHorizontal: edgeWidth }]}>
        <View style={[styles.search, isDark ? styles.searchDark : null]}>
          <Text style={styles.searchIcon}>⌕</Text>
          <TextInput
            ref={searchInputRef}
            value={query}
            onChangeText={setQuery}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder="Search all circles"
            placeholderTextColor={styles.searchPlaceholder.color}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            onSubmitEditing={() => Keyboard.dismiss()}
            style={styles.searchInput}
          />
          {query.length > 0 ? (
            <Pressable
              onPress={dismissSearch}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Clear search">
              <Text style={styles.searchClear}>✕</Text>
            </Pressable>
          ) : null}
        </View>
        <Pressable
          onPress={() => {
            Keyboard.dismiss();
            router.push('/new-contact');
          }}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="New contact"
          style={styles.addBtn}>
          <Text style={styles.addBtnText}>+</Text>
        </Pressable>
      </View>

      {searching ? (
        <FlatList
          style={styles.results}
          data={results}
          extraData={selectionMode ? selected : null}
          keyExtractor={keyOf}
          renderItem={renderResult}
          getItemLayout={getResultLayout}
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={9}
          removeClippedSubviews
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[styles.resultsContent, { paddingBottom: Spacing.xl }]}
          ListEmptyComponent={
            <Muted style={styles.noMatch}>No matches for “{query.trim()}”.</Muted>
          }
        />
      ) : (
      <View style={styles.pagerContainer}>
        <View style={styles.watermark} pointerEvents="none">
          <CirclesWatermark />
        </View>
        <GestureDetector gesture={pagerPan}>
          <Animated.View style={[styles.pagerRow, { width: W * N }, rowStyle]}>
            {ORDER.map((key, index) => {
              const view = circleMap[key];
              const label = view?.label ?? key;
              const members = byCircle[key] ?? [];
              const sectioned = sectionedByKey[key];
              // The Network circle gets a connector filter row; when a chip is
              // selected it renders a flat, frequency-ranked, filtered list in
              // place of the A-Z (sectioned / index-bar) view.
              const isNetwork = key === TERMINAL_CIRCLE_KEY;
              const showFilteredNetwork = isNetwork && networkFilterActive;
              const filteredMembers = showFilteredNetwork ? (networkFiltered ?? []) : null;
              return (
                <View key={key} style={[styles.page, { width: W }]}>
                  {isNetwork && counts[key] > 0 ? (
                    <ConnectorFilterRow
                      selected={connectorFilter}
                      onToggle={toggleConnector}
                      accent={circleColors[key]?.color ?? activeColor}
                    />
                  ) : null}

                  {showFilteredNetwork ? (
                    (filteredMembers ?? []).length === 0 ? (
                      <View style={[styles.empty, { paddingHorizontal: edgeWidth }]}>
                        <Muted style={styles.emptyText}>
                          No one connected on {filterEmptyLabel} yet.
                        </Muted>
                      </View>
                    ) : (
                      <FlatList
                        ref={(r) => {
                          listRefs.current[key] = r;
                        }}
                        data={filteredMembers ?? []}
                        extraData={
                          selectionMode || pendingMoves.size > 0 || pendingDeletes.size > 0
                            ? { selected, pendingMoves, pendingDeletes }
                            : null
                        }
                        keyExtractor={(p) =>
                          pendingDeletes.has(p.id) ? `del:${p.id}` : circleListKey(p.id, key, pendingMoves)
                        }
                        renderItem={circleRenderers[index]}
                        // Flat, fixed-height rows (ROW_HEIGHT) so the ranked list
                        // keeps O(1) layout like the default flat list.
                        getItemLayout={getItemLayout}
                        initialNumToRender={10}
                        maxToRenderPerBatch={10}
                        windowSize={7}
                        removeClippedSubviews={false}
                        showsVerticalScrollIndicator={false}
                        // Scrolling the list drops the keyboard if the search
                        // field was left focused; taps on a card still register.
                        keyboardDismissMode="on-drag"
                        keyboardShouldPersistTaps="handled"
                        contentContainerStyle={{
                          paddingHorizontal: edgeWidth,
                          paddingBottom: Spacing.xl,
                        }}
                      />
                    )
                  ) : members.length === 0 ? (
                    <View style={[styles.empty, { paddingHorizontal: edgeWidth }]}>
                      <Muted style={styles.emptyText}>
                        No one in {label.toLowerCase()} yet. Drag a card here from a
                        neighbouring circle.
                      </Muted>
                    </View>
                  ) : sectioned ? (
                    <>
                      <FlatList
                        ref={(r) => {
                          listRefs.current[key] = r;
                        }}
                        data={sectioned.rows}
                        extraData={
                          selectionMode || pendingMoves.size > 0 || pendingDeletes.size > 0
                            ? { selected, pendingMoves, pendingDeletes }
                            : null
                        }
                        keyExtractor={(row) =>
                          row.type === 'header'
                            ? `hdr:${row.letter}`
                            : pendingDeletes.has(row.person.id)
                              ? `del:${row.person.id}`
                              : circleListKey(row.person.id, key, pendingMoves)
                        }
                        renderItem={sectionedRenderers[index]}
                        stickyHeaderIndices={sectioned.stickyHeaderIndices}
                        // O(1) layout from the model's prefix-sum offsets (headers
                        // are shorter than person rows), so the huge list can jump
                        // to any section without measuring. Stable per model so a
                        // scroll never rebuilds the resolver.
                        getItemLayout={sectionedLayouts[key]}
                        onScrollToIndexFailed={(info) => {
                          const offset = sectioned.offsets[info.index] ?? info.averageItemLength * info.index;
                          listRefs.current[key]?.scrollToOffset({ offset, animated: false });
                        }}
                        // Match the flat list's window so fling batches stay light:
                        // the sectioned list feeds the biggest circles, and getItemLayout
                        // already makes section jumps instant regardless of window.
                        initialNumToRender={10}
                        maxToRenderPerBatch={10}
                        windowSize={7}
                        removeClippedSubviews={false}
                        showsVerticalScrollIndicator={false}
                        // Scrolling the list drops the keyboard if the search
                        // field was left focused; taps on a card still register.
                        keyboardDismissMode="on-drag"
                        keyboardShouldPersistTaps="handled"
                        contentContainerStyle={{
                          paddingHorizontal: edgeWidth,
                          paddingBottom: Spacing.xl,
                        }}
                      />
                      {index === activePageIdx && !pendingOverlayActive && !cardRevealActive ? (
                        <AlphabetIndexBar
                          letters={sectioned.letters}
                          activeColor={activeColor}
                          pagerRef={pagerRef}
                          onSelectLetter={handleSelectLetter}
                        />
                      ) : null}
                    </>
                  ) : (
                    <FlatList
                      ref={(r) => {
                        listRefs.current[key] = r;
                      }}
                      data={members}
                      extraData={
                        selectionMode || pendingMoves.size > 0 || pendingDeletes.size > 0
                          ? { selected, pendingMoves, pendingDeletes }
                          : null
                      }
                      keyExtractor={(p) =>
                        pendingDeletes.has(p.id) ? `del:${p.id}` : circleListKey(p.id, key, pendingMoves)
                      }
                      renderItem={circleRenderers[index]}
                      // Always on: the confirm strip is a fixed-height fade (no
                      // height collapse), so it matches ROW_HEIGHT. Dropping this
                      // while strips are up forced the huge Network list to measure
                      // on the fly and janked the UI toward a freeze after several
                      // swipes.
                      getItemLayout={getItemLayout}
                      initialNumToRender={10}
                      maxToRenderPerBatch={10}
                      windowSize={7}
                      // Must stay off: clipping detaches a row's native view, which
                      // drops its card drag handler from gesture hit-testing so the
                      // pager (not the card) wins the swipe on scrolled-in rows.
                      // windowSize already bounds the mounted rows for large lists.
                      removeClippedSubviews={false}
                      showsVerticalScrollIndicator={false}
                      // Scrolling the list drops the keyboard if the search
                      // field was left focused; taps on a card still register.
                      keyboardDismissMode="on-drag"
                      keyboardShouldPersistTaps="handled"
                      contentContainerStyle={{
                        paddingHorizontal: edgeWidth,
                        paddingBottom: Spacing.xl,
                      }}
                    />
                  )}
                </View>
              );
            })}
          </Animated.View>
        </GestureDetector>
        {/* Invisible edge hit zones over the list area (below the page header).
            Sit above the FlatList in z-order so near-edge horizontal swipes page
            the carousel instead of dragging a card. Cards are inset by the same
            width, so the strips only cover empty gutter. Hidden while a confirm
            strip is up so Undo taps aren't stolen by the edge pan. */}
        {pendingMoves.size === 0 && pendingDeletes.size === 0 && !snack ? (
          <>
            <GestureDetector gesture={edgePanLeft}>
              <View
                  style={[
                  styles.edgeStrip,
                  {
                    width: edgeWidth,
                    left: 0,
                    top: edgeStripTop,
                    bottom: SNACKBAR_CLEARANCE + TAB_BAR_CLEARANCE,
                  },
                ]}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
              />
            </GestureDetector>
            {/* The A-Z index bar owns the right edge on sectioned pages, so drop
                the right paging strip there (left-edge + body swipes still page).
                The filtered Network view hides the bar, so the strip returns. */}
            {activeIndexBarShowing ? null : (
              <GestureDetector gesture={edgePanRight}>
                <View
                  style={[
                    styles.edgeStrip,
                    {
                      width: edgeWidth,
                      right: 0,
                      top: edgeStripTop,
                      bottom: SNACKBAR_CLEARANCE + TAB_BAR_CLEARANCE,
                    },
                  ]}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                />
              </GestureDetector>
            )}
          </>
        ) : null}
      </View>
      )}

      {selectionMode &&
      ((selectionSource === 'search' && searching) ||
        (selectionSource === 'circle' && !searching)) ? (
        <View
          style={[styles.selectionBar, { bottom: TAB_BAR_CLEARANCE }]}
          pointerEvents="box-none">
          <Pressable
            onPress={exitSelection}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Cancel selection">
            <Body style={styles.selectionCancel}>Cancel</Body>
          </Pressable>
          <View style={styles.selectionActions}>
            <Pressable
              onPress={deleteSelected}
              disabled={selected.size < 1}
              accessibilityRole="button"
              accessibilityLabel={`Delete ${selected.size} selected ${selected.size === 1 ? 'contact' : 'contacts'}`}
              accessibilityState={{ disabled: selected.size < 1 }}
              style={styles.deleteBtn}>
              <Body style={styles.deleteBtnText}>Delete</Body>
            </Pressable>
            <Pressable
              onPress={mergeSelected}
              disabled={selected.size < 2}
              accessibilityRole="button"
              accessibilityLabel={`Merge ${selected.size} selected contacts`}
              accessibilityState={{ disabled: selected.size < 2 }}
              style={[styles.mergeBtn, selected.size < 2 && styles.mergeBtnDisabled]}>
              <Body style={styles.mergeBtnText}>Merge ({selected.size})</Body>
            </Pressable>
          </View>
        </View>
      ) : null}

      {snack ? (
        // Match duplicates: wrap=`box-none` so taps around the pill pass through;
        // pill=`auto` so Undo receives presses. zIndex above edge strips (2).
        <View
          style={[styles.snackbarWrap, { bottom: TAB_BAR_CLEARANCE }]}
          pointerEvents="box-none">
          <View style={styles.snackbar} pointerEvents="auto">
            <Body style={styles.snackbarText} numberOfLines={1} pointerEvents="none">
              {snack.kind === 'delete'
                ? `Removed ${displayName(snack.name)}`
                : `Merged ${snack.count} contacts`}
            </Body>
            <Pressable onPress={handleUndo} hitSlop={8} accessibilityRole="button">
              <Body style={styles.snackbarAction}>Undo</Body>
            </Pressable>
          </View>
        </View>
      ) : null}

      <RhythmPicker
        visible={rhythmKey !== null}
        circleKey={rhythmKey ?? undefined}
        label={rhythmKey ? circleMap[rhythmKey]?.label : undefined}
        color={rhythmKey ? circleColors[rhythmKey]?.color : undefined}
        currentDays={rhythmKey ? (cadenceDays[rhythmKey] ?? 0) : 0}
        onClose={() => setRhythmKey(null)}
      />

      {tourActive && !searching && (tourPhase === 'circles' || tourPhase === 'closing') ? (
        <CirclesTour
          order={ORDER}
          animateToPage={animateToPage}
          activePageIdx={activePageIdx}
          moveCount={tourMoveCount}
          undoCount={tourUndoCount}
          onFinish={finishTour}
          onEnterSettings={enterSettings}
          onHoldUndoChange={setHoldUndoOpen}
          closing={tourPhase === 'closing'}
        />
      ) : null}
    </View>
  );
}

const keyOf = (p: Person) => p.id;

/** Sort/section key source for the A-Z scroller: a person's stored name. */
const getPersonName = (p: Person) => p.name;

/**
 * Sticky section divider for the A-Z sectioned lists. An opaque `c.surface`
 * band so the pinned letter stays readable over scrolling cards; height matches
 * `SECTION_HEADER_HEIGHT` so the model's offsets line up with the rendered rows.
 */
const SectionHeader = memo(function SectionHeader({ letter }: { letter: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.sectionHeader}>
      <Text style={styles.sectionHeaderText}>{letter}</Text>
    </View>
  );
});

/**
 * The Network connector filter chip row. Multi-select chips (Contacts /
 * Calendar / Messages); an active chip fills with the circle accent. Tapping an
 * active chip off deselects it, and clearing every chip restores the default
 * A-Z view. Rendered only on the Network page, under the page header.
 */
const ConnectorFilterRow = memo(function ConnectorFilterRow({
  selected,
  onToggle,
  accent,
}: {
  selected: ReadonlySet<Connector>;
  onToggle: (connector: Connector) => void;
  accent: string;
}) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  return (
    <View style={styles.filterRow}>
      {CONNECTORS.map(({ key, label }) => {
        const active = selected.has(key);
        return (
          <Pressable
            key={key}
            onPress={() => onToggle(key)}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={`Filter Network by ${label}`}
            style={[styles.filterChip, active && { backgroundColor: accent, borderColor: accent }]}>
            <Body style={[styles.filterChipText, active && { color: c.white }]}>{label}</Body>
          </Pressable>
        );
      })}
    </View>
  );
});

const getItemLayout = (_: ArrayLike<Person> | null | undefined, index: number) => ({
  length: ROW_HEIGHT,
  offset: ROW_HEIGHT * index,
  index,
});

const getResultLayout = (_: ArrayLike<Person> | null | undefined, index: number) => ({
  length: SEARCH_ROW_HEIGHT,
  offset: SEARCH_ROW_HEIGHT * index,
  index,
});

/**
 * One page-indicator dot. The active dot (its index matches the live
 * `activePage`) reads wide + circle-coloured, the rest a faint pill. The
 * active/inactive switch runs in a `useAnimatedStyle` worklet off the shared
 * value, so a swipe repaints the dot on the UI thread with no React re-render.
 * All props are referentially stable, so the memo never re-renders after mount.
 */
/**
 * Compact cross-circle search result: avatar + name/detail, a color-coded circle
 * badge (which circle they live in), and a tap target to open the person. Memoized
 * so re-filtering on each keystroke only re-renders rows whose data changed.
 */
const SearchResultRow = memo(function SearchResultRow({
  person,
  onOpen,
  selectionMode,
  selected,
  onToggle,
  onLongPress,
}: {
  person: Person;
  onOpen: (p: Person) => void;
  selectionMode: boolean;
  selected: boolean;
  onToggle: (id: string) => void;
  onLongPress: (p: Person) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const displayName = useDisplayName();
  const circleColors = useCircleColors();
  const view = circleColors[person.circle] ?? {
    color: '#9C948A',
    tint: '#E3DDD2',
    label: person.circle,
  };
  const detail =
    person.email || (person.phone ? formatPhonePretty(person.phone) : '') || person.channelLabel;
  return (
    <Pressable
      style={styles.resultRow}
      onPress={() => (selectionMode ? onToggle(person.id) : onOpen(person))}
      onLongPress={() => onLongPress(person)}
      accessibilityRole={selectionMode ? 'checkbox' : 'button'}
      accessibilityState={selectionMode ? { selected } : undefined}
      accessibilityLabel={
        selectionMode
          ? `${selected ? 'Deselect' : 'Select'} ${person.name}`
          : `Open ${person.name}, in ${view.label}`
      }>
      {selectionMode ? (
        <View style={[styles.selectDot, selected && styles.selectDotOn]}>
          {selected ? <Text style={styles.selectMark}>✓</Text> : null}
        </View>
      ) : null}
      <Avatar
        id={person.id}
        initials={person.initials}
        photoUri={person.photoUri}
        size={40}
        tint={circleColors[person.circle]?.tint}
        ink={circleColors[person.circle]?.color}
      />
      <View style={styles.resultText}>
        <Title style={styles.resultName} numberOfLines={1}>
          {displayName(person.name)}
        </Title>
        {detail ? (
          <Muted style={styles.resultMeta} numberOfLines={1}>
            {detail}
          </Muted>
        ) : null}
      </View>
      <View style={[styles.badge, { backgroundColor: view.tint }]}>
        <Text style={[styles.badgeText, { color: view.color }]} numberOfLines={1}>
          {view.label}
        </Text>
      </View>
    </Pressable>
  );
},
// Every DB mutation hands `usePeople()` a brand-new array of new Person objects,
// so referential equality always fails. Compare only the fields this row renders
// (now including selection state/handlers) so an unrelated bump — e.g. a merge
// elsewhere — doesn't re-render every result.
(a, b) =>
  a.onOpen === b.onOpen &&
  a.onToggle === b.onToggle &&
  a.onLongPress === b.onLongPress &&
  a.selectionMode === b.selectionMode &&
  a.selected === b.selected &&
  a.person.id === b.person.id &&
  a.person.name === b.person.name &&
  a.person.initials === b.person.initials &&
  a.person.photoUri === b.person.photoUri &&
  a.person.circle === b.person.circle &&
  a.person.email === b.person.email &&
  a.person.phone === b.person.phone &&
  a.person.channelLabel === b.person.channelLabel);

/**
 * Swipe-to-undo pan for a pending confirm strip (move or delete). Drags the
 * strip horizontally via `dx`; a release past `UNDO_SWIPE_THRESHOLD` fires the
 * same `onUndo(id)` handler the Undo button calls, otherwise it springs back.
 * Blocks the pager (like the contact-card drag) so a horizontal swipe on the
 * strip undoes rather than flipping circles.
 */
function useUndoSwipe(
  pagerRef: React.MutableRefObject<GestureType | undefined>,
  id: string,
  onUndo: (id: string) => void,
) {
  const dx = useSharedValue(0);
  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .blocksExternalGesture(pagerRef)
        .activeOffsetX([-12, 12])
        .failOffsetY([-14, 14])
        .onUpdate((e) => {
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          dx.value = e.translationX;
        })
        .onEnd((e) => {
          const commit = Math.abs(e.translationX) > UNDO_SWIPE_THRESHOLD;
          if (commit) runOnJS(onUndo)(id);
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          dx.value = commit
            ? withTiming(0, { duration: 140 })
            : withSpring(0, { damping: 18, stiffness: 220 });
        }),
    [dx, pagerRef, id, onUndo],
  );
  return { dx, gesture };
}

/**
 * Grip-dots affordance for the undo strips, sitting just before the "Undo"
 * label to hint the strip is swipeable. Rendered immediately at full opacity so
 * it never fades in, and tinted `color` to match its strip's Undo control.
 * Decorative — hidden from screen readers (the strip already exposes its
 * swipe/tap Undo affordance via `accessibilityLabel`).
 */
const UndoGrip = memo(function UndoGrip({ color }: { color: string }) {
  const styles = useThemedStyles(makeStyles);
  const dot = [styles.dragGripDot, { backgroundColor: color }];
  return (
    <View
      style={styles.undoGrip}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      <View style={styles.dragGripCol}>
        <View style={dot} />
        <View style={dot} />
        <View style={dot} />
      </View>
      <View style={styles.dragGripCol}>
        <View style={dot} />
        <View style={dot} />
        <View style={dot} />
      </View>
    </View>
  );
});

/** A pending Network delete showing an inline "Deleted · Undo" strip. */
type PendingDelete = { id: string; name: string; committedAt: number };

/**
 * Inline confirm strip shown in place of a card after a Network delete commits:
 * a red "Deleted <name>" band with Undo. The parent defers the real hide until
 * this dissolves, so Undo cancels it cleanly. Fade is timestamp-anchored to
 * `committedAt` (like PendingMoveRow) and it bleeds full-width into the gutters.
 */
const PendingDeleteRow = memo(function PendingDeleteRow({
  del,
  edgeInset,
  pagerRef,
  onUndo,
  holdOpen,
}: {
  del: PendingDelete;
  edgeInset: number;
  pagerRef: React.MutableRefObject<GestureType | undefined>;
  onUndo: (id: string) => void;
  /** Keep the strip fully visible (no fade) while the tour waits on an Undo. */
  holdOpen: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const displayName = useDisplayName();
  const opacity = useSharedValue(1);

  useEffect(() => {
    if (holdOpen) {
      opacity.value = withTiming(1, { duration: 120 });
      return;
    }
    const remaining = pendingHoldRemaining(del.committedAt, PENDING_DELETE_HOLD_MS);
    const fade = () => {
      opacity.value = withTiming(0, { duration: PENDING_MOVE_FADE_MS });
    };
    if (remaining === 0) {
      fade();
      return;
    }
    const hold = setTimeout(fade, remaining);
    return () => clearTimeout(hold);
  }, [del.id, del.committedAt, opacity, holdOpen]);

  // Swipe the strip either way to Undo, as an alternative to the Undo button.
  // Blocks the pager (like the card drag) so a horizontal swipe here undoes
  // rather than flipping circles.
  const { dx, gesture: swipe } = useUndoSwipe(pagerRef, del.id, onUndo);

  const wrapStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateX: dx.value }],
  }));
  const bleed = { marginHorizontal: -edgeInset, paddingHorizontal: Spacing.md };

  return (
    <GestureDetector gesture={swipe}>
      <Animated.View
        style={[styles.pendingWrap, bleed, { backgroundColor: c.dangerWash }, wrapStyle]}
        accessibilityLabel={`Deleted ${del.name}. Swipe or tap Undo to restore.`}>
        <Body style={[styles.pendingLabel, styles.pendingDeleteLabel, { color: c.danger }]} numberOfLines={1}>
          Deleted {displayName(del.name)}
        </Body>
        <View style={styles.undoCluster}>
          <UndoGrip color={c.danger} />
          <GHPressable
            onPress={() => onUndo(del.id)}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Undo delete">
            <Body style={[styles.pendingUndo, { color: c.danger }]}>Undo</Body>
          </GHPressable>
        </View>
      </Animated.View>
    </GestureDetector>
  );
});

/**
 * Confirm strip shown in the source circle after a move commits. Handles ONLY
 * the fade/collapse animation — the parent (`dismissTimersRef`) authoritatively
 * removes the strip on a ref-held timer, so a row remounting mid-fade can never
 * leave a strip stuck open. The fade start is timestamp-anchored to `committedAt`
 * so a remount resumes the countdown instead of restarting it. Undo reverses via
 * `setCircle` back to `from`.
 */
const PendingMoveRow = memo(function PendingMoveRow({
  move,
  undoing,
  edgeInset,
  pagerRef,
  onUndo,
  holdOpen,
}: {
  move: PendingMove;
  /** true once Undo was tapped — shows a loader until the revert lands */
  undoing: boolean;
  /** list edge-swipe gutter; the strip bleeds into it to stay full-width */
  edgeInset: number;
  pagerRef: React.MutableRefObject<GestureType | undefined>;
  onUndo: (id: string) => void;
  /** Keep the strip fully visible (no fade) while the tour waits on an Undo. */
  holdOpen: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const circleColors = useCircleColors();
  const circles = useCircles();
  const order = useMemo(() => circles.map((v) => v.key), [circles]);
  const view = circleColors[move.to] ?? { color: '#9C948A', tint: '#E3DDD2', label: move.to };
  const label = pendingMoveLabel(move.from, move.to, view.label, order);
  // Match the destination label already shown in this strip: the Undo text and
  // grabber use the destination circle's color (`view.color`, i.e.
  // `circleColors[move.to]`) so label + Undo + grabber read as one set.
  const titleColor = view.color ?? c.faint;
  const farther = order.indexOf(move.to) > order.indexOf(move.from);
  const opacity = useSharedValue(1);
  const { dx, gesture: swipe } = useUndoSwipe(pagerRef, move.id, onUndo);

  // Fade only (fixed row height) when the hold elapses, resuming from
  // `committedAt` so a remount doesn't restart it. Skipped while undoing (the
  // strip must stay solid under the loader). Removal is owned by the parent.
  useEffect(() => {
    if (undoing) return;
    if (holdOpen) {
      opacity.value = withTiming(1, { duration: 120 });
      return;
    }
    const remaining = pendingHoldRemaining(move.committedAt, PENDING_MOVE_HOLD_MS);
    const fade = () => {
      opacity.value = withTiming(0, { duration: PENDING_MOVE_FADE_MS });
    };
    if (remaining === 0) {
      fade();
      return;
    }
    const hold = setTimeout(fade, remaining);
    return () => clearTimeout(hold);
  }, [move.id, move.committedAt, opacity, undoing, holdOpen]);

  const wrapStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateX: dx.value }],
  }));

  // Full-bleed into the edge gutters (matches the swipe reveal), so the strip
  // doesn't snap from full width to card width when it replaces the card.
  const bleed = { marginHorizontal: -edgeInset, paddingHorizontal: Spacing.md };

  if (undoing) {
    return (
      <Animated.View
        style={[styles.pendingWrap, styles.pendingUndoing, bleed, { backgroundColor: view.tint }, wrapStyle]}
        accessibilityLabel="Undoing move">
        <ActivityIndicator size="small" color={view.color} />
        <Body style={[styles.pendingLabel, { color: view.color }]}>Undoing…</Body>
      </Animated.View>
    );
  }

  return (
    <GestureDetector gesture={swipe}>
      <Animated.View
        style={[styles.pendingWrap, bleed, { backgroundColor: view.tint }, wrapStyle]}
        accessibilityLabel={`Moving to ${view.label}. Swipe or tap Undo to reverse.`}>
        {farther ? (
          <>
            <Body style={[styles.pendingLabel, { color: view.color }]}>{label}</Body>
            <View style={styles.undoCluster}>
              <UndoGrip color={titleColor} />
              <GHPressable
                onPress={() => onUndo(move.id)}
                hitSlop={12}
                accessibilityRole="button"
                accessibilityLabel={`Undo move to ${view.label}`}>
                <Body style={[styles.pendingUndo, { color: titleColor }]}>Undo</Body>
              </GHPressable>
            </View>
          </>
        ) : (
          <>
            <View style={styles.undoCluster}>
              <UndoGrip color={titleColor} />
              <GHPressable
                onPress={() => onUndo(move.id)}
                hitSlop={12}
                accessibilityRole="button"
                accessibilityLabel={`Undo move to ${view.label}`}>
                <Body style={[styles.pendingUndo, { color: titleColor }]}>Undo</Body>
              </GHPressable>
            </View>
            <Body style={[styles.pendingLabel, { color: view.color }]}>{label}</Body>
          </>
        )}
      </Animated.View>
    </GestureDetector>
  );
});

type CardProps = {
  person: Person;
  /** FlatList index in the source circle — captured into the pending strip slot. */
  listIndex: number;
  /** circle one step closer (left neighbour) — drag LEFT target, or null at the edge. */
  closerKey: CircleKey | null;
  /** circle one step more distant (right neighbour) — drag RIGHT target, or null at the edge. */
  distantKey: CircleKey | null;
  /**
   * The full ordered circle keys (closest → most distant). A far swipe walks
   * this list so a long drag can reach circles beyond the immediate neighbour.
   */
  orderKeys: readonly CircleKey[];
  pagerRef: React.MutableRefObject<GestureType | undefined>;
  width: number;
  /**
   * Horizontal inset (px) the list applies to each card (the edge-swipe gutter).
   * The reveal background extends by this into both margins during a drag so the
   * destination circle wording sits on a full-bleed band, not a clipped one.
   */
  edgeInset: number;
  onOpen: (p: Person) => void;
  /** Commits the circle move immediately and registers the inline Undo strip. */
  onMove: (
    id: string,
    from: CircleKey,
    name: string,
    target: CircleKey,
    fromIndex: number,
  ) => void;
  onDelete: (p: Person) => void;
  /**
   * Notifies the parent when this card enters (true) or leaves (false) a
   * mid-swipe reveal, so the parent can yield the A-Z index bar while the
   * reveal/undo card is showing. Called via `runOnJS` exactly once at gesture
   * activation and once at settle — never per frame — to keep the pan hot path
   * free of per-pixel JS work.
   */
  onRevealActiveChange: (active: boolean) => void;
  /** Multi-select is active on the circle lists: tap toggles instead of opening, and the drag gesture is suspended. */
  selectionMode: boolean;
  /** Whether this card is part of the current selection. */
  selected: boolean;
  onToggle: (id: string) => void;
  /** Long-press handler — enters merge multi-select for this person. */
  onLongPress: (p: Person) => void;
};

/**
 * A single contact card with horizontal drag-to-move. Dragging right commits the
 * person one circle outward (more distant); dragging left commits one circle
 * inward (closer). At the edges (no neighbour) the drag rubber-bands and no-ops.
 * The card pan blocks the parent pager so a drag on a card never flips the page.
 */
const CircleContactCard = memo(function CircleContactCard({
  person,
  listIndex,
  closerKey,
  distantKey,
  orderKeys,
  pagerRef,
  width,
  edgeInset,
  onOpen,
  onMove,
  onDelete,
  onRevealActiveChange,
  selectionMode,
  selected,
  onToggle,
  onLongPress,
}: CardProps) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const circleColors = useCircleColors();
  const displayName = useDisplayName();
  const tx = useSharedValue(0);
  /** True once a move/delete commit starts so onFinalize won't spring back over the slide-off. */
  const committed = useSharedValue(0);
  // The signed drag-band count last reported to JS, so the reveal state only
  // updates when the finger crosses into a new band (not every frame).
  const lastStepsSV = useSharedValue(0);

  const hasLeft = closerKey !== null;
  const hasRight = distantKey !== null;
  const pid = person.id;
  const pname = person.name;
  const pfrom = person.circle;
  // Network is the outermost circle (no farther circle), so a right-swipe there
  // has no promote target — repurpose it to delete the contact immediately.
  const isNetwork = distantKey === null && pfrom === orderKeys[orderKeys.length - 1];

  // Progressive far-swipe targets: successive circles to the right (more
  // distant) and left (closer) of this card, so drag distance selects how far.
  // `rightTargets[k]` is the circle k+1 steps out; `leftTargets[k]` k+1 in.
  const { rightTargets, leftTargets } = useMemo(() => {
    const i = orderKeys.indexOf(pfrom);
    const right: CircleKey[] = i === -1 ? [] : orderKeys.slice(i + 1);
    const left: CircleKey[] = i === -1 ? [] : orderKeys.slice(0, i).reverse();
    return { rightTargets: right, leftTargets: left };
  }, [orderKeys, pfrom]);

  // The circle a release would commit to right now (drives the live reveal
  // label). `dir` is +1 (more distant) / -1 (closer); null means "no move yet".
  const [reveal, setReveal] = useState<{ dir: 1 | -1; key: CircleKey } | null>(null);
  const applyReveal = useCallback((dir: 1 | -1 | 0, key: CircleKey | null) => {
    setReveal(dir === 0 || key === null ? null : { dir, key });
  }, []);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        // Card drag wins over the pager: the pager can't activate until this
        // gesture fails (i.e. unless the drag is vertical / not on a card).
        .blocksExternalGesture(pagerRef)
        // Suspend swipe-to-move / swipe-to-delete while multi-selecting so a drag
        // can't fight the tap-to-toggle; paging still works (the pager takes over).
        .enabled(!selectionMode)
        // Small horizontal dead-zone so the card claims the drag quickly (and
        // uniformly across circles — at the leftmost/Inner page the old 14px
        // zone read as extra resistance against the pager's edge rubber-band).
        .activeOffsetX([-8, 8])
        .failOffsetY([-14, 14])
        .onBegin(() => {
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          committed.value = 0;
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          lastStepsSV.value = 0;
        })
        // Fires once when the drag activates (crosses the horizontal offset) — the
        // moment the reveal starts showing. Yield the A-Z band for the whole
        // reveal. Single runOnJS hop, not per frame.
        .onStart(() => {
          runOnJS(onRevealActiveChange)(true);
        })
        .onUpdate((e) => {
          let x = e.translationX;
          // Rubber-band when there's no target on that side. In the terminal
          // (Network) circle a right drag IS a target (delete), so let it slide
          // freely to reveal the Delete background.
          if (x > 0 && !hasRight && !isNetwork) x = x * 0.22;
          if (x < 0 && !hasLeft) x = x * 0.22;
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          tx.value = x;
          // Which band the finger is in → how many circles away the release
          // would land, clamped to however many circles exist on that side.
          const bands = farSwipeSteps(Math.abs(x), COMMIT_THRESHOLD, FAR_SWIPE_BAND);
          const signed = x > 0 ? bands : x < 0 ? -bands : 0;
          if (signed !== lastStepsSV.value) {
            // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
            lastStepsSV.value = signed;
            if (signed > 0 && rightTargets.length > 0) {
              const idx = Math.min(bands, rightTargets.length) - 1;
              runOnJS(applyReveal)(1, rightTargets[idx] ?? null);
            } else if (signed < 0 && leftTargets.length > 0) {
              const idx = Math.min(bands, leftTargets.length) - 1;
              runOnJS(applyReveal)(-1, leftTargets[idx] ?? null);
            } else {
              runOnJS(applyReveal)(0, null);
            }
          }
        })
        .onEnd((e) => {
          const raw = e.translationX;
          const bands = farSwipeSteps(Math.abs(raw), COMMIT_THRESHOLD, FAR_SWIPE_BAND);
          if (raw > COMMIT_THRESHOLD && hasRight && rightTargets.length > 0) {
            // Commit to the circle `bands` steps out (clamped to the last one),
            // then slide the card fully off. The reveal beneath already names it.
            const target = rightTargets[Math.min(bands, rightTargets.length) - 1]!;
            // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
            committed.value = 1;
            runOnJS(onMove)(pid, pfrom, pname, target, listIndex);
            // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
            tx.value = withTiming(width, { duration: 160 });
          } else if (raw < -COMMIT_THRESHOLD && hasLeft && leftTargets.length > 0) {
            const target = leftTargets[Math.min(bands, leftTargets.length) - 1]!;
            committed.value = 1;
            runOnJS(onMove)(pid, pfrom, pname, target, listIndex);
            tx.value = withTiming(-width, { duration: 160 });
          } else if (raw > COMMIT_THRESHOLD && isNetwork) {
            // Terminal-group right-swipe = delete: register the inline
            // "Deleted · Undo" strip immediately, then slide the card off so the
            // strip swaps in (mirrors a move commit).
            committed.value = 1;
            runOnJS(onDelete)(person);
            tx.value = withTiming(width, { duration: 160 });
          } else {
            tx.value = withSpring(0, { damping: 18, stiffness: 220 });
            runOnJS(applyReveal)(0, null);
          }
        })
        .onFinalize((_e, success) => {
          // Always release the A-Z band at settle (single runOnJS hop). On a
          // committed move/delete the pending strip's own overlay keeps the band
          // hidden, so it never flashes back before the reload lands.
          runOnJS(onRevealActiveChange)(false);
          // Interrupted / cancelled pans must not leave a mid-drag card.
          if (!success && committed.value === 0) {
            // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
            tx.value = withSpring(0, { damping: 18, stiffness: 220 });
            runOnJS(applyReveal)(0, null);
          }
        }),
    [
      hasLeft,
      hasRight,
      rightTargets,
      leftTargets,
      applyReveal,
      onRevealActiveChange,
      pid,
      pname,
      pfrom,
      isNetwork,
      onMove,
      onDelete,
      person,
      pagerRef,
      width,
      tx,
      committed,
      lastStepsSV,
      selectionMode,
      listIndex,
    ],
  );

  // The circle each reveal names: the live far-swipe target when dragging that
  // way, else the immediate neighbour (so the label is right the instant the
  // reveal fades in, before the first band boundary).
  const distantRevealKey = reveal?.dir === 1 ? reveal.key : distantKey;
  const closerRevealKey = reveal?.dir === -1 ? reveal.key : closerKey;

  const cardStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.value }],
  }));
  const distantHintStyle = useAnimatedStyle(() => ({
    opacity: interpolate(tx.value, [0, COMMIT_THRESHOLD], [0, 1], Extrapolation.CLAMP),
  }));
  const closerHintStyle = useAnimatedStyle(() => ({
    opacity: interpolate(tx.value, [-COMMIT_THRESHOLD, 0], [1, 0], Extrapolation.CLAMP),
  }));

  return (
    // `layout` glides this row's siblings up to fill the void when a card is
    // removed (Network right-swipe delete, or a left/right move out of the
    // circle) — the leaving card slides off via `cardStyle`, then the rows below
    // animate to their new positions instead of snapping. Mirrors the
    // LinearTransition polish used in duplicates.tsx.
    <Animated.View style={styles.cardWrap} layout={LinearTransition.duration(200)}>
      {isNetwork ? (
        <Animated.View
          style={[
            styles.hint,
            styles.hintRow,
            { left: -edgeInset, right: -edgeInset, paddingHorizontal: Spacing.md },
            { backgroundColor: c.dangerWash },
            distantHintStyle,
          ]}>
          <Body style={[styles.hintText, { color: c.danger }]}>Delete</Body>
        </Animated.View>
      ) : null}
      {distantRevealKey ? (
        <Animated.View
          style={[
            styles.hint,
            styles.hintRow,
            // Full-bleed into the edge-swipe gutters so the wording sits on a
            // continuous band, and hug the screen edges (small padding) so the
            // swipe text reads at the far left / right rather than toward centre.
            { left: -edgeInset, right: -edgeInset, paddingHorizontal: Spacing.md },
            { backgroundColor: circleColors[distantRevealKey]?.tint ?? c.surfaceAlt },
            distantHintStyle,
          ]}>
          <Body style={[styles.hintText, { color: circleColors[distantRevealKey]?.color ?? c.ink }]}>
            {`→  ${circleColors[distantRevealKey]?.label ?? distantRevealKey}`}
          </Body>
          {/* Optimistic grip + Undo — same cluster as PendingMoveRow so neither
              is delayed until the post-commit strip mounts. */}
          <View style={styles.undoCluster}>
            <UndoGrip color={circleColors[distantRevealKey]?.color ?? c.faint} />
            <Body style={[styles.hintUndo, { color: circleColors[distantRevealKey]?.color ?? c.faint }]}>Undo</Body>
          </View>
        </Animated.View>
      ) : null}
      {closerRevealKey ? (
        <Animated.View
          style={[
            styles.hint,
            styles.hintRow,
            { left: -edgeInset, right: -edgeInset, paddingHorizontal: Spacing.md },
            { backgroundColor: circleColors[closerRevealKey]?.tint ?? c.surfaceAlt },
            closerHintStyle,
          ]}>
          <View style={styles.undoCluster}>
            <UndoGrip color={circleColors[closerRevealKey]?.color ?? c.faint} />
            <Body style={[styles.hintUndo, { color: circleColors[closerRevealKey]?.color ?? c.faint }]}>Undo</Body>
          </View>
          <Body style={[styles.hintText, { color: circleColors[closerRevealKey]?.color ?? c.ink }]}>
            {`${circleColors[closerRevealKey]?.label ?? closerRevealKey}  ←`}
          </Body>
        </Animated.View>
      ) : null}

      <GestureDetector gesture={pan}>
        <Animated.View style={[styles.card, selectionMode && selected && styles.cardSelected, cardStyle]}>
          <Pressable
            style={styles.cardInner}
            onPress={() => (selectionMode ? onToggle(person.id) : onOpen(person))}
            onLongPress={() => onLongPress(person)}
            accessibilityRole={selectionMode ? 'checkbox' : 'button'}
            accessibilityState={selectionMode ? { selected } : undefined}
            accessibilityLabel={
              selectionMode
                ? `${selected ? 'Deselect' : 'Select'} ${person.name}`
                : `Open ${person.name}`
            }
            accessibilityHint={selectionMode ? undefined : 'Press and hold to select and merge contacts'}>
            {selectionMode ? (
              <View style={[styles.selectDot, selected && styles.selectDotOn]}>
                {selected ? <Text style={styles.selectMark}>✓</Text> : null}
              </View>
            ) : null}
            <Avatar
              id={person.id}
              initials={person.initials}
              photoUri={person.photoUri}
              size={40}
              tint={circleColors[person.circle]?.tint}
              ink={circleColors[person.circle]?.color}
            />
            <View style={styles.cardText}>
              <Title style={styles.cardName} numberOfLines={1}>
                {displayName(person.name)}
              </Title>
              <Muted style={styles.cardMeta} numberOfLines={1}>
                {person.hasRealContact
                  ? relativeDayLabel(person.lastContactAt)
                  : `Added ${relativeDayLabel(person.createdAt ?? person.lastContactAt)}`}
              </Muted>
            </View>
          </Pressable>
        </Animated.View>
      </GestureDetector>
    </Animated.View>
  );
},
// `usePeople()` returns fresh Person objects on every DB mutation, so the default
// shallow compare would re-render all mounted cards (thousands in Network) on any
// bump — the merge freeze. The neighbour keys / width / handlers are stable, so
// compare them plus only the person fields this card actually renders.
(a, b) =>
  a.listIndex === b.listIndex &&
  a.closerKey === b.closerKey &&
  a.distantKey === b.distantKey &&
  a.orderKeys === b.orderKeys &&
  a.width === b.width &&
  a.edgeInset === b.edgeInset &&
  a.onOpen === b.onOpen &&
  a.onMove === b.onMove &&
  a.onDelete === b.onDelete &&
  a.onRevealActiveChange === b.onRevealActiveChange &&
  a.pagerRef === b.pagerRef &&
  a.selectionMode === b.selectionMode &&
  a.selected === b.selected &&
  a.onToggle === b.onToggle &&
  a.onLongPress === b.onLongPress &&
  a.person.id === b.person.id &&
  a.person.name === b.person.name &&
  a.person.initials === b.person.initials &&
  a.person.photoUri === b.person.photoUri &&
  a.person.circle === b.person.circle &&
  a.person.lastContactDays === b.person.lastContactDays &&
  a.person.lastContactAt === b.person.lastContactAt &&
  a.person.hasRealContact === b.person.hasRealContact);

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: c.bg,
    },
    searchWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      // Horizontal inset applied inline as `edgeWidth` so the search bar +
      // button span exactly the same width as the contact cards (which the
      // list insets by `edgeWidth`), not the narrower `Spacing.xl` gutter.
      marginBottom: Spacing.md,
    },
    search: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 12,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    // Dark-mode fill for the search field, applied at ALL times (resting AND
    // focused): a deep, palette-tinted grey — pulled back toward the surrounding
    // `surface` (much darker than the old lighter fill) but still a step lighter
    // than the page background so the field stays visibly distinct, warm for
    // Earthtone-dark / cool for Bright-dark. Still well short of white so the
    // light ink / faint placeholder / faint ⌕ icon all keep good contrast. Only
    // applied when `isDark` (see the render), so the light palettes are unchanged.
    //   Earthtone-dark: surface #252422 → field #33302C (was #413D37)
    //   Bright-dark:    surface #171B22 → field #242B35 (was #343B45)
    searchDark: {
      backgroundColor: c === BrightDarkColors ? '#242B35' : '#33302C',
    },
    addBtn: {
      width: 42,
      height: 42,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: Radius.md,
      backgroundColor: c.accent,
    },
    addBtnText: {
      color: c.white,
      fontSize: 24,
      lineHeight: 26,
      fontWeight: '600',
    },
    searchIcon: {
      fontSize: 22,
      lineHeight: 24,
      color: c.faint,
    },
    searchPlaceholder: {
      color: c.faintest,
    },
    searchInput: {
      flex: 1,
      paddingVertical: 11,
      fontSize: 15,
      color: c.ink,
    },
    searchClear: {
      fontSize: 14,
      fontWeight: '700',
      color: c.faint,
      paddingHorizontal: 2,
    },
    results: {
      flex: 1,
    },
    resultsContent: {
      paddingHorizontal: Spacing.xl,
    },
    resultRow: {
      height: SEARCH_ROW_HEIGHT,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    selectDot: {
      width: 22,
      height: 22,
      borderRadius: 11,
      borderWidth: 1.5,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    selectDotOn: {
      backgroundColor: c.accent,
      borderColor: c.accent,
    },
    selectMark: {
      color: c.white,
      fontSize: 13,
      lineHeight: 16,
      fontWeight: '700',
    },
    resultText: {
      flex: 1,
      gap: 2,
    },
    resultName: {
      fontSize: 15,
    },
    resultMeta: {
      fontSize: 12,
    },
    badge: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: Radius.pill,
    },
    badgeText: {
      fontSize: 11.5,
      fontWeight: '700',
    },
    noMatch: {
      marginTop: Spacing.xl,
      textAlign: 'center',
      fontSize: 13.5,
    },
    // Relative + clipped so the decorative bullseye can be anchored off the
    // bottom-left corner and only its top-right quarter shows. Content (tip +
    // dots) sits at the bottom via flex-end.
    header: {
      paddingHorizontal: Spacing.xl,
      minHeight: 104,
      justifyContent: 'center',
      overflow: 'hidden',
      position: 'relative',
    },
    // Center at the header's bottom-left corner → reveals the top-right quarter.
    bullseye: {
      position: 'absolute',
      left: -BULLSEYE_SIZE / 2,
      bottom: -BULLSEYE_SIZE / 2,
    },
    // The active circle's title (replaces the old page dots), centered in the
    // header as a pale circle-tinted pill.
    headerTitleWrap: {
      alignItems: 'center',
      justifyContent: 'center',
      marginVertical: Spacing.sm,
    },
    // No fontSize override — matches the standard Display headline size (30)
    // used elsewhere; the old 26 read noticeably smaller than other titles.
    headerTitle: {
      textAlign: 'center',
    },
    pagerContainer: {
      flex: 1,
      overflow: 'hidden',
    },
    watermark: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pagerRow: {
      flex: 1,
      flexDirection: 'row',
    },
    page: {
      flex: 1,
    },
    pageHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: Spacing.xl,
      paddingBottom: Spacing.md,
    },
    pageCadenceBtn: {
      flex: 1,
      // Match the "Message all" button's vertical padding so this always-present
      // cadence label defines a STABLE row height whether or not "Message all"
      // renders. Without it, an empty circle (no "Message all") collapses the row
      // to the bare label height and the cadence + search block shifts up. The
      // label's line height (18) + 2×6 padding = 30 ≥ the "Message all" button, so
      // the row is identically 30px tall in both states (centred by the row's
      // alignItems).
      paddingVertical: 6,
    },
    pageCadence: {
      color: c.accent,
      fontWeight: '600',
    },
    messageAllBtn: {
      paddingHorizontal: 8,
      paddingVertical: 6,
    },
    messageAllText: {
      fontSize: 12.5,
      fontWeight: '600',
      color: c.accent,
    },
    // Network-only connector filter chip row, under the page header. Aligns with
    // the header's horizontal padding; height ~= FILTER_ROW_HEIGHT.
    filterRow: {
      flexDirection: 'row',
      gap: 8,
      paddingHorizontal: Spacing.xl,
      paddingBottom: Spacing.md,
    },
    filterChip: {
      paddingVertical: 6,
      paddingHorizontal: 12,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    filterChipText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.inkSecondary,
    },
    // Invisible; width/left|right/top/bottom set inline (header + snackbar clearance).
    edgeStrip: {
      position: 'absolute',
      zIndex: 2,
    },
    // Sticky A-Z section divider: opaque band (readable when pinned) sized to
    // SECTION_HEADER_HEIGHT so the sectioned model's offsets stay exact.
    sectionHeader: {
      height: SECTION_HEADER_HEIGHT,
      justifyContent: 'flex-end',
      paddingBottom: 4,
      backgroundColor: c.surface,
    },
    sectionHeaderText: {
      fontSize: 12,
      fontWeight: '800',
      color: c.muted,
      letterSpacing: 0.5,
    },
    empty: {
      paddingTop: Spacing.xl,
    },
    emptyText: {
      fontSize: 13.5,
      lineHeight: 20,
    },
    cardWrap: {
      height: CARD_HEIGHT,
      marginBottom: CARD_GAP,
      justifyContent: 'center',
    },
    pendingWrap: {
      height: CARD_HEIGHT,
      marginBottom: CARD_GAP,
      borderRadius: Radius.lg,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: Spacing.lg,
      overflow: 'hidden',
      // Above edge strips (zIndex 2) so Undo wins the hit-test while strips are up.
      zIndex: 5,
    },
    // Center the loader + "Undoing…" while a revert is in flight.
    pendingUndoing: {
      justifyContent: 'center',
      gap: 8,
    },
    pendingLabel: {
      fontSize: 13,
      fontWeight: '700',
    },
    // Let a long "Deleted <name>" truncate instead of shoving Undo off-screen.
    pendingDeleteLabel: {
      flexShrink: 1,
      marginRight: 12,
    },
    pendingUndo: {
      fontSize: 14,
      fontWeight: '700',
    },
    hint: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      borderRadius: Radius.lg,
      justifyContent: 'center',
      paddingHorizontal: Spacing.lg,
    },
    // Match PendingMoveRow: destination label + Undo on opposite edges.
    hintRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    hintText: {
      fontSize: 13,
      fontWeight: '700',
    },
    hintUndo: {
      fontSize: 14,
      fontWeight: '700',
    },
    card: {
      height: CARD_HEIGHT,
      borderRadius: Radius.lg,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    cardSelected: {
      borderColor: c.accent,
      borderWidth: 1.5,
      backgroundColor: c.surfaceAlt,
    },
    cardInner: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 14,
    },
    cardText: {
      flex: 1,
      gap: 2,
    },
    cardName: {
      fontSize: 14,
    },
    cardMeta: {
      fontSize: 12,
    },
    undoCluster: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    undoGrip: {
      flexDirection: 'row',
      gap: 3,
      alignItems: 'center',
      justifyContent: 'center',
    },
    dragGripCol: {
      gap: 3,
    },
    dragGripDot: {
      width: 3,
      height: 3,
      borderRadius: 1.5,
      backgroundColor: c.faint,
    },
    selectionBar: {
      position: 'absolute',
      left: Spacing.lg,
      right: Spacing.lg,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 10,
      paddingHorizontal: 14,
      borderRadius: Radius.lg,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
      shadowColor: '#000',
      shadowOpacity: 0.18,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 6,
    },
    selectionCancel: {
      fontSize: 14,
      fontWeight: '600',
      color: c.muted,
      paddingHorizontal: 6,
      paddingVertical: 6,
    },
    // Groups the destructive Delete beside the primary Merge on the right of the
    // selection bar, so Cancel stays on the left (space-between).
    selectionActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    deleteBtn: {
      paddingHorizontal: Spacing.md,
      paddingVertical: 10,
      borderRadius: Radius.sm,
      alignItems: 'center',
    },
    deleteBtnText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.danger,
    },
    mergeBtn: {
      paddingHorizontal: Spacing.lg,
      paddingVertical: 10,
      borderRadius: Radius.sm,
      backgroundColor: c.accent,
      alignItems: 'center',
    },
    mergeBtnDisabled: {
      opacity: 0.45,
    },
    mergeBtnText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.white,
    },
    // Transparent positioning layer above edge strips; passes taps outside the pill.
    snackbarWrap: {
      position: 'absolute',
      left: Spacing.lg,
      right: Spacing.lg,
      zIndex: 10,
      flexDirection: 'row',
      alignItems: 'center',
    },
    // Solid pill so Undo taps land here instead of leaking to the list / strips.
    snackbar: {
      flex: 1,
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
  });
