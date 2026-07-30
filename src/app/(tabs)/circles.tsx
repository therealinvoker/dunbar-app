import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  type FlatListProps,
  Keyboard,
  type ListRenderItemInfo,
  Platform,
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
import { BellIcon } from '@/components/BellIcon';
import { CirclesBoard } from '@/components/CirclesBoard';
import { CirclesTour } from '@/components/CirclesTour';
import { ContactSelectionBar } from '@/components/ContactSelectionBar';
import { requestOpenConnectSync } from '@/components/DesktopNavBridge';
import { RhythmPicker } from '@/components/RhythmPicker';
import { CirclesDiagram } from '@/components/CirclesDiagram';
import { CirclesWatermark } from '@/components/CirclesWatermark';
import { SwipeGrabber } from '@/components/SwipeGrabber';
import { Body, Display, Eyebrow, Muted, Title } from '@/components/Text';
import {
  BrightDarkColors,
  type CircleKey,
  lightCardLift,
  type Palette,
  Radius,
  Spacing,
} from '@/constants/theme';
import { getSettingSync, setCircleQuiet, setSetting } from '@/data/repository';
import { bumpVersionSoon } from '@/data/store';
import { useCircleSwipeMove } from '@/hooks/use-circle-swipe-move';
import { advanceTourToSettings, resetTourPhase, useTourPhase } from '@/hooks/use-circles-tour-phase';
import {
  CONTACT_DELETE_HOLD_MS,
  useContactSelection,
  type PendingDelete,
} from '@/hooks/use-contact-selection';
import { useAllRelationships, useCadenceDays, usePeople } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useSelfPersonId } from '@/hooks/use-self-person';
import { useSharedCircleIndicators } from '@/hooks/use-shared-circle-indicators';
import { useUserDisplayName } from '@/hooks/use-user-display-name';
import { useUserProfile } from '@/hooks/use-user-profile';
import {
  useCircleColors,
  useCircleMap,
  useCircles,
  useColors,
  useIsDark,
  useThemedStyles,
} from '@/hooks/use-theme';
import {
  INTAKE_CIRCLE_KEY,
  overdueCardTint,
  TERMINAL_CIRCLE_KEY,
  visibleCircleOrder,
  withAlpha,
} from '@/lib/circles';
import {
  type CircleSort,
  type CircleSortField,
  cycleCircleSort,
  isDefaultCircleSort,
  parseCircleSort,
  serializeCircleSort,
  sortCircleMembers,
  type SortDirection,
  sortDirectionArrow,
} from '@/lib/circle-member-sort';
import { CIRCLES_TOUR_FLAG_KEY, shouldRunCirclesTour } from '@/lib/circles-tour';
import { isSharedCircleRelayConfigured } from '@/lib/config';
import { applyDragShareActions, decideDragShareActions } from '@/lib/shared-circles/auto-share';
import type { MessageHit } from '@/lib/messages-bridge';
import { cadenceDaysLabel, relativeDayLabel } from '@/lib/format';
import { buildSelfProfilePerson, SELF_PROFILE_PERSON_ID } from '@/lib/self-profile-person';
import { isPersonOverdue } from '@/lib/rhythm';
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
import type { Person } from '@/data/types';
import { personMatchesQuery } from '@/utils/person-search';

/**
 * Handoff for the empty-board sample demo's "Next, add your contacts." success
 * button. Mirrors Settings ▸ "Connect sources" EXACTLY: on desktop (Electron web)
 * open the shell's Connect & Sync overlay via `requestOpenConnectSync()` (bumps the
 * host-polled `window.__dunbarConnectSyncRequests` counter — see dunbar-desktop
 * `renderer.js`), rather than the phone onboarding screen. On native mobile, push
 * the RN connect-sources screen with `entry: 'settings'` (preserves completed
 * onboarding). Exported so both branches can be unit-tested without the web board.
 */
export function openAddContacts(router: Pick<ReturnType<typeof useRouter>, 'push'>): void {
  if (Platform.OS === 'web') {
    requestOpenConnectSync();
    return;
  }
  router.push({ pathname: '/onboarding/connect-sources', params: { entry: 'settings' } });
}

/**
 * Settings key persisting the user's chosen within-circle member sort across
 * app sessions (same lightweight `getSettingSync`/`setSetting` mechanism the
 * theme + circle-theme prefs use). Value is `serializeCircleSort` (e.g.
 * "name:asc" / "recent:desc"); absent/malformed falls back to the default
 * (name ascending — today's untouched order).
 */
const CIRCLE_SORT_KEY = 'circle_member_sort';

/** How long the source-circle confirm strip stays fully visible before dissolving. */
const PENDING_MOVE_HOLD_MS = 1400;
/** Fade + height collapse duration for the pending-move confirm strip. */
const PENDING_MOVE_FADE_MS = 350;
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
/**
 * Stable no-op for a `CircleContactCard`'s reveal-active callback on surfaces
 * with no A-Z index bar to yield (the cross-circle search results). Module-level
 * so its identity never changes — the card's memo compares this by reference.
 */
