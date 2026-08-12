import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  type FlatListProps,
  InteractionManager,
  Keyboard,
  type ListRenderItemInfo,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  type TextInputProps,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  Gesture,
  GestureDetector,
  type GestureType,
} from 'react-native-gesture-handler';
import Animated, {
  LinearTransition,
  runOnJS,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ShareCircleView } from '@/app/share-circle';
import { AlphabetIndexBar } from '@/components/AlphabetIndexBar';
import { Avatar } from '@/components/Avatar';
import { BellIcon } from '@/components/BellIcon';
import { CirclesBoard } from '@/components/CirclesBoard';
import { CircleSortMenu } from '@/components/CircleSortMenu';
import { CirclesTour } from '@/components/CirclesTour';
import { ContactSelectionBar } from '@/components/ContactSelectionBar';
import { requestOpenConnectSync } from '@/components/DesktopNavBridge';
import { RhythmPicker } from '@/components/RhythmPicker';
import { CirclesDiagram } from '@/components/CirclesDiagram';
import { CirclesWatermark } from '@/components/CirclesWatermark';
import { SwipeGrabber } from '@/components/SwipeGrabber';
import { Body, Muted, Title } from '@/components/Text';
import {
  type CircleKey,
  Fonts,
  lightCardLift,
  type Palette,
  Radius,
  Spacing,
} from '@/constants/theme';
import {
  deleteGroupCircle,
  getSettingSync,
  removePersonFromGroupCircle,
  renameGroupCircle,
  setCircleQuiet,
  setSetting,
} from '@/data/repository';
import { bumpVersionSoon } from '@/data/store';
import { useCircleSwipeMove } from '@/hooks/use-circle-swipe-move';
import { advanceTourToSettings, resetTourPhase, useTourPhase } from '@/hooks/use-circles-tour-phase';
import {
  CONTACT_DELETE_HOLD_MS,
  useContactSelection,
  type PendingDelete,
} from '@/hooks/use-contact-selection';
import { useCadenceDays, usePeople } from '@/hooks/use-dunbar-data';
import { useGroupCircles } from '@/hooks/use-group-circles';
import { useDisplayName } from '@/hooks/use-name-order';
import { useSelfPersonId } from '@/hooks/use-self-person';
import { useSharedCircleIndicators } from '@/hooks/use-shared-circle-indicators';
import { type PooledContribution, useSharedCircleRosters } from '@/hooks/use-shared-circle-rosters';
import { showSuccessToast } from '@/hooks/use-success-toast';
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
  addedLabelTimestamp,
  INTAKE_CIRCLE_KEY,
  mixHex,
  overdueCardTint,
  sameCircleOrder,
  TERMINAL_CIRCLE_KEY,
  visibleCircleOrder,
  withAlpha,
} from '@/lib/circles';
import {
  type CircleSort,
  type CircleSortField,
  circleSortLabel,
  cycleCircleSort,
  isDefaultCircleSort,
  parseCircleSort,
  serializeCircleSort,
  sortCircleMembers,
  sortDirectionArrow,
} from '@/lib/circle-member-sort';
import { createCircleSortCache, sortCircleMembersCached } from '@/lib/circle-sort-cache';
import { readActiveCircle, writeActiveCircle } from '@/lib/active-circle-memory';
import { CIRCLES_TOUR_FLAG_KEY, shouldRunCirclesTour } from '@/lib/circles-tour';
import { isSharedCircleRelayConfigured } from '@/lib/config';
import { applyDragShareActions, decideDragShareActions } from '@/lib/shared-circles/auto-share';
import { evictSharedContribution } from '@/lib/shared-circles/evictions';
import {
  buildPooledDisplayPerson,
  dedupePooledContributions,
  isPooledCardId,
} from '@/lib/shared-circles/pooled-display';
import { cadenceDaysLabel, relativeDayLabel } from '@/lib/format';
import { DEFAULT_YOU_DOCK_KEY } from '@/lib/circle-column-groups';
import { buildSelfProfilePerson, SELF_PROFILE_PERSON_ID } from '@/lib/self-profile-person';
import { resolveProfileAvatarUri } from '@/lib/profile-avatar';
import { isPersonOverdue } from '@/lib/rhythm';
import {
  CONNECTORS,
  filterAndRankByConnector,
  selectedConnectorLabels,
  type Connector,
} from '@/lib/network-filter';
import { edgeSwipeWidth, pageFromOffset } from '@/lib/pager';
import {
  pendingHoldRemaining,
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
import {
  UNDO_DEBUG,
  noteCommit,
  noteEvent,
  notePerf,
  noteRevealTouch,
  noteScreenMount,
  noteTap,
} from '@/lib/undo-debug';
import type { Person } from '@/data/types';

// ─────────────────────────────────────────────────────────────────────────────
// TEMPORARY: Circles "Undo" diagnostic — now ROUTED INTO THE SHARED BUFFER.
//
// The buffer + counters live in `@/lib/undo-debug`, which the data layer
// (repository circle writes) and the UI both feed. The on-screen HUD has been
// removed; that shared buffer is now streamed to a laptop log server over the LAN
// (see `@/lib/undo-debug` + `scripts/debug-log-server.mjs`). The `undoDebug*`
// wrappers below are thin delegators so the existing
// call-sites (in `useUndoSwipe` / `makePagerPan` / `cancelPendingMove` /
// `PendingMoveRow` / `CircleContactCard` / the FlatLists' `onScrollBeginDrag`)
// are unchanged. Still NON-BEHAVIORAL: every helper is a pure side effect (a
// counter bump + a log push) that never claims a touch responder. Flip
// `UNDO_DEBUG` in `@/lib/undo-debug` to disable the whole diagnostic.
// ─────────────────────────────────────────────────────────────────────────────
const CIRCLES_UNDO_DEBUG = UNDO_DEBUG;

/** Push a freeform line into the shared ring buffer (gesture-arena traces). */
function undoDebugLog(line: string): void {
  noteEvent(line);
}
/** PendingMoveRow mounted → the strip carrying the ONLY real undo handler. */
function undoDebugNoteRowMount(id: string): void {
  noteRowMount(id);
}
/** Raw RN touchStart on the real confirm strip → proves the OS touch arrived. */
function undoDebugNoteTouch(): void {
  noteStripTouch();
}
/** The undo handler (`cancelPendingMove`) actually entered. */
function undoDebugNoteTap(): void {
  noteTap();
}
/** `onMoveCommit` entered — the swipe-move committed (copy path flagged). */
function undoDebugNoteCommit(id: string, to: string, caseB: boolean): void {
  noteCommit(id, to, caseB);
}
/** Raw RN touchStart on a `CircleContactCard` reveal band (decorative Undo). */
function undoDebugNoteRevealTouch(): void {
  noteRevealTouch();
}
/** Stable JS callback for FlatList `onScrollBeginDrag` (a vertical scroll won). */
function undoDebugScrollBegin(): void {
  noteEvent('LIST scroll begin');
}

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

// A `TextInput` whose `text` prop can be driven straight from a Reanimated shared
// value on the UI thread (the classic `ReText` trick, without the redash dep). The
// header circle name uses this so it updates in lockstep with the ring/slide — both
// UI-thread — instead of lagging behind them via a `runOnJS` React re-render when the
// JS thread is saturated (e.g. during a foreground sync). Non-editable and hidden
// from a11y; the visible heading role/label lives on the wrapping View (see below).
const AnimatedTextInput = Animated.createAnimatedComponent(TextInput);

/**
 * Settings key persisting the user's chosen within-circle member sort across
 * app sessions (same lightweight `getSettingSync`/`setSetting` mechanism the
 * theme + circle-theme prefs use). Value is `serializeCircleSort` (e.g.
 * "name:asc" / "recent:desc"); absent/malformed falls back to the default
 * (name ascending — today's untouched order).
 */
const CIRCLE_SORT_KEY = 'circle_member_sort';

/**
 * How long to wait after the active ring settles before remembering it (see
 * `@/lib/active-circle-memory`). Debounced rather than written on every settle so a fast
 * back-and-forth swipe across a page boundary — which can flip the rounded `reportedPage`
 * several times in quick succession — doesn't hammer storage; only the final resting ring
 * is persisted. A pending write is flushed on unmount so backgrounding the app right after
 * a swipe still remembers where you were.
 */
const ACTIVE_CIRCLE_PERSIST_DEBOUNCE_MS = 400;

/** How long the source-circle confirm strip stays fully visible before dissolving. */
const PENDING_MOVE_HOLD_MS = 1400;
/** Fade + height collapse duration for the pending-move confirm strip. */
const PENDING_MOVE_FADE_MS = 350;
/**
 * Hard upper bound on how long the deferred Undo revert WRITE may wait after the
 * tap. The visible undo is now OPTIMISTIC (the card snaps back on the tap frame),
 * so this only bounds the DB `setCircleQuiet` revert, not the paint.
 * `InteractionManager.runAfterInteractions` is the FAST path (fires the instant
 * interaction handles are idle), but it only runs once EVERY handle has cleared —
 * a still-settling swipe/undo Reanimated animation, an active pan, or a
 * foreground pair/sync can hold a handle and STARVE the callback until the next
 * interaction (the user's second tap) flushes the queue. That starvation is the
 * reported "press Undo twice" bug. This timer races `runAfterInteractions` so the
 * revert always lands on the FIRST tap within a bounded time. ~2 frames: short
 * enough that the persisted revert lands promptly behind the optimistic snap-back.
 */
const UNDO_WRITE_FALLBACK_MS = 32;
/**
 * Stable empty default for a circle's `sharedTargetKeys` (see `onMoveCommit` /
 * `useCircleSwipeMove`) — a module-level frozen constant so cards in non-shared
 * contexts don't get a fresh `[]` each render (which would churn the gesture).
 */
const EMPTY_SHARED_TARGETS: readonly CircleKey[] = [];
/**
 * Stable empty defaults for the pooled-display computation below (see
 * `pooledByCircle`) — module-level frozen constants so an unshared circle's
 * "no pooled contributions" case doesn't allocate a fresh array every render.
 */
const EMPTY_POOLED_PEOPLE: readonly Person[] = [];
const EMPTY_ROSTER: readonly PooledContribution[] = [];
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

/**
 * Pick a legible text ink (near-white or near-black) for text painted ON TOP of
 * a solid `#rrggbb` fill, by the fill's perceived luminance. Used by the
 * shared-circle header badge, whose fill is a saturated tone of the active
 * circle color — light rings (e.g. sandy yellow) need dark ink, dark rings
 * (e.g. deep blue) need white. Falls back to white for unparseable input.
 */
function readableInkOn(hex: string): string {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return '#ffffff';
  const n = parseInt(m[1]!, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  // Perceived (sRGB-weighted) luminance, 0..1; a light fill (>0.6) reads better
  // with dark ink, a dark fill with white.
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.6 ? '#1b1b1b' : '#ffffff';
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

export default function Circles() {
  // OPT OUT OF THE REACT COMPILER for this screen. `app.json` enables
  // `experiments.reactCompiler`, and on device the compiler memoized the pager's
  // list-render JSX so it only recomputed when `people` (the external `usePeople`
  // store) changed — i.e. on a DB reload. That FROZE the optimistic Undo: tapping
  // Undo updates local `pendingMoves` / `revertedCircles` state (dropping the
  // strip, snapping the card back), but the compiler-memoized board did NOT
  // re-render until the deferred `setCircleQuiet` write + `listPeople` reload
  // finally changed `people` — so the strip lingered and the card didn't return
  // until the write landed (exactly the on-device report; Jest never caught it
  // because jest-expo runs babel-preset-expo WITHOUT the compiler). This screen is
  // already hand-memoized throughout (`byCircle`, `visiblePeople`,
  // `circleRenderers`, `sectionedByKey`, …), so opting out costs no meaningful
  // perf while restoring correct state-driven re-renders. Same class of
  // compiler-freeze bug previously hit the diagnostic HUD and the header label.
  'use no memo';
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

  // First-commit stamp for the tab-press → screen-mount span (diagnostic only).
  // Circles is the cold-start default tab, so its `+<delta>ms` is usually `+-1ms`
  // (no preceding press) — the number to watch is `PERF computePeople` /
  // `PERF bucketing` below, which own the JS thread while this screen mounts.
  useEffect(() => {
    noteScreenMount('circles');
  }, []);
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
  // Photo for the pinned native "You" card. Reuses the EXACT resolution the
  // Profile editor's top avatar uses (`resolveProfileAvatarUri` in
  // `@/app/profile`): prefer the user's own `user_profile_image`, and only when
  // it isn't loadable on this platform fall back to the designated self person's
  // sync-surviving `photoUri` — so the card shows the right photo/initials.
  const youAvatarUri = useMemo(
    () => (selfPerson ? resolveProfileAvatarUri(userProfile.image, selfPerson.photoUri) : undefined),
    [selfPerson, userProfile.image],
  );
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

  // OPTIMISTIC UNDO: circle overrides for moves whose Undo was tapped, keyed by
  // person id → `{ from, to }` (the origin ring to snap back to, and the moved-to
  // ring the DB still shows until the deferred revert lands). Applied over
  // `people` in `visiblePeople` so the card returns to its origin circle on the
  // SAME tap frame — before the `setCircleQuiet` revert write + `listPeople`
  // reload land. Deliberately SELF-INERTING: an override is honoured ONLY while
  // the loaded person is still in `to` (the un-reverted state); the instant the
  // reload reflects `from` — or ANY other later, genuine circle change — the
  // override no longer matches and is ignored, so it can never mask a subsequent
  // move. Dead entries are swept on the next undo and dropped on a fresh commit.
  const [revertedCircles, setRevertedCircles] = useState<
    Map<string, { from: CircleKey; to: CircleKey }>
  >(() => new Map());
  // Re-entrancy guard: person ids whose Undo has already been initiated for the
  // CURRENT pending move. A second tap on the same strip is a no-op (the revert
  // write must run at most once per move). Reset when a NEW move commits for that
  // id (see `onMoveCommit`), so a fresh swipe is undoable again. Held in a ref so
  // the guard is consulted/updated synchronously within the tap, independent of
  // React's render/commit cycle.
  const undoInitiatedRef = useRef<Set<string>>(new Set());

  // The circle whose reach-out rhythm popup is open (tapped from a page's
  // "Every X days" label). Null when closed.
  const [rhythmKey, setRhythmKey] = useState<CircleKey | null>(null);

  // The circle being SHARED via the in-view slide-out (desktop-web only). Null
  // when closed. Opening this (from the header kebab's "Share circle") renders
  // `ShareCircleView` in a SidePanel over the board — no navigation — so closing
  // just clears this state and returns to the board.
  const [shareTarget, setShareTarget] = useState<{ circle: CircleKey; label: string } | null>(null);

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
  // The native "Sort" control opens a bottom-sheet menu instead of cycling on
  // each tap. Picking the ACTIVE field reverses its direction (menu stays open so
  // the arrow flip is visible); picking another switches fields and closes.
  const [sortMenuVisible, setSortMenuVisible] = useState(false);
  const handleSortSelect = useCallback(
    (field: CircleSortField) => {
      const switching = field !== circleSort.field;
      selectSortField(field);
      if (switching) setSortMenuVisible(false);
    },
    [circleSort.field, selectSortField],
  );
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
  // Leaving the Circles tab must drop the keyboard so it can't linger over the
  // next tab (the tabs stay mounted). Dismiss on screen blur (the effect
  // cleanup); nothing runs on focus, so nothing is interrupted.
  useFocusEffect(
    useCallback(() => {
      return () => {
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
  // Network swipe-delete that the DB hide hasn't dropped yet, THEN with each
  // just-undone move's circle snapped back to its origin (`revertedCircles`) so
  // the card returns to its original ring instantly — before the deferred revert
  // write + reload land. The override is honoured ONLY while the person is still
  // in `to` (the un-reverted state), so once the reload reflects `from` (or any
  // later genuine change) it stops matching and is ignored. Every downstream view
  // (per-circle lists, the header count, cross-circle search) reads this so both
  // effects apply everywhere at once, instantly.
  const visiblePeople = useMemo(() => {
    const base = removedIds.size ? people.filter((p) => !removedIds.has(p.id)) : people;
    if (revertedCircles.size === 0) return base;
    return base.map((p) => {
      const ov = revertedCircles.get(p.id);
      return ov && p.circle === ov.to ? { ...p, circle: ov.from } : p;
    });
  }, [people, removedIds, revertedCircles]);

  // Latest people list, read without re-binding closures — used to sweep dead
  // optimistic revert overrides (their person already left `to`) inside the undo
  // handler, so the map stays bounded without a setState-in-effect.
  const peopleRef = useRef(people);
  useEffect(() => {
    peopleRef.current = people;
  }, [people]);

  // Per-circle sorted-order cache backing the `byCircle` memo below. The board
  // re-buckets on EVERY store change; without this, a flat-rendered circle
  // re-ran an O(n log n) Intl sort of all its members each pass — >1.1s on the
  // JS thread for the ~8,300-person Network ring under a non-default sort
  // (`PERF bucketing`), which starved the Undo tap and delayed screen mounts.
  // `sortCircleMembersCached` reuses the previous order and folds in only the
  // changed rows (a single swipe/undo → one binary insert), so a recompute is
  // O(n) cheap linear + O(changed·log n) Intl. Held in a ref so it survives
  // across memo recomputes; keyed by circle key (bounded by the registry).
  const sortCacheRef = useRef(createCircleSortCache<Person>());

  // Id of the person pinned in the "You" card, excluded from the circle card
  // lists below so a designated self person never also renders as a friend card
  // in their ring. Null for the synthetic profile-backed self (no imported row
  // to duplicate). Primitive so the bucketing memo only re-runs when it changes.
  const selfBucketId = selfPerson?.id ?? null;

  // Single pass: bucket everyone by circle so we don't refilter per page.
  // Pending moves already live in `to` via `people`; we also keep a strip
  // placeholder in `from` at the swipe's original index so the row swaps
  // in place (no jump-to-top remount that leaves a mid-drag card hanging).
  const { byCircle, counts } = useMemo(() => {
    // Diagnostic-only: time this synchronous board-bucketing pass to size its
    // JS-thread cost during cold start / a Circles switch. Gated + no-op when the
    // flag is off (no Date.now(), no logging). See `PERF bucketing` in the log.
    // eslint-disable-next-line react-hooks/purity -- diagnostic-only wall-clock read; gated OFF in production and never feeds render output
    const bucketT0 = UNDO_DEBUG ? Date.now() : 0;
    // Persistent per-circle sort cache (see the ref declaration above). Read once
    // here as a memoization store, not render-affecting state — the incremental
    // sort's output is fully determined by its inputs; the cache only makes it
    // cheap. This component already opts out of the compiler (`'use no memo'`).
    // eslint-disable-next-line react-hooks/refs -- memoization cache held in a ref; folds the sort incrementally without affecting render output
    const sortCache = sortCacheRef.current;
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
      // Keep the designated self person OUT of every real circle's card list:
      // they're already pinned in the "You" card header, so leaving their
      // imported row in whatever ring it sits in renders them twice (once as
      // "You", once as an ordinary friend card). Mirrors the web board's
      // `membersFor` self-exclusion (see `CirclesBoard.web.tsx`). Only excludes
      // from the rendered list, not `counts`, so the ring total is unchanged.
      const rest = map[k].filter(
        (p) => !pendingIds.has(p.id) && p.id !== selfBucketId,
      );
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
        : // Incremental sort: reuse the cached order for this circle and fold in
          // only the changed rows instead of re-Intl-sorting every member each
          // recompute. `displayName` is the stable name-order token — a name-order
          // flip re-creates it and invalidates the cache. See `circle-sort-cache`.
          sortCircleMembersCached(
            sortCache,
            k,
            rest,
            circleSort,
            (p) => displayName(p.name),
            displayName,
          );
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
    // eslint-disable-next-line react-hooks/purity -- diagnostic-only wall-clock read; gated OFF in production and never feeds render output
    if (UNDO_DEBUG) notePerf(`bucketing ${Date.now() - bucketT0}ms n=${visiblePeople.length}`);
    return { byCircle: map, counts };
  }, [
    visiblePeople,
    displayName,
    pendingMoves,
    allKeys,
    circleSort,
    sortIsDefault,
    selfBucketId,
  ]);

  // DEBUG: prove the optimistic Undo re-render actually LANDS — i.e. the just-
  // reverted contact is re-bucketed back into its ORIGIN circle's list data
  // (`byCircle[from]`), which is exactly what feeds that page's FlatList. Fires
  // ONCE, on the first render where the reverted person appears in its origin
  // circle — BEFORE the deferred revert write + reload land — so the next device
  // run reads `undo optimistic <id>` → `REVEAL cont@<from> <id>` with no wait. If
  // this line fires on device yet the card still isn't visible, the freeze is
  // below React (native list/Fabric/reanimated), not in the board's re-render.
  // Pruned once the optimistic override clears so a later undo logs again.
  const revealLoggedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!CIRCLES_UNDO_DEBUG) return;
    const logged = revealLoggedRef.current;
    for (const [id, ov] of revertedCircles) {
      if (logged.has(id)) continue;
      if ((byCircle[ov.from] ?? []).some((p) => p.id === id)) {
        undoDebugLog(`REVEAL cont@${ov.from} ${id.slice(0, 4)}`);
        logged.add(id);
      }
    }
    for (const id of [...logged]) if (!revertedCircles.has(id)) logged.delete(id);
  }, [byCircle, revertedCircles]);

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

  // The FULL pooled roster of every shared circle a visible column maps to, so
  // BOTH the desktop board and the native ring pager can render pooled
  // contributions as cards IN the shared column/page (not just the "Shared
  // with …" header) — a circle whose only members are pooled contributions
  // (nobody personally filed them into this ring) must still show them here,
  // not the "Drag a card here" empty state. Version-reactive (a
  // contribute/withdraw bumps the store version), so cards appear/disappear
  // immediately without a manual refresh. Keyed by shared-circle id; each
  // consumer de-dupes a column's roster against its own personal members via
  // `dedupePooledContributions`.
  const sharedCircleIds = useMemo(
    () => Array.from(new Set(Object.values(sharedByCircle).map((s) => s.sharedCircleId))),
    [sharedByCircle],
  );
  const sharedRosters = useSharedCircleRosters(sharedCircleIds);

  // NATIVE ring pager's pooled display: per visible circle key, the (already
  // de-duped) pooled contributions rendered as read-only synthetic cards
  // ALONGSIDE `byCircle[key]`'s personal members — see `PooledContactCard` /
  // `isPooledCardId`. This is what fixes the "No one in <shared circle> yet"
  // empty state for a circle whose members exist ONLY as pooled
  // contributions: the header badge above already resolves `sharedByCircle`
  // on native (the "Shared" badge that opens `/shared-circle/[id]`), but until
  // now nothing fed its pooled roster into the page body itself.
  // `pooledMetaByCardId` carries each synthetic card's origin (shared-circle
  // id + the underlying `PooledContribution`, including `mine`) so `onOpen`
  // can route it to the right destination without re-deriving it. Runs the
  // SAME de-dupe (`dedupePooledContributions`) the desktop board applies to
  // its own `members`, so a person who is both a personal-ring member and
  // separately pooled shows once on both surfaces.
  const { pooledByCircle, pooledMetaByCardId } = useMemo(() => {
    const byCircleOut: Record<string, readonly Person[]> = {};
    const meta = new Map<string, { sharedCircleId: string; contribution: PooledContribution }>();
    // Flat id→person lookup across every column, so a pooled card resolves the
    // SAME loadable face a personal card would — recovering a photo even when the
    // contribution was keyed to a no-photo duplicate stub (see
    // `buildPooledDisplayPerson` → `pooledContributionPhoto`).
    const peopleById = new Map<string, Person>();
    for (const key of allKeys) {
      for (const person of byCircle[key] ?? EMPTY_POOLED_PEOPLE) peopleById.set(person.id, person);
    }
    for (const key of ORDER) {
      const shared = sharedByCircle[key];
      if (!shared) {
        byCircleOut[key] = EMPTY_POOLED_PEOPLE;
        continue;
      }
      const roster = sharedRosters[shared.sharedCircleId] ?? EMPTY_ROSTER;
      const personal = byCircle[key] ?? EMPTY_POOLED_PEOPLE;
      const deduped = dedupePooledContributions(roster, personal);
      if (deduped.length === 0) {
        byCircleOut[key] = EMPTY_POOLED_PEOPLE;
        continue;
      }
      byCircleOut[key] = deduped.map((contribution) => {
        const person = buildPooledDisplayPerson(contribution, key, peopleById);
        meta.set(person.id, { sharedCircleId: shared.sharedCircleId, contribution });
        return person;
      });
    }
    return { pooledByCircle: byCircleOut, pooledMetaByCardId: meta };
  }, [ORDER, allKeys, sharedByCircle, sharedRosters, byCircle]);

  // For the native swipe-to-move gesture: per SOURCE circle key, the set of
  // circle keys that are SHARED pooled circles a card there could be dropped onto
  // (i.e. a shared circle whose pool differs from the source's). Dropping onto
  // one is a COPY into the pool, NOT a move (see `onMoveCommit`, Case B), so the
  // swipe card must spring BACK to rest rather than slide off. Threaded into
  // `useCircleSwipeMove` as `sharedTargetKeys`. Memoized on a stable STRING
  // signature of the local→shared mapping so its identity only changes when a
  // circle is actually shared/unshared — never on the store-version bumps that
  // reload the indicator map — keeping each swipe card's gesture identity stable.
  const sharedMappingSig = useMemo(
    () =>
      ORDER.map((k) => `${k}\u0000${sharedByCircle[k]?.sharedCircleId ?? ''}`).join('\u0001'),
    [ORDER, sharedByCircle],
  );
  const sharedTargetKeysByKey = useMemo(() => {
    const entries = sharedMappingSig
      ? sharedMappingSig.split('\u0001').map((e) => e.split('\u0000') as [string, string])
      : [];
    const out: Record<string, CircleKey[]> = {};
    for (const [key, fromShared] of entries) {
      out[key] = entries
        .filter(([, sharedId]) => sharedId && sharedId !== fromShared)
        .map(([targetKey]) => targetKey as CircleKey);
    }
    return out;
  }, [sharedMappingSig]);

  // Local, multi-membership GROUP circles (e.g. "Vancouver") created by the Where
  // "Group all as <place>" rail action. Members resolve against the same `people`
  // list the board already renders and re-appear on every store bump (create /
  // drag-out). Web-only surface — the desktop board is the only place they render,
  // and the native board is a null stub — so it's inert everywhere else.
  const groupColumns = useGroupCircles(people, Platform.OS === 'web');

  // Latest shared-circle map for the drag-drop auto-share side effect, read via a
  // ref so `onMoveCommit`'s identity never churns as the indicator map reloads
  // (the memoized board only re-renders when its `onMove` prop changes).
  const sharedByCircleRef = useRef(sharedByCircle);
  useEffect(() => {
    sharedByCircleRef.current = sharedByCircle;
  }, [sharedByCircle]);

  // Circle metadata read from the (stable-identity) drop handler for the shared-add
  // confirmation toast, via a ref so `onMoveCommit` never re-binds as the map reloads.
  const circleMapRef = useRef(circleMap);
  useEffect(() => {
    circleMapRef.current = circleMap;
  }, [circleMap]);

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
  //
  // Handle each focus request EXACTLY ONCE (guarded by a ref) rather than relying
  // on `router.setParams({ focus: undefined })` to drop the param: on web that
  // clear is unreliable (an `undefined` value is serialized away, so `?focus=new`
  // survives), which left `focus` permanently truthy. With `router` in the deps —
  // and `useRouter()` handing back a fresh identity after the `setParams`
  // navigation — the effect then re-fired on every commit, each one a
  // `history.replaceState` + full-board re-render, pegging the renderer and
  // leaking history state. The ref makes the animate+clear fire once per distinct
  // focus request and reset when focus moves off intake, so a later `?focus=new`
  // still works.
  const focusHandledRef = useRef(false);
  useEffect(() => {
    if (focus !== INTAKE_CIRCLE_KEY) {
      focusHandledRef.current = false;
      return;
    }
    if (focusHandledRef.current) return;
    const idx = ORDER.indexOf(INTAKE_CIRCLE_KEY);
    if (idx < 0) return;
    focusHandledRef.current = true;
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
      const pooled = pooledByCircle[key] ?? EMPTY_POOLED_PEOPLE;
      // The A-Z scroller only applies to the default name-ascending sort; a
      // Z-A or Last-contacted sort renders every circle as a flat, freshly-
      // ordered list (the members are already sorted in `byCircle`). The
      // threshold counts personal members PLUS any pooled contributions, so a
      // shared circle's pool can push an otherwise-small circle over the line
      // too — `buildSectionedRows` re-sorts everything it's given, so appending
      // the (already de-duped) pooled cards here is enough to section them.
      out[key] =
        sortIsDefault && (counts[key] ?? 0) + pooled.length > SECTION_THRESHOLD
          ? buildSectionedRows([...(byCircle[key] ?? []), ...pooled], getPersonName)
          : null;
    }
    return out;
  }, [byCircle, counts, ORDER, sortIsDefault, pooledByCircle]);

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
      // A synthetic pooled-contribution card (see `pooledByCircle`) has no
      // `people` row of its own to open at `/person/[id]` — resolve its ORIGIN
      // contribution and route the SAME way the desktop board's
      // `onOpenSharedContact` does: your OWN contribution opens the real
      // person at its `localContribId`; a peer's opens the read-only shared-
      // contact view (never a "Circle not found").
      if (isPooledCardId(p.id)) {
        const meta = pooledMetaByCardId.get(p.id);
        if (meta) {
          if (meta.contribution.mine) {
            router.push(`/person/${meta.contribution.localContribId}`);
          } else {
            router.push({ pathname: '/shared-contact/[id]', params: { id: meta.contribution.id } });
          }
          return;
        }
      }
      router.push(`/person/${p.id}`);
    },
    [router, pooledMetaByCardId],
  );

  // The pinned "You" card for the NATIVE Inner circle: a fixed self card that
  // always sits FIRST (above the sorted members), rendered as the Inner list's
  // `ListHeaderComponent` so it never participates in the member sort, section
  // indexing, counts, or the over-threshold A-Z sectioned scroller. Null unless
  // a self profile/person is set up. Memoised so the FlatList header identity is
  // stable across re-renders. Inner is resolved by its stable registry key
  // (`DEFAULT_YOU_DOCK_KEY`), matching the desktop "You" column dock — never a
  // label. Tapping reuses `onOpen`, which routes the synthetic self card to the
  // Profile editor and a designated self person to their `/person/[id]` detail.
  const youCardHeader = useMemo(
    () =>
      selfPerson ? (
        <YouCard
          person={selfPerson}
          photoUri={youAvatarUri}
          circleKey={DEFAULT_YOU_DOCK_KEY}
          onOpen={onOpen}
        />
      ) : null,
    [selfPerson, youAvatarUri, onOpen],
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

  // Circle-card long-press: enter merge multi-select on the circle surface. Drop
  // the keyboard so it can't cover the "Merge (N)" selection bar at the bottom.
  // Moving a person to another circle stays available via swipe-to-move and the
  // person detail screen, so long-press is reserved for selecting + merging. The
  // selection state itself is owned by the shared hook.
  const enterCircleSelection = useCallback(
    (p: Person) => {
      Keyboard.dismiss();
      enterContactSelection(p.id);
    },
    [enterContactSelection],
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

  // Undo: OPTIMISTIC + re-entrancy-safe. On the FIRST tap we synchronously snap
  // the card back to its origin circle (via `revertedCircles`) and drop the
  // confirm strip (`removePendingMove`) on this tap frame — the visible return
  // never waits on the DB write or a `listPeople` reload. The actual revert write
  // (`setCircleQuiet`) is deferred off the interaction frame; the reload lands
  // later and the optimistic override is pruned once it reflects the reverted
  // circle. A SECOND tap for the same move is a no-op (guarded), so the revert
  // write runs at most once per contact.
  const cancelPendingMove = useCallback((id: string) => {
    const move = pendingMovesRef.current.get(id);
    // Re-entrancy guard: once an undo is initiated for this move, further taps are
    // no-ops. `found` reports the ACTIONABLE state to the diagnostic — false when
    // there is nothing to undo (already handled or unknown id).
    const found = !!move && !undoInitiatedRef.current.has(id);
    if (CIRCLES_UNDO_DEBUG) {
      undoDebugNoteTap();
      undoDebugLog(`>> cancelPendingMove ${id.slice(0, 4)} found=${found}`);
    }
    if (!found) return;
    undoInitiatedRef.current.add(id);
    if (CIRCLES_UNDO_DEBUG) undoDebugLog(`   undo optimistic ${id.slice(0, 4)}`);
    setTourUndoCount((n) => n + 1);
    // Cancel the strip's auto-dismiss timer; the strip is removed synchronously below.
    const timers = dismissTimersRef.current;
    const existing = timers.get(id);
    if (existing) {
      clearTimeout(existing);
      timers.delete(id);
    }
    // OPTIMISTIC UI (this tap frame): snap the card back to its origin circle and
    // drop the confirm strip immediately — no DB write / reload gating the return.
    // Sweep any now-dead overrides (their person already left `to`) while we're
    // here so the map stays bounded.
    setRevertedCircles((prev) => {
      const byId = new Map(peopleRef.current.map((p) => [p.id, p]));
      const next = new Map<string, { from: CircleKey; to: CircleKey }>();
      for (const [key, ov] of prev) {
        if (key === id) continue;
        const person = byId.get(key);
        if (person && person.circle === ov.to) next.set(key, ov);
      }
      next.set(id, { from: move.from, to: move.to });
      return next;
    });
    setPendingMoves((prev) => removePendingMove(prev, id));
    // Defer the revert write off the interaction frame, mirroring the swipe-move / circle-picker
    // fix: `setCircleQuiet` runs its SQLite write inline (and on iOS the native change hook fires
    // synchronously during that write), and `bumpVersionSoon` then reloads the whole people list
    // (`usePeople`) + re-buckets the board on the JS thread. Run inline, that work would stall the
    // optimistic snap-back's paint; deferring lets the card return first, then the reload lands.
    //
    // `runAfterInteractions` alone is STARVABLE — it only fires once every interaction handle
    // clears, so a still-settling swipe/undo animation, an active pan, or a foreground pair/sync
    // can hold a handle and delay the revert until the NEXT interaction. So we RACE the fast
    // `runAfterInteractions` path against a hard fallback timer that always fires; whichever wins
    // runs the (idempotent) revert exactly once and cancels the other. The write is guaranteed on
    // the FIRST tap within `UNDO_WRITE_FALLBACK_MS`, and — combined with the re-entrancy guard
    // above — runs at most once per contact even if the user taps again. Order is preserved
    // (FIFO), and the write is never cancelled, so the revert persists even across navigation.
    let reverted = false;
    let revertFallback: ReturnType<typeof setTimeout>;
    const revert = () => {
      if (reverted) return;
      reverted = true;
      clearTimeout(revertFallback);
      void setCircleQuiet(move.id, move.from);
      bumpVersionSoon();
    };
    InteractionManager.runAfterInteractions(revert);
    revertFallback = setTimeout(revert, UNDO_WRITE_FALLBACK_MS);
  }, []);

  // Swipe commit: register the Undo strip immediately (optimistic), then write
  // the new circle. The strip self-dissolves after a short hold.
  const onMoveCommit = useCallback(
    (id: string, from: CircleKey, name: string, target: CircleKey, fromIndex: number) => {
      setTourMoveCount((n) => n + 1);
      // CASE B — dropping onto a SHARED circle is a COPY/overlay ADD, NOT a move:
      // the friend keeps their existing personal circle and merely gains a
      // contribution to the target pool (mirrors the profile "Shared circles"
      // toggle). On BOTH web and native we therefore DELIBERATELY skip the
      // personal-circle write (`setCircleQuiet`) and the pending-move strip, and
      // only run the auto-share contribute. The contribute persists the row and
      // bumps the store version (inside saveSharedContribution), so the board, the
      // "Shared with …" indicator and the pooled detail all re-render on their
      // own; we ALSO raise a confirmation toast so the copy doesn't read as a
      // no-op.
      //
      // The contact SHOWS UP in the shared circle via its POOLED surface, not the
      // personal ring: the desktop board renders each shared circle's pooled
      // contributions as their own cards, and on native the circle's "Shared · N"
      // badge opens the pooled detail (`/shared-circle/[id]`) which lists every
      // pooled contact. Because the friend stays in their personal ring, the
      // native swipe card springs BACK to rest instead of sliding off (see
      // `useCircleSwipeMove`'s `sharedTargetKeys`), and the desktop drag snaps
      // back the same way. A move onto a NON-shared ring keeps every bit of the
      // normal move + auto-share behavior below on both platforms.
      const map = sharedByCircleRef.current;
      const toShared = map[target]?.sharedCircleId;
      const fromShared = map[from]?.sharedCircleId;
      // DEBUG: the swipe-move genuinely committed. Fired for BOTH the normal move
      // and the shared-circle COPY (Case B) so the HUD's `cmt` counter proves the
      // gesture reached here even when `PendingMoveRow` never mounts (`mnt` stays 0).
      if (CIRCLES_UNDO_DEBUG) undoDebugNoteCommit(id, target, !!(toShared && toShared !== fromShared));
      if (toShared && toShared !== fromShared) {
        const label = circleMapRef.current[target]?.label ?? target;
        return applyDragShareActions({ contribute: toShared }, id).then((res) => {
          if (res.contributed) showSuccessToast(`Added ${name} to ${label}`);
          else if (res.alreadyLinked) showSuccessToast(`${name} is already in ${label}`);
        });
      }
      // A fresh move supersedes any prior undo for this contact: clear the
      // re-entrancy guard so the NEW strip is undoable, and drop any stale
      // optimistic revert override so it can't mask this move's destination.
      // (The functional updater returns the same map reference when absent, so
      // React bails out — no extra render on the common no-override path.)
      undoInitiatedRef.current.delete(id);
      setRevertedCircles((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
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
          if (CIRCLES_UNDO_DEBUG) runOnJS(undoDebugLog)('PAGER activate (pager won)');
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
          // A contact move is still settling. Skip the velocity-based paging so
          // the two don't fight — but still resolve to a WHOLE page. The header
          // title and the bullseye both name the page `reportedPage` points at,
          // so leaving the row parked between two pages makes them describe a
          // circle other than the one actually on screen (the reported "shows
          // the wrong title"), and it stays wrong until the next gesture.
          if (settleSV.value) {
            const settled = Math.max(0, Math.min(N - 1, Math.round(-tx.value / W)));
            tx.value = withTiming(-settled * W, { duration: 240 });
            reportedPage.value = settled;
            return;
          }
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

  // While a pending confirm strip (move or delete) is showing, the strip owns the
  // interaction: its inline Undo must win any press. The horizontal pager PAN is
  // an ANCESTOR of the strip (it wraps the whole pager row), and a cross-component
  // `blocksExternalGesture(pagerRef)` from the freshly-mounted strip to that
  // long-lived ancestor proved unreliable on device — a slow/deliberate tap was
  // still stolen by the pager (`PAGER activate (pager won)`, no `TAP begin`). So
  // we DETERMINISTICALLY suppress the pager pan whenever a strip is up: a disabled
  // gesture leaves the arena entirely, so the strip's tap/swipe always receive the
  // touch. The strip is transient (auto-dismisses, or clears on Undo), and the
  // edge paging strips are already hidden while it's up, so paging simply pauses
  // for that brief window. Swipe-to-undo (the strip's OWN pan) and vertical list
  // scroll are unaffected.
  const pagerSuppressed = pendingMoves.size > 0 || pendingDeletes.size > 0;
  // Row pan keeps the ref so contact-card drags can block it; header + edge
  // strips are separate detectors (no cards under them once lists are inset).
  const pagerPan = useMemo(
    () =>
      // eslint-disable-next-line react-hooks/refs -- gesture ref is attached via withRef, not read during render
      makePagerPan().withRef(pagerRef).enabled(!pagerSuppressed),
    [makePagerPan, pagerSuppressed],
  );
  const headerPan = useMemo(() => makePagerPan(), [makePagerPan]);
  const edgePanLeft = useMemo(() => makePagerPan(), [makePagerPan]);
  const edgePanRight = useMemo(() => makePagerPan(), [makePagerPan]);

  // DEBUG: positively confirm on the laptop log that the pager pan is suppressed
  // while a strip is up (so a subsequent Undo tap can't be stolen), and released
  // again when the strip clears. Paired with the strip's `TAP begin`/`cancelPendingMove`
  // lines, the next device run reads unambiguously: `PAGER suppressed` → `TAP …`
  // with NO `PAGER activate (pager won)` in between.
  useEffect(() => {
    if (!CIRCLES_UNDO_DEBUG) return;
    undoDebugLog(pagerSuppressed ? 'PAGER suppressed (strip up)' : 'PAGER released');
  }, [pagerSuppressed]);

  // Concentric rings for the header diagram, outermost → innermost. Labels are
  // intentionally blank so it reads as clean rings (counts live in the header
  // title). Built from EVERY circle including the terminal/unsorted Network, so
  // Network gets its own outermost ring (and any new circle adds a ring).
  const rings = useMemo(() => {
    const count = diagramCircles.length;
    return diagramCircles
      .map((v, i) => ({ label: '', r: ringRadius(i, count), color: v.color, circleKey: v.key }))
      .reverse();
  }, [diagramCircles]);
  // The active circle KEY for the header bullseye, resolved on the UI thread from
  // the PHYSICALLY VISIBLE page (`reportedPage`) against the CURRENT page order.
  // Passed to `CirclesDiagram`, which lights the ring whose own key matches — BY
  // KEY, never by an index into the ring list — so the bright ring is always the
  // circle the visible page (and the list below it) is actually showing, and can
  // never be a neighbour that merely shares an index across the two lists. Tracks
  // a swipe with no React re-render; the intake ("New") page yields a key with no
  // ring, so only the always-lit centre wedge shows there.
  const activeKeySV = useDerivedValue<CircleKey | null>(
    () => ORDER[reportedPage.value] ?? null,
    [ORDER],
  );
  // The header circle NAME, one entry per page and aligned to `ORDER` (index N is
  // the label for `ORDER[N]`), so it can be indexed on the UI thread by the same
  // physically-visible page the ring reads. Built from the live `circleMap` (with
  // the key as a last-resort fallback) exactly like the JS-side `activeLabel`.
  const labelsByPage = useMemo(
    () => ORDER.map((key) => circleMap[key]?.label ?? key),
    [ORDER, circleMap],
  );
  // The active circle's NAME, resolved on the UI thread from the physically visible
  // page (`reportedPage`) against `labelsByPage` — the text-twin of `activeKeySV`.
  // Drives the header title's `text` prop through `useAnimatedProps` so the name
  // updates in the SAME frame as the ring/slide, never trailing them via a
  // JS-thread re-render when the JS thread is busy (the reported name-label lag).
  const activeLabelSV = useDerivedValue<string>(() => {
    const idx = Math.min(Math.max(Math.round(reportedPage.value), 0), labelsByPage.length - 1);
    return labelsByPage[idx] ?? '';
  }, [labelsByPage]);
  // `text` is a native `TextInput` prop (what makes the shared-value trick work)
  // that isn't in the public `TextInputProps` types, so it's asserted on here.
  const headlineAnimatedProps = useAnimatedProps(
    () => ({ text: activeLabelSV.value } as TextInputProps & { text: string }),
    [activeLabelSV],
  );

  // React mirror of the active page so the header can render the current
  // circle's title (which the old page dots used to indicate). Updated only
  // when the rounded page index changes, so it's a cheap, occasional re-render.
  const [activePageIdx, setActivePageIdx] = useState(0);
  // Track the active ring BY KEY (not just the fixed page index), so a data
  // update that REORDERS the visible circles — most commonly the intake "New"
  // page appearing at the FRONT when a sync brings in new contacts, which shifts
  // every ring one slot — can keep the pager on the SAME ring instead of sliding
  // a different ring (e.g. Inner) under the unchanged offset. `orderRef` hands the
  // JS page-commit + the realign effect the LATEST order without having to
  // re-register the UI-thread reaction on every data bump.
  const orderRef = useRef(ORDER);
  useEffect(() => {
    orderRef.current = ORDER;
  }, [ORDER]);
  const activeKeyRef = useRef<CircleKey | null>(null);
  // True once the user has genuinely LANDED SOMEWHERE NEW — a swipe, or a deep link into a
  // specific circle — as opposed to the pager re-snapping to the ring it was already on.
  // That distinction is what makes the boot restore below safe: `AsyncStorage` is async, so
  // a deliberate choice can beat the read, and it must win.
  const hasUserPickedRingRef = useRef(false);
  // Whether the boot restore has run (or been superseded). Until it has, page commits are
  // NOT written back: the only commits possible in that window are the pager auto-landing on
  // its default ring, and persisting those would overwrite the very value we are about to
  // read (the debounce is 400ms — comfortably long enough for a slow read to lose the race).
  const restoreConsumedRef = useRef(false);
  // Debounce state for `persistActiveCircleKey`: the timer, plus the key it will write, kept
  // so the unmount cleanup can FLUSH a pending write instead of dropping it.
  const persistActiveCircleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPersistRef = useRef<CircleKey | null>(null);
  // Remember the active ring BY KEY in device-local storage (see `@/lib/active-circle-memory`
  // for why it is AsyncStorage and not the synced `settings` table), so a full JS-bundle
  // restart lands the user back where they were. Debounced — see the constant's doc above.
  const persistActiveCircleKey = useCallback((key: CircleKey) => {
    if (!restoreConsumedRef.current && !hasUserPickedRingRef.current) return;
    pendingPersistRef.current = key;
    if (persistActiveCircleTimerRef.current) clearTimeout(persistActiveCircleTimerRef.current);
    persistActiveCircleTimerRef.current = setTimeout(() => {
      persistActiveCircleTimerRef.current = null;
      pendingPersistRef.current = null;
      void writeActiveCircle(AsyncStorage, key);
    }, ACTIVE_CIRCLE_PERSIST_DEBOUNCE_MS);
  }, []);
  useEffect(
    () => () => {
      if (persistActiveCircleTimerRef.current) {
        clearTimeout(persistActiveCircleTimerRef.current);
        persistActiveCircleTimerRef.current = null;
      }
      // Flush rather than drop: swiping and immediately backgrounding the app should still
      // be remembered, and this is the last chance to write it.
      const pending = pendingPersistRef.current;
      pendingPersistRef.current = null;
      if (pending) void writeActiveCircle(AsyncStorage, pending);
    },
    [],
  );
  // Commit a settled page index to React state AND remember its ring KEY, so the
  // realign effect below can find that ring again after the order changes.
  const commitActivePage = useCallback(
    (idx: number) => {
      setActivePageIdx(idx);
      const key = orderRef.current[idx];
      if (!key) return;
      // A commit landing on a DIFFERENT ring than the one already tracked is the user
      // arriving somewhere new. The pager's own re-snaps (the by-key realign below, and the
      // restore itself) always commit the ring `activeKeyRef` already holds, so they read as
      // "same ring" and leave the restore free to run.
      if (activeKeyRef.current !== null && key !== activeKeyRef.current) {
        hasUserPickedRingRef.current = true;
      }
      activeKeyRef.current = key;
      persistActiveCircleKey(key);
    },
    [persistActiveCircleKey],
  );
  useAnimatedReaction(
    () => Math.round(reportedPage.value),
    (cur, prev) => {
      if (cur !== prev) runOnJS(commitActivePage)(cur);
    },
  );

  // Seed the by-key tracking above from DURABLE storage, once, on mount. `activeKeyRef` only
  // survives an in-place data refresh; a full JS-bundle restart — `reloadApp()` after a sync
  // hydrate, or simply relaunching a killed app — wipes it, which is why the view kept coming
  // back on Inner. The remembered key is validated against the LIVE circle order (never an
  // index or `position`, which tombstoned rows duplicate) and anything stale resolves to the
  // Inner fallback, in which case the designed initial landing is left untouched.
  useEffect(() => {
    let cancelled = false;
    void readActiveCircle(AsyncStorage, orderRef.current).then(({ key, restored }) => {
      if (cancelled) return;
      restoreConsumedRef.current = true;
      if (!restored) {
        // Prune a missing/malformed/vanished value so the next boot doesn't retry it.
        if (key) void writeActiveCircle(AsyncStorage, key);
        return;
      }
      // A swipe or deep link beat the read — the user's own choice wins.
      if (hasUserPickedRingRef.current || key === null) return;
      const idx = orderRef.current.indexOf(key);
      if (idx < 0) return;
      // Set the tracked key BEFORE snapping so the resulting page commit reads as the same
      // ring (see `commitActivePage`) rather than as the user moving.
      activeKeyRef.current = key;
      setActivePageIdx(idx);
      // Reanimated shared values; `.value` assignment is the intended mutation API. (No
      // `react-hooks/immutability` disable needed here, unlike the effect bodies elsewhere in
      // this file — these run inside an async callback, which the rule doesn't police.)
      tx.value = -idx * W;
      reportedPage.value = idx;
    });
    return () => {
      cancelled = true;
    };
    // Mount-only: this restores the BOOT-time ring exactly once. The order is read through
    // `orderRef` at resolution time (so a registry that loads late is still matched), and
    // re-running on later ORDER changes would fight the by-key realign effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  // The page ORDER and width the pager's CURRENT offset was laid out against. The realign
  // below needs both: they tell a REAL reorder apart from a bare store-version bump (which
  // rebuilds `ORDER` as a new array with identical contents), and they are the order that
  // `reportedPage` — a raw index — actually indexes into.
  const laidOutRef = useRef<{ order: readonly CircleKey[]; width: number } | null>(null);

  // Keep the pager on the user's ring across a data update that REORDERS the
  // visible circles — a sync inserting/removing the intake "New" page, or a
  // merged circle-set change. Because the pager is positioned by a FIXED
  // index/offset, an order shift would otherwise slide a DIFFERENT ring under it
  // (the reported "after a sync the phone jumps back to Inner"). We resolve the ring the
  // pager is on and SNAP it to that ring's NEW index — falling back to the first ring ONLY
  // if it no longer exists after the merge. The FIRST run just seeds the remembered key,
  // so the designed initial landing (first ring) is untouched. Snap, don't animate, so a
  // background sync never visibly slides the board.
  useEffect(() => {
    const laidOut = laidOutRef.current;
    laidOutRef.current = { order: ORDER, width: W };
    const remembered = activeKeyRef.current;
    if (remembered === null) {
      // Seed on mount from the initial ring so even a never-swiped user (still on
      // the first ring) is preserved when the intake page later appears in front.
      activeKeyRef.current = ORDER[activePageIdx] ?? ORDER[0] ?? null;
      return;
    }
    // Nothing moved: a sync that only rewrites row data still rebuilds `ORDER` as a new
    // array, and re-snapping on that is NOT the no-op it looks like. There is no reorder to
    // compensate for, and forcing the offset back onto a remembered index can only undo a
    // swipe that is in flight — either mid-drag, or landed on the UI thread but with its
    // `runOnJS(commitActivePage)` still queued behind this very render (the reported
    // "changing circle while syncing reloads on the prior one"). Leave the pager alone.
    if (laidOut && laidOut.width === W && sameCircleOrder(laidOut.order, ORDER)) return;
    // Which ring is the pager ACTUALLY showing? `reportedPage` is written on the UI thread
    // the instant a swipe crosses a page boundary, whereas `activeKeyRef` only catches up
    // once `runOnJS(commitActivePage)` reaches the JS thread — so read the LIVE position
    // first, resolved against the order that position was laid out in, and only fall back to
    // the remembered mirror. The physical read is only TRUSTED when it still names a live
    // ring: it pairs an index with a separately-recorded order, and other effects (the
    // out-of-bounds clamp above) can move one without the other, so a key that isn't in the
    // merged order means "unusable read", never "the user's ring was deleted".
    const physicalKey = laidOut?.order[Math.round(reportedPage.value)] ?? null;
    const physicalIdx = physicalKey === null ? -1 : ORDER.indexOf(physicalKey);
    const idx = physicalIdx >= 0 ? physicalIdx : ORDER.indexOf(remembered);
    const target = idx >= 0 ? idx : 0;
    // Neither ring survived the merge → default to the first ring, and prune the durable copy
    // too so the next boot doesn't retry a circle that no longer exists.
    const landed = ORDER[target] ?? null;
    activeKeyRef.current = landed;
    if (idx < 0 && landed) persistActiveCircleKey(landed);
    setActivePageIdx(target);
    // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
    tx.value = -target * W;
    // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
    reportedPage.value = target;
    // `activePageIdx` is intentionally omitted from deps: this effect reacts to
    // ORDER/width changes, not to its own page commits — a plain swipe must never
    // re-snap the board.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ORDER, W, tx, reportedPage]);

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
      orderKeys: readonly CircleKey[],
    ) => {
      // A synthetic pooled-contribution card (see `pooledByCircle`) has no
      // personal-circle membership to swipe-move or long-press-select — its
      // `id` isn't a real `people` row, so handing it to `CircleContactCard`'s
      // `onMove`/`onDelete` would write against a row that doesn't exist. It
      // renders through its own read-only card instead; tapping still opens
      // the right destination via `onOpen` (see `isPooledCardId` there).
      if (isPooledCardId(info.item.id)) {
        return <PooledContactCard person={info.item} onOpen={onOpen} />;
      }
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
          sharedTargetKeys={sharedTargetKeysByKey[circleKey] ?? EMPTY_SHARED_TARGETS}
          pagerRef={pagerRef}
          width={W}
          edgeInset={edgeWidth}
          onOpen={onOpen}
          onMove={onMoveCommit}
          onDelete={onDelete}
          onRevealActiveChange={setCardRevealActive}
          selectionMode={selectionMode}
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
      selected,
      toggleSelect,
      enterCircleSelection,
      pendingMoves,
      cancelPendingMove,
      pendingDeletes,
      cancelDelete,
      holdUndoOpen,
      sharedTargetKeysByKey,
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
  // Share-circle (SHARED pooled circles) entry point for the ACTIVE native page.
  // Native parity with the desktop board's header-kebab "Share circle" and the
  // Settings ▸ Manage circles per-row Share — reusing the same
  // `router.push('/share-circle', { circle, label })` those surfaces use. Only
  // wired when the relay is configured, so the action stays hidden until the
  // feature is live.
  const shareActiveCircle = isSharedCircleRelayConfigured()
    ? () =>
        router.push({ pathname: '/share-circle', params: { circle: activeKey, label: activeLabel } })
    : null;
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
  // The active circle's SHARED (pooled) status, if any. Drives the header-card
  // badge: present ⇒ the circle IS shared, so show a "Shared" badge that opens
  // the pooled detail; absent (but the relay is configured, i.e.
  // `shareActiveCircle` exists) ⇒ show a "Share" call-to-action badge. Hidden
  // entirely on the intake inbox (handled at the render site).
  const sharedActive = sharedByCircle[activeKey];
  // Badge fill: a MUCH more saturated tone of the active circle color than the
  // faint header wash (`headerTint`, ~0.1–0.14 alpha) so the pill reads clearly
  // ABOVE that tint. `mixHex` bakes the ring color near-fully over the surface
  // into a SOLID color (no residual transparency), and `readableInkOn` picks a
  // white or dark ink for legible contrast on whatever that solid tone is.
  const badgeFill = mixHex(c.surface, activeColor, isDark ? 0.85 : 0.92);
  const badgeInk = readableInkOn(badgeFill);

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
          // "Message all" for a SHARED column opens the SAME composer scoped by
          // the `shared` param, which resolves the pooled roster (yours + peers')
          // as ad-hoc recipients; `label` names the header.
          onMessageShared={(sharedCircleId, label) =>
            router.push({ pathname: '/message-circle', params: { shared: sharedCircleId, label } })
          }
          // Share-circle entry point — the SHARED (pooled) circles feature.
          // Passed ONLY when the relay is configured, so the header kebab's
          // "Share circle" item stays hidden until the feature is live.
          onShare={
            isSharedCircleRelayConfigured()
              ? (key, label) => setShareTarget({ circle: key, label })
              : undefined
          }
          // Per-column "Shared with …" indicator data + its tap target (the
          // pooled detail view). Resolved above from the shared-circle mapping;
          // an unshared circle simply has no entry and shows no indicator.
          sharedByCircle={sharedByCircle}
          // The pooled roster per shared circle → rendered as cards in the shared
          // column (Case B). Withdraw is the SAME auto-share path the profile
          // toggle + pooled screen use: it tombstones only that circle's
          // contribution and bumps the store version, so the card disappears from
          // every subscriber immediately without changing any personal circle.
          sharedRosters={sharedRosters}
          onWithdrawFromShared={(sharedCircleId, localContribId) =>
            applyDragShareActions({ withdraw: sharedCircleId }, localContribId)
          }
          // Dragging a PEER'S pooled card out removes their contact from the
          // pool for everyone. It goes through evictions, not the withdraw path:
          // this device writes its OWN eviction row naming their contribution,
          // so their contribution row and their copy of the person are never
          // touched (and neither is any local `people` row).
          onRemoveFromSharedPool={(sharedCircleId, wireContributionId) =>
            evictSharedContribution(sharedCircleId, wireContributionId)
          }
          onOpenSharedCircle={(id) =>
            router.push({ pathname: '/shared-circle/[id]', params: { id } })
          }
          // Tapping a pooled CONTACT card opens the contact, never the pool: your
          // OWN contribution (localContribId = a local person id) opens their
          // normal profile; a PEER's opens a read-only shared-contact view of only
          // the shared fields (never conversations). This avoids the "Circle not
          // found" error you'd hit routing a contact tap to /shared-circle/[id].
          onOpenSharedContact={(contribution) => {
            if (contribution.mine) {
              router.push(`/person/${contribution.localContribId}`);
            } else {
              router.push({ pathname: '/shared-contact/[id]', params: { id: contribution.id } });
            }
          }}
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
          // Local GROUP-circle columns (e.g. "Vancouver") + their drag-OUT remove.
          // `onRemoveFromGroup` deletes ONLY the membership row (never the person's
          // closeness ring) and bumps the store, so the card leaves immediately.
          groupColumns={groupColumns}
          onRemoveFromGroup={(groupKey, personId) =>
            removePersonFromGroupCircle(groupKey, personId)
          }
          // Group header kebab: Rename (display name only) + Delete (removes the
          // group and all its memberships; members keep their closeness ring —
          // the ONLY way to delete a Where-created group). Both write straight to
          // the repository + bump the store, so the column updates immediately.
          onRenameGroup={(groupKey, name) => renameGroupCircle(groupKey, name)}
          onDeleteGroup={(groupKey) => deleteGroupCircle(groupKey)}
          // "Message all" for a group opens the SAME `/message-circle` composer,
          // scoped by the `group` param (resolves the group's members by id).
          onMessageGroup={(groupKey) =>
            router.push({ pathname: '/message-circle', params: { group: groupKey } })
          }
        />
        <RhythmPicker
          visible={rhythmKey !== null}
          circleKey={rhythmKey ?? undefined}
          label={rhythmKey ? circleMap[rhythmKey]?.label : undefined}
          color={rhythmKey ? circleColors[rhythmKey]?.color : undefined}
          currentDays={rhythmKey ? (cadenceDays[rhythmKey] ?? 0) : 0}
          onClose={() => setRhythmKey(null)}
        />
        {/* Share circle opens as an in-view slide-out over the board (no
            navigation). Completion nav (Open pooled circle) is handled inside
            ShareCircleView; closing just clears this state. */}
        {shareTarget ? (
          <ShareCircleView
            circle={shareTarget.circle}
            label={shareTarget.label}
            onClose={() => setShareTarget(null)}
          />
        ) : null}
      </>
    );
  }

  return (
    <View style={[styles.root, { paddingTop: insets.top + Spacing.lg }]}>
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
              non-interactive behind the controls. Drawn on EVERY page: the
              always-lit center disc is the visible innermost quarter, the
              active circle's ring follows `activeKeySV` (by key) on the UI thread and
              reads bright, and every other ring stays deeply recessed (see the
              theme's `RingEmphasis`) so no neighbouring circle's brand color
              reads as a stray arc behind this page's header. */}
          <View style={styles.bullseye} pointerEvents="none">
            <CirclesDiagram
              rings={rings}
              size={BULLSEYE_SIZE}
              edgePadding={4}
              centerRadiusFactor={0.12}
              centerLabel=""
              activeKeySV={activeKeySV}
            />
          </View>

          {/* The active circle NAME. Its visible text is driven on the UI thread
              from `activeLabelSV` via `useAnimatedProps({ text })`, so it updates
              in the SAME frame as the ring/slide (both UI-thread) and never trails
              them via a JS re-render when the JS thread is saturated. The wrapping
              View carries the heading a11y (role + label from JS state) so screen
              readers still read it as a header — the TextInput itself is
              non-editable, non-interactive, and hidden from a11y. `defaultValue`
              seeds the initial string (and is the readable value under Jest, where
              the worklet `text` prop can't run — see circles.test.tsx). */}
          <View
            style={styles.headline}
            accessible
            accessibilityRole="header"
            accessibilityLabel={activeLabel}>
            <AnimatedTextInput
              style={styles.headlineInput}
              editable={false}
              underlineColorAndroid="transparent"
              defaultValue={activeLabel}
              animatedProps={headlineAnimatedProps}
              pointerEvents="none"
              caretHidden
              scrollEnabled={false}
              importantForAccessibility="no-hide-descendants"
              accessibilityElementsHidden
            />
          </View>

          {/* Shared-circle affordance pinned to the card's bottom-right corner.
              SHARED (a `sharedActive` entry) → a solid circle-colored "Shared" /
              "Shared · N" INDICATOR badge that opens the pooled detail. UNSHARED
              but the relay is configured (`shareActiveCircle`) → a TEXT-ONLY
              "Share" call-to-action (plain accent text, no fill/pill) that starts
              the share flow. Hidden when neither applies (relay off + unshared)
              and on the intake inbox — an inbox isn't shareable. */}
          {!isIntakeActive && sharedActive ? (
            <Pressable
              onPress={() =>
                router.push({
                  pathname: '/shared-circle/[id]',
                  params: { id: sharedActive.sharedCircleId },
                })
              }
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`View who ${activeLabel} is shared with`}
              style={[styles.headerBadge, { backgroundColor: badgeFill }]}>
              <Text style={[styles.headerBadgeText, { color: badgeInk }]}>
                {sharedActive.withNames.length > 0
                  ? `Shared · ${sharedActive.withNames.length}`
                  : 'Shared'}
              </Text>
            </Pressable>
          ) : !isIntakeActive && shareActiveCircle ? (
            <Pressable
              onPress={shareActiveCircle}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`Share ${activeLabel}`}
              style={styles.headerShareCta}>
              <Text style={styles.headerShareCtaText}>Share</Text>
            </Pressable>
          ) : null}
        </View>
      </GestureDetector>

      {/* Row 1 — the active circle's reach-out rhythm (tappable) plus the
          "+ Friend" and "+ Circle" add chips, all LEFT-ALIGNED. Lifted out of
          the pager so it stays put while pages slide and sits directly above the
          search field. Driven by the active page (`activeKey`) so it stays a
          single row, never duplicated per pager page. The Share affordance now
          lives as a badge on the header card above; this row is add-only.
          Hidden on the intake ("New Friends") page — an inbox has no reach-out
          rhythm and nothing to add here. */}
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
          <AddChip
            label="+ Friend"
            styles={styles}
            accessibilityLabel="New contact"
            onPress={() => {
              Keyboard.dismiss();
              router.push('/new-contact');
            }}
          />
          <AddChip
            label="+ Circle"
            styles={styles}
            accessibilityLabel="New circle"
            onPress={() => {
              Keyboard.dismiss();
              router.push('/new-circle');
            }}
          />
        </View>
      ) : null}
      {/* The intake ("New Friends") page hides both the cadence/Share row
          AND the sort/add row, so its list would otherwise hug the title. Add
          back a little breathing room between the header and the first card —
          only on the intake page (the other pages get their gap from the search
          row's marginBottom). */}
      {isIntakeActive ? <View style={styles.intakeHeaderGap} /> : null}

      {/* Row 2 — the within-circle sort control ("Sort" + a dropdown trigger
          showing the active option/arrow) on the LEFT and the "Message all"
          action pushed to the RIGHT (via the row's `space-between`). Applies to
          the cards in every circle list; hidden on the intake inbox. Tapping the
          trigger opens the CircleSortMenu bottom sheet (A–Z / Last contacted /
          Has photo); re-picking the active option reverses its direction.
          "Message all" only shows when the active circle has members. People
          search now lives in the global top-right search icon → `/search`
          overlay; "+ Friend" moved up to Row 1, so it no longer sits here. */}
      {!isIntakeActive ? (
        <View style={styles.sortRow}>
          <View style={styles.sortRowLeft}>
            <Muted style={styles.sortLabel}>Sort</Muted>
            <Pressable
              onPress={() => setSortMenuVisible(true)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityState={{ expanded: sortMenuVisible }}
              accessibilityLabel={`Sort friends by ${circleSortLabel(circleSort.field)}, ${
                circleSort.direction === 'asc' ? 'ascending' : 'descending'
              }. Tap to change`}
              style={[styles.sortChip, styles.sortChipActive, { borderColor: activeColor }]}>
              <Text style={[styles.sortChipText, styles.sortChipTextActive, { color: activeColor }]}>
                {`${circleSortLabel(circleSort.field)} ${sortDirectionArrow(circleSort.direction)} ▾`}
              </Text>
            </Pressable>
          </View>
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
      ) : null}
      <CircleSortMenu
        visible={sortMenuVisible}
        sort={circleSort}
        onSelect={handleSortSelect}
        onClose={() => setSortMenuVisible(false)}
      />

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
              // This circle's pooled contributions (already de-duped against its
              // personal members) — see `pooledByCircle`. A shared circle with
              // ONLY pooled contributions still renders them here, not the empty
              // state.
              const pooled = pooledByCircle[key] ?? EMPTY_POOLED_PEOPLE;
              const sectioned = sectionedByKey[key];
              // Personal-ring members PLUS this circle's pooled contributions,
              // ordered TOGETHER by the active member sort so the pool obeys
              // "A–Z / Last contacted / Has photo" instead of trailing in arrival
              // order (matching the desktop board). The over-threshold default
              // sort renders through `sectioned` (which sorts the union itself),
              // so we only re-sort here for the flat lists; the pinned "You" card
              // is a separate list header and is untouched by this ordering.
              const members =
                pooled.length === 0
                  ? // No pool: keep the already-sorted personal list from `byCircle`
                    // (never re-sort the huge Network list on every render).
                    (byCircle[key] ?? [])
                  : sectioned
                    ? // Over-threshold default sort: `buildSectionedRows` orders the
                      // union itself, so order here is immaterial (empty-check only).
                      [...(byCircle[key] ?? []), ...pooled]
                    : sortCircleMembers([...(byCircle[key] ?? []), ...pooled], circleSort, (p) =>
                        displayName(p.name),
                      );
              // The Network circle gets a connector filter row; when a chip is
              // selected it renders a flat, frequency-ranked, filtered list in
              // place of the A-Z (sectioned / index-bar) view.
              const isNetwork = key === TERMINAL_CIRCLE_KEY;
              const showFilteredNetwork = isNetwork && networkFilterActive;
              const filteredMembers = showFilteredNetwork ? (networkFiltered ?? []) : null;
              // Pin the "You" card atop the INNER circle only (resolved by its
              // stable key), as a fixed list header that sits above the sorted
              // members and is excluded from sort/sections/counts.
              const innerYouHeader = key === DEFAULT_YOU_DOCK_KEY ? youCardHeader : null;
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
                        onScrollBeginDrag={CIRCLES_UNDO_DEBUG ? undoDebugScrollBegin : undefined}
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
                    // The pinned "You" card still shows on an otherwise-empty
                    // Inner circle (it isn't a member, so it can't fill the ring
                    // on its own) — render it above the empty placeholder.
                    innerYouHeader ? (
                      <View style={{ paddingHorizontal: edgeWidth }}>
                        {innerYouHeader}
                        <View style={styles.empty}>
                          <Muted style={styles.emptyText}>
                            No one in {label.toLowerCase()} yet. Drag a card here from a
                            neighbouring circle.
                          </Muted>
                        </View>
                      </View>
                    ) : (
                      <View style={[styles.empty, { paddingHorizontal: edgeWidth }]}>
                        <Muted style={styles.emptyText}>
                          No one in {label.toLowerCase()} yet. Drag a card here from a
                          neighbouring circle.
                        </Muted>
                      </View>
                    )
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
                        ListHeaderComponent={innerYouHeader}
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
                        onScrollBeginDrag={CIRCLES_UNDO_DEBUG ? undoDebugScrollBegin : undefined}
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
                      ListHeaderComponent={innerYouHeader}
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
                      onScrollBeginDrag={CIRCLES_UNDO_DEBUG ? undoDebugScrollBegin : undefined}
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

      {selectionMode ? (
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

      {tourActive && (tourPhase === 'circles' || tourPhase === 'closing') ? (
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

      {/* TEMPORARY: the Undo diagnostic HUD is now GLOBAL — rendered once from the
          root layout (`src/app/_layout.tsx`) so it shows on every screen and reads
          the shared buffer in `@/lib/undo-debug`. Nothing to render here. */}
    </View>
  );
}

/** Sort/section key source for the A-Z scroller: a person's stored name. */
const getPersonName = (p: Person) => p.name;

/**
 * The "+ Friend" / "+ Circle" add actions, styled as chips to match the sort
 * (same pill shape, border, and surface) so the Circles control row reads as one
 * consistent strip. The label is accent-colored to signal an additive action.
 * These used to sit beside the (now-removed) in-board search / in the header; the
 * global people search lives in the top-right icon, so they moved down here.
 */
function AddChip({
  label,
  accessibilityLabel,
  styles,
  onPress,
}: {
  label: string;
  accessibilityLabel: string;
  styles: ReturnType<typeof makeStyles>;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={[styles.sortChip, styles.addChip]}>
      <Text style={[styles.sortChipText, styles.addChipText]}>{label}</Text>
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
 * Gesture for a pending confirm strip (move or delete): a horizontal swipe to
 * undo, RACED with a plain tap to undo, both in ONE detector.
 *
 * - Swipe: drags the strip via `dx`; a release past `UNDO_SWIPE_THRESHOLD` fires
 *   `onUndo(id)`, else it springs back. Blocks the pager (like the contact-card
 *   drag) so a horizontal swipe on the strip undoes rather than flipping circles.
 * - Tap: a stationary press anywhere on the strip fires the same `onUndo(id)`.
 *   Like the pan, the tap `blocksExternalGesture(pagerRef)` so the horizontal
 *   pager pan can't steal the press — without that relationship the on-device
 *   HUD showed `PAGER activate (pager won)` on every Undo tap and the tap never
 *   landed (`taps:0`), because the tap shared no arena with the pager.
 *
 * TOUCH-ROUTING FIX (the "first Undo tap after a swipe does nothing" bug): the
 * tap MUST live in the same `GestureDetector` (composed via `Gesture.Race`) as
 * the swipe pan, so it shares one gesture arena with the pan and with the pager
 * relation the pan blocks. Previously the Undo control was a SEPARATE
 * `react-native-gesture-handler` `Pressable`, whose handler tree competed with
 * this pan from a different arena. Because a committed move REMOUNTS the row the
 * instant it lands (its FlatList key flips `id`→`pending:${id}:${committedAt}` in
 * `circleListKey`), this detector — and its `blocksExternalGesture(pagerRef)`
 * relation — is brand-new on the first frame the strip appears; the first touch
 * landed on the freshly-attached pan, which held the responder, so the separate
 * Pressable never resolved its press (the "button feels dead" until a later tap,
 * once relations settled). Racing a tap INTO this detector makes a stationary
 * press activate the tap immediately and reliably on that very first frame.
 */
function useUndoSwipe(
  pagerRef: React.MutableRefObject<GestureType | undefined>,
  id: string,
  onUndo: (id: string) => void,
) {
  const dx = useSharedValue(0);
  const gesture = useMemo(() => {
    // Short id so the HUD lines stay one-line; debug-only, captured into worklets.
    const tag = id.slice(0, 4);
    const pan = Gesture.Pan()
      .blocksExternalGesture(pagerRef)
      .activeOffsetX([-12, 12])
      .failOffsetY([-14, 14])
      .onBegin(() => {
        if (CIRCLES_UNDO_DEBUG) runOnJS(undoDebugLog)(`PAN begin ${tag}`);
      })
      .onStart(() => {
        if (CIRCLES_UNDO_DEBUG) runOnJS(undoDebugLog)(`PAN activate ${tag} (pan won)`);
      })
      .onUpdate((e) => {
        // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
        dx.value = e.translationX;
      })
      .onEnd((e) => {
        const commit = Math.abs(e.translationX) > UNDO_SWIPE_THRESHOLD;
        if (CIRCLES_UNDO_DEBUG) runOnJS(undoDebugLog)(`PAN end commit=${commit}`);
        if (commit) runOnJS(onUndo)(id);
        // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
        dx.value = commit
          ? withTiming(0, { duration: 140 })
          : withSpring(0, { damping: 18, stiffness: 220 });
      });
    const tap = Gesture.Tap()
      // THE FIX ("pager won" / first Undo tap does nothing): give the tap the
      // SAME cross-arena relationship the strip's pan already has, so the pager
      // pan must wait for this tap to FAIL before it can activate. Previously the
      // tap had NO relationship with the pager (only the pan blocked it via
      // `blocksExternalGesture(pagerRef)`), so a stationary press on the strip
      // handed the arena straight to the pager (`PAGER activate (pager won)`) and
      // the Undo tap never landed. Blocking the pager here means a press on the
      // strip is recognised as the Undo tap, not consumed by horizontal paging.
      .blocksExternalGesture(pagerRef)
      // Keep a SLOW / DELIBERATE press reliably readable as a TAP. The default
      // `maxDuration` (500ms) reclassified an unhurried press as a non-tap, so a
      // slow single tap fell through to the pager pan (`PAGER activate (pager
      // won)`, no `TAP`). A very high cap means dwell time never fails the tap;
      // the widened `maxDistance` tolerates finger wobble/roll without failing to
      // a pan. (The pager pan is also suppressed while the strip is up — see
      // `pagerSuppressed` — so this is belt-and-suspenders for the first frame
      // before that state propagates.)
      .maxDuration(100000)
      .maxDistance(24)
      .onBegin(() => {
        if (CIRCLES_UNDO_DEBUG) runOnJS(undoDebugLog)(`TAP begin ${tag}`);
      })
      .onStart(() => {
        if (CIRCLES_UNDO_DEBUG) runOnJS(undoDebugLog)(`TAP activate ${tag}`);
      })
      .onEnd((_e, success) => {
        if (CIRCLES_UNDO_DEBUG) runOnJS(undoDebugLog)(`TAP end ok=${success}`);
        if (success) runOnJS(onUndo)(id);
      })
      .onFinalize((_e, success) => {
        // success=false here (with no matching "TAP activate") means the tap was
        // cancelled because another recognizer won the arena — see the HUD notes.
        if (CIRCLES_UNDO_DEBUG) runOnJS(undoDebugLog)(`TAP final ok=${success}${success ? '' : ' LOST'}`);
      });
    // Race, not Simultaneous: a horizontal drag activates the pan and cancels the
    // tap; a stationary press activates the tap. Either way exactly one wins.
    return Gesture.Race(pan, tap);
  }, [dx, pagerRef, id, onUndo]);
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
    // The whole strip is the tap target (not a nested Pressable) so the tap-to-
    // undo lives in the SAME gesture arena as the swipe pan — see `useUndoSwipe`.
    // `onAccessibilityTap` keeps VoiceOver activation working (the gesture system
    // doesn't see a screen-reader double-tap).
    <GestureDetector gesture={swipe}>
      <Animated.View
        accessible
        accessibilityRole="button"
        accessibilityLabel={`Undo delete of ${displayName(del.name)}`}
        accessibilityHint="Swipe or tap to restore"
        onAccessibilityTap={() => onUndo(del.id)}
        style={[styles.pendingWrap, bleed, { backgroundColor: c.dangerWash }, wrapStyle]}>
        <Body style={[styles.pendingLabel, styles.pendingDeleteLabel, { color: c.danger }]} numberOfLines={1}>
          Deleted {displayName(del.name)}
        </Body>
        <View style={styles.undoCluster}>
          <UndoGrip color={c.danger} />
          <Body style={[styles.pendingUndo, { color: c.danger }]}>Undo</Body>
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
  edgeInset,
  pagerRef,
  onUndo,
  holdOpen,
}: {
  move: PendingMove;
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

  // DEBUG: count how often this strip remounts (a remount reattaches the gesture
  // detector and can drop a touch that lands mid-remount). Fires once per mount,
  // and logs UNMOUNT on teardown so the laptop stream proves the FIRST Undo tap
  // actually drops the strip (a `ROW unmount` line right after `undo optimistic`,
  // with NO further `hit strip` touches) — i.e. the optimistic re-render landed.
  //
  // `STRIP gesture mount` is the confirmation breadcrumb for the recycling fix:
  // because `circleListKey` now keys the pending row per-commit
  // (`pending:<id>:<committedAt>`), every commit mounts a FRESH cell — so this
  // effect (and thus the row's `GestureDetector`, created in `useUndoSwipe`) is
  // brand-new each cycle. On device, a FAILING cycle previously showed the strip
  // with NO gesture activity; after the fix EVERY cycle must log
  // `STRIP gesture mount <id>` followed by the tap landing (`TAP begin` →
  // `cancelPendingMove … found=true`). The `move.committedAt` dep makes the effect
  // re-fire even in the (defensive) case a cell is somehow reused for the same id.
  useEffect(() => {
    if (!CIRCLES_UNDO_DEBUG) return;
    undoDebugNoteRowMount(move.id);
    const tag = move.id.slice(0, 4);
    undoDebugLog(`STRIP gesture mount ${tag}`);
    return () => undoDebugLog(`ROW unmount ${tag}`);
  }, [move.id, move.committedAt]);

  // Fade only (fixed row height) when the hold elapses, resuming from
  // `committedAt` so a remount doesn't restart it. Removal is owned by the parent
  // (and Undo now removes the strip synchronously on tap, so there is no loader
  // state to hold the strip solid for).
  useEffect(() => {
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
  }, [move.id, move.committedAt, opacity, holdOpen]);

  const wrapStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateX: dx.value }],
  }));

  // Full-bleed into the edge gutters (matches the swipe reveal), so the strip
  // doesn't snap from full width to card width when it replaces the card.
  const bleed = { marginHorizontal: -edgeInset, paddingHorizontal: Spacing.md };

  return (
    // The whole strip is the tap target (not a nested Pressable) so the tap-to-
    // undo lives in the SAME gesture arena as the swipe pan — see `useUndoSwipe`.
    // That's the fix for the "first Undo tap after a swipe does nothing" bug:
    // a raw Pressable competed from a separate arena and lost the first touch on
    // the freshly-remounted row. `onAccessibilityTap` keeps VoiceOver activation
    // working (a screen-reader double-tap isn't seen by the gesture system).
    <GestureDetector gesture={swipe}>
      <Animated.View
        accessible
        accessibilityRole="button"
        accessibilityLabel={`Undo move to ${view.label}`}
        accessibilityHint="Swipe or tap to reverse"
        onAccessibilityTap={() => onUndo(move.id)}
        // DEBUG: raw RN touchStart fires when the OS delivers a touch to this
        // region, independent of the gesture arena — proves the touch arrived.
        onTouchStart={CIRCLES_UNDO_DEBUG ? undoDebugNoteTouch : undefined}
        style={[styles.pendingWrap, bleed, { backgroundColor: view.tint }, wrapStyle]}>
        {farther ? (
          <>
            <Body style={[styles.pendingLabel, { color: view.color }]}>{label}</Body>
            <View style={styles.undoCluster}>
              <UndoGrip color={titleColor} />
              <Body style={[styles.pendingUndo, { color: titleColor }]}>Undo</Body>
            </View>
          </>
        ) : (
          <>
            <View style={styles.undoCluster}>
              <UndoGrip color={titleColor} />
              <Body style={[styles.pendingUndo, { color: titleColor }]}>Undo</Body>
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
  /**
   * Circle keys that are SHARED pooled circles for THIS card's source ring:
   * dropping onto one is a COPY into the pool, not a move, so the swipe springs
   * BACK instead of sliding off (see `useCircleSwipeMove`). Empty on non-shared
   * setups / native without a relay.
   */
  sharedTargetKeys: readonly CircleKey[];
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
  sharedTargetKeys,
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
    sharedTargetKeys,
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
          // DEBUG: this band's "Undo" (below) is decorative — no handler — yet it
          // stays visible after the card slides off. `onTouchStart` is a passive
          // listener (the band is NOT inside a GestureDetector) so it can't alter
          // gesture recognition; it just proves whether the user taps here.
          onTouchStart={CIRCLES_UNDO_DEBUG ? undoDebugNoteRevealTouch : undefined}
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
          // DEBUG: see the distant band above — passive touch listener on the
          // decorative reveal "Undo" so the HUD's `rvl` counter can catch it.
          onTouchStart={CIRCLES_UNDO_DEBUG ? undoDebugNoteRevealTouch : undefined}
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
                  : `Added ${relativeDayLabel(addedLabelTimestamp(person))}`}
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

/**
 * A read-only card for a pooled shared-circle contribution rendered ALONGSIDE
 * personal-ring members on a shared circle's page (see `pooledByCircle`).
 * Deliberately has NO swipe-to-move gesture and NO long-press multi-select —
 * unlike a real `CircleContactCard`, `person.id` here is a synthetic id (see
 * `isPooledCardId`), not a `people` row, so there is nothing a drag/merge
 * could legally write. Withdrawing a contribution you made stays available
 * from `/shared-circle/[id]` (the pooled detail). Tapping opens the contact
 * via `onOpen`, which resolves this card to the right destination (your own
 * profile, or a peer's read-only shared-contact view) through
 * `pooledMetaByCardId`.
 */
const PooledContactCard = memo(function PooledContactCard({
  person,
  onOpen,
}: {
  person: Person;
  onOpen: (p: Person) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const isDark = useIsDark();
  const circleColors = useCircleColors();
  const displayName = useDisplayName();

  return (
    <Animated.View style={styles.cardWrap} layout={LinearTransition.duration(200)}>
      <View style={[styles.card, !isDark && styles.cardLight]}>
        <Pressable
          style={styles.cardInner}
          onPress={() => onOpen(person)}
          accessibilityRole="button"
          accessibilityLabel={`Open ${person.name}`}
          accessibilityHint="Shared contact pooled from a shared circle">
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
              Pooled contact
            </Muted>
          </View>
        </Pressable>
      </View>
    </Animated.View>
  );
});

/**
 * The pinned "You" self card for the NATIVE Inner circle (see `youCardHeader`).
 * A read-only card modelled on `PooledContactCard` — no swipe-to-move gesture,
 * no long-press multi-select — because it is a FIXED list header, not a real
 * ring member (its `person` is either the designated self person or the
 * synthetic profile-backed self, id `SELF_PROFILE_PERSON_ID`). It matches its
 * sibling cards exactly EXCEPT for a themed, soft-red border (`styles.youCard`,
 * a `withAlpha` wash of the palette `danger` token that reads correctly in both
 * light and dark themes). Tapping delegates to `onOpen`, which opens the Profile
 * editor for the synthetic self and the real `/person/[id]` detail for a
 * designated self person. `circleKey` sources the avatar tint from the Inner
 * ring so the monogram matches the surrounding cards.
 */
const YouCard = memo(function YouCard({
  person,
  photoUri,
  circleKey,
  onOpen,
}: {
  person: Person;
  photoUri?: string;
  circleKey: CircleKey;
  onOpen: (p: Person) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const isDark = useIsDark();
  const circleColors = useCircleColors();
  const displayName = useDisplayName();

  return (
    <Animated.View style={styles.cardWrap} layout={LinearTransition.duration(200)}>
      <View style={[styles.card, !isDark && styles.cardLight, styles.youCard]}>
        <Pressable
          style={styles.cardInner}
          onPress={() => onOpen(person)}
          accessibilityRole="button"
          accessibilityLabel="Open your profile"
          accessibilityHint="Opens your own profile">
          <Avatar
            id={person.id}
            initials={person.initials}
            photoUri={photoUri}
            size={40}
            tint={circleColors[circleKey]?.tint}
            ink={circleColors[circleKey]?.color}
          />
          <View style={styles.cardText}>
            <Title style={styles.cardName} numberOfLines={1}>
              {displayName(person.name)}
            </Title>
            <Muted style={styles.cardMeta} numberOfLines={1}>
              You
            </Muted>
          </View>
        </Pressable>
      </View>
    </Animated.View>
  );
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: c.bg,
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
    // Tab headline showing the active circle's name (updates as the user swipes
    // between circles), matching the other tabs' header so the title font/size
    // lines up across tabs.
    headline: {
      marginTop: 2,
    },
    // The header title's UI-thread-driven TextInput. Mirrors the `Display`
    // component's editorial serif styling EXACTLY (see `src/components/Text.tsx`
    // `display`: Newsreader serif, 30/36, -0.3 tracking, `c.ink`) so swapping the
    // static `<Display>` Text for this animated input is pixel-consistent. Only the
    // box chrome a TextInput adds over a Text is reset (its default content
    // padding); `includeFontPadding` is intentionally left at the platform default
    // so the Android line-box metrics match the old `<Text>` heading's.
    headlineInput: {
      fontFamily: Fonts.serif,
      fontSize: 30,
      lineHeight: 36,
      letterSpacing: -0.3,
      color: c.ink,
      padding: 0,
      margin: 0,
    },
    // Shared-circle badge pinned to the header card's bottom-right corner (the
    // card is `position: 'relative'`; the bullseye already anchors bottom-left).
    // A compact pill; its fill (`badgeFill`) is a saturated tone of the active
    // circle color and its text color (`badgeInk`) is applied inline so the
    // label stays legible on whatever that tone is. Kept clear of the card edges.
    headerBadge: {
      position: 'absolute',
      right: Spacing.md,
      bottom: Spacing.sm,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: Radius.pill,
    },
    headerBadgeText: {
      fontSize: 11.5,
      fontWeight: '700',
    },
    // UNSHARED "Share" call-to-action: TEXT-ONLY (no fill/pill), pinned to the
    // same bottom-right corner as the shared indicator badge. Plain accent text
    // reads as an action rather than a status chip.
    headerShareCta: {
      position: 'absolute',
      right: Spacing.md,
      bottom: Spacing.sm,
      paddingHorizontal: 4,
      paddingVertical: 3,
    },
    headerShareCtaText: {
      fontSize: 12.5,
      fontWeight: '700',
      color: c.accent,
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
      // Rhythm on the LEFT, add chips pushed to the RIGHT: the rhythm button's
      // `flex: 1` expands to fill the row so the "+ Friend" / "+ Circle" pills
      // sit at the right edge. Match the sort row's `Spacing.md` inset so this
      // row lines up vertically with Row 2 — the cadence label with the "Sort"
      // label, and the right-side add chips with the right-side "Message all".
      marginTop: Spacing.sm,
      paddingHorizontal: Spacing.md,
      paddingBottom: Spacing.md,
    },
    // Header→first-card breathing room on the intake ("New Friends") page, which
    // hides both the cadence and search rows that separate them on other pages.
    intakeHeaderGap: {
      height: Spacing.lg,
    },
    pageCadenceBtn: {
      // `flex: 1` expands the rhythm control so the following add chips are
      // pushed to the row's RIGHT edge (right-justified actions). The matching
      // vertical padding keeps this always-present cadence label the same height
      // as the always-present "+ Friend" / "+ Circle" pills beside it, so the
      // row height stays stable regardless of the circle's rhythm state.
      flex: 1,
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
    // Within-circle sort control row, sitting below the search field. The sort
    // cluster ("Sort" · A–Z · Last contacted) sits on the LEFT and "Message all"
    // is pushed to the RIGHT via `space-between`. Only a small `Spacing.md` inset
    // — deliberately OUTSIDE the card columns' `edgeWidth` swipe gutter — so its
    // left edge lines up with Row 1 above.
    sortRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      paddingHorizontal: Spacing.md,
      marginBottom: Spacing.md,
    },
    // Left cluster: the "Sort" label + the A–Z / Last-contacted sort chips.
    sortRowLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      flexShrink: 1,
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
    // inline on the sort-dropdown trigger) so the current sort field stands out.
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
    // Add chips ("+ Friend" / "+ Circle"): same pill shape as the sort chip, but
    // the label takes the warm accent to read as an additive action.
    addChip: {
      backgroundColor: c.surface,
    },
    addChipText: {
      color: c.accent,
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
    // The pinned "You" card's themed border: a soft, LIGHT red derived from the
    // palette `danger` token via `withAlpha` (not a hardcoded hex) so it reads as
    // a gentle accent — never an alarming solid red — and follows the active
    // theme in BOTH light and dark modes. Only the border differs from a sibling
    // card; the fill/layout are unchanged. Placed AFTER `cardLight` so it wins
    // the border color/width the light-mode lift also sets.
    youCard: {
      borderColor: withAlpha(c.danger, 0.5),
      borderWidth: 1.5,
    },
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