const noopRevealActive = (_active: boolean): void => {};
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
  // Deep-link target page: callers (e.g. the Profile "Test Dunbar Assistant"
  // flow) pass `?focus=new` to land on the intake ("New Friends") page.
  const { focus } = useLocalSearchParams<{ focus?: string }>();
  const displayName = useDisplayName();
  const people = usePeople();
  // The person the user designated as THEMSELVES — the single occupant of the
  // fixed, leading "You" column on the desktop-web board. Resolved from the SAME
  // people list the columns are built from (so its card/photo match), or null
  // when nobody is designated (or the designated row was deleted) → the column
  // shows its "Set up your card" state instead. Web-only: the native swipe pager
  // never renders the board, so this is unused there.
  const selfPersonId = useSelfPersonId();
  // The user's own profile (display name + photo) configured in Settings ▸
  // Profile. This is DISTINCT from a designated self-person row: a user can have
  // a full profile without ever having pinned one of their imported contacts as
  // "themselves". When that's the case we still want the "You" card to show
  // their real profile instead of a "Set up your card" prompt.
  const { name: userProfileName } = useUserDisplayName();
  const { profile: userProfile } = useUserProfile();
  const selfPerson = useMemo(() => {
    // Prefer an explicitly designated self-person row — tapping it opens their
    // real `/person/[id]` detail, exactly as before.
    const designated = selfPersonId ? (people.find((p) => p.id === selfPersonId) ?? null) : null;
    if (designated) return designated;
    // Fall back to a synthetic person built from the user's own profile so the
    // "You" card reflects a configured profile (name/photo). Returns null only
    // when there is genuinely nothing set up yet (→ "Set up your card").
    return buildSelfProfilePerson({
      displayName: userProfileName,
      image: userProfile.image,
      phone: userProfile.phone,
      email: userProfile.email,
    });
  }, [people, selfPersonId, userProfileName, userProfile.image, userProfile.phone, userProfile.email]);
  // EVERY family/relationship row across all people, loaded ONCE (reactive to DB
  // changes) so friend-search can fold family names + relationship labels into
  // the match without a per-keystroke / per-person query. Grouped by person id
  // into the exact strings the search haystack folds in (see `familyByPerson`).
  const allRelationships = useAllRelationships();
  const familyByPerson = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const row of allRelationships) {
      const list = map.get(row.personId);
      // Both the family member's NAME and the relationship LABEL are searchable,
      // so "byron" (a kid's name) and "sister"/"sibling" both surface the friend.
      if (list) list.push(row.name, row.relationship);
      else map.set(row.personId, [row.name, row.relationship]);
    }
    return map;
  }, [allRelationships]);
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

  // Guided-tour practice counters + Undo hold. Declared before the selection
  // hook so its deferred pending-delete commit can honor the tour's "hold Undo
  // open" and count real merge/delete + Undo actions during the practice step.
  const [tourMoveCount, setTourMoveCount] = useState(0);
  const [tourUndoCount, setTourUndoCount] = useState(0);
  // Suspend pending move/delete auto-dismiss while the tour waits on the user's
  // own Undo (the practice step), so a real strip stays live until they tap it.
  // Restored to normal timing the moment the tour advances / completes.
  const [holdUndoOpen, setHoldUndoOpen] = useState(false);

  // Contact multi-select (long-press → Merge (2+) / Delete (1+) + Undo). Shared
  // verbatim with the Insights ▸ Drifting list via `useContactSelection`, so the
  // merge/delete + pending-delete Undo behavior stays identical on both surfaces.
  // The tour counters ride along as mutate/undo callbacks and `holdUndoOpen`
  // keeps a pending-delete strip live through the practice step. `removedIds`
  // (from the hook) optimistically hides merged/deleted rows; `snack` is the
  // shared merge Undo toast.
  const {
    selectionMode,
    selected,
    removedIds,
    pendingDeletes,
    snack,
    enterSelection: enterContactSelection,
    toggleSelect,
    exitSelection,
    onDelete,
    cancelDelete,
    deleteSelected: deleteSelectedContacts,
    mergeSelected,
    handleUndo,
    reconcileRemovedIds,
  } = useContactSelection({
    holdOpen: holdUndoOpen,
    onMutate: () => setTourMoveCount((n) => n + 1),
    onUndo: () => setTourUndoCount((n) => n + 1),
  });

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

  // `selectionSource` records which surface (cross-circle search vs a circle
  // list) started the selection, so the reset effect only tears it down when
  // THAT surface closes (search → when the query clears; circle → when a search
  // opens). The selection state itself lives in the shared hook above.
  const [selectionSource, setSelectionSource] = useState<SelectionSource>('search');

  // The circle whose reach-out rhythm popup is open (tapped from a page's
  // "Every X days" label). Null when closed.
  const [rhythmKey, setRhythmKey] = useState<CircleKey | null>(null);

  // Within-circle member sort (A–Z or Last contacted), shared by the native
  // pager AND the desktop-web board (this component renders both). Initialized
  // synchronously from the persisted preference and written back on change, so
  // the choice survives app sessions. Default is name-ascending — exactly
  // today's order — so nothing changes until the user picks another option.
  const [circleSort, setCircleSort] = useState<CircleSort>(() =>
    parseCircleSort(getSettingSync(CIRCLE_SORT_KEY)),
  );
  const selectSortField = useCallback((field: CircleSortField) => {
    setCircleSort((prev) => {
      const next = cycleCircleSort(prev, field);
      void setSetting(CIRCLE_SORT_KEY, serializeCircleSort(next));
      return next;
    });
  }, []);
  // The A-Z speed-scroller (sticky letter sections + index bar) only makes sense
  // for the default name-ascending order; any other sort renders every circle as
  // a flat, freshly-ordered list instead.
  const sortIsDefault = isDefaultCircleSort(circleSort);

  // Multi-select channel filter for the Network circle only. Empty = today's
  // default A-Z view; one or more chips = show Network people who have EVERY
  // selected channel (intersection), ranked by connection frequency (closeness
  // score).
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
    exitSelection();
  }, [exitSelection]);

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
    // The intake ("New Friends") page shows ONLY true intake members
    // (`circle === 'new'`). Recently-updated contacts who live in a real circle
    // stay on THAT circle's page and surface an "Updated" badge there (see
    // `person.recentlyUpdated` in `CircleContactCard`) instead of being unioned
    // onto the intake page — so a stored `circle` is never conflated with the
    // transient update signal.
    // Sort real members, then pin each confirm strip at the index captured on
    // swipe. Pull pending ids out first so a person still in `from` (before
    // setCircle lands) is not left at an alphabetical slot while the strip
    // expects `fromIndex`.
    const moves = [...pendingMoves.values()].sort((a, b) => a.fromIndex - b.fromIndex);
    for (const k of allKeys) {
      const pendingHere = moves.filter((m) => m.from === k);
      const pendingIds = new Set(pendingHere.map((m) => m.id));
      const rest = map[k].filter((p) => !pendingIds.has(p.id));
      // Sort here for every circle rendered as a FLAT list — i.e. all circles
      // EXCEPT an over-threshold one still on the default (name-asc) sort, which
      // renders through the A-Z `buildSectionedRows` scroller (it re-sorts by
      // first name regardless of incoming order, so sorting here would be pure
      // waste — and on the ~4000-person Network circle that wasted Intl sort is
      // the dominant cost blocking the list from reflowing). Mirrors
      // `sectionedByKey`'s gate exactly. Any non-default sort (Z-A / Last
      // contacted) always renders flat, so it is applied here for every circle.
      const rendersSectioned = sortIsDefault && counts[k] > SECTION_THRESHOLD;
      let list = rendersSectioned
        ? rest
        : sortCircleMembers(rest, circleSort, (p) => displayName(p.name));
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
  }, [visiblePeople, displayName, pendingMoves, allKeys, circleSort, sortIsDefault]);

  /**
   * Visible page order, left → right = closest → most distant. The intake
   * ("New") circle only appears — pinned FIRST — while it has members; when the
   * last new contact is triaged out it disappears from the pager entirely.
   */
  const ORDER = useMemo(() => visibleCircleOrder(allKeys, counts), [allKeys, counts]);
  const N = ORDER.length;

  // Which of the visible circles are SHARED (pooled) and with whom — drives the
  // board's per-column "Shared with …" indicator. Reloads on focus so returning
  // from the Share flow lights up the just-shared circle immediately. Empty on
  // native / no relay, so the indicator is web-desktop only in practice.
  const sharedByCircle = useSharedCircleIndicators(ORDER);

  // Latest shared-circle map for the drag-drop auto-share side effect, read via a
  // ref so `onMoveCommit`'s identity never churns as the indicator map reloads
  // (the memoized board only re-renders when its `onMove` prop changes).
  const sharedByCircleRef = useRef(sharedByCircle);
  useEffect(() => {
    sharedByCircleRef.current = sharedByCircle;
  }, [sharedByCircle]);

  /**
   * Swipe-to-move target order: the visible pages MINUS the intake ("New and
   * Updated") circle, which is an inbox and must never be a move destination.
   * A card in a real circle derives its closer/distant neighbours and far-swipe
   * targets from THIS list, so no swipe can ever land a contact back in intake.
   * Intake's own contacts are handled separately (see `swipeOrderFor`) so they
   * can still be filed OUT to a real circle.
   */
  const moveOrder = useMemo(
    () => ORDER.filter((k) => k !== INTAKE_CIRCLE_KEY),
    [ORDER],
  );
  /**
   * The swipe geometry for a page's cards: the ordered keys the far-swipe walks
   * plus the immediate closer/distant reveal targets. The intake page is a
   * source-only front slot (its contacts swipe OUT to the real circles; nothing
   * lies inward), while every real circle sees only `moveOrder` — so "New and
   * Updated" is never reachable as a destination from anywhere.
   */
  const swipeOrderFor = useCallback(
    (circleKey: CircleKey) => {
      if (circleKey === INTAKE_CIRCLE_KEY) {
        return {
          orderKeys: [INTAKE_CIRCLE_KEY, ...moveOrder] as CircleKey[],
          closerKey: null as CircleKey | null,
          distantKey: (moveOrder[0] ?? null) as CircleKey | null,
        };
      }
      const i = moveOrder.indexOf(circleKey);
      return {
        orderKeys: moveOrder,
        closerKey: i > 0 ? moveOrder[i - 1]! : null,
        distantKey: i >= 0 && i < moveOrder.length - 1 ? moveOrder[i + 1]! : null,
      };
    },
    [moveOrder],
  );

  // Honour a `?focus=new` deep link by animating to the intake ("New Friends")
  // page. Wait until the intake page actually exists in ORDER — it only appears
  // once it has ≥1 member, and a caller that just created a contact races the
  // reactive count update — then animate once and clear the param so a later
  // manual swipe away isn't yanked back.
  useEffect(() => {
    if (focus !== INTAKE_CIRCLE_KEY) return;
    const idx = ORDER.indexOf(INTAKE_CIRCLE_KEY);
    if (idx < 0) return;
    animateToPage(idx);
    router.setParams({ focus: undefined });
  }, [focus, ORDER, animateToPage, router]);

  // Sectioned (A-Z speed scroller) model per over-threshold circle, keyed by
  // circle key; null for circles at/under the threshold (they stay flat lists).
  // Sorted and sectioned strictly by GIVEN (first) name inside
  // `buildSectionedRows`, independent of the display-name order.
  const sectionedByKey = useMemo(() => {
    const out: Record<string, SectionedModel<Person> | null> = {};
    for (const key of ORDER) {
      // The A-Z scroller only applies to the default name-ascending sort; a
      // Z-A or Last-contacted sort renders every circle as a flat, freshly-
      // ordered list (the members are already sorted in `byCircle`).
      out[key] =
        sortIsDefault && counts[key] > SECTION_THRESHOLD
          ? buildSectionedRows(byCircle[key] ?? [], getPersonName)
          : null;
    }
    return out;
  }, [byCircle, counts, ORDER, sortIsDefault]);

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
    reconcileRemovedIds(new Set(people.map((p) => p.id)));
  }, [people, reconcileRemovedIds]);

  // Matches across every circle via the shared `personMatchesQuery` helper —
  // a case-insensitive substring across name, phone, email, note, and mailing
  // address, PLUS the person's FAMILY (family-member names + relationship labels
  // from `familyByPerson`), so searching a kid's name or "sister" surfaces the
  // friend. The same helper backs the desktop board overlay, so both friend-
  // search surfaces match the identical set of fields.
  const results = useMemo(() => {
    if (!q) return [];
    return visiblePeople.filter((p) => personMatchesQuery(p, q, familyByPerson.get(p.id)));
  }, [visiblePeople, q, familyByPerson]);

  const onOpen = useCallback(
    (p: Person) => {
      Keyboard.dismiss();
      // The synthetic "You" card (built from the user's own profile, not a real
      // imported row) has no `/person/[id]` detail — open the Profile editor so
      // the user can edit their own name/photo/details there instead.
      if (p.id === SELF_PROFILE_PERSON_ID) {
        router.push('/profile');
        return;
      }
      router.push(`/person/${p.id}`);
    },
    [router],
  );

  // Open the friend card deep-linked to a clicked MESSAGE hit: thread the clicked thread's context
  // (chat id + message row id + timestamp) as route params so the card's Conversation section zeroes
  // in on that exact thread and scrolls/highlights the clicked message.
  const onOpenMessageHit = useCallback(
    (p: Person, hit: MessageHit) => {
      Keyboard.dismiss();
      router.push({
        pathname: '/person/[id]',
        params: {
          id: p.id,
          threadChatId: String(hit.chatId),
          threadMessageRowId: String(hit.messageRowId),
          threadMacSeconds: String(hit.macSeconds),
        },
      });
    },
    [router],
  );

  // Open the single-recipient message composer. Used by the desktop-web board's
  // card actions (hover / kebab / right-click); the native swipe row exposes the
  // same reach-out via the person detail screen.
  const onMessagePerson = useCallback(
    (p: Person) => {
      Keyboard.dismiss();
      router.push({ pathname: '/message-person', params: { id: p.id } });
    },
    [router],
  );

  // Long-press: enter selection mode (if not already) and select the pressed row.
  // Drop the keyboard so it can't cover the "Merge (N)" selection bar at the
  // bottom, and record which surface started the selection. The selection state
  // itself is owned by the shared hook.
  const enterSelection = useCallback(
    (p: Person, source: SelectionSource) => {
      Keyboard.dismiss();
      setSelectionSource(source);
      enterContactSelection(p.id);
    },
    [enterContactSelection],
  );
  const enterSearchSelection = useCallback((p: Person) => enterSelection(p, 'search'), [enterSelection]);
  // Circle-card long-press: enter merge multi-select on the circle surface.
  // Moving a person to another circle stays available via swipe-to-move and the
  // person detail screen, so long-press is reserved for selecting + merging.
  const enterCircleSelection = useCallback((p: Person) => enterSelection(p, 'circle'), [enterSelection]);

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
      // The write promise is RETURNED (not voided) so the desktop board can await
      // it to render the move optimistically and roll back on a genuine failure;
      // native swipe callers keep ignoring the return, so their behavior is
      // unchanged.
      const write = setCircleQuiet(id, target);
      bumpVersionSoon();
      // AUTO-SHARE: after the move actually commits, mirror it into the shared
      // pool — contribute the contact when it lands in a shared circle, withdraw
      // it when it leaves one (see decideDragShareActions). Runs on a SEPARATE
      // chain off `write` so it never alters the returned promise the board
      // awaits for its optimistic rollback, and only after a successful write so
      // a rejected move contributes nothing. Best-effort / inert without a db.
      void Promise.resolve(write).then(
        () => {
          const map = sharedByCircleRef.current;
          const actions = decideDragShareActions({
            fromKey: from,
            toKey: target,
            sharedCircleIdForKey: (key) => map[key]?.sharedCircleId,
          });
          if (actions.contribute || actions.withdraw) void applyDragShareActions(actions, id);
        },
        () => {
          // Move failed and rolled back → leave the pool untouched.
        },
      );
      return write;
    },
    [settleSV],
  );

  useEffect(
    () => () => {
      if (settleTimer.current) clearTimeout(settleTimer.current);
    },
    [],
  );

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
    exitSelection();
  }, [searching, selectionMode, selectionSource, exitSelection]);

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

  // Cross-circle search result renderer. A searched row IS a full
  // `CircleContactCard` — the exact component the per-circle lists use — so it
  // shows the same information (name, last-contact/"Added" meta, "Updated" pill)
  // at the same card width / padding as a friend card in a circle, and the
  // card's own circle-colored avatar (tint/ink from `circleColors[person.circle]`)
  // is the retained cross-circle indicator. The swipe geometry comes from
  // `swipeOrderFor(person.circle)` (which already drops the intake "New" circle as
  // a destination) and a commit / delete feeds the exact same `onMoveCommit` /
  // `onDelete` handlers — so a move from search shows the same inline Undo strip
  // (`PendingMoveRow`) and, at the terminal circle, the same swipe-to-delete strip
  // (`PendingDeleteRow`) it would from a circle list. There's no A-Z index bar
  // over the results, so the card's reveal-active callback is a no-op here.
  const renderResult = useCallback(
    (info: ListRenderItemInfo<Person>) => {
      const person = info.item;
      const pendingDel = pendingDeletes.get(person.id);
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
      const pending = pendingMoves.get(person.id);
      if (pending) {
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
      const { orderKeys, closerKey, distantKey } = swipeOrderFor(person.circle);
      return (
        <CircleContactCard
          person={person}
          listIndex={0}
          closerKey={closerKey}
          distantKey={distantKey}
          orderKeys={orderKeys}
          pagerRef={pagerRef}
          width={W}
          edgeInset={edgeWidth}
          onOpen={onOpen}
          onMove={onMoveCommit}
          onDelete={onDelete}
          onRevealActiveChange={noopRevealActive}
          selectionMode={selectionMode && selectionSource === 'search'}
          selected={selected.has(person.id)}
          onToggle={toggleSelect}
          onLongPress={enterSearchSelection}
        />
      );
    },
    [
      W,
      edgeWidth,
      onOpen,
      onMoveCommit,
      onDelete,
      selectionMode,
      selectionSource,
      selected,
      toggleSelect,
      enterSearchSelection,
      swipeOrderFor,
      pendingMoves,
      pendingDeletes,
      undoingIds,
      cancelPendingMove,
      cancelDelete,
      holdUndoOpen,
    ],
  );

  const renderCard = useCallback(
    (
      info: ListRenderItemInfo<Person>,
      circleKey: CircleKey,
      closerKey: CircleKey | null,
      distantKey: CircleKey | null,
      orderKeys: readonly CircleKey[],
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
          orderKeys={orderKeys}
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

  // One stable renderItem per circle. The neighbour circles (closer/distant) and
  // far-swipe order come from `swipeOrderFor` (which drops the intake circle as a
  // target), so these closures never change identity across DB mutations —
  // handing each FlatList a stable renderItem so a bump doesn't force every
  // mounted cell to re-render (which is what froze the list on merge).
  const circleRenderers = useMemo(
    () =>
      ORDER.map((circleKey) => {
        const { orderKeys, closerKey, distantKey } = swipeOrderFor(circleKey);
        return (info: ListRenderItemInfo<Person>) =>
          renderCard(info, circleKey, closerKey, distantKey, orderKeys);
      }),
    [renderCard, ORDER, swipeOrderFor],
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
      orderKeys: readonly CircleKey[],
    ) => {
      const row = info.item;
      if (row.type === 'header') return <SectionHeader letter={row.letter} />;
      return renderCard(
        { item: row.person, index: info.index, separators: info.separators },
        circleKey,
        closerKey,
        distantKey,
        orderKeys,
      );
    },
    [renderCard],
  );

  // One stable renderItem per circle for the SECTIONED lists, mirroring
  // `circleRenderers` — the neighbour keys / far-swipe order come from
  // `swipeOrderFor` so identity is stable across DB bumps and the intake circle
  // is never a move target.
  const sectionedRenderers = useMemo(
    () =>
      ORDER.map((circleKey) => {
        const { orderKeys, closerKey, distantKey } = swipeOrderFor(circleKey);
        return (info: ListRenderItemInfo<SectionRow<Person>>) =>
          renderSectionRow(info, circleKey, closerKey, distantKey, orderKeys);
      }),
    [renderSectionRow, ORDER, swipeOrderFor],
  );

  // The circle the header title names, tracking the active page (replaces the
  // old page dots).
  const activeKey = ORDER[Math.min(Math.max(activePageIdx, 0), N - 1)] ?? ORDER[0];
  const activeLabel = circleMap[activeKey]?.label ?? activeKey;
  const activeColor = circleColors[activeKey]?.color ?? c.faint;
  // The intake ("New Friends") circle is a transient triage inbox, not a
  // ring you file into or reach out from. When it's the active page we hide the
  // Search field, the "+" add-contact button, the reach-out Rhythm control, and
  // the Message-all action — none of them apply to an inbox — leaving just the
  // title + the swipe-to-file contact list.
  const isIntakeActive = activeKey === INTAKE_CIRCLE_KEY;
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

  // DESKTOP WEB ONLY: replace the native horizontal swipe pager with a full-width
  // multi-column board (drag-and-drop between circles + hover / kebab / right-click
  // card actions). Guarded behind `Platform.OS === 'web'` so iOS/Android keep the
  // swipe paradigm below UNCHANGED. This sits AFTER every hook above, so the hook
  // order is identical on both platforms — only the returned tree differs. The
  // board reuses the SAME bucketing (`byCircle`/`counts`/`ORDER`), circle metadata,
  // and move/open/message/delete handlers the native pager uses, so a drop commits
  // through the exact same `onMoveCommit` repository path as a swipe. `moveOrder`
  // (real circles minus the intake "New" inbox) is the allowed drop set, so intake
  // is never a destination — matching `swipeOrderFor`.
  if (Platform.OS === 'web') {
    return (
      <>
        <CirclesBoard
          order={ORDER}
          byCircle={byCircle}
          // Family search strings per person id (family-member names +
          // relationship labels), so the board's search overlay can surface a
          // friend by a family member's name or a relationship word — the SAME
          // fields the native cross-circle `results` search folds in.
          familyByPerson={familyByPerson}
          counts={counts}
          cadenceDays={cadenceDays}
          circleColors={circleColors}
          moveTargets={moveOrder}
          colors={c}
          isDark={isDark}
          displayName={displayName}
          // Within-circle member sort — the board renders the control and
          // reflects the active field/direction; the actual reorder already
          // happened in `byCircle` (shared with the native pager), so the board
          // stays a pure presentation surface. `selectSortField` toggles /
          // switches + persists exactly as on native.
          sort={circleSort}
          onSelectSortField={selectSortField}
          // The fixed "You" column's single, pinned occupant + its empty-state
          // setup affordance. `selfPerson` is filtered out of the real circle
          // columns by the board so it only appears once (in "You"); tapping it
          // opens `/person/[id]` through the SAME `onOpen` below. With nobody
          // designated the column opens the Profile designate flow instead.
          selfPerson={selfPerson}
          onOpenSelfSetup={() => router.push('/profile')}
          onMove={onMoveCommit}
          onOpen={onOpen}
          onOpenMessageHit={onOpenMessageHit}
          onMessage={onMessagePerson}
          onDelete={onDelete}
          // Per-column header controls reuse the SAME destinations the native
          // header uses: the tappable rhythm label opens the RhythmPicker
          // (rendered below as a web Popover) and "Message all" pushes the
          // `/message-circle` SidePanel scoped to the circle. "+ Friend" is a
          // GLOBAL action (beside the search box), so it pushes the `/new-contact`
          // Dialog with NO circle — landing in the default (Network) destination.
          onOpenRhythm={(key) => setRhythmKey(key)}
          onMessageCircle={(key) =>
            router.push({ pathname: '/message-circle', params: { circle: key } })
          }
          // Share-circle entry point — the SHARED (pooled) circles feature.
          // Passed ONLY when the relay is configured, so the header kebab's
          // "Share circle" item stays hidden until the feature is live.
          onShare={
            isSharedCircleRelayConfigured()
              ? (key, label) =>
                  router.push({ pathname: '/share-circle', params: { circle: key, label } })
              : undefined
          }
          // Per-column "Shared with …" indicator data + its tap target (the
          // pooled detail view). Resolved above from the shared-circle mapping;
          // an unshared circle simply has no entry and shows no indicator.
          sharedByCircle={sharedByCircle}
          onOpenSharedCircle={(id) =>
            router.push({ pathname: '/shared-circle/[id]', params: { id } })
          }
          onNewContact={() => router.push('/new-contact')}
          // The empty-board sample demo's "Next, add your contacts." success button
          // hands off to adding real contacts — see openAddContacts (desktop shell
          // Connect & Sync overlay on web, RN connect-sources screen on native).
          onAddContacts={() => openAddContacts(router)}
          // "+ Circle" is a GLOBAL board action (beside search / "+ Friend"),
          // opening the SAME `/new-circle` Dialog the native manage-circles
          // surface uses. On success the screen reloads its circles and the new
          // column appears.
          onNewCircle={() => router.push('/new-circle')}
        />
        <RhythmPicker
          visible={rhythmKey !== null}
          circleKey={rhythmKey ?? undefined}
          label={rhythmKey ? circleMap[rhythmKey]?.label : undefined}
          color={rhythmKey ? circleColors[rhythmKey]?.color : undefined}
          currentDays={rhythmKey ? (cadenceDays[rhythmKey] ?? 0) : 0}
          onClose={() => setRhythmKey(null)}
        />
      </>
    );
  }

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
      {/* Top matter: the circle title/bullseye and the active circle's cadence +
          Message-all row. Kept mounted in BOTH the browsing and searching views,
          so entering a query never drops the header/chrome above the search field
          — only the region BELOW the search (the pager vs. the results list)
          swaps. Rendered ABOVE the (always-mounted) search field so the search bar
          sits directly below the cadence row. */}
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

          <Eyebrow>Friend</Eyebrow>
          <Display style={styles.headline}>Circles</Display>
        </View>
      </GestureDetector>

      {/* Active circle's cadence + Message-all, lifted out of the pager so it
          stays put while pages slide and sits directly above the search field.
          Driven by the active page (`activeKey`) so it stays a single row, never
          duplicated per pager page. Hidden on the intake ("New and Updated")
          page — an inbox has no reach-out rhythm or Message-all. */}
      {!isIntakeActive ? (
        <View style={styles.pageHeader}>
          <Pressable
            onPress={() => setRhythmKey(activeKey)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={
              (cadenceDays[activeKey] ?? 0) > 0
                ? `Change reach-out rhythm for ${activeLabel}, currently every ${cadenceDaysLabel(cadenceDays[activeKey])}`
                : `Change reach-out rhythm for ${activeLabel}`
            }
            style={styles.pageCadenceBtn}>
            {(cadenceDays[activeKey] ?? 0) > 0 ? (
              <View style={styles.pageCadenceRow}>
                <BellIcon size={13} color={c.accent} />
                <Muted style={styles.pageCadence}>{cadenceDaysLabel(cadenceDays[activeKey])}</Muted>
              </View>
            ) : (
              <Muted style={styles.pageCadence}>No Rhythm</Muted>
            )}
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
          {/* "+ New" add-contact action, rendered as a text button (styled like
              "Message all") as the right-most action in the header, immediately
              to the RIGHT of "Message all". Always visible here on non-intake
              pages — it no longer lives beside the search field, so there's no
              hide-while-typing coupling. */}
          <Pressable
            onPress={() => {
              Keyboard.dismiss();
              router.push('/new-contact');
            }}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="New contact"
            style={styles.messageAllBtn}>
            <Text style={styles.messageAllText}>+ New</Text>
          </Pressable>
        </View>
      ) : null}
      {/* The intake ("New Friends") page hides both the cadence/Message-all row
          AND the search/add row, so its list would otherwise hug the title. Add
          back a little breathing room between the header and the first card —
          only on the intake page (the other pages get their gap from the search
          row's marginBottom). */}
      {isIntakeActive ? <View style={styles.intakeHeaderGap} /> : null}

      {/* Cross-circle search — a SINGLE global control kept mounted in both the
          browsing and searching views (a stable sibling), so typing (which flips
          `searching`) never remounts the field or drops keyboard focus. The field
          now spans the full row width, centered with symmetric horizontal margins
          ("+ New" moved up into the header). Hidden on the intake ("New Friends")
          page: you don't search-from or add-into an inbox, you file its contacts
          out. */}
      {!isIntakeActive ? (
        <View style={[styles.searchWrap, { paddingHorizontal: edgeWidth }]}>
          <View style={[styles.search, isDark ? styles.searchDark : null]}>
            <Text style={styles.searchIcon}>⌕</Text>
            <TextInput
              ref={searchInputRef}
              value={query}
              onChangeText={setQuery}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              placeholder="Search all Contacts"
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
        </View>
      ) : null}

      {/* Within-circle sort control (A–Z / Last contacted). Applies to the cards
          in every circle list; hidden on the intake inbox and while searching
          (search results have their own relevance order). Tapping the active
          field flips its direction (arrow shows which way); tapping the other
          switches to it. */}
      {!isIntakeActive && !searching ? (
        <View style={[styles.sortRow, { paddingHorizontal: edgeWidth }]}>
          <Muted style={styles.sortLabel}>Sort</Muted>
          <SortChip
            label="A–Z"
            active={circleSort.field === 'name'}
            direction={circleSort.direction}
            activeColor={activeColor}
            styles={styles}
            onPress={() => selectSortField('name')}
          />
          <SortChip
            label="Last contacted"
            active={circleSort.field === 'recent'}
            direction={circleSort.direction}
            activeColor={activeColor}
            styles={styles}
            onPress={() => selectSortField('recent')}
          />
        </View>
      ) : null}

      {searching ? (
        <FlatList
          style={styles.results}
          data={results}
          extraData={
            selectionMode || pendingMoves.size > 0 || pendingDeletes.size > 0
              ? { selected, pendingMoves, pendingDeletes }
              : null
          }
          keyExtractor={(p) =>
            pendingDeletes.has(p.id)
              ? `del:${p.id}`
              : pendingMoves.has(p.id)
                ? `pending:${p.id}`
                : p.id
          }
          renderItem={renderResult}
          // Search rows are now full `CircleContactCard`s (and their confirm
          // strips) — all a uniform `ROW_HEIGHT` — so the same fixed-height fast
          // layout the per-circle lists use applies here unconditionally.
          getItemLayout={getItemLayout}
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={9}
          // Off so a scrolled-in row keeps its native view (and its swipe-to-move
          // gesture) attached for hit-testing — clipping would drop the handler,
          // exactly as the per-circle lists document. windowSize bounds mounted
          // rows for large result sets.
          removeClippedSubviews={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          // Match the per-circle lists' horizontal inset (the edge-swipe gutter)
          // so a search result is the SAME width as a friend card in a circle.
          contentContainerStyle={{ paddingHorizontal: edgeWidth, paddingBottom: Spacing.xl }}
          ListEmptyComponent={
            <Muted style={styles.noMatch}>No matches for “{query.trim()}”.</Muted>
          }
        />
      ) : (
      <View style={styles.pagerContainer}>
        <View style={styles.watermark} pointerEvents="none">
          <CirclesWatermark />
        </View>
        {/* Decorative vertical grabbers on BOTH column edges, centered over the
            list area, hinting the whole circle/column can be swiped left/right
            to move between circles. Rendered BEFORE the pager row and given a
            LOWER z-index than it, so a card swiping horizontally into the gutter
            composites over (occludes) the grabber instead of the grabber sitting
            on top of the moving card. At rest the cards are inset by `edgeWidth`,
            so the gutter is empty and the grabbers stay visible at the edges.
            `pointerEvents="none"` so they don't steal the paging swipe or a card
            tap. Purely decorative — hidden from screen readers. */}
        <View
          style={[styles.columnGrabber, styles.columnGrabberLeft, { width: edgeWidth }]}
          pointerEvents="none">
          <SwipeGrabber />
        </View>
        <View
          style={[styles.columnGrabber, styles.columnGrabberRight, { width: edgeWidth }]}
          pointerEvents="none">
          <SwipeGrabber />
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
                      edgeInset={edgeWidth}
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
        <ContactSelectionBar
          count={selected.size}
          onCancel={exitSelection}
          onDelete={() => deleteSelectedContacts(people)}
          onMerge={mergeSelected}
          bottom={TAB_BAR_CLEARANCE}
        />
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

/** Sort/section key source for the A-Z scroller: a person's stored name. */
const getPersonName = (p: Person) => p.name;

/**
 * One chip in the native within-circle sort control. Shows a directional arrow
 * (↑ asc / ↓ desc) only while ACTIVE, tinted the active circle's color, so the
 * current field and direction read at a glance. Tapping the active chip flips
 * the direction; tapping the other switches fields (handled by the parent).
 */
function SortChip({
  label,
  active,
  direction,
  activeColor,
  styles,
  onPress,
}: {
  label: string;
  active: boolean;
  direction: SortDirection;
  activeColor: string;
  styles: ReturnType<typeof makeStyles>;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      accessibilityLabel={
        active
          ? `Sort by ${label}, ${direction === 'asc' ? 'ascending' : 'descending'} (tap to reverse)`
          : `Sort by ${label}`
      }
      style={[styles.sortChip, active ? [styles.sortChipActive, { borderColor: activeColor }] : null]}>
      <Text
        style={[styles.sortChipText, active ? [styles.sortChipTextActive, { color: activeColor }] : null]}>
        {active ? `${label} ${sortDirectionArrow(direction)}` : label}
      </Text>
    </Pressable>
  );
}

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
 * The Network channel filter chip row. Multi-select chips (Email / Phone /
 * Calendar); an active chip fills with the circle accent. Selecting more chips
 * narrows to people who have EVERY selected channel (intersection). Tapping an
 * active chip off deselects it, and clearing every chip restores the default A-Z
 * view. Rendered only on the Network page, under the page header.
 *
 * `edgeInset` is the same edge-swipe gutter (`edgeSwipeWidth(W)`) the search
 * field and contact cards inset by, applied here as the row's horizontal padding
 * so the chip row's LEFT edge lines up exactly with them.
 */
const ConnectorFilterRow = memo(function ConnectorFilterRow({
  selected,
  onToggle,
  accent,
  edgeInset,
}: {
  selected: ReadonlySet<Connector>;
  onToggle: (connector: Connector) => void;
  accent: string;
  edgeInset: number;
}) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  return (
    <View style={[styles.filterRow, { paddingHorizontal: edgeInset }]}>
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
    const remaining = pendingHoldRemaining(del.committedAt, CONTACT_DELETE_HOLD_MS);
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
  const isDark = useIsDark();
  const circleColors = useCircleColors();
  const displayName = useDisplayName();
  // Bind this card's delete to the shared gesture's surface-agnostic callback.
  // Memoised on the same inputs the old inline gesture closed over, so the pan
  // rebuilds exactly when it used to (person identity / handler changes).
  const handleCardDelete = useCallback(() => onDelete(person), [onDelete, person]);

  // Overdue-rhythm signal: when this person is past their circle's cadence
  // interval (reusing the SAME `isPersonOverdue` the rhythm engine uses), fill
  // the card with a SOLID tint of THAT circle's ring color (`circleColors`).
  // `overdueCardTint` bakes the ring color over the base surface into an opaque
  // shade (mode-aware) so it reads as a real filled color — not a translucent
  // wash — while keeping text/avatar contrast correct in light AND dark mode.
  // Non-overdue cards get no tint (undefined) and keep their normal surface.
  const overdueTint = isPersonOverdue(person)
    ? overdueCardTint(circleColors[person.circle]?.color ?? c.faint, c.surface, isDark)
    : undefined;

  // The horizontal swipe-to-move gesture, reveal targets, and animated styles all
  // come from the shared `useCircleSwipeMove` hook (also driving the Insights
  // birthdays rows) so both surfaces share ONE gesture implementation. Circles
  // opts into the terminal-circle delete and blocks the pager while dragging.
  const {
    pan,
    isTerminal: isNetwork,
    distantRevealKey,
    closerRevealKey,
    cardStyle,
    distantHintStyle,
    closerHintStyle,
  } = useCircleSwipeMove({
    id: person.id,
    name: person.name,
    fromCircle: person.circle,
    orderKeys,
    closerKey,
    distantKey,
    width,
    listIndex,
    enabled: !selectionMode,
    pagerRef,
    allowTerminalDelete: true,
    onMove,
    onDelete: handleCardDelete,
    onRevealActiveChange,
  });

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
        <Animated.View
          style={[
            styles.card,
            // Light mode only: the cream page bg and near-white card surface sit
            // almost on top of each other, so lift the card with a stronger
            // border + soft shadow. Dark mode already has clear surface/bg
            // contrast and shadows read as noise there, so it's left untouched.
            !isDark && styles.cardLight,
            overdueTint ? { backgroundColor: overdueTint } : null,
            selectionMode && selected && styles.cardSelected,
            cardStyle,
          ]}>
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
            {/* Derived purely from `infoUpdatedAt` (see `recentlyUpdated`): a small
                pill marking a contact who just completed an info request, shown in
                their real circle. Rendered as the row's trailing item pinned to the
                card's TOP-RIGHT (`alignSelf: flex-start`); because `cardText` keeps
                `flex: 1`, the name reserves its own space and ellipsizes to the LEFT
                of the badge — it can never overlap or be truncated by the badge.
                Clears itself once the 7-day recency window lapses — no extra state,
                and no reserved slot when absent. */}
            {person.recentlyUpdated ? (
              <View style={styles.updatedBadge}>
                <Text style={styles.updatedBadgeText}>Updated</Text>
              </View>
            ) : null}
            {/* Decorative right-edge grabber hinting the card itself can be
                swiped to move it between circles. In-flow as the row's trailing
                item so it reserves its own space (name ellipsizes before it) and
                never overlaps content; `pointerEvents="none"` keeps the swipe
                gesture / tap untouched. */}
            <SwipeGrabber style={styles.cardGrabber} />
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
  a.person.recentlyUpdated === b.person.recentlyUpdated &&
  a.person.lastContactDays === b.person.lastContactDays &&
  a.person.lastContactAt === b.person.lastContactAt &&
  // `intervalDays` + `cadence` drive the overdue-tint (isPersonOverdue), so a
  // cadence/interval change must re-render the card to add/drop the tint.
  a.person.intervalDays === b.person.intervalDays &&
  a.person.cadence === b.person.cadence &&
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
      // The search field is the row's only child and spans the full width. Its
      // horizontal inset is applied inline as `edgeWidth` (the edge-swipe gutter,
      // `edgeSwipeWidth(W)`) — the SAME inset the contact list/cards use below —
      // so the field's left/right edges line up exactly with the friend cards and
      // it reads as one card-width control.
      marginBottom: Spacing.md,
    },
    // `flex: 1` makes the field fill the full row width within the symmetric
    // `searchWrap` margins, so it reads as a single centered, full-width control.
    search: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
      paddingHorizontal: Spacing.md,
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
    searchIcon: {
      fontSize: 24,
      lineHeight: 26,
      color: c.faint,
    },
    searchPlaceholder: {
      color: c.faintest,
    },
    // Taller field with slightly larger type — a more comfortable tap target and
    // a visual match for the enlarged add button.
    searchInput: {
      flex: 1,
      paddingVertical: 14,
      fontSize: 16,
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
    // Static tab headline (Eyebrow "Friend" + Display "Circles"), matching the
    // other tabs' header so the title font/size lines up across tabs.
    headline: {
      marginTop: 2,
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
      // Above the decorative column-edge grabbers (zIndex 0) so a card swiping
      // into the gutter composites OVER them instead of the grabbers painting on
      // top of the moving card. Still below the edge hit strips (zIndex 2).
      zIndex: 1,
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
    // Header→first-card breathing room on the intake ("New Friends") page, which
    // hides both the cadence and search rows that separate them on other pages.
    intakeHeaderGap: {
      height: Spacing.lg,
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
    pageCadenceRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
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
    // Within-circle sort control row, sitting below the search field. Its
    // horizontal inset matches the search field / cards (`edgeWidth`, applied
    // inline) so it lines up with them.
    sortRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginBottom: Spacing.md,
    },
    sortLabel: {
      fontSize: 12.5,
      fontWeight: '600',
    },
    sortChip: {
      paddingVertical: 5,
      paddingHorizontal: 12,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    // Active chip: tinted fill + the active circle color as the border (applied
    // inline in `SortChip`) so the current sort field stands out.
    sortChipActive: {
      backgroundColor: c.surfaceAlt,
    },
    sortChipText: {
      fontSize: 12.5,
      fontWeight: '600',
      color: c.inkSecondary,
    },
    sortChipTextActive: {
      fontWeight: '700',
    },
    // Network-only connector filter chip row, under the page header. Its
    // horizontal padding is applied inline as `edgeInset` (the edge-swipe
    // gutter) so the row's LEFT edge lines up exactly with the search field and
    // the contact cards, which inset by the same width. Height ~= FILTER_ROW_HEIGHT.
    filterRow: {
      flexDirection: 'row',
      gap: 8,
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
    // Decorative column-edge grabber holders: full-height gutter columns that
    // center their `SwipeGrabber` vertically at the left/right edge of the
    // visible circle column. Kept at the BOTTOM of the pager stack (zIndex 0,
    // below `pagerRow`'s zIndex 1) so a card sliding into the gutter covers them,
    // and pointerEvents-less so they only paint.
    columnGrabber: {
      position: 'absolute',
      top: 0,
      bottom: 0,
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 0,
    },
    columnGrabberLeft: {
      left: 0,
    },
    columnGrabberRight: {
      right: 0,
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
    // Light-mode lift: stronger border + a soft drop shadow so the near-white
    // card separates cleanly from the cream/white page background (where the
    // surface token alone is nearly indistinguishable from `bg`). Applied only
    // in light mode; dark mode keeps the flat `card` look (its surface/bg
    // contrast is already fine and shadows would just muddy it). Shares the
    // `lightCardLift` token so this card matches Today/Insights/Settings.
    cardLight: lightCardLift(c),
    // Trailing decorative grabber inside the card — a touch shorter than the
    // default so it sits comfortably within the card's height, nudged off the
    // content with a small left margin.
    cardGrabber: {
      height: 22,
      marginLeft: Spacing.sm,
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
    // Small "Updated" pill on a contact who just completed an info request, shown
    // in their home circle. Sits in the card's top-right corner as the row's
    // trailing item: `alignSelf: flex-start` pins it to the top of the (centered)
    // row, and `marginTop` nudges it off the top border. Accent wash + accent ink
    // so it reads as a gentle status marker, not an alert.
    updatedBadge: {
      alignSelf: 'flex-start',
      marginTop: 8,
      paddingHorizontal: Spacing.sm,
      paddingVertical: 2,
      borderRadius: Radius.pill,
      backgroundColor: c.accentWash,
    },
    updatedBadgeText: {
      fontSize: 10.5,
      fontWeight: '700',
      letterSpacing: 0.3,
      color: c.accent,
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
