import {
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { BellIcon } from '@/components/BellIcon';
// Imported from the `.web` file directly (never the index barrel, which resolves
// to the native stub under Jest / the native bundle) — this board renders only on
// web, so pulling the DOM chevron in directly is safe. Shared with `TodayCarousel`
// so both carousels wear the identical edge-chevron affordance.
import { ChevronNav } from '@/components/ChevronNav/ChevronNav.web';
import { Fonts } from '@/constants/theme';
import type { CircleKey } from '@/constants/theme';
import { deleteCircle, renameCircle } from '@/data/repository';
import type { Person } from '@/data/types';
import type { GroupColumn } from '@/hooks/use-group-circles';
import type { PooledContribution } from '@/hooks/use-shared-circle-rosters';
import {
  readActiveCircleSync,
  type SyncActiveCircleStore,
  writeActiveCircleSync,
} from '@/lib/active-circle-memory';
import { resolveStoredPhotoUri } from '@/lib/avatar-path';
import {
  dedupePooledContributions,
  pooledContributionPhoto,
  sortPooledContributions,
} from '@/lib/shared-circles/pooled-display';
import {
  COLUMN_GROUPS_STORAGE_KEY,
  computeColumnSlots,
  defaultYouDockGroups,
  dockSelfIntoInner,
  groupColumns as groupColumnsLayout,
  parseColumnGroups,
  sanitizeColumnGroups,
  SELF_COLUMN_KEY,
  serializeColumnGroups,
  splitColumn,
  YOU_DOCK_INIT_STORAGE_KEY,
  YOU_DOCK_MIGRATION_V2_STORAGE_KEY,
} from '@/lib/circle-column-groups';
import {
  CIRCLE_SORT_OPTIONS,
  type CircleSortField,
  circleSortLabel,
  sortDirectionArrow,
} from '@/lib/circle-member-sort';
import { addedLabelTimestamp, INTAKE_CIRCLE_KEY, overdueCardTint, sameCircleOrder } from '@/lib/circles';
import { desktopRailInset } from '@/lib/desktop-shell';
import { cadenceDaysLabel, relativeDayLabel } from '@/lib/format';
import { isPersonOverdue } from '@/lib/rhythm';

// The gliding-phase caption is single-sourced from the `CirclesDragDemo.web`
// sibling (imported from the `.web` file directly, never the index barrel, which
// resolves to the native stub under Jest). Only a plain string crosses this
// boundary — no DOM.
import { CIRCLES_DRAG_DEMO_CAPTION } from '../CirclesDragDemo/CirclesDragDemo.web';
import type { CirclesBoardProps } from './types';

/** Test / query hook for the board root (used by the native-regression guard test). */
export const CIRCLES_BOARD_TESTID = 'circles-board';

/** Test / query hook (and `createNodeMock` key) for the horizontal column-scroll row. */
export const CIRCLES_COLUMN_SCROLL_TESTID = 'circles-column-scroll';

/** Accessible label for the illustrative empty-state SAMPLE card (test/query hook). */
export const SAMPLE_CARD_LABEL = 'Sample friend card';

/**
 * Copy shown in an empty circle column's perforated placeholder card. Also its
 * accessible label / test hook. Kept short and action-first.
 */
export const EMPTY_CIRCLE_PLACEHOLDER = 'Drag a friend here';

/**
 * Min-height of the empty-column perforated placeholder, sized to match a real
 * friend {@link BoardCard} in the column: the card's 40px avatar plus its 10px
 * top/bottom padding (= 60), so the dashed drop target reads as one card slot.
 */
export const EMPTY_PLACEHOLDER_MIN_HEIGHT = 60;

/**
 * Label + accessible name for the fixed, leading "You" column — the synthetic
 * (never-persisted) column that always sits leftmost, ahead of every real
 * circle, holding at most the single person the user designated as themselves.
 * Its `${YOU_COLUMN_LABEL} circle` aria-label mirrors the real columns so it
 * reads as a peer column to assistive tech / tests.
 */
export const YOU_COLUMN_LABEL = 'You';

/** Accessible label for the "You" column's empty setup affordance (test/query hook). */
export const YOU_SETUP_LABEL = 'Set up your card';

/**
 * The desktop board's page header text — an Eyebrow "Friend" kicker over a serif
 * "Circles" title, matching the NATIVE Circles header (`circles.tsx`) and the
 * app's other page titles (Today etc.). Separate from the native header because
 * the desktop board renders its own chrome.
 */
export const BOARD_EYEBROW = 'Friend';
export const BOARD_TITLE = 'Circles';

/**
 * Serif family for the board title. The SAME Newsreader family the app's
 * `Display` component (and the Today title) uses on web — `Fonts.serif` maps to
 * the `@font-face` expo-font registers for the loaded Newsreader — with a web
 * serif fallback (mirrors `--font-serif` in `global.css`) for the pre-load frame.
 */
export const SERIF_TITLE_FONT_FAMILY = `${Fonts.serif}, Georgia, 'Times New Roman', serif`;

/**
 * Sizing for the reserved "You" self column. The user's own card keeps the SAME
 * horizontal width as a normal circle column and only collapses VERTICALLY to its
 * own content height — it must never stretch to the tallest column's height.
 *
 * The two mount points put the You surface on different flex axes, so the sizing
 * is per-context:
 *   - `lane`    — the standalone `dbc-you-col`, a child of the horizontal column
 *                 row. Match a circle column horizontally (`flex:'1 1 0'` + the
 *                 same min width) and collapse vertically via `alignSelf`.
 *   - `section` — the `dbc-colsection` card (docked atop Inner, or inside the
 *                 lane), a child of a vertical stack. Fill the column width
 *                 (`alignSelf:'stretch'`) and take only its content height
 *                 (`flex:'0 0 auto'`).
 */
export function youColumnSizingStyle(context: 'lane' | 'section'): CSSProperties {
  if (context === 'lane') {
    return {
      flex: '1 1 0',
      minWidth: SAMPLE_COLUMN_MIN_WIDTH,
      alignSelf: 'flex-start',
    };
  }
  return {
    flex: '0 0 auto',
    alignSelf: 'stretch',
  };
}

/**
 * Accessible label for a column header's GROUP drag handle — the affordance that
 * stacks this circle's column onto another (purely visual). Distinct from the
 * person-card drag so grouping columns can never be confused with reassigning a
 * person. (test/query hook)
 */
export const groupHandleLabel = (label: string): string => `Group ${label} column with another`;

/**
 * Accessible label for the SPLIT control shown on a grouped column's header,
 * separating this circle back into its own standalone column. (test/query hook)
 */
export const splitColumnLabel = (label: string): string => `Split ${label} into its own column`;

/**
 * Accessible label + test/query hook for a column header's KEBAB (⋮) button — the
 * desktop-only per-circle options menu (Rename / Reach-out frequency / Split /
 * Delete). Distinct per circle so it's individually queryable.
 */
export const circleOptionsLabel = (label: string): string => `Circle options for ${label}`;

/**
 * Accessible label + test/query hook for the kebab's "Reach-out frequency" item —
 * an ADDITIONAL entry point (beside the header's rhythm label) into the same
 * circle rhythm editor (`onOpenRhythm`). Distinct per circle so it's queryable.
 */
export const reachOutFrequencyLabel = (label: string): string =>
  `Reach-out frequency for ${label}`;

/**
 * PURE: the human copy for a circle's SHARED-with indicator, given the display
 * names of the OTHER members (the local user is already excluded upstream).
 *  - nobody yet  → "Shared · waiting for others to join"
 *  - one member  → "Shared with Ada"
 *  - two members → "Shared with Ada & Kai"
 *  - 3+ members  → "Shared with Ada, Kai & 2 others"
 * Blank/whitespace names are ignored. Exported as the board's test/query hook.
 */
export function sharedWithText(withNames: readonly string[]): string {
  const names = withNames.map((n) => n.trim()).filter((n) => n.length > 0);
  if (names.length === 0) return 'Shared · waiting for others to join';
  if (names.length === 1) return `Shared with ${names[0]}`;
  if (names.length === 2) return `Shared with ${names[0]} & ${names[1]}`;
  const rest = names.length - 2;
  return `Shared with ${names[0]}, ${names[1]} & ${rest} ${rest === 1 ? 'other' : 'others'}`;
}

/** Accessible label + test/query hook for a circle's "Shared with …" indicator. */
export const sharedIndicatorLabel = (label: string, withNames: readonly string[]): string =>
  `${label} circle — ${sharedWithText(withNames)}`;

/**
 * Synthetic drag id for the empty-board SAMPLE card. It is deliberately NOT a
 * real person id — the `sample` flag on the in-flight `DragInfo` is what routes
 * its drop to a purely-visual, NON-persistent settle (never `onMove`).
 */
export const SAMPLE_DRAG_ID = '__sample__';

/**
 * The single illustrative person shown on a completely empty board (e.g. after a
 * user skips connecting every onboarding source). Purely presentational — this
 * is NEVER a DB row, so it isn't counted, opened, messaged, moved, or persisted.
 */
const SAMPLE_PERSON = { name: 'Alex Rivera', initials: 'AR', meta: 'Sample contact' } as const;

/** Stable empty default for the optional `groupColumns` prop (referential identity). */
const NO_GROUP_COLUMNS: readonly GroupColumn[] = [];

/**
 * How long to wait after the last scroll event before remembering the anchored ring (see
 * `@/lib/active-circle-memory`). A scroll gesture — and its momentum tail — fires `onScroll`
 * continuously, so only the final resting column should reach storage.
 */
const ACTIVE_CIRCLE_PERSIST_DEBOUNCE_MS = 400;

/**
 * This webview's own `localStorage`, or `null` when there is no DOM storage to talk to —
 * the RN test renderer, SSR, or a browser that throws on the property itself (some
 * private-mode configurations). Resolving the BACKEND here keeps the platform check next to
 * the platform, while all read/validate/write logic stays in `@/lib/active-circle-memory`,
 * shared with the native pager. Same store the purely-visual `COLUMN_GROUPS_STORAGE_KEY`
 * layout state already uses, and equally never synced to the phone.
 */
function localActiveCircleStore(): SyncActiveCircleStore | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** What we're currently dragging — held in a ref so the native DnD `dragover`/`drop`
 *  (which can't read `dataTransfer` payload during `dragover`) still knows the source.
 *  `sample` marks the illustrative empty-board card so its drop settles visually
 *  only (never a repository move). */
type DragInfo = {
  id: string;
  from: CircleKey;
  name: string;
  index: number;
  sample?: boolean;
  /**
   * Set when the dragged card is a POOLED shared-circle contribution (not a
   * personal-circle member). Its drop takes the contact OUT of that pool
   * (drag-out) — a WITHDRAW for this device's own contribution, an EVICTION for
   * a peer's — never a personal-circle move. See `handleDrop`.
   */
  pooled?: {
    sharedCircleId: string;
    localContribId: string;
    /** the WIRE id `<contributorParticipantId>:<localContribId>` — an eviction's target */
    wireId: string;
    /** whose contribution this is, which decides which of the two removals fires */
    mine: boolean;
  };
  /**
   * Viewport-center of the card when the drag began, so a drag-OUT that removes
   * the card (a pooled withdraw) can play a POOF puff there on release. Captured
   * from the card's bounding rect at `dragStart`; absent under the DOM-less test
   * renderer (no `getBoundingClientRect`), where the poof simply doesn't play.
   */
  rect?: { x: number; y: number };
};

/**
 * PURE: initials for a pooled contact that is NOT a local `Person` (so has no
 * precomputed `initials`). Mirrors the app's initials convention — first letter
 * of the first two whitespace-separated tokens, uppercased.
 */
export function pooledInitials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((t) => t[0]?.toUpperCase() ?? '')
    .join('');
}

// `dedupePooledContributions` moved to `@/lib/shared-circles/pooled-display`
// (imported above) so the native ring pager (`(tabs)/circles.tsx`) can apply
// the SAME de-dupe rule when it renders a shared circle's pooled contributions
// alongside its personal-ring members. Re-exported here so this module's
// existing public surface (and this file's own test imports) is unchanged.
export { dedupePooledContributions };

/** The open action menu (from the kebab button OR a right-click), anchored at (x, y). */
type MenuState = { person: Person; from: CircleKey; index: number; x: number; y: number };

/** Contact-card meta line — mirrors the native `CircleContactCard`. */
function metaLabel(p: Person): string {
  return p.hasRealContact
    ? relativeDayLabel(p.lastContactAt)
    : `Added ${relativeDayLabel(addedLabelTimestamp(p))}`;
}

/**
 * Desktop-web multi-column Circles board (WEB ONLY).
 *
 * Replaces the native horizontal swipe pager with circle COLUMNS shown
 * side-by-side across the full window. A person is moved between circles by
 * DRAG-AND-DROP (HTML5 native DnD) or via the card's action menu — both wired to
 * the SAME `onMove` (the repository move-to-circle commit the native swipe uses).
 * Drops respect the intake ("New") rule (never a destination) and no-op on the
 * same circle, exactly like the swipe's reachable targets (`moveTargets`).
 *
 * Each card shows a subtle VERTICAL grabber affordance (a thin themed pill) to
 * signal it can be dragged between circles, and exposes person actions (message,
 * move to circle, open, delete) via a right-click CONTEXT menu — the same actions
 * the native swipe row exposes. This component never renders on native (the
 * sibling `CirclesBoard.tsx` stub returns null there).
 */
export function CirclesBoard({
  order,
  byCircle,
  counts,
  cadenceDays,
  circleColors,
  moveTargets,
  colors: c,
  isDark,
  displayName,
  sort,
  onSelectSortField,
  selfPerson,
  onOpenSelfSetup,
  onMove,
  onOpen,
  onMessage,
  onDelete,
  onOpenRhythm,
  onMessageCircle,
  onMessageShared,
  onShare,
  sharedByCircle,
  sharedRosters,
  onWithdrawFromShared,
  onRemoveFromSharedPool,
  onOpenSharedCircle,
  onOpenSharedContact,
  onNewContact,
  onNewCircle,
  onAddContacts,
  groupColumns = NO_GROUP_COLUMNS,
  onRemoveFromGroup,
  onRenameGroup,
  onDeleteGroup,
  onMessageGroup,
}: CirclesBoardProps) {
  // Desktop shell: the app <webview> fills the whole window with the translucent nav rail overlaid on
  // its LEFT edge. The board ROOT stays full-bleed (its transparent background bleeds UNDER the rail,
  // so columns show through the rail's blur once scrolled), but the HEADER, control row, the
  // column-scroll START, and the left edge chevron are inset by the rail width + the board's normal
  // 20px gutter — so no header/label is hidden and the leftmost column is reachable (never trapped)
  // behind the rail. Both are 0 / 20 on native + standalone web, so those layouts are unchanged.
  const boardRailInset = desktopRailInset();
  const boardGutterLeft = boardRailInset + 20;
  const draggingRef = useRef<DragInfo | null>(null);
  // The board root + each column's member-list element, used to measure where the
  // animated empty-state SAMPLE card should sit and how far it glides between the
  // two demo circles (see `sampleAnim`). Refs keyed by circle so the measurement
  // survives column re-ordering / responsive resizes.
  const boardRef = useRef<HTMLDivElement | null>(null);
  const columnListRefs = useRef<Map<CircleKey, HTMLDivElement>>(new Map());
  // The horizontal column-scroll row. Reused by the ‹ / › edge chevrons to page
  // one circle column at a time, and read to know when we're at either end (so
  // the arrows disable — no wrap).
  const scrollRowRef = useRef<HTMLDivElement | null>(null);
  // Track the user's currently-anchored (leftmost visible) circle BY KEY so a
  // sync-driven data update that REORDERS the columns — most commonly the intake
  // "New" page appearing at the FRONT when a sync brings in new contacts, which
  // shifts every ring one slot to the right — keeps that SAME ring under the
  // viewport instead of letting the fixed pixel `scrollLeft` slide a DIFFERENT
  // (more-inward) ring in (the reported "after a sync the desktop board jumps
  // back to Inner"). This is the web board's analog of the native pager's
  // by-KEY tracking (`activeKeyRef` in `circles.tsx`): the board is positioned
  // by native DOM scroll, which the browser preserves in PIXELS across a
  // re-render, so an order shift needs the same re-snap the pager gets. We
  // remember the anchored ring key PLUS its pixel offset from the scroll edge at
  // capture, so the realign can restore the EXACT viewport (a no-reorder version
  // bump restores the identical `scrollLeft` — a no-op). Seeded from DURABLE storage rather
  // than `null`, so a full PAGE RELOAD restores the ring too: the shell reloads this webview
  // after a sync hydrate (and on any relaunch), which wipes this ref along with every other
  // in-memory value, leaving the board on its first column — the reported "after a sync the
  // desktop jumps back to Inner". The seed is computed ONCE (lazy `useState`, so we don't
  // touch `localStorage` on every render) and validated against the live `order`, so a
  // deleted/merged-away circle falls through to `null` = today's "seed from the current
  // position" behavior, leaving the designed initial landing untouched. `delta: 0` parks the
  // restored column flush against the viewport's left edge: the exact prior pixel offset
  // isn't recoverable after a reload, and per the anchor contract the RING is what matters —
  // the offset is refined back to the real value on the first realign below.
  const [initialScrollAnchor] = useState<{ key: CircleKey; delta: number } | null>(() => {
    const { key, restored } = readActiveCircleSync(localActiveCircleStore(), order);
    return restored && key ? { key, delta: 0 } : null;
  });
  const scrollAnchorRef = useRef<{ key: CircleKey; delta: number } | null>(initialScrollAnchor);
  // The absolutely-positioned SAMPLE-card overlay. We drive its glide with the
  // Web Animations API (see the animation effect below) rather than a CSS
  // `var()`-in-`@keyframes` animation, so we need a handle to the element.
  const sampleRef = useRef<HTMLDivElement | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  // Source circle of the in-flight drag, kept in STATE (not read from the ref
  // during render) so columns can highlight valid drop targets. The ref mirrors
  // it for the event-time `dragover`/`drop` handlers (which can't read state
  // reliably mid-gesture).
  const [dragFrom, setDragFrom] = useState<CircleKey | null>(null);
  const [overKey, setOverKey] = useState<CircleKey | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  // A one-shot POOF puff played at the release point when a card is dragged OUT
  // to be removed (a pooled withdraw). `id` makes each poof a fresh element so
  // re-triggering restarts the CSS animation; it self-clears after the puff.
  const [poof, setPoof] = useState<{ x: number; y: number; id: number } | null>(null);
  const poofTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerPoof = useCallback((point: { x: number; y: number } | undefined) => {
    // Guard against a missing/incomplete point (e.g. the test renderer, or a drop
    // event without client coords) — a poof at `NaN`/`undefined` would render an
    // invisible, mispositioned node instead of a puff.
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    setPoof({ x: point.x, y: point.y, id: Date.now() });
    if (poofTimerRef.current) clearTimeout(poofTimerRef.current);
    poofTimerRef.current = setTimeout(() => setPoof(null), 640);
  }, []);
  useEffect(
    () => () => {
      if (poofTimerRef.current) clearTimeout(poofTimerRef.current);
    },
    [],
  );
  // A FIXED-position smoke cloud that TRACKS THE POINTER while a pooled card is
  // being dragged out to withdraw. It exists because native HTML5 DnD renders its
  // own drag ghost following the cursor — an `::after` pseudo on the source card
  // stays glued at the origin (the card never physically moves), so the old wisp
  // looked "stuck". Instead we mount this cloud on drag start and reposition it to
  // the live pointer via document-level `dragover`/`drag` listeners. It sits BELOW
  // the browser's drag image (which always paints above page content) and is sized
  // larger than the card, so it reads as smoke spilling out from UNDERNEATH the
  // moving card. `id` restarts the CSS billow per drag; `smoke` being non-null is
  // what mounts/unmounts it (and drives the tracking effect below).
  const [smoke, setSmoke] = useState<{ x: number; y: number; id: number } | null>(null);
  const smokeRef = useRef<HTMLSpanElement | null>(null);
  const startPooledSmoke = useCallback((point: { x: number; y: number } | undefined) => {
    // Mount even without a start point (the DOM-less test renderer, or a browser
    // that hasn't reported coords yet) — the tracking effect snaps it to the first
    // real pointer position. A non-finite start just parks it at 0,0 until then.
    const x = point && Number.isFinite(point.x) ? point.x : 0;
    const y = point && Number.isFinite(point.y) ? point.y : 0;
    setSmoke({ x, y, id: Date.now() });
  }, []);
  const stopPooledSmoke = useCallback(() => setSmoke(null), []);
  // While a pooled drag is live, follow the pointer. We update the element's
  // transform IMPERATIVELY (no re-render per move) off the document `dragover`
  // (reliable clientX/Y across browsers) and `drag` events. Coords are guarded:
  // browsers emit a final `drag`/`dragover` at 0,0 on release, which would snap the
  // cloud to the top-left corner — we ignore non-finite and 0,0 samples.
  useEffect(() => {
    if (!smoke || typeof document === 'undefined') return undefined;
    const follow = (e: DragEvent) => {
      const { clientX: x, clientY: y } = e;
      if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) return;
      const el = smokeRef.current;
      if (el?.style) el.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`;
    };
    document.addEventListener('dragover', follow);
    document.addEventListener('drag', follow);
    return () => {
      document.removeEventListener('dragover', follow);
      document.removeEventListener('drag', follow);
    };
  }, [smoke]);
  // Measured geometry for the animated empty-state SAMPLE card: where it starts
  // (over the demo circle's first-card slot) and how far it must translate to
  // land in the same slot of the adjacent circle. Null until measured (e.g. under
  // the DOM-less test renderer) — the card still renders, just without travel.
  const [sampleAnim, setSampleAnim] = useState<{
    left: number;
    top: number;
    width: number;
    travel: number;
  } | null>(null);
  // Which circle the (draggable) SAMPLE card currently rests over. `null` means
  // "not yet moved" → it sits in its default demo circle. A drag-drop updates
  // this LOCALLY only (never `onMove`), so the sample settles into the target
  // column purely visually and is never persisted / counted.
  const [sampleCircle, setSampleCircle] = useState<CircleKey | null>(null);
  // Flips true the moment the user grabs the sample card. It permanently STOPS
  // the auto-glide (the WAAPI loop) so the animation never fights the drag — the
  // card then simply stays wherever the user drops it (cleanest feel: no snap
  // back to an idling loop mid-interaction).
  const [sampleInteracted, setSampleInteracted] = useState(false);
  // Whether the sample card's auto-glide has finished its fixed 3 runs (or can't
  // run at all — reduced-motion / no WAAPI). Once true, the instructional banner
  // switches from the teaching copy to the "Try it now" call-to-action.
  const [glideDone, setGlideDone] = useState(false);
  // Whether the user has actually TRIED the demo (dragged the sample card). Once
  // true, the banner shows the success copy. Session-local; the sample stays a
  // non-persistent placeholder regardless.
  const [sampleTried, setSampleTried] = useState(false);
  // Whether the column row can scroll further left / right — drives the ‹ / ›
  // edge chevrons' disabled state so they grey out at the start / end (no wrap).
  // Both false when the columns all fit (no overflow), so the arrows disable.
  const [canPageLeft, setCanPageLeft] = useState(false);
  const [canPageRight, setCanPageRight] = useState(false);
  // OPTIMISTIC circle reassignments, keyed by person id → the source/target
  // circles a just-dropped card should render in IMMEDIATELY, before the async
  // repository write + coalesced list reload land. Without this the board renders
  // straight from the parent's `byCircle`, which still reports the OLD circle
  // (and, once the reload arrives, briefly ALSO shows a source-slot pending-move
  // "ghost") — so a dropped card visibly snaps back to its origin column for a
  // frame or more before finally settling in the target. Each entry SURVIVES the
  // refetch and is cleared only once the authoritative data catches up (the
  // person is in the target column and nowhere else), or is rolled back if the
  // write actually fails.
  const [optimisticMoves, setOptimisticMoves] = useState<
    Map<string, { from: CircleKey; to: CircleKey }>
  >(() => new Map());

  // PURELY VISUAL, DESKTOP/WEB-ONLY column grouping: sets of circle keys that
  // share a single column slot (stacked, each keeping its own header + people).
  // Persisted ONLY in this web view's `localStorage` — NEVER written to the
  // synced DB and NEVER synced to the phone. This changes layout alone; it never
  // merges circles, moves people, or touches any circle assignment. Restored
  // SYNCHRONOUSLY on first render from localStorage (stale keys pruned against
  // the current `order`), so there's no restore effect to race — guarded for the
  // DOM-less RN test env and wrapped so unreadable storage can't crash the board.
  // The valid key set for the grouping model INCLUDES the reserved "You" column
  // id (`SELF_COLUMN_KEY`) ahead of every real circle, so a stored {You + circle}
  // dock survives parsing/sanitizing (it would otherwise be pruned as a stale
  // key) and the "You" column can be placed as the leading slot. `order` is the
  // real circle order; prepending the self key gives "You" its leading position.
  // GROUP-circle columns (local, multi-membership) are appended AFTER every
  // closeness column. They are kept OUT of `byCircle`/`counts`/`circleColors`/
  // `moveTargets` on purpose (see the `groupColumns` prop doc), so the closeness
  // drag/optimistic/empty-board machinery ignores them entirely — only the column
  // ITERATION (`effectiveOrder` → `slots`) and the group-scoped drag branches know
  // about them.
  const groupKeySet = useMemo(() => new Set(groupColumns.map((g) => g.key)), [groupColumns]);
  const groupViewByKey = useMemo(() => {
    const map = new Map<CircleKey, GroupColumn>();
    for (const g of groupColumns) map.set(g.key, g);
    return map;
  }, [groupColumns]);
  const effectiveOrder = useMemo<CircleKey[]>(
    () => [SELF_COLUMN_KEY, ...order, ...groupColumns.map((g) => g.key)],
    [order, groupColumns],
  );
  const [columnGroups, setColumnGroups] = useState<CircleKey[][]>(() => {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    try {
      const ls = window.localStorage;
      const validKeys = [SELF_COLUMN_KEY, ...order];
      // ONE-TIME "dock You into Inner" migration, gated by a VERSIONED marker
      // (`YOU_DOCK_MIGRATION_V2_STORAGE_KEY`) that is DISTINCT from the legacy
      // `YOU_DOCK_INIT_STORAGE_KEY`. An earlier build consumed the legacy marker
      // (set it to '1') on devices with saved groups WITHOUT ever docking You, so
      // gating on the legacy marker would skip exactly those users. Using a fresh
      // key runs the dock EXACTLY ONCE regardless of the legacy marker: brand-new
      // devices get the default seed; devices with saved groups get `dockSelfInto-
      // Inner` (idempotent — a no-op if You is already docked). Thereafter the
      // stored grouping is respected verbatim, so a later manual SPLIT of "You"
      // persists across reloads and is never re-docked. Purely visual + web only:
      // writes ONLY these localStorage keys, never any synced data.
      const migratedV2 = ls.getItem(YOU_DOCK_MIGRATION_V2_STORAGE_KEY) === '1';
      const raw = ls.getItem(COLUMN_GROUPS_STORAGE_KEY);
      if (!migratedV2 && order.length > 0) {
        // Brand-new device (no saved groups) → default seed; otherwise dock You
        // into whatever slot holds Inner without disturbing existing groupings.
        const docked =
          raw == null
            ? sanitizeColumnGroups(defaultYouDockGroups(order), validKeys)
            : dockSelfIntoInner(parseColumnGroups(raw, validKeys), order);
        if (docked.length > 0) {
          try {
            ls.setItem(COLUMN_GROUPS_STORAGE_KEY, serializeColumnGroups(docked));
          } catch {
            // Ignore write failures (private mode / quota) — layout still applies.
          }
        }
        // Set BOTH markers: the v2 marker gates this migration; the legacy marker
        // stays satisfied so the old seed path can never re-fire on this device.
        try {
          ls.setItem(YOU_DOCK_MIGRATION_V2_STORAGE_KEY, '1');
        } catch {
          // Ignore — the migration still applies for this session.
        }
        try {
          ls.setItem(YOU_DOCK_INIT_STORAGE_KEY, '1');
        } catch {
          // Ignore write failures.
        }
        return docked;
      }
      return parseColumnGroups(raw, validKeys);
    } catch {
      return [];
    }
  });
  // The circle key whose HEADER is currently being drag-grouped, mirrored in a
  // ref for the event-time `dragover`/`drop` handlers (which can't read state
  // mid-gesture) — deliberately SEPARATE from the person-card `draggingRef` so a
  // column-group gesture and a person-card reassignment never cross wires.
  const groupDraggingRef = useRef<CircleKey | null>(null);
  const [groupDragKey, setGroupDragKey] = useState<CircleKey | null>(null);
  // The lead key of the slot currently hovered during a header drag — drives the
  // group drop-target highlight (distinct from the card-drop `overKey`).
  const [groupOverKey, setGroupOverKey] = useState<CircleKey | null>(null);
  // The circle whose header-kebab RENAME dialog is open (null = closed). Rename
  // is a REAL circle mutation (`renameCircle`) that syncs — unlike grouping.
  const [renameTarget, setRenameTarget] = useState<{ key: CircleKey; label: string } | null>(null);
  // The circle whose header-kebab DELETE (+ reassign) dialog is open. Delete is a
  // REAL circle mutation (`deleteCircle`) requiring a reassignment target for its
  // members — it syncs, unlike the purely-visual grouping.
  const [deleteTarget, setDeleteTarget] = useState<{ key: CircleKey; label: string } | null>(null);
  // The GROUP circle whose header-kebab RENAME dialog is open (null = closed).
  // Rename updates only the group's display name (`onRenameGroup` → the
  // repository `renameGroupCircle`); members / closeness rings are untouched.
  const [groupRenameTarget, setGroupRenameTarget] = useState<{ key: CircleKey; label: string } | null>(
    null,
  );
  // The GROUP circle whose header-kebab DELETE confirm is open. Deleting a group
  // removes the grouping ONLY (members keep their ring), so — unlike a closeness
  // delete — it needs no reassignment target, just a confirm (`onDeleteGroup`).
  const [groupDeleteTarget, setGroupDeleteTarget] = useState<{ key: CircleKey; label: string } | null>(
    null,
  );

  const targetSet = useMemo(() => new Set(moveTargets), [moveTargets]);
  // A drop is allowed iff the destination is a real move target (never the intake
  // "New" inbox) and it isn't the person's current circle — the exact set the
  // native swipe can reach. `circleLocked` never blocks a manual move (it doesn't
  // on the swipe either), so it's honored by mirroring that same behavior.
  const canDrop = useCallback(
    (from: CircleKey, target: CircleKey) => target !== from && targetSet.has(target),
    [targetSet],
  );

  // Empty-board (no REAL contacts) detection: true when NO circle holds any
  // person. Derived from the unfiltered `byCircle` buckets (NOT the search-
  // filtered `membersFor`), so a search that hides everyone never mistakes a
  // populated board for empty. This is the sole trigger for the illustrative
  // SAMPLE card — no special "skipped onboarding" flag is needed: a desktop
  // "Skip for now" simply lands the user on an empty Circles board, which then
  // shows the sample so the board never reads as blank.
  const isEmptyBoard = useMemo(
    () => Object.values(byCircle).every((list) => (list?.length ?? 0) === 0),
    [byCircle],
  );

  // Which column hosts the sample card when empty: prefer "Close" (a friendly,
  // central ring), else the first real move target, else the first visible
  // column. Only a real move target is eligible so the sample sits in a genuine
  // circle, never the intake "New" inbox.
  const demoCircleKey = useMemo<CircleKey | null>(() => {
    if (targetSet.has('close')) return 'close';
    return moveTargets[0] ?? order[0] ?? null;
  }, [targetSet, moveTargets, order]);

  // The adjacent circle the sample card GLIDES to (and back from) to demonstrate
  // re-ranking. Prefer another real move target so the card reads as switching
  // between two genuine circles; fall back to any other visible column.
  const demoTargetKey = useMemo<CircleKey | null>(() => {
    if (!demoCircleKey) return null;
    const otherTarget = moveTargets.find((k) => k !== demoCircleKey);
    return otherTarget ?? order.find((k) => k !== demoCircleKey) ?? null;
  }, [demoCircleKey, moveTargets, order]);

  // Inner-list padding (see the `.dbc-scroll` member list below). Kept in sync so
  // the animated sample card lines up exactly where a real first card would sit.
  const LIST_PADDING = 10;

  // Measure the demo + target column lists and compute the sample card's resting
  // position (over the demo circle's first-card slot) and its glide distance (one
  // column pitch, so it lands in the SAME slot of the adjacent circle). Runs after
  // layout and on every resize; no-ops without a DOM (test renderer) so the card
  // simply renders static there.
  // The column the sample currently rests over: wherever the user last dropped
  // it, else its default demo circle. Drives both its resting position and the
  // circle it drags FROM.
  const activeSampleKey = sampleCircle ?? demoCircleKey;

  const measureSample = useCallback(() => {
    const board = boardRef.current;
    const fromEl = activeSampleKey ? columnListRefs.current.get(activeSampleKey) : undefined;
    const toEl = demoTargetKey ? columnListRefs.current.get(demoTargetKey) : undefined;
    if (!board || !fromEl || !toEl || typeof board.getBoundingClientRect !== 'function') {
      return;
    }
    const b = board.getBoundingClientRect();
    const from = fromEl.getBoundingClientRect();
    const to = toEl.getBoundingClientRect();
    setSampleAnim({
      left: from.left - b.left + LIST_PADDING,
      top: from.top - b.top + LIST_PADDING,
      width: Math.max(0, from.width - LIST_PADDING * 2),
      travel: to.left - from.left,
    });
  }, [activeSampleKey, demoTargetKey]);

  useEffect(() => {
    // Guard for the DOM-less RN test renderer, where `window` exists but has no
    // `addEventListener` — there the sample card just renders static (no travel).
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    // Defer the state update to the next frame (an async callback, not a synchronous
    // setState in the effect body) — this both measures after layout is committed and
    // keeps the effect free of cascading-render state updates. `sampleAnim` is not an
    // effect dependency, so this never re-triggers the effect.
    if (!isEmptyBoard) {
      const raf = requestAnimationFrame(() => setSampleAnim(null));
      return () => cancelAnimationFrame(raf);
    }
    // Measure once layout is committed, then keep aligned across window resizes.
    const raf = requestAnimationFrame(measureSample);
    window.addEventListener('resize', measureSample);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', measureSample);
    };
  }, [isEmptyBoard, measureSample]);

  // Drive the empty-state SAMPLE card glide with the Web Animations API using
  // CONCRETE px keyframes (the measured column pitch, with a full-column-pitch
  // fallback via `resolveSampleTravel`). We deliberately do NOT animate a CSS
  // `var()` inside `@keyframes`: Chromium/Electron won't interpolate an
  // *unregistered* custom property used as a length, and — crucially — a running
  // CSS animation does not re-resolve that var when we set it AFTER measuring, so
  // the card "just sat there" translating 0 → 0. Starting a WAAPI animation here
  // (re-run whenever the measured travel changes) guarantees visible motion in the
  // desktop shell, and it uses the fallback distance even before measurement lands.
  useEffect(() => {
    // Only while the sample card is actually mounted: an empty board with a demo circle.
    if (!isEmptyBoard || !demoCircleKey) return;
    // Once the user grabs the sample, stop auto-gliding for good so the animation
    // never fights the drag; the card simply stays where it's dropped.
    if (sampleInteracted) return;
    const el = sampleRef.current;
    // Respect reduced-motion: leave the card completely static.
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // If we can't (or shouldn't) animate — DOM-less test renderer, no WAAPI, or
    // reduced-motion — there's no glide to wait through, so jump straight to the
    // "Try it now" prompt.
    if (!el || typeof el.animate !== 'function' || prefersReduced) {
      setGlideDone(true);
      return;
    }
    // Run the glide a FIXED number of times (see `SAMPLE_GLIDE_TIMING`) rather
    // than forever; when it finishes on its own, flip to the "Try it now" prompt.
    setGlideDone(false);
    const travel = resolveSampleTravel(sampleAnim?.travel ?? 0);
    const animation = el.animate(sampleGlideKeyframes(travel), SAMPLE_GLIDE_TIMING);
    animation.onfinish = () => setGlideDone(true);
    return () => animation.cancel();
    // `isEmptyBoard`/`demoCircleKey` gate the sample card's existence;
    // `sampleAnim?.travel` re-runs the animation with the real measured pitch once
    // layout is committed. `sampleInteracted` flipping true tears the animation
    // down (cleanup cancel) and then early-returns above, so the glide never
    // restarts after a drag.
  }, [isEmptyBoard, demoCircleKey, sampleAnim?.travel, sampleInteracted]);

  // The buckets + counts the board actually RENDERS from: the parent's authoritative
  // `byCircle`/`counts` with any in-flight optimistic move applied on top. For each
  // pending move we pull the person out of EVERY column that currently lists them
  // (the parent can transiently show them in both the source — a pending-move ghost
  // — and the target once the reload lands) and place a single card in the target,
  // re-stamped to the target circle so its avatar tint/meta match. Counts follow the
  // card. With no pending moves this is the parent's data verbatim (no extra work).
  const { byCircle: effectiveByCircle, counts: effectiveCounts } = useMemo(() => {
    if (optimisticMoves.size === 0) return { byCircle, counts };
    const nextBy: Record<string, Person[]> = { ...byCircle };
    const nextCounts: Record<string, number> = { ...counts };
    optimisticMoves.forEach(({ from, to }, personId) => {
      // Once the authoritative data has settled the person into the target column
      // (and nowhere else), applying the overlay would only re-append them out of
      // their sorted slot — so treat a caught-up entry as a no-op here and let the
      // reconcile effect prune it. We only relocate while the person is still shown
      // OUTSIDE the target (the pre-reload circle, or a lingering source ghost).
      const outsideTarget = Object.keys(nextBy).some(
        (key) => key !== to && nextBy[key].some((p) => p.id === personId),
      );
      if (!outsideTarget) return;
      let moved: Person | undefined;
      for (const key of Object.keys(nextBy)) {
        const bucket = nextBy[key];
        const found = bucket.find((p) => p.id === personId);
        if (!found) continue;
        moved = moved ?? found;
        nextBy[key] = bucket.filter((p) => p.id !== personId);
      }
      if (!moved) return;
      nextCounts[from] = Math.max(0, (nextCounts[from] ?? 0) - 1);
      if (nextBy[to]) {
        nextBy[to] = [...nextBy[to], { ...moved, circle: to }];
        nextCounts[to] = (nextCounts[to] ?? 0) + 1;
      }
    });
    return { byCircle: nextBy, counts: nextCounts };
  }, [byCircle, counts, optimisticMoves]);

  // Reconcile (prune) the optimistic overlay against the authoritative data as
  // reloads arrive: an entry is STALE once the parent no longer lists the person
  // in any column other than the target (the reload landed them there and any
  // source-slot ghost dissolved, or they were deleted). Keeping the entry until
  // then is what makes the optimistic card survive the refetch with no snap-back;
  // pruning it afterwards keeps the overlay from ever hijacking a LATER move of the
  // same person. The actual state update is deferred to a microtask so it never
  // fires a synchronous cascading re-render from the effect body — timing is purely
  // cosmetic since a settled entry is already a no-op in the derivation above. A
  // failed write is rolled back eagerly in `commitMove` instead.
  useEffect(() => {
    if (optimisticMoves.size === 0) return;
    const stale: string[] = [];
    optimisticMoves.forEach(({ to }, personId) => {
      const outsideTarget = Object.keys(byCircle).some(
        (key) => key !== to && (byCircle[key] ?? []).some((p) => p.id === personId),
      );
      if (!outsideTarget) stale.push(personId);
    });
    if (stale.length === 0) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setOptimisticMoves((prev) => {
        let changed = false;
        const next = new Map(prev);
        for (const id of stale) if (next.delete(id)) changed = true;
        return changed ? next : prev;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [byCircle, optimisticMoves]);

  // Columns ALWAYS render their full circle membership. The designated self
  // person is pinned in the fixed "You" column, so keep them OUT of every real
  // circle column — they only ever appear once (in "You"), never duplicated in
  // whatever ring their imported row happens to sit in.
  const selfId = selfPerson?.id ?? null;
  const membersFor = useCallback(
    (key: CircleKey): Person[] => {
      const list = effectiveByCircle[key] ?? [];
      return selfId ? list.filter((p) => p.id !== selfId) : list;
    },
    [effectiveByCircle, selfId],
  );

  // Flat id→person lookup across every column, so a POOLED card for one of the
  // local user's OWN contributions (`mine`, keyed by `localContribId` = a local
  // person id) can resolve that person's avatar from the SAME source the personal
  // `BoardCard` uses — which demonstrably renders a face on web — instead of
  // depending on the contribution's stored `photoThumb` (which may be null on
  // rows contributed before avatars were carried, or from a peer).
  const peopleById = useMemo(() => {
    const map = new Map<string, Person>();
    for (const list of Object.values(byCircle)) {
      for (const person of list ?? []) map.set(person.id, person);
    }
    return map;
  }, [byCircle]);

  const closeMenu = useCallback(() => setMenu(null), []);

  // Commit a real (non-sample) DRAG-DROP circle move OPTIMISTICALLY: render the
  // card in the target column right away, then fire the SAME `onMove` repository
  // commit the native swipe uses. If that background write actually REJECTS, roll
  // the card back to its origin circle (dropping the optimistic entry so the
  // authoritative data — which the failed write never changed — shows through
  // again) and surface the failure rather than swallowing it. On success we do
  // nothing here: the reconcile effect clears the entry once the reload confirms
  // the target, so the card never flashes back to the origin mid-refetch. Only the
  // drag path is optimistic — the "Move to …" context-menu action keeps calling
  // `onMove` directly, unchanged.
  const commitMove = useCallback(
    (id: string, from: CircleKey, name: string, target: CircleKey, index: number) => {
      // CASE B: dropping onto a SHARED circle is an ADD/overlay — the parent's
      // `onMove` contributes the friend to that pool WITHOUT changing their
      // personal `circle`. Skip the optimistic move overlay entirely so the card
      // snaps back to its personal column (the authoritative `byCircle` never
      // moves the person), and don't misread the resolved write as a rollback.
      // A drop onto a NON-shared ring is a genuine personal move and keeps the
      // optimistic overlay below unchanged.
      const toShared = sharedByCircle?.[target]?.sharedCircleId;
      const fromShared = sharedByCircle?.[from]?.sharedCircleId;
      if (toShared && toShared !== fromShared) {
        void Promise.resolve(onMove(id, from, name, target, index)).then(undefined, (err: unknown) => {
          console.error('Failed to add contact to a shared circle', err);
        });
        return;
      }
      setOptimisticMoves((prev) => {
        const next = new Map(prev);
        next.set(id, { from, to: target });
        return next;
      });
      const result = onMove(id, from, name, target, index);
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        void (result as Promise<unknown>).then(undefined, (err: unknown) => {
          setOptimisticMoves((prev) => {
            if (!prev.has(id)) return prev;
            const next = new Map(prev);
            next.delete(id);
            return next;
          });
          console.error('Failed to move contact to a new circle', err);
        });
      }
    },
    [onMove, sharedByCircle],
  );

  const handleDrop = useCallback(
    (targetKey: CircleKey, releasePoint?: { x: number; y: number }) => {
      const d = draggingRef.current;
      draggingRef.current = null;
      setDragId(null);
      setDragFrom(null);
      setOverKey(null);
      if (!d) return;
      // A POOLED shared-circle card dragged OUT of its shared column takes that
      // contact out of the pool — never a personal move and never a delete of any
      // local person. Dropping back on the SAME column is a no-op.
      //
      // WHICH removal depends on whose contribution it is: your own is a
      // WITHDRAW (a tombstone on your row), a peer's is an EVICTION (your own row
      // naming theirs). Both leave every local `people` record alone, and an
      // eviction additionally never writes the contributor's contribution row.
      if (d.pooled) {
        // The drop fires on the target column; `dragend` also fires on the source
        // and clears the trailing smoke, but stop it here too so the cloud never
        // lingers if a browser skips/reorders `dragend`.
        stopPooledSmoke();
        if (targetKey !== d.from) {
          // The card is leaving the pool → play a POOF puff at the RELEASE point
          // (where the cursor actually let go — reliably over the target column
          // and on-screen), falling back to the card's start position under the
          // test renderer. Decorative; never gates the withdraw write.
          triggerPoof(
            releasePoint && Number.isFinite(releasePoint.x) ? releasePoint : d.rect,
          );
          const removal = d.pooled.mine
            ? onWithdrawFromShared?.(d.pooled.sharedCircleId, d.pooled.localContribId)
            : onRemoveFromSharedPool?.(d.pooled.sharedCircleId, d.pooled.wireId);
          void Promise.resolve(removal).then(undefined, (err: unknown) => {
            console.error('Failed to remove contact from a shared circle', err);
          });
        }
        return;
      }
      // A GROUP-circle member dragged OUT of its group column REMOVES that
      // membership — never a closeness move and never a delete of the person.
      // Dropping back on the SAME group column is a no-op. Mirrors the pooled
      // withdraw: a POOF at the release point, then the membership delete (which
      // leaves `people.circle` untouched, so their ring is preserved).
      if (groupKeySet.has(d.from)) {
        stopPooledSmoke();
        if (targetKey !== d.from) {
          triggerPoof(releasePoint && Number.isFinite(releasePoint.x) ? releasePoint : d.rect);
          void Promise.resolve(onRemoveFromGroup?.(d.from, d.id)).then(
            undefined,
            (err: unknown) => {
              console.error('Failed to remove contact from a group circle', err);
            },
          );
        }
        return;
      }
      // The illustrative SAMPLE card is NON-PERSISTENT: a valid drop just settles
      // it into the target column visually (local state) — it is never written to
      // the DB, never becomes a real person, and is never counted. Same drop rules
      // as a real card (intake "New" and the current circle are no-ops).
      if (d.sample) {
        // They tried the demo → advance the banner to its success state. The
        // settle itself stays purely visual (never a repository move).
        setSampleTried(true);
        if (canDrop(d.from, targetKey)) setSampleCircle(targetKey);
        return;
      }
      if (canDrop(d.from, targetKey)) {
        commitMove(d.id, d.from, d.name, targetKey, d.index);
      }
    },
    [
      canDrop,
      commitMove,
      onWithdrawFromShared,
      onRemoveFromSharedPool,
      triggerPoof,
      stopPooledSmoke,
      groupKeySet,
      onRemoveFromGroup,
    ],
  );

  // Start dragging the SAMPLE card: stop the auto-glide, then reuse the exact
  // same drag machinery real cards use (the ref the columns' `dragover`/`drop`
  // read, plus the `dragFrom` state that highlights valid targets). The `sample`
  // flag routes its drop to the non-persistent settle above.
  const handleSampleDragStart = useCallback(() => {
    if (!activeSampleKey) return;
    setSampleInteracted(true);
    const info: DragInfo = {
      id: SAMPLE_DRAG_ID,
      from: activeSampleKey,
      name: SAMPLE_PERSON.name,
      index: 0,
      sample: true,
    };
    draggingRef.current = info;
    setDragId(SAMPLE_DRAG_ID);
    setDragFrom(activeSampleKey);
  }, [activeSampleKey]);

  const handleSampleDragEnd = useCallback(() => {
    draggingRef.current = null;
    setDragId(null);
    setDragFrom(null);
    setOverKey(null);
    // Any completed drag gesture counts as "tried it" (covers a drop outside a
    // column, where `handleDrop` doesn't fire) → show the success copy.
    setSampleTried(true);
  }, []);

  // Commit a new grouping to BOTH state and localStorage. localStorage is the
  // sole home for this preference (web-only, never synced) — writing here keeps
  // it out of any effect that could race the mount-time restore. Failures to
  // persist (quota / disabled storage) are swallowed so the in-session layout
  // still updates. This touches NO synced data.
  const persistColumnGroups = useCallback((next: CircleKey[][]) => {
    setColumnGroups(next);
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      window.localStorage.setItem(COLUMN_GROUPS_STORAGE_KEY, serializeColumnGroups(next));
    } catch {
      // Ignore write failures (private mode / quota) — layout still updates.
    }
  }, []);

  // Stack `sourceKey`'s column onto `targetKey`'s slot (purely visual). Always
  // re-sanitized against the live `order` so the stored grouping never carries a
  // stale key. Never calls `onMove` / touches assignments.
  const handleGroupColumns = useCallback(
    (sourceKey: CircleKey, targetKey: CircleKey) => {
      persistColumnGroups(
        sanitizeColumnGroups(groupColumnsLayout(columnGroups, sourceKey, targetKey), effectiveOrder),
      );
    },
    [columnGroups, effectiveOrder, persistColumnGroups],
  );

  // Split `key` back out of its shared slot into its own column.
  const handleSplitColumn = useCallback(
    (key: CircleKey) => {
      persistColumnGroups(sanitizeColumnGroups(splitColumn(columnGroups, key), effectiveOrder));
    },
    [columnGroups, effectiveOrder, persistColumnGroups],
  );

  // Begin a column-group drag from a header handle. Uses the DEDICATED group ref
  // (never `draggingRef`), so the columns' person-card drop logic stays inert for
  // this gesture and vice-versa.
  const handleGroupDragStart = useCallback((key: CircleKey) => {
    groupDraggingRef.current = key;
    setGroupDragKey(key);
  }, []);

  const handleGroupDragEnd = useCallback(() => {
    groupDraggingRef.current = null;
    setGroupDragKey(null);
    setGroupOverKey(null);
  }, []);

  // Drop a dragged header onto a column slot → group them. No-op when dropping a
  // header onto its own slot (source already shares that slot).
  const handleGroupDrop = useCallback(
    (targetKey: CircleKey) => {
      const source = groupDraggingRef.current;
      groupDraggingRef.current = null;
      setGroupDragKey(null);
      setGroupOverKey(null);
      // Group-circle columns are standalone and never participate in the visual
      // column-grouping (they render no grip, so they're never a source; guard the
      // target too so a closeness header can't be stacked onto one).
      if (!source || source === targetKey || groupKeySet.has(targetKey)) return;
      handleGroupColumns(source, targetKey);
    },
    [handleGroupColumns, groupKeySet],
  );

  // Drop a dragged header ANYWHERE that is NOT a column (the scroll row's empty
  // gaps / padding / trailing space) → un-dock (split) it back into its own
  // standalone column. This is the IMPLICIT counterpart to grouping: "drop on a
  // column = group; drop anywhere else = undock" — no dedicated drop zone. Reads
  // + clears the group ref FIRST, so if a real column already handled the drop
  // (clearing the ref in `handleGroupDrop`) this bubbled fallback is a harmless
  // no-op and re-group vs. undock never both fire. Splitting an already-standalone
  // circle is itself a no-op, so an accidental outside drop is always safe.
  const handleGroupDropOutside = useCallback(() => {
    const source = groupDraggingRef.current;
    groupDraggingRef.current = null;
    setGroupDragKey(null);
    setGroupOverKey(null);
    if (!source) return;
    handleSplitColumn(source);
  }, [handleSplitColumn]);

  // The visible column SLOTS: each is one circle (its own column) or a grouped
  // set sharing one slot. Derived purely from the parent `order` + the local
  // grouping — no synced data involved.
  const slots = useMemo(
    () => computeColumnSlots(effectiveOrder, columnGroups),
    [effectiveOrder, columnGroups],
  );

  // Recompute whether the ‹ / › chevrons can page further. A 1px slack absorbs
  // sub-pixel rounding at the extremes. No-ops without a real element (the
  // DOM-less test renderer), leaving both arrows disabled unless a test provides
  // a scroll-node mock.
  const updateNavState = useCallback(() => {
    const el = scrollRowRef.current;
    if (!el || typeof el.scrollWidth !== 'number' || typeof el.clientWidth !== 'number') return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    setCanPageLeft(el.scrollLeft > 1);
    setCanPageRight(el.scrollLeft < maxScroll - 1);
  }, []);

  // Remember which ring the user is currently anchored on (the leftmost column
  // still at least partially in view) BY KEY, plus its pixel offset from the
  // current scroll edge, so `realignScrollAnchor` can restore the EXACT viewport
  // after a data update reorders the columns. Reads the live column geometry via
  // the `data-lead-key` markers on each column wrapper. No-ops without a real
  // scroll node (the DOM-less test renderer) unless a test provides a mock.
  const captureScrollAnchor = useCallback(() => {
    const el = scrollRowRef.current;
    if (!el || typeof el.querySelectorAll !== 'function') return;
    const cols = Array.from(el.querySelectorAll('[data-lead-key]')) as HTMLElement[];
    if (cols.length === 0) return;
    const scrollLeft = typeof el.scrollLeft === 'number' ? el.scrollLeft : 0;
    // The leftmost column whose RIGHT edge is past the current scroll offset —
    // i.e. the first still-visible column. A 1px slack absorbs sub-pixel rounding.
    let anchorEl: HTMLElement | null = null;
    for (const col of cols) {
      const left = typeof col.offsetLeft === 'number' ? col.offsetLeft : 0;
      const width = typeof col.offsetWidth === 'number' ? col.offsetWidth : 0;
      if (left + width > scrollLeft + 1) {
        anchorEl = col;
        break;
      }
    }
    const target = anchorEl ?? cols[cols.length - 1] ?? null;
    const key = target?.getAttribute('data-lead-key');
    if (!target || !key) return;
    const left = typeof target.offsetLeft === 'number' ? target.offsetLeft : 0;
    scrollAnchorRef.current = { key: key as CircleKey, delta: left - scrollLeft };
  }, []);

  // Debounce state for `persistActiveCircleKey`: the timer plus the key it will write, kept
  // so the unmount cleanup can FLUSH a pending write rather than drop it (scrolling and
  // immediately closing the window should still be remembered).
  const persistActiveCircleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPersistRef = useRef<CircleKey | null>(null);
  // Remember the anchored ring BY KEY so a full page reload can restore it (see the
  // `scrollAnchorRef` seed above). Debounced — see the constant's doc. Best-effort: the
  // module swallows write failures (private mode, quota), which only costs the next reload
  // its restore.
  const persistActiveCircleKey = useCallback((key: CircleKey) => {
    pendingPersistRef.current = key;
    if (persistActiveCircleTimerRef.current) clearTimeout(persistActiveCircleTimerRef.current);
    persistActiveCircleTimerRef.current = setTimeout(() => {
      persistActiveCircleTimerRef.current = null;
      pendingPersistRef.current = null;
      writeActiveCircleSync(localActiveCircleStore(), key);
    }, ACTIVE_CIRCLE_PERSIST_DEBOUNCE_MS);
  }, []);
  useEffect(
    () => () => {
      if (persistActiveCircleTimerRef.current) {
        clearTimeout(persistActiveCircleTimerRef.current);
        persistActiveCircleTimerRef.current = null;
      }
      const pending = pendingPersistRef.current;
      pendingPersistRef.current = null;
      if (pending) writeActiveCircleSync(localActiveCircleStore(), pending);
    },
    [],
  );

  // Live scroll handler: keep the chevron enabled/disabled state honest AND
  // record the user's anchored ring, so a background sync that reorders the
  // columns can snap the SAME ring back under the viewport.
  const handleScrollRow = useCallback(() => {
    updateNavState();
    captureScrollAnchor();
    const anchored = scrollAnchorRef.current;
    if (anchored) persistActiveCircleKey(anchored.key);
  }, [updateNavState, captureScrollAnchor, persistActiveCircleKey]);

  // Page the horizontal column row by ONE circle at a time. The pitch is the live
  // (responsive) column width + the inter-column gap, measured from the first
  // rendered column, with the min-width constant as a fallback. Smooth-scrolls
  // when supported, else jumps.
  const pageColumns = useCallback((direction: 1 | -1) => {
    const el = scrollRowRef.current;
    if (!el) return;
    const firstCol =
      typeof el.querySelector === 'function'
        ? (el.querySelector('.dbc-col') as HTMLElement | null)
        : null;
    const colWidth = firstCol?.getBoundingClientRect?.().width ?? SAMPLE_COLUMN_MIN_WIDTH;
    const pitch = colWidth + SAMPLE_COLUMN_GAP;
    if (typeof el.scrollBy === 'function') {
      el.scrollBy({ left: direction * pitch, behavior: 'smooth' });
    } else {
      el.scrollLeft += direction * pitch;
    }
  }, []);

  // Initialize the chevron enabled/disabled state after layout and keep it in
  // sync on window resize (column widths are responsive). Live scroll changes are
  // handled by the row's own `onScroll` (below). Guards `window` for the RN test
  // env, mirroring the sample-card measurement effect.
  useEffect(() => {
    updateNavState();
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    window.addEventListener('resize', updateNavState);
    return () => window.removeEventListener('resize', updateNavState);
  }, [updateNavState, order.length]);

  // The column key sequence the board's CURRENT `scrollLeft` was laid out against, so the
  // realign below can tell a REAL reorder from a bare store-version bump.
  const laidOutColumnKeysRef = useRef<CircleKey[] | null>(null);

  // Keep the desktop board on the user's ring across a data update that REORDERS
  // the columns — a sync inserting/removing the intake "New" page, or a merged
  // circle-set change. The board is positioned by native DOM scroll, which the
  // browser preserves in PIXELS across a re-render, so an order shift would
  // otherwise slide a DIFFERENT (more-inward) ring under the unchanged
  // `scrollLeft` (the reported "after a sync the desktop board jumps back to
  // Inner"). We restore the remembered anchor ring (`scrollAnchorRef`) to its
  // exact prior viewport offset whenever the column order actually changes — falling back
  // to the first column ONLY if that ring no longer exists after the merge. The
  // FIRST run just SEEDS the anchor from the current (initial) position, so the
  // designed initial landing is untouched. A layout effect (not `useEffect`) so the
  // snap lands BEFORE paint and a background sync never visibly slides the board.
  useLayoutEffect(() => {
    const el = scrollRowRef.current;
    if (!el || typeof el.querySelectorAll !== 'function') return;
    const columnKeys = slots.flat();
    const laidOutColumnKeys = laidOutColumnKeysRef.current;
    laidOutColumnKeysRef.current = columnKeys;
    const anchor = scrollAnchorRef.current;
    if (anchor === null) {
      // Seed on first layout from the leftmost visible column so even a
      // never-scrolled user (still on the leading ring) is preserved when the
      // intake page later appears in front.
      captureScrollAnchor();
      return;
    }
    // Nothing moved: a sync that only rewrites row data still rebuilds `slots` as a new
    // array, and re-snapping on that is NOT the no-op it looks like. There is no reorder to
    // compensate for, and forcing `scrollLeft` back onto the last-captured anchor can only
    // undo a scroll that is still in flight — the browser dispatches `scroll` asynchronously,
    // so `scrollAnchorRef` lags the real viewport whenever a render lands between the two.
    // (The phone hits the same race harder; see the pager's realign in `(tabs)/circles.tsx`.)
    if (laidOutColumnKeys && sameCircleOrder(laidOutColumnKeys, columnKeys)) return;
    const cols = Array.from(el.querySelectorAll('[data-lead-key]')) as HTMLElement[];
    const match = cols.find((col) => col.getAttribute('data-lead-key') === anchor.key) ?? null;
    if (!match) {
      // The anchored ring vanished after the merge (the intake page cleared, or a
      // circle was deleted) → default to the first column and re-seed the anchor.
      if (typeof el.scrollLeft === 'number') el.scrollLeft = 0;
      scrollAnchorRef.current = null;
      captureScrollAnchor();
      updateNavState();
      // Prune the durable copy too, so a later reload doesn't keep retrying (and missing)
      // the vanished key. Cast, not just annotate: `captureScrollAnchor()` reseeds the ref
      // internally, which TS's control-flow analysis can't see through — it otherwise still
      // treats this read as the literal `null` assigned four lines up.
      const reseeded = scrollAnchorRef.current as { key: CircleKey; delta: number } | null;
      if (reseeded) persistActiveCircleKey(reseeded.key);
      return;
    }
    const left = typeof match.offsetLeft === 'number' ? match.offsetLeft : 0;
    const maxScroll =
      typeof el.scrollWidth === 'number' && typeof el.clientWidth === 'number'
        ? Math.max(0, el.scrollWidth - el.clientWidth)
        : Number.POSITIVE_INFINITY;
    const nextScrollLeft = Math.min(Math.max(0, left - anchor.delta), maxScroll);
    if (typeof el.scrollLeft === 'number' && Math.abs(el.scrollLeft - nextScrollLeft) > 1) {
      el.scrollLeft = nextScrollLeft;
    }
    // Re-derive the delta against the restored position so a subsequent realign
    // stays exact, then refresh the chevron state.
    scrollAnchorRef.current = { key: anchor.key, delta: left - nextScrollLeft };
    updateNavState();
    persistActiveCircleKey(anchor.key);
    // Reacts to column ORDER/layout changes only (via `slots`), never to its own
    // scroll writes — a plain user scroll updates the anchor through
    // `handleScrollRow`, so it must not re-trigger this snap.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slots]);

  return (
    <div
      data-testid={CIRCLES_BOARD_TESTID}
      ref={boardRef}
      style={{
        // Positioning context for the absolutely-positioned animated SAMPLE card
        // overlay (rendered below the column row) so it can glide freely between
        // columns without being clipped by any column's own `overflow: hidden`.
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        boxSizing: 'border-box',
        // OPTION-B RAIL TRANSPARENCY (desktop/web-only — this is the .web board variant; the native
        // sibling CirclesBoard.tsx returns null, so mobile is unaffected). The board paints the THEMED
        // background (`c.bg`) so the main circle view obeys the theme — dark in dark mode, light in
        // light mode. This does NOT defeat the Electron left rail's see-through: the rail's
        // backdrop-filter samples whatever pixels the board paints under it, so the columns/cards
        // scrolling beneath the frosted rail still show through — now over a correct themed backdrop
        // instead of a white/vibrancy one. (An earlier spike set this to `transparent`, which exposed
        // a white layer behind the webview in dark mode; restoring `c.bg` is the fix.) The
        // `desktopRailInset()` left padding on the header/controls/columns keeps their content clear of
        // the rail; only the background extends under it.
        background: c.bg,
        color: c.ink,
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',
      }}>
      {/* A tiny structural stylesheet (no theme colors) gives cards a grab/grabbing cursor so
          the drag affordance is obvious, plus a subtle menu-item hover wash.
          In dark mode we also theme the scrollbars on the board's scroll containers
          (`.dbc-scroll`) — both the vertical member lists AND the horizontal column row —
          so they read as a thin, subtle dark scrollbar instead of the light/default one
          that clashes with the dark surfaces. Light mode keeps the platform default. */}
      <style>{HOVER_CSS}{isDark ? darkScrollbarCss(c) : ''}</style>

      <div
        style={{
          padding: '16px 20px 8px',
          // Clear the desktop nav rail so the "Friend / Circles" header isn't hidden behind it.
          paddingLeft: boardGutterLeft,
          display: 'flex',
          alignItems: 'center',
          gap: 12,
        }}>
        {/* Page title block — an uppercase tracked Eyebrow "Friend" kicker over a
            Newsreader serif "Circles" title, mirroring the native Circles header
            and the app's other page titles. Left-aligned at the header gutter. The
            top-right of the header is intentionally left clear for the GLOBAL
            people-search box (mounted once in the tabs layout) that floats there
            on every tab. */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span
            style={{
              fontSize: 12,
              fontWeight: 700,
              letterSpacing: 0.7,
              textTransform: 'uppercase',
              color: c.faint,
            }}>
            {BOARD_EYEBROW}
          </span>
          <h1
            style={{
              margin: 0,
              fontFamily: SERIF_TITLE_FONT_FAMILY,
              fontSize: 30,
              lineHeight: '36px',
              letterSpacing: -0.3,
              fontWeight: 500,
              color: c.ink,
            }}>
            {BOARD_TITLE}
          </h1>
        </div>
      </div>

      {/* Board control row: the within-circle sort DROPDOWN (A–Z / Last contacted /
          Has photo; the actual sort happened upstream, shared with the native
          pager — this just reflects + changes it) and the "+ Friend" / "+ Circle"
          add chips pushed to the right. Search (both PEOPLE and MESSAGES) now
          lives entirely in the global top-right header box, so the board no longer
          owns a search field. */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '0 20px 8px',
          // Clear the desktop nav rail so the Sort / add chips aren't hidden behind it.
          paddingLeft: boardGutterLeft,
          flexWrap: 'wrap',
        }}>
        <span style={{ fontSize: 12.5, fontWeight: 600, color: c.muted }}>Sort</span>
        <BoardSortMenu sort={sort} colors={c} onSelectSortField={onSelectSortField} />
        <div style={{ flex: 1 }} />
        {/* Global add actions, styled as chips to match the Sort chips. Board-wide
            (not scoped to a column): "+ Friend" opens the `/new-contact` Dialog
            (no circle → default Network destination), "+ Circle" opens
            `/new-circle`. Moved here from the header top-right — beneath the
            (relocated) search — per the control-row layout. */}
        <BoardAddChip label="+ Friend" ariaLabel="New friend" colors={c} onClick={() => onNewContact()} />
        <BoardAddChip label="+ Circle" ariaLabel="Add circle" colors={c} onClick={() => onNewCircle()} />
      </div>

      {/* Column-scroll area wrapper: a relative box so the ‹ / › edge chevrons can
          be pinned, vertically centered, to its left/right edges over the columns
          (like the sample overlay). `minHeight: 0` lets the inner scroll row size
          correctly inside the flex column. */}
      <div style={{ position: 'relative', flex: 1, display: 'flex', minHeight: 0 }}>
        <div
          className="dbc-scroll"
          data-testid={CIRCLES_COLUMN_SCROLL_TESTID}
          ref={scrollRowRef}
          onScroll={handleScrollRow}
          // Row-background fallback for the IMPLICIT undock: a header (group) drag
          // dropped on the EMPTY row area (gaps / padding / trailing space), i.e.
          // not on a column slot, splits the dragged circle into its own column.
          // Only reacts to a header drag (`groupDraggingRef`), so person-card drags
          // are untouched; a slot drop fires first and clears the ref, making this a
          // no-op when a real column already handled the drop.
          onDragOver={(e) => {
            if (groupDraggingRef.current == null) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
          }}
          onDrop={(e) => {
            if (groupDraggingRef.current == null) return;
            e.preventDefault();
            handleGroupDropOutside();
          }}
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'row',
            gap: 14,
            padding: '8px 20px 20px',
            // Start the columns just RIGHT of the desktop nav rail so the leading "You" column is
            // reachable (never trapped under the rail) at scrollLeft 0. This padding scrolls WITH the
            // content, so as the user scrolls, earlier columns pass UNDER the translucent rail and
            // show through its blur — the effect kept intact — while the first column stays reachable.
            paddingLeft: boardGutterLeft,
            overflowX: 'auto',
            alignItems: 'stretch',
            boxSizing: 'border-box',
            // Drag-mode cue: while a column header is in flight, wash the board
            // background with a faint accent tint so it's obvious the board is in
            // "rearrange columns" mode (paired with the per-slot opacity dim below).
            background: groupDragKey != null ? withAlpha(c.accent, 0.05) : 'transparent',
            transition: 'background 140ms ease',
          }}>
          {slots.map((slot) => {
          // A SLOT is one column position holding either a single circle or a
          // grouped set of circles STACKED vertically (each keeps its own header
          // + people). The wrapper owns the responsive column width and the GROUP
          // drop target (header drags); each inner <section> keeps its own
          // person-card drop target unchanged.
          const slotKey = slot.join('+');
          const leadKey = slot[0];
          const grouped = slot.length > 1;

          // STANDALONE (split) "You" lane: the synthetic self column rendered on
          // its own as the leading, compact fixed lane (`dbc-you-col`, never an
          // equal-width `dbc-col`). It stays a group SOURCE (its header grip) and
          // a group DROP target, so it can be docked back onto a circle exactly
          // like any other column. It is NEVER a person-card drop target.
          if (slot.length === 1 && slot[0] === SELF_COLUMN_KEY) {
            const dimmedYou = groupDragKey != null && groupDragKey !== SELF_COLUMN_KEY;
            const isOverYou = dimmedYou && groupOverKey === SELF_COLUMN_KEY;
            return (
              <div
                key={slotKey}
                className="dbc-you-col"
                // Anchor marker for the by-KEY scroll preservation across a sync
                // reorder (see the scroll-anchor realign effect). The leading "You"
                // lane's key.
                data-lead-key={leadKey}
                onDragOver={(e) => {
                  const g = groupDraggingRef.current;
                  if (g == null || g === SELF_COLUMN_KEY) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (groupOverKey !== SELF_COLUMN_KEY) setGroupOverKey(SELF_COLUMN_KEY);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setGroupOverKey((cur) => (cur === SELF_COLUMN_KEY ? null : cur));
                  }
                }}
                onDrop={(e) => {
                  if (groupDraggingRef.current == null) return;
                  e.preventDefault();
                  handleGroupDrop(SELF_COLUMN_KEY);
                }}
                style={{
                  // A leading lane the same width as a real circle column, but
                  // only as tall as the self card (it collapses vertically via
                  // `alignSelf`, never stretching to the tallest column).
                  ...youColumnSizingStyle('lane'),
                  display: 'flex',
                  flexDirection: 'column',
                  borderRadius: 16,
                  outline: isOverYou ? `2px dashed ${c.accent}` : '2px dashed transparent',
                  outlineOffset: 2,
                  opacity: dimmedYou ? 0.55 : 1,
                  transition: 'outline-color 120ms ease, opacity 140ms ease',
                }}>
                <YouColumnSection
                  colors={c}
                  isDark={isDark}
                  person={selfPerson ?? null}
                  displayName={displayName}
                  onOpen={onOpen}
                  onOpenSetup={onOpenSelfSetup}
                  grouped={false}
                  onSplit={() => handleSplitColumn(SELF_COLUMN_KEY)}
                  onGroupDragStart={() => handleGroupDragStart(SELF_COLUMN_KEY)}
                  onGroupDragEnd={handleGroupDragEnd}
                />
              </div>
            );
          }
          // A slot is a valid group DROP target while a header from a DIFFERENT
          // slot is being dragged.
          const isGroupTarget = groupDragKey != null && !slot.includes(groupDragKey);
          const isGroupOver = isGroupTarget && groupOverKey === leadKey;
          // Drag-mode dim: while a header is being dragged, fade every OTHER slot so
          // the dragged column stays visually prominent (and the whole board reads
          // as "rearrange mode"). The dragged slot itself keeps full opacity.
          const dimmedForDrag = groupDragKey != null && !slot.includes(groupDragKey);
          return (
            <div
              key={slotKey}
              className="dbc-col"
              // Anchor marker (the slot's LEAD ring key) for the by-KEY scroll
              // preservation across a sync reorder (see the scroll-anchor realign
              // effect).
              data-lead-key={leadKey}
              // GROUP drop target: only reacts to a header (`groupDraggingRef`)
              // drag — person-card drags (`draggingRef`) are ignored here and
              // handled by the inner <section>s, so the two gestures never cross.
              onDragOver={(e) => {
                const g = groupDraggingRef.current;
                if (g == null || slot.includes(g)) return;
                // preventDefault is REQUIRED for the element to be a valid drop target.
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (groupOverKey !== leadKey) setGroupOverKey(leadKey);
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setGroupOverKey((cur) => (cur === leadKey ? null : cur));
                }
              }}
              onDrop={(e) => {
                if (groupDraggingRef.current == null) return;
                e.preventDefault();
                handleGroupDrop(leadKey);
              }}
              style={{
                // Columns fill the available width evenly (responsive), but never
                // squeeze below a comfortable floor — wide enough for a typical
                // first + last name and the last-contact subtitle to fit without
                // heavy truncation. Below this the row overflows into a horizontal
                // scroll instead of pinning the cards narrow.
                flex: '1 1 0',
                minWidth: 288,
                display: 'flex',
                flexDirection: 'column',
                // Vertical gap separates the stacked circle sections in a grouped slot.
                gap: 12,
                borderRadius: 16,
                // Group drop-target hint: a dashed accent ring around the whole slot.
                outline: isGroupOver ? `2px dashed ${c.accent}` : '2px dashed transparent',
                outlineOffset: 2,
                // Drag-mode opacity cue (see `dimmedForDrag`).
                opacity: dimmedForDrag ? 0.55 : 1,
                transition: 'outline-color 120ms ease, opacity 140ms ease',
              }}>
              {slot.map((key) => {
                // The DOCKED "You" column renders as the first (pinned-top)
                // section of its shared slot — its own header (with grip + Split
                // kebab) and pinned self card. It is NEVER a real circle, so it
                // skips the circle-section rendering below entirely.
                if (key === SELF_COLUMN_KEY) {
                  return (
                    <YouColumnSection
                      key={key}
                      colors={c}
                      isDark={isDark}
                      person={selfPerson ?? null}
                      displayName={displayName}
                      onOpen={onOpen}
                      onOpenSetup={onOpenSelfSetup}
                      grouped={grouped}
                      onSplit={() => handleSplitColumn(SELF_COLUMN_KEY)}
                      onGroupDragStart={() => handleGroupDragStart(SELF_COLUMN_KEY)}
                      onGroupDragEnd={handleGroupDragEnd}
                    />
                  );
                }
                // A GROUP-circle column (local, multi-membership). Rendered from the
                // separate `groupColumns` data (never `byCircle`), with a simplified
                // header (no rhythm/kebab/share/grip) and member cards whose drag-OUT
                // removes the membership only (routed via `handleDrop`'s group branch,
                // which never touches closeness). It IS a drop target so a member
                // released here (its own group) is a harmless no-op.
                const groupView = groupViewByKey.get(key);
                if (groupView) {
                  return (
                    <GroupColumnSection
                      key={key}
                      groupKey={key}
                      label={groupView.label}
                      members={groupView.members}
                      colors={c}
                      isDark={isDark}
                      circleColors={circleColors}
                      displayName={displayName}
                      dragId={dragId}
                      isOver={overKey === key}
                      onCardDragStart={(info) => {
                        draggingRef.current = info;
                        setDragId(info.id);
                        setDragFrom(info.from);
                        // Drag-OUT of a group removes the member — reuse the pooled
                        // trailing smoke so it reads as "leaving".
                        startPooledSmoke(info.rect);
                      }}
                      onCardDragEnd={() => {
                        draggingRef.current = null;
                        setDragId(null);
                        setDragFrom(null);
                        setOverKey(null);
                        stopPooledSmoke();
                      }}
                      onColumnDragOver={(e) => {
                        const d = draggingRef.current;
                        // A pooled or group-sourced card can be released on any
                        // OTHER column; nothing can be dropped INTO a group.
                        const droppableHere = d
                          ? d.pooled || groupKeySet.has(d.from)
                            ? key !== d.from
                            : false
                          : false;
                        if (droppableHere) {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                          if (overKey !== key) setOverKey(key);
                        }
                      }}
                      onColumnDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                          setOverKey((cur) => (cur === key ? null : cur));
                        }
                      }}
                      onColumnDrop={(e) => {
                        if (!draggingRef.current) return;
                        e.preventDefault();
                        handleDrop(key, { x: e.clientX, y: e.clientY });
                      }}
                      onOpen={onOpen}
                      // Header-kebab actions (Rename / Delete) + "Message all",
                      // matching a real circle card. Delete is the ONLY way to
                      // remove a Where-created group; each opens its dialog / route.
                      onRename={
                        onRenameGroup
                          ? () => setGroupRenameTarget({ key, label: groupView.label })
                          : undefined
                      }
                      onDelete={
                        onDeleteGroup
                          ? () => setGroupDeleteTarget({ key, label: groupView.label })
                          : undefined
                      }
                      onMessageAll={onMessageGroup ? () => onMessageGroup(key) : undefined}
                    />
                  );
                }
                const view = circleColors[key];
                const label = view?.label ?? key;
                const color = view?.color ?? c.faint;
                const tint = view?.tint ?? c.surfaceAlt;
                const total = effectiveCounts[key] ?? 0;
                const members = membersFor(key);
                // When this column is a SHARED circle, also render its pooled
                // roster (everyone's live contributions) as cards — de-duped
                // against the personal members already shown here so a person
                // contributed to their own column appears once, while one
                // contributed to a DIFFERENT column shows in both. Empty / not
                // shared → no pooled cards.
                const columnShared = sharedByCircle?.[key];
                // De-dupe the pooled roster against this column's personal members,
                // THEN order it by the active member sort — the same
                // `sortCircleMembers` rule the personal cards obey — so a shared
                // circle's pool honours "A–Z / Last contacted / Has photo" instead
                // of always trailing in arrival order. "Has photo" keys on the
                // loadable resolved face (`pooledContributionPhoto`), matching what
                // each pooled card actually renders.
                const pooled = columnShared
                  ? sortPooledContributions(
                      dedupePooledContributions(
                        sharedRosters?.[columnShared.sharedCircleId] ?? [],
                        members,
                      ),
                      sort,
                      peopleById,
                      displayName,
                    )
                  : [];
                // A SHARED column's "Message all" targets the POOLED roster (the
                // shared group of friends), not the local circle's `people`. Show
                // it whenever the pool has any contributions (use the RAW roster
                // length, not the de-duped `pooled` above, since a contribution
                // that matches a personal card is still part of the pool and the
                // composer de-dupes on its own). Falls back to the personal
                // "Message all" when the column isn't shared / the pool is empty.
                const sharedRosterCount = columnShared
                  ? (sharedRosters?.[columnShared.sharedCircleId]?.length ?? 0)
                  : 0;
                const canMessageShared =
                  !!columnShared && !!onMessageShared && sharedRosterCount > 0;
                const isOver = overKey === key;
                const droppable = dragFrom ? canDrop(dragFrom, key) : false;
                // Mirror the native header rule: the intake ("New Friends") inbox
                // has no reach-out rhythm, "Message all", or "+ New" — those belong
                // only to the real circles you file into and reach out from. Every
                // other column is a real circle and gets the full set of controls.
                const isIntake = key === INTAKE_CIRCLE_KEY;
                const days = cadenceDays[key] ?? 0;
                return (
                  <section
                    key={key}
                    aria-label={`${label} circle`}
                    className="dbc-colsection"
                    // PERSON-CARD drop target (reassign a person's circle) — the
                    // SAME behavior as before, per circle. Guarded on `draggingRef`
                    // so a column-group header drag falls through to the slot
                    // wrapper above instead of being treated as a card drop.
                    onDragOver={(e) => {
                      const d = draggingRef.current;
                      // A POOLED card can be dropped on ANY column other than its
                      // own to WITHDRAW (the whole point of "drag out of the pool"),
                      // so it isn't silently rejected on the intake/self column the
                      // way a personal move would be. A personal/sample card keeps
                      // the usual `canDrop` reach rule.
                      const droppableHere = d
                        ? d.pooled || groupKeySet.has(d.from)
                          ? key !== d.from
                          : canDrop(d.from, key)
                        : false;
                      if (droppableHere) {
                        // preventDefault is REQUIRED for a valid drop target.
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (overKey !== key) setOverKey(key);
                      }
                    }}
                    onDragLeave={(e) => {
                      // Only clear when the pointer truly leaves this column (not when
                      // moving between the column's own children).
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        setOverKey((cur) => (cur === key ? null : cur));
                      }
                    }}
                    onDrop={(e) => {
                      // Ignore header (group) drags here — the slot wrapper handles
                      // those; only settle real person-card drops.
                      if (!draggingRef.current) return;
                      e.preventDefault();
                      // Pass the actual release coordinates so a pooled withdraw
                      // POOFs exactly where the cursor let go (over this column).
                      handleDrop(key, { x: e.clientX, y: e.clientY });
                    }}
                    style={{
                      // Grouped sections SHARE the column's height; a lone section
                      // fills it. `minHeight: 0` keeps the inner list scrollable.
                      flex: '1 1 0',
                      minHeight: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      background: c.surfaceAlt,
                      border: `1px solid ${isOver && droppable ? color : c.border}`,
                      boxShadow: isOver && droppable ? `inset 0 0 0 1px ${color}` : 'none',
                      borderRadius: 16,
                      overflow: 'hidden',
                      transition: 'border-color 120ms ease',
                    }}>
                    {/* Column header — TWO stacked rows. Row 1 (a single compact
                        horizontal row, everything vertically centered) leads with a
                        GROUP drag handle (stack this column onto another — purely
                        visual, distinct from dragging a person card), then the
                        circle's color dot + label, and (real circles only) the
                        kebab (⋮) options menu pinned to the far right. Row 2, BELOW
                        the name, carries the tappable reach-out RHYTHM text and (when
                        the circle has members) the "Message all" broadcast. The
                        kebab's Split control (separate a shared slot back out) and
                        the global add-contact action are unchanged. The intake
                        ("New Friends") inbox keeps just the handle + dot + label
                        (no rhythm, Message all, or kebab), so it renders only Row 1. */}
                    <header
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        padding: '10px 14px',
                        borderBottom: `1px solid ${c.border}`,
                      }}>
                      {/* Row 1 — grip, color dot, circle name, kebab. `alignItems:
                          center` vertically centers the grabber and the kebab against
                          the name (no per-control top offset). */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <button
                          type="button"
                          className="dbc-grip"
                          aria-label={groupHandleLabel(label)}
                          title="Drag to stack this circle onto another column"
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.effectAllowed = 'move';
                            // Distinct payload prefix documents intent; the group ref
                            // (set below) — not this string — routes the drop.
                            e.dataTransfer.setData('text/plain', `group:${key}`);
                            handleGroupDragStart(key);
                          }}
                          onDragEnd={handleGroupDragEnd}
                          style={gripStyle(c)}>
                          <span aria-hidden="true">⠿</span>
                        </button>
                        <span
                          aria-hidden="true"
                          style={{ width: 10, height: 10, borderRadius: 5, background: color }}
                        />
                        <span style={{ fontSize: 14, fontWeight: 700, color }}>{label}</span>
                        {/* Shared-circle pill — inline at the far right of Row 1, just
                            BEFORE the kebab. Reads simply "Shared" (the fuller
                            "shared with whom" copy stays in the tooltip + a11y label).
                            Tapping opens the pooled detail view. Only for THIS local
                            circle when it's shared; never for the intake inbox. Its
                            marginLeft:auto pins the pill + kebab together on the right. */}
                        {!isIntake && columnShared ? (
                          (() => {
                            const shared = columnShared;
                            const detail = sharedWithText(shared.withNames);
                            const a11y = sharedIndicatorLabel(label, shared.withNames);
                            const interactive = !!onOpenSharedCircle;
                            return (
                              <button
                                type="button"
                                aria-label={a11y}
                                title={detail}
                                disabled={!interactive}
                                onMouseDown={preventPointerFocus}
                                onClick={
                                  interactive
                                    ? () => onOpenSharedCircle(shared.sharedCircleId)
                                    : undefined
                                }
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 5,
                                  marginLeft: 'auto',
                                  padding: '2px 8px',
                                  borderRadius: 999,
                                  border: `1px solid ${color}`,
                                  background: 'transparent',
                                  color,
                                  fontSize: 11,
                                  fontWeight: 700,
                                  cursor: interactive ? 'pointer' : 'default',
                                }}>
                                <span
                                  aria-hidden="true"
                                  style={{ width: 6, height: 6, borderRadius: 3, background: color }}
                                />
                                <span>Shared</span>
                              </button>
                            );
                          })()
                        ) : null}
                        {!isIntake ? (
                          <CircleHeaderMenu
                            colors={c}
                            label={label}
                            canSplit={grouped}
                            // The kebab pins to the far right. When a shared pill
                            // precedes it, the pill already carries marginLeft:auto,
                            // so the kebab sits inline beside it (no extra push).
                            pushRight={!columnShared}
                            onRename={() => setRenameTarget({ key, label })}
                            onOpenRhythm={() => onOpenRhythm(key)}
                            onSplit={() => handleSplitColumn(key)}
                            onDelete={() => setDeleteTarget({ key, label })}
                            // Config-gated by the shared `Circles` screen: absent →
                            // the "Share circle" item is hidden entirely.
                            onShare={onShare ? () => onShare(key, label) : undefined}
                          />
                        ) : null}
                      </div>
                      {/* Row 2 — reach-out RHYTHM + "Message all", BELOW the name.
                          Real circles only (the intake inbox has neither). Same
                          handlers/props as before; only their placement moved. */}
                      {!isIntake ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <button
                            type="button"
                            className="dbc-hdrlink"
                            aria-label={
                              days > 0
                                ? `Change reach-out rhythm for ${label}, currently every ${cadenceDaysLabel(days)}`
                                : `Change reach-out rhythm for ${label}`
                            }
                            onMouseDown={preventPointerFocus}
                            onClick={() => onOpenRhythm(key)}
                            style={quietHeaderButtonStyle(c)}>
                            {days > 0 ? (
                              <span
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                <BellIcon size={13} color={c.muted} />
                                {cadenceDaysLabel(days)}
                              </span>
                            ) : (
                              'No Rhythm'
                            )}
                          </button>
                          {canMessageShared ? (
                            <button
                              type="button"
                              className="dbc-hdrlink"
                              aria-label={`Message everyone in ${label}`}
                              onMouseDown={preventPointerFocus}
                              onClick={() =>
                                onMessageShared!(columnShared!.sharedCircleId, label)
                              }
                              style={{ ...quietHeaderButtonStyle(c), marginLeft: 'auto' }}>
                              Message all
                            </button>
                          ) : total > 0 ? (
                            <button
                              type="button"
                              className="dbc-hdrlink"
                              aria-label={`Message everyone in ${label}`}
                              onMouseDown={preventPointerFocus}
                              onClick={() => onMessageCircle(key)}
                              style={{ ...quietHeaderButtonStyle(c), marginLeft: 'auto' }}>
                              Message all
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </header>

                    <div
                      className="dbc-scroll"
                      ref={(el) => {
                        // Track each column's list element so the animated empty-state
                        // sample card can be measured against the demo + target columns.
                        if (el) columnListRefs.current.set(key, el);
                        else columnListRefs.current.delete(key);
                      }}
                      style={{
                        flex: 1,
                        overflowY: 'auto',
                        padding: LIST_PADDING,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                      }}>
                      {members.length === 0 && pooled.length === 0 ? (
                        // Columns no longer filter on the search query, so an empty
                        // column always means a genuinely empty circle — a PERFORATED
                        // (dashed) placeholder card sized to match a friend BoardCard in
                        // this column (same min-height, padding, radius and border box)
                        // so the drop target reads as "a card goes here".
                        <div
                          aria-label={EMPTY_CIRCLE_PLACEHOLDER}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            minHeight: EMPTY_PLACEHOLDER_MIN_HEIGHT,
                            padding: '10px 12px',
                            borderRadius: 16,
                            border: `1px dashed ${isDark ? c.border : c.borderStrong}`,
                            color: c.faint,
                            fontSize: 13,
                            fontWeight: 600,
                            textAlign: 'center',
                            boxSizing: 'border-box',
                          }}>
                          {EMPTY_CIRCLE_PLACEHOLDER}
                        </div>
                      ) : (
                        <>
                          {members.map((person, index) => (
                            <BoardCard
                              key={person.id}
                              person={person}
                              circleKey={key}
                              index={index}
                              colors={c}
                              isDark={isDark}
                              avatarTint={circleColors[person.circle]?.tint ?? tint}
                              avatarInk={circleColors[person.circle]?.color ?? color}
                              displayName={displayName}
                              dragging={dragId === person.id}
                              onDragStart={(info) => {
                                draggingRef.current = info;
                                setDragId(info.id);
                                setDragFrom(info.from);
                              }}
                              onDragEnd={() => {
                                draggingRef.current = null;
                                setDragId(null);
                                setDragFrom(null);
                                setOverKey(null);
                              }}
                              onOpen={onOpen}
                              onOpenMenu={(x, y) =>
                                setMenu({ person, from: key, index, x, y })
                              }
                            />
                          ))}
                          {/* POOLED shared-circle contributions rendered as cards in
                              the shared column (Case B): the column truly shows the
                              pool's contents. Only the local user's OWN cards are
                              draggable — dragging one OUT of this column WITHDRAWS it
                              (see handleDrop); a tap opens the pooled detail view. */}
                          {columnShared
                            ? pooled.map((contribution) => (
                                <PooledCard
                                  key={contribution.id}
                                  contribution={contribution}
                                  circleKey={key}
                                  sharedCircleId={columnShared.sharedCircleId}
                                  colors={c}
                                  isDark={isDark}
                                  avatarTint={tint}
                                  avatarInk={color}
                                  displayName={displayName}
                                  // For the local user's OWN card, resolve the avatar
                                  // from the local person (same as BoardCard); a peer's
                                  // card has no local person, so it uses the received
                                  // inline `photoThumb`.
                                  // The loadable local face for this contribution:
                                  // the linked local person's photo for your own
                                  // cards, the carried inline thumb otherwise, and
                                  // — recovering the reported bug — a name/handle
                                  // match to a local row WITH a photo when the
                                  // contribution was keyed to a no-photo duplicate
                                  // stub (or a peer sent no thumbnail).
                                  photoSource={pooledContributionPhoto(contribution, peopleById)}
                                  dragging={dragId === contribution.id}
                                  onDragStart={(info) => {
                                    draggingRef.current = info;
                                    setDragId(info.id);
                                    setDragFrom(info.from);
                                    // Only pooled cards withdraw on drag-out, so
                                    // the trailing smoke is scoped to them. Seed it
                                    // at the card center; the pointer takes over.
                                    startPooledSmoke(info.rect);
                                  }}
                                  onDragEnd={() => {
                                    draggingRef.current = null;
                                    setDragId(null);
                                    setDragFrom(null);
                                    setOverKey(null);
                                    stopPooledSmoke();
                                  }}
                                  onOpen={
                                    onOpenSharedContact
                                      ? () => onOpenSharedContact(contribution)
                                      : undefined
                                  }
                                />
                              ))
                            : null}
                        </>
                      )}
                    </div>
                  </section>
                );
              })}
            </div>
          );
          })}
        </div>

        {/* Edge chevrons that page the columns one circle at a time. Pinned to the
            left/right edges of the scroll area and vertically centered (mid-height),
            overlaying the columns. Each disables (greys out, stops intercepting
            pointer events) at its end so there's no wrap, and they never obstruct
            more than their small footprint of the columns' drop targets. */}
        <ChevronNav
          direction="prev"
          colors={c}
          disabled={!canPageLeft}
          onClick={() => pageColumns(-1)}
          prevLabel="Previous circle"
          // Push the ‹ chevron right of the desktop nav rail so it stays visible + clickable.
          leftInset={boardRailInset}
        />
        <ChevronNav
          direction="next"
          colors={c}
          disabled={!canPageRight}
          onClick={() => pageColumns(1)}
          nextLabel="Next circle"
        />
      </div>

      {/* Empty board (no real contacts): a single illustrative SAMPLE friend card
          that GLIDES between two circle columns and back a FIXED number of times
          (then stops), to show that a friend can be re-ranked by moving them
          between circles. It is rendered here as an absolutely-positioned overlay
          (not inside a column) so it can travel across the column gap without
          being clipped by any column's `overflow: hidden`. It is DRAGGABLE (so
          the user can try the demo) but NON-PERSISTENT — never counted or written
          to the DB — and it disappears the instant a real person exists
          (isEmptyBoard). The travel distance + resting position are measured from
          the demo + target columns (`sampleAnim`); the glide + reduced-motion
          handling live in the glide effect above. */}
      {isEmptyBoard && demoCircleKey && activeSampleKey ? (
        <div
          className="dbc-sample"
          ref={sampleRef}
          style={{
            position: 'absolute',
            left: sampleAnim?.left ?? 0,
            top: sampleAnim?.top ?? 0,
            width: sampleAnim?.width,
            // The sample is now DRAGGABLE (try-the-demo), so it must receive
            // pointer events — but it's a lone card over an empty column, so it
            // never steals events from real cards (there are none while empty).
            pointerEvents: 'auto',
            // Above the columns, below the action menu / any real overlay.
            zIndex: 5,
            // Hint the compositor: the glide only ever changes `transform`
            // (driven imperatively via the Web Animations API, not CSS keyframes).
            willChange: 'transform',
          }}>
          <SampleCard
            colors={c}
            isDark={isDark}
            dragging={dragId === SAMPLE_DRAG_ID}
            avatarTint={circleColors[activeSampleKey]?.tint ?? c.surfaceAlt}
            avatarInk={circleColors[activeSampleKey]?.color ?? c.faint}
            onDragStart={handleSampleDragStart}
            onDragEnd={handleSampleDragEnd}
          />
        </div>
      ) : null}

      {/* Empty-board instructions, coupled to the SAME condition as the sample
          card so guidance is ALWAYS present alongside the try-the-demo card. It
          has NO dismiss button — it progresses on its own through three phases:
          gliding (teaching copy) → the glide finishes its 3 runs → "Try it now"
          → the user drags the sample → success. Fully non-blocking (no
          interactive children) so it never blocks the sample card or ‹ / › arrows. */}
      {isEmptyBoard && demoCircleKey ? (
        <SampleInstructions
          colors={c}
          phase={sampleTried ? 'success' : glideDone ? 'try' : 'gliding'}
          onAddContacts={onAddContacts}
        />
      ) : null}

      {menu ? (
        <ActionMenu
          menu={menu}
          colors={c}
          moveTargets={moveTargets}
          circleColors={circleColors}
          displayName={displayName}
          onClose={closeMenu}
          onOpen={(p) => {
            closeMenu();
            onOpen(p);
          }}
          onMessage={(p) => {
            closeMenu();
            onMessage(p);
          }}
          onDelete={(p) => {
            closeMenu();
            onDelete(p);
          }}
          onMove={(target) => {
            closeMenu();
            onMove(menu.person.id, menu.from, menu.person.name, target, menu.index);
          }}
        />
      ) : null}

      {/* Drag-OUT trailing smoke: a fixed cloud that FOLLOWS the pointer while a
          pooled card is dragged out (see `startPooledSmoke` + the tracking effect).
          Rendered here, at the board root, so it escapes the columns' clipping and
          can billow freely under the browser's drag ghost. Sized larger than a card
          so it spills past the card's edges. Decorative only (aria-hidden, no
          pointer events) — it never gates or delays the withdraw. */}
      {smoke ? (
        <span
          key={smoke.id}
          ref={smokeRef}
          aria-hidden="true"
          className="dbc-smoke-follow"
          style={{
            left: 0,
            top: 0,
            transform: `translate3d(${smoke.x}px, ${smoke.y}px, 0) translate(-50%, -50%)`,
          }}
        />
      ) : null}

      {/* Drag-OUT poof: a smoke puff played at the release point when a pooled
          card is withdrawn. A fresh `key` per trigger restarts the CSS animation;
          it self-clears (see `triggerPoof`). Decorative only (aria-hidden, no
          pointer events) so it never sits over or blocks the board. */}
      {poof ? (
        <span
          key={poof.id}
          aria-hidden="true"
          className="dbc-poof"
          style={{ left: poof.x, top: poof.y }}
        />
      ) : null}

      {/* Circle RENAME dialog (from a header kebab). Rename is a REAL circle
          mutation that syncs — wired straight to the repository `renameCircle`. */}
      {renameTarget ? (
        <RenameCircleDialog
          colors={c}
          label={renameTarget.label}
          onCancel={() => setRenameTarget(null)}
          onSubmit={(nextLabel) => {
            void renameCircle(renameTarget.key, nextLabel);
            setRenameTarget(null);
          }}
        />
      ) : null}

      {/* Circle DELETE + reassign dialog (from a header kebab). Delete is a REAL
          circle mutation and requires a target circle to reassign this circle's
          members to (never a silent delete) — mirrors the manage-circles flow. */}
      {deleteTarget ? (
        <DeleteCircleDialog
          colors={c}
          label={deleteTarget.label}
          count={counts[deleteTarget.key] ?? 0}
          targets={order
            .filter((k) => k !== deleteTarget.key && k !== INTAKE_CIRCLE_KEY)
            .map((k) => ({
              key: k,
              label: circleColors[k]?.label ?? k,
              color: circleColors[k]?.color ?? c.faint,
            }))}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={(reassignToKey) => {
            if (reassignToKey) void deleteCircle(deleteTarget.key, reassignToKey);
            setDeleteTarget(null);
          }}
        />
      ) : null}

      {/* GROUP-circle RENAME dialog (from the group header kebab). Reuses the same
          rename modal as a real circle; the submit routes to `onRenameGroup`
          (repository `renameGroupCircle`) — display-name only, never the members. */}
      {groupRenameTarget && onRenameGroup ? (
        <RenameCircleDialog
          colors={c}
          label={groupRenameTarget.label}
          onCancel={() => setGroupRenameTarget(null)}
          onSubmit={(nextLabel) => {
            void onRenameGroup(groupRenameTarget.key, nextLabel);
            setGroupRenameTarget(null);
          }}
        />
      ) : null}

      {/* GROUP-circle DELETE confirm (from the group header kebab). Unlike a
          closeness delete this needs no reassignment — deleting the group removes
          the grouping ONLY (members keep their ring) — so it's a plain confirm
          wired to `onDeleteGroup` (repository `deleteGroupCircle`). */}
      {groupDeleteTarget && onDeleteGroup ? (
        <DeleteGroupCircleDialog
          colors={c}
          label={groupDeleteTarget.label}
          onCancel={() => setGroupDeleteTarget(null)}
          onConfirm={() => {
            void onDeleteGroup(groupDeleteTarget.key);
            setGroupDeleteTarget(null);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * The GLOBAL "+ Friend" / "+ Circle" add actions, rendered as chips in the board
 * control row to match the neighboring Sort chips (same pill shape, border,
 * typography, and hover via the shared `.dbc-hdrbtn` class). Theme-token driven
 * (dark-mode aware via `c.surface`/`c.borderStrong`).
 */
function BoardAddChip({
  label,
  ariaLabel,
  colors: c,
  onClick,
}: {
  label: string;
  ariaLabel: string;
  colors: CirclesBoardProps['colors'];
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="dbc-hdrbtn"
      aria-label={ariaLabel}
      onClick={onClick}
      style={{
        border: `1px solid ${c.borderStrong}`,
        background: c.surface,
        padding: '5px 12px',
        borderRadius: 999,
        fontSize: 12.5,
        fontWeight: 600,
        color: c.muted,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      }}>
      {label}
    </button>
  );
}

/**
 * `onMouseDown` guard for the column-header trigger buttons — the reach-out
 * RHYTHM link and "Message all" — that open an Esc-dismissable overlay (the web
 * `Popover` / `SidePanel`). Those overlays only listen for Escape and do NOT
 * move focus, so the trigger keeps DOM focus the whole time the overlay is open.
 * Dismissing with the Esc KEY then flips Chromium's `:focus-visible` heuristic to
 * true on the still-focused trigger, painting the default focus ring — so a plain
 * mouse open → Esc-close leaves the button looking "stuck" highlighted.
 *
 * Preventing the mousedown default stops the button from taking focus on a
 * POINTER press (the subsequent `click` still fires, so the overlay still opens),
 * so a mouse user never ends up focused on the trigger and never sees the stray
 * ring. Keyboard access is untouched: Tab still focuses the button (showing the
 * ring) and Enter/Space still activate it — keyboard users keep a visible focus
 * indicator exactly as before. This mirrors a `:focus-visible` outcome (pointer
 * focus stays quiet, keyboard focus shows) while also covering the Esc-close case
 * that a CSS-only `:focus-visible` rule cannot (an Esc keypress genuinely makes
 * the focused trigger match `:focus-visible`).
 */
function preventPointerFocus(event: ReactMouseEvent<HTMLButtonElement>): void {
  event.preventDefault();
}

/**
 * `onClick` guard for the focusable `role="button"` CARDS (a friend card, the
 * "You" card) that open an Esc-dismissable overlay (`/person/[id]` detail,
 * `/profile`). They are draggable `<div>`s, so — unlike the header buttons — we
 * can NOT `preventDefault` their mousedown (that would kill HTML5 drag). Instead,
 * a POINTER click opens the overlay and immediately BLURS the card, so a mouse
 * user never keeps DOM focus on it; dismissing the overlay with the Esc KEY then
 * has no focused card to flip `:focus-visible` on, so no stray ring is left
 * behind. Keyboard opens go through the card's `onKeyDown` (Enter/Space), which
 * does NOT blur — so a Tab+Enter user keeps their legitimate focus ring after
 * Esc. a11y preserved; only the mouse-open ring is suppressed.
 */
function blurCardOnPointerOpen(event: ReactMouseEvent<HTMLDivElement>): void {
  event?.currentTarget?.blur?.();
}

/**
 * Quiet, muted-text styling shared by the column header's right-aligned cluster
 * — the reach-out RHYTHM label and the "Message all" button. Deliberately NOT a
 * filled/bordered pill: transparent background, no border, muted ink, so both
 * read as secondary text that sits inline on the single title row (a subtle
 * hover wash is applied via the `.dbc-hdrlink` class). Theme-token driven, so it
 * adapts to dark mode.
 */
function quietHeaderButtonStyle(c: CirclesBoardProps['colors']): CSSProperties {
  return {
    border: 'none',
    background: 'transparent',
    padding: '2px 4px',
    borderRadius: 6,
    fontSize: 12,
    fontWeight: 600,
    color: c.muted,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}

/**
 * Styling for the column header's GROUP drag handle — a small, quiet grip that
 * signals the whole column can be dragged onto another to STACK them (a purely
 * visual grouping, never a person move). A `grab`/`grabbing` cursor (via the
 * `.dbc-grip` class) mirrors the card grabber so the drag intent reads clearly,
 * while the distinct handle keeps this gesture separate from person-card drags.
 */
function gripStyle(c: CirclesBoardProps['colors']): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    border: 'none',
    background: 'transparent',
    padding: '2px 3px',
    // No vertical margin offset: Row 1's `alignItems: center` handles vertical
    // alignment, so the grip stays centered against the circle name and kebab.
    borderRadius: 6,
    color: c.faint,
    cursor: 'grab',
    fontSize: 13,
    lineHeight: 1,
  };
}

/**
 * The board's within-circle sort control: a single pill TRIGGER showing the
 * active option + its direction arrow (↑ asc / ↓ desc) and a ▾ chevron, which
 * opens a dropdown menu of the sort options (A–Z / Last contacted / Has photo)
 * rather than cycling one field per click. The active row is accent-tinted with a
 * check + arrow; clicking it REVERSES the direction (menu stays open so the flip
 * is visible), clicking another switches fields (and closes). Dismisses on an
 * outside click or Escape. The pop-out is `position: fixed` (anchored to the
 * trigger's rect) so the control row's wrapping never clips it.
 */
function BoardSortMenu({
  sort,
  colors: c,
  onSelectSortField,
}: {
  sort: CirclesBoardProps['sort'];
  colors: CirclesBoardProps['colors'];
  onSelectSortField: (field: CircleSortField) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const open = anchor != null;

  const close = useCallback(() => setAnchor(null), []);

  useEffect(() => {
    if (!open) return;
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, close]);

  const openMenu = () => {
    const rect = buttonRef.current?.getBoundingClientRect?.();
    setAnchor(rect ? { x: rect.left, y: rect.bottom } : { x: 0, y: 0 });
  };

  const pick = (field: CircleSortField) => {
    const switching = field !== sort.field;
    onSelectSortField(field);
    // Keep the menu open when just reversing the active field's direction so the
    // arrow flip is visible; close when switching to a different field.
    if (switching) setAnchor(null);
  };

  const vw = typeof window !== 'undefined' ? window.innerWidth : 0;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 0;
  const activeLabel = circleSortLabel(sort.field);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="dbc-hdrbtn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Sort friends by ${activeLabel}, ${
          sort.direction === 'asc' ? 'ascending' : 'descending'
        }. Change sort`}
        onMouseDown={preventPointerFocus}
        onClick={() => (open ? close() : openMenu())}
        style={{
          border: `1px solid ${c.accent}`,
          background: c.accentWash,
          padding: '5px 12px',
          borderRadius: 999,
          fontSize: 12.5,
          fontWeight: 700,
          color: c.accent,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        }}>
        {`${activeLabel} ${sortDirectionArrow(sort.direction)} ▾`}
      </button>
      {anchor ? (
        <>
          {/* Outside-click backdrop dismisses the menu. */}
          <div onClick={close} style={{ position: 'fixed', inset: 0, zIndex: 999 }} />
          <div
            role="menu"
            aria-label="Sort friends by"
            style={{
              position: 'fixed',
              top: vh ? Math.min(anchor.y + 4, vh - 8) : anchor.y + 4,
              left: vw ? Math.min(anchor.x, vw - 8) : anchor.x,
              minWidth: 180,
              zIndex: 1000,
              background: c.surface,
              border: `1px solid ${c.borderStrong}`,
              borderRadius: 12,
              boxShadow: '0 10px 28px rgba(0,0,0,0.28)',
              padding: 6,
              color: c.ink,
              outline: 'none',
            }}>
            {CIRCLE_SORT_OPTIONS.map((option) => {
              const active = option.field === sort.field;
              return (
                <button
                  key={option.field}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  aria-label={
                    active
                      ? `Sort by ${option.label}, ${
                          sort.direction === 'asc' ? 'ascending' : 'descending'
                        } (selected, click to reverse)`
                      : `Sort by ${option.label}`
                  }
                  onMouseDown={preventPointerFocus}
                  onClick={() => pick(option.field)}
                  className="dbc-menuitem"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    width: '100%',
                    textAlign: 'left',
                    padding: '8px 10px',
                    fontSize: 13.5,
                    border: 'none',
                    borderRadius: 8,
                    background: active ? c.accentWash : 'transparent',
                    cursor: 'pointer',
                    fontWeight: active ? 700 : 600,
                    color: active ? c.accent : c.ink,
                  }}>
                  <span>{option.label}</span>
                  {active ? <span aria-hidden="true">{`${sortDirectionArrow(sort.direction)} ✓`}</span> : null}
                </button>
              );
            })}
          </div>
        </>
      ) : null}
    </>
  );
}

/**
 * Fade a hex color to a semi-transparent `rgba(...)` at `alpha`. Accepts `#rgb`
 * or `#rrggbb`; any other format (e.g. an already-`rgba()` token) is returned
 * unchanged. Used to build the frosted-glass overlay surface from the theme's
 * OPAQUE `surface` token — so the panel color still follows light/dark instead
 * of being a hardcoded translucent value.
 */
export function withAlpha(color: string, alpha: number): string {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!match) return color;
  const hex = match[1];
  const full = hex.length === 3 ? hex.replace(/(.)/g, '$1$1') : hex;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * The synthetic, never-persisted "You" column section. It is NOT a real circle
 * (it has the reserved `SELF_COLUMN_KEY` id, is excluded from `order` /
 * `moveTargets` / `byCircle`, and is never fed into circle merge/sync). By
 * default it is DOCKED into the Inner ring (stacked on top of it, see the
 * one-time seed), and the user can SPLIT it back out into its own leading column
 * with the SAME UX as any grouped circle: the header's group grip (drag it out /
 * onto another column) and — while docked — the kebab's "Split" control. It is
 * NEVER a person-card drop target (it isn't a `moveTarget`) and holds at most
 * ONE card:
 *  - when a self person is designated, their card shows PINNED — it is NOT
 *    `draggable`, so it can't be pulled out into another circle — and tapping it
 *    opens their detail through the SAME `onOpen` (→ `/person/[id]`) every other
 *    profile card uses;
 *  - otherwise it shows a "Set up your card" affordance that opens the Profile
 *    designate flow (`onOpenSetup`).
 * Fully theme-token driven (surfaces / ink / border / accent), so it follows the
 * active light/dark theme with no hardcoded colors. Rendered EITHER inside a
 * shared column slot (docked) or wrapped in the standalone `dbc-you-col` lane
 * (split) — both hand this the same section.
 */
function YouColumnSection({
  colors: c,
  isDark,
  person,
  displayName,
  onOpen,
  onOpenSetup,
  grouped,
  onSplit,
  onGroupDragStart,
  onGroupDragEnd,
}: {
  colors: CirclesBoardProps['colors'];
  isDark: boolean;
  person: Person | null;
  displayName: (name: string) => string;
  onOpen: (p: Person) => void;
  onOpenSetup?: () => void;
  /** True while "You" shares a column slot with a circle → the kebab shows Split. */
  grouped: boolean;
  /** Undock "You" back into its own leading column (kebab Split). */
  onSplit: () => void;
  /** Begin a header (group) drag of the "You" column — mirrors a circle's grip. */
  onGroupDragStart: () => void;
  onGroupDragEnd: () => void;
}) {
  const photoUri = person ? resolveStoredPhotoUri(person.photoUri) : null;
  const name = person ? displayName(person.name) : '';
  return (
      <section
        aria-label={`${YOU_COLUMN_LABEL} circle`}
        className="dbc-colsection"
        style={{
          // Fill the column's width (docked atop Inner, or inside the You lane)
          // but take only the self card's content height — never stretching to
          // the shared slot's full height.
          ...youColumnSizingStyle('section'),
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          background: c.surfaceAlt,
          border: `1px solid ${c.border}`,
          borderRadius: 16,
          overflow: 'hidden',
        }}>
        <header
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            padding: '10px 14px',
            borderBottom: `1px solid ${c.border}`,
          }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {/* GROUP grip — identical affordance to a circle header, so "You" can
                be dragged onto a circle to dock, or dragged out to split. */}
            <button
              type="button"
              className="dbc-grip"
              aria-label={groupHandleLabel(YOU_COLUMN_LABEL)}
              title="Drag to dock the You column onto a circle (or out to split it)"
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', `group:${SELF_COLUMN_KEY}`);
                onGroupDragStart();
              }}
              onDragEnd={onGroupDragEnd}
              style={gripStyle(c)}>
              <span aria-hidden="true">⠿</span>
            </button>
            <span
              aria-hidden="true"
              style={{ width: 10, height: 10, borderRadius: 5, background: c.accent }}
            />
            <span style={{ fontSize: 14, fontWeight: 700, color: c.accent }}>
              {YOU_COLUMN_LABEL}
            </span>
            {/* Split lives in the kebab only while docked — matching real circles. */}
            {grouped ? (
              <CircleHeaderMenu
                colors={c}
                label={YOU_COLUMN_LABEL}
                canSplit
                pushRight
                onSplit={onSplit}
              />
            ) : null}
          </div>
        </header>

        <div
          className="dbc-scroll"
          style={{
            flex: 1,
            overflowY: 'auto',
            // Matches the real columns' member-list inset (`LIST_PADDING`).
            padding: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}>
          {person ? (
            <div
              className="dbc-card"
              onClick={(e) => {
                blurCardOnPointerOpen(e);
                onOpen(person);
              }}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onOpen(person);
                }
              }}
              aria-label={`Open ${person.name}`}
              style={{
                position: 'relative',
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                padding: '10px 12px',
                minHeight: 44,
                background: c.surface,
                border: `1px solid ${isDark ? c.border : c.borderStrong}`,
                borderRadius: 16,
                boxShadow: isDark ? 'none' : '0 3px 9px rgba(0,0,0,0.14)',
                cursor: 'pointer',
                boxSizing: 'border-box',
              }}>
              <span
                aria-hidden="true"
                style={{
                  flex: '0 0 auto',
                  width: 40,
                  height: 40,
                  borderRadius: 20,
                  background: isDark ? c.surfaceAlt : c.accentWash,
                  color: c.accent,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 14,
                  fontWeight: 600,
                  overflow: 'hidden',
                }}>
                {photoUri ? (
                  <img
                    src={photoUri}
                    alt=""
                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                  />
                ) : (
                  person.initials
                )}
              </span>
              <span
                style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span
                  style={{
                    fontSize: 14,
                    fontWeight: 600,
                    color: c.ink,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}>
                  {name}
                </span>
                <span
                  style={{
                    fontSize: 12,
                    color: c.muted,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}>
                  This is you
                </span>
              </span>
            </div>
          ) : (
            <button
              type="button"
              aria-label={YOU_SETUP_LABEL}
              onClick={() => onOpenSetup?.()}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                padding: '14px 12px',
                background: c.surface,
                border: `1px dashed ${c.borderStrong}`,
                borderRadius: 16,
                cursor: 'pointer',
                textAlign: 'left',
              }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: c.ink }}>{YOU_SETUP_LABEL}</span>
              <span style={{ fontSize: 12, color: c.muted }}>
                Pick your own contact so it always leads your circles.
              </span>
            </button>
          )}
        </div>
      </section>
  );
}

/** A single draggable contact card — mirrors the native `CircleContactCard` visuals. */
function BoardCard({
  person,
  circleKey,
  index,
  colors: c,
  isDark,
  avatarTint,
  avatarInk,
  displayName,
  dragging,
  onDragStart,
  onDragEnd,
  onOpen,
  onOpenMenu,
}: {
  person: Person;
  circleKey: CircleKey;
  index: number;
  colors: CirclesBoardProps['colors'];
  isDark: boolean;
  avatarTint: string;
  avatarInk: string;
  displayName: (name: string) => string;
  dragging: boolean;
  onDragStart: (info: DragInfo) => void;
  onDragEnd: () => void;
  onOpen: (p: Person) => void;
  onOpenMenu: (x: number, y: number) => void;
}) {
  const name = displayName(person.name);
  // `person.photoUri` is already the best available source — the inline `data:`
  // thumbnail when the row has one, which is what makes real photos show up
  // here after a sync. Resolution then drops anything a browser can't load:
  // the full-size avatar FILES live in the phone's document directory and are
  // not copied by the sync, so handing one of those paths to an <img> would
  // only make Electron log "Not allowed to load local resource" once per
  // contact. Those people fall back to initials.
  const photoUri = resolveStoredPhotoUri(person.photoUri);
  // Overdue-rhythm signal: when the person is past their circle's cadence
  // interval (reusing the SAME `isPersonOverdue` the native card + rhythm engine
  // use), fill the card with a SOLID tint of that circle's color (`avatarInk` IS
  // the person's circle ring color). `overdueCardTint` bakes the ring color over
  // the base surface into an opaque, mode-aware shade so it reads as a real
  // filled color — not a translucent wash — while keeping text/contrast readable
  // in both light and dark mode. Non-overdue cards keep the normal `surface`.
  const overdueBg = isPersonOverdue(person)
    ? overdueCardTint(avatarInk, c.surface, isDark)
    : null;
  return (
    <div
      className="dbc-card"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', person.id);
        onDragStart({ id: person.id, from: circleKey, name: person.name, index });
      }}
      onDragEnd={onDragEnd}
      onContextMenu={(e) => {
        e.preventDefault();
        onOpenMenu(e.clientX, e.clientY);
      }}
      onClick={(e) => {
        blurCardOnPointerOpen(e);
        onOpen(person);
      }}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(person);
        }
      }}
      aria-label={`Open ${person.name}`}
      style={{
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '10px 12px',
        minHeight: 44,
        background: overdueBg ?? c.surface,
        border: `1px solid ${isDark ? c.border : c.borderStrong}`,
        borderRadius: 16,
        boxShadow: isDark ? 'none' : '0 3px 9px rgba(0,0,0,0.14)',
        cursor: 'grab',
        opacity: dragging ? 0.4 : 1,
        boxSizing: 'border-box',
      }}>
      <span
        aria-hidden="true"
        style={{
          flex: '0 0 auto',
          width: 40,
          height: 40,
          borderRadius: 20,
          // Dark mode inverts the initials avatar to match the shared `Avatar`
          // component: a dark elevated disc (`surfaceAlt`) with the circle's ring
          // color as the initials, instead of a pale tint fill. Light mode keeps
          // the pastel-fill + colored-ink look. The photo `<img>` below is
          // unaffected — it fully covers the disc when a photo is present.
          background: isDark ? c.surfaceAlt : avatarTint,
          color: avatarInk,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 14,
          fontWeight: 600,
          overflow: 'hidden',
        }}>
        {photoUri ? (
          <img
            src={photoUri}
            alt=""
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          person.initials
        )}
      </span>

      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span
          style={{
            fontSize: 14,
            fontWeight: 600,
            color: c.ink,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}>
          {name}
        </span>
        <span
          style={{
            fontSize: 12,
            color: c.muted,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}>
          {metaLabel(person)}
        </span>
      </span>

      {person.recentlyUpdated ? (
        <span
          style={{
            alignSelf: 'flex-start',
            padding: '2px 8px',
            borderRadius: 999,
            fontSize: 10.5,
            fontWeight: 700,
            letterSpacing: 0.3,
            background: c.accentWash,
            color: c.accent,
          }}>
          Updated
        </span>
      ) : null}

      {/* Vertical drag grabber — a subtle themed pill (matching the native
          `SwipeGrabber` look) anchored at the card's right edge. It signals the
          card can be dragged between circles. Lightweight (`flex: 0 0 auto`) so
          it never crowds the name / last-contact line, `aria-hidden` (decorative),
          and it never blocks the card's drag / click / right-click — drag still
          fires from the draggable card, and events from the grabber bubble up.
          `cursor: grab` reinforces the drag intent (the card switches to
          `grabbing` while active via HOVER_CSS). Actions on a person now live in
          the right-click context menu (see `ActionMenu`). */}
      <span
        aria-hidden="true"
        className="dbc-grabber"
        style={{
          flex: '0 0 auto',
          alignSelf: 'center',
          width: 4,
          height: 24,
          borderRadius: 2,
          background: c.border,
          cursor: 'grab',
        }}
      />
    </div>
  );
}

/** Stable no-op for group-member cards' context menus + the group kebab's inert
 * Split slot (a group column never docks into a shared slot). */
const noopOpenMenu = (): void => {};

/**
 * A GROUP-circle column (local, multi-membership) — e.g. "Vancouver". Rendered
 * with the SAME affordances as a real circle card so a Where-created group is a
 * first-class column: a color dot + name + header kebab (⋮) in Row 1, and — when
 * the group has members — a "Message all" broadcast in Row 2. The kebab offers
 * Rename and, critically, Delete (the only way to remove a Where group). Members
 * render with {@link BoardCard} — identical to their closeness card, each keeping
 * their OWN ring color on the avatar so you can see which circle they belong to.
 * Dragging a card OUT of this column removes the group membership only (the parent
 * routes the drop through `handleDrop`'s group branch, which never touches
 * `people.circle`). Nothing can be dropped INTO a group here — membership is added
 * via the Where "Group all as <place>" rail action. There is deliberately no
 * reach-out RHYTHM row and no member-count counter: a group is a roster, not a
 * closeness ring, and carries no cadence.
 */
function GroupColumnSection({
  groupKey,
  label,
  members,
  colors: c,
  isDark,
  circleColors,
  displayName,
  dragId,
  isOver,
  onCardDragStart,
  onCardDragEnd,
  onColumnDragOver,
  onColumnDragLeave,
  onColumnDrop,
  onOpen,
  onRename,
  onDelete,
  onMessageAll,
}: {
  groupKey: CircleKey;
  label: string;
  members: readonly Person[];
  colors: CirclesBoardProps['colors'];
  isDark: boolean;
  circleColors: CirclesBoardProps['circleColors'];
  displayName: (name: string) => string;
  dragId: string | null;
  isOver: boolean;
  onCardDragStart: (info: DragInfo) => void;
  onCardDragEnd: () => void;
  onColumnDragOver: (e: ReactDragEvent) => void;
  onColumnDragLeave: (e: ReactDragEvent) => void;
  onColumnDrop: (e: ReactDragEvent) => void;
  onOpen: (p: Person) => void;
  /** Absent → the kebab hides its "Rename" item. */
  onRename?: () => void;
  /** Absent → the kebab hides its "Delete" item. */
  onDelete?: () => void;
  /** Absent (or the group is empty) → the "Message all" action is not rendered. */
  onMessageAll?: () => void;
}) {
  return (
    <section
      aria-label={`${label} group`}
      className="dbc-colsection"
      onDragOver={onColumnDragOver}
      onDragLeave={onColumnDragLeave}
      onDrop={onColumnDrop}
      style={{
        flex: '1 1 0',
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        background: c.surfaceAlt,
        border: `1px solid ${isOver ? c.accent : c.border}`,
        boxShadow: isOver ? `inset 0 0 0 1px ${c.accent}` : 'none',
        borderRadius: 16,
        overflow: 'hidden',
        transition: 'border-color 120ms ease',
      }}>
      {/* Header — matches a real circle card: Row 1 (color dot + group name +
          kebab ⋮), then Row 2 with "Message all" when the group has members. No
          member-count counter and no rhythm row (a group carries no cadence). */}
      <header
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          padding: '10px 14px',
          borderBottom: `1px solid ${c.border}`,
        }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            aria-hidden="true"
            style={{ width: 10, height: 10, borderRadius: 5, background: c.accent }}
          />
          <span style={{ fontSize: 14, fontWeight: 700, color: c.accent }}>{label}</span>
          {onRename || onDelete ? (
            <CircleHeaderMenu
              colors={c}
              label={label}
              // A group column never docks into a shared slot, so Split never
              // applies; Rhythm + Share don't apply to a roster either.
              canSplit={false}
              pushRight
              onRename={onRename}
              onSplit={noopOpenMenu}
              onDelete={onDelete}
            />
          ) : null}
        </div>
        {onMessageAll && members.length > 0 ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="dbc-hdrlink"
              aria-label={`Message everyone in ${label}`}
              onMouseDown={preventPointerFocus}
              onClick={onMessageAll}
              style={{ ...quietHeaderButtonStyle(c), marginLeft: 'auto' }}>
              Message all
            </button>
          </div>
        ) : null}
      </header>
      <div
        className="dbc-scroll"
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: 10,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}>
        {members.length === 0 ? (
          <p style={{ margin: 0, padding: '8px 4px', fontSize: 13, color: c.faint }}>
            {`Drag a member out to remove them from ${label}.`}
          </p>
        ) : (
          members.map((person, index) => (
            <BoardCard
              key={person.id}
              person={person}
              circleKey={groupKey}
              index={index}
              colors={c}
              isDark={isDark}
              // Keep the member's OWN closeness ring color on the avatar so the
              // group roster still reads which ring each person is in.
              avatarTint={circleColors[person.circle]?.tint ?? c.surfaceAlt}
              avatarInk={circleColors[person.circle]?.color ?? c.accent}
              displayName={displayName}
              dragging={dragId === person.id}
              onDragStart={onCardDragStart}
              onDragEnd={onCardDragEnd}
              onOpen={onOpen}
              onOpenMenu={noopOpenMenu}
            />
          ))
        )}
      </div>
    </section>
  );
}

/**
 * A POOLED shared-circle contribution rendered as a card in the shared circle's
 * column. Visually coherent with {@link BoardCard} (same disc + name + meta
 * layout, same surface/border) but for a contribution rather than a local
 * `Person`. The column-level "Shared" pill already marks the whole column as
 * pooled, so individual cards carry no redundant per-row badge. Only the local
 * user's OWN contributions are DRAGGABLE — dragging one OUT of the column
 * withdraws it (routed via the `pooled` DragInfo in `handleDrop`); a click opens
 * the CONTACT (the local person for your own, a read-only shared-contact view
 * for a peer's — see `onOpenSharedContact`), NOT the pooled-circle detail. Peers'
 * contributions render the same but are inert (not draggable — you can't
 * withdraw someone else's contribution).
 */
function PooledCard({
  contribution,
  circleKey,
  sharedCircleId,
  colors: c,
  isDark,
  avatarTint,
  avatarInk,
  displayName,
  dragging,
  photoSource,
  onDragStart,
  onDragEnd,
  onOpen,
}: {
  contribution: PooledContribution;
  circleKey: CircleKey;
  sharedCircleId: string;
  colors: CirclesBoardProps['colors'];
  isDark: boolean;
  avatarTint: string;
  avatarInk: string;
  displayName: (name: string) => string;
  dragging: boolean;
  // The best avatar SOURCE for this card, chosen by the parent: the LOCAL
  // person's photo for the user's own (`mine`) contributions, or the received
  // inline `photoThumb` for a peer's. Resolved below through the same
  // `resolveStoredPhotoUri` the personal `BoardCard` uses.
  photoSource?: string | null;
  onDragStart: (info: DragInfo) => void;
  onDragEnd: () => void;
  onOpen?: () => void;
}) {
  const name = displayName(contribution.name);
  const meta = contribution.phone || contribution.email || 'Shared contact';
  // EVERY pooled card drags out, not just your own. Dragging your own off the
  // column withdraws it (as it always has); dragging a PEER'S removes it from the
  // pool via an eviction — this participant's own row naming that contribution,
  // which never writes the contributor's row or their copy of the person. Peer
  // cards used to be undraggable because there was no way to remove a contact
  // somebody else contributed; there is now, and the affordance is the same one.
  const draggable = true;
  // Show the real shared face. Resolved through the SAME `resolveStoredPhotoUri`
  // the personal `BoardCard` uses, so on web only a loadable inline `data:` image
  // survives; anything else → initials. `mine` cards prefer the local person's
  // photo (which BoardCard already renders), falling back to the contribution's
  // stored thumbnail; peers use the received inline thumbnail.
  const photoUri = resolveStoredPhotoUri(photoSource ?? contribution.photoThumb);
  return (
    <div
      // While dragging OUT (to withdraw), mark the source card as "smoking" — it
      // dims (inline opacity) while the pointer-tracking `.dbc-smoke-follow` cloud
      // does the visible billow. Only ever set on a draggable (your own) pooled
      // card that is currently being dragged.
      className={dragging ? 'dbc-card dbc-smoking' : 'dbc-card'}
      draggable={draggable}
      onDragStart={
        draggable
          ? (e) => {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', contribution.id);
              // Capture the card's viewport center so a withdraw can POOF here on
              // release. `getBoundingClientRect` is absent under the test renderer.
              const box = e.currentTarget?.getBoundingClientRect?.();
              onDragStart({
                id: contribution.id,
                from: circleKey,
                name: contribution.name,
                index: 0,
                pooled: {
                  sharedCircleId,
                  localContribId: contribution.localContribId,
                  wireId: contribution.wireId,
                  mine: contribution.mine,
                },
                rect: box
                  ? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
                  : undefined,
              });
            }
          : undefined
      }
      onDragEnd={draggable ? onDragEnd : undefined}
      onClick={
        onOpen
          ? (e) => {
              blurCardOnPointerOpen(e);
              onOpen();
            }
          : undefined
      }
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && onOpen) {
          e.preventDefault();
          onOpen();
        }
      }}
      aria-label={`Open shared contact ${contribution.name}`}
      style={{
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '10px 12px',
        minHeight: 44,
        background: c.surface,
        border: `1px solid ${isDark ? c.border : c.borderStrong}`,
        borderRadius: 16,
        boxShadow: isDark ? 'none' : '0 3px 9px rgba(0,0,0,0.14)',
        cursor: draggable ? 'grab' : 'pointer',
        opacity: dragging ? 0.4 : 1,
        boxSizing: 'border-box',
      }}>
      <span
        aria-hidden="true"
        style={{
          flex: '0 0 auto',
          width: 40,
          height: 40,
          borderRadius: 20,
          background: isDark ? c.surfaceAlt : avatarTint,
          color: avatarInk,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 14,
          fontWeight: 600,
          overflow: 'hidden',
        }}>
        {photoUri ? (
          <img
            src={photoUri}
            alt=""
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          pooledInitials(contribution.name)
        )}
      </span>

      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span
          style={{
            fontSize: 14,
            fontWeight: 600,
            color: c.ink,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}>
          {name}
        </span>
        <span
          style={{
            fontSize: 12,
            color: c.muted,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}>
          {meta}
        </span>
      </span>
    </div>
  );
}

/**
 * A SAMPLE friend card rendered ONLY on a completely empty board (no real
 * contacts). It reuses the `BoardCard` visuals so a first-time user can
 * immediately see what a friend card looks like, and — so they can actually TRY
 * the demo — it is `draggable` between circle columns using the board's real
 * drag machinery. Crucially it stays NON-PERSISTENT: it is never part of
 * `byCircle`/`counts`, has no click / context-menu / keyboard handlers, and its
 * drop only settles it visually (see `handleDrop`'s `sample` branch), so it can
 * never be opened, messaged, edited, counted, or written to the DB. A dashed
 * border, softened opacity, and an explicit "Sample" badge mark it as
 * illustrative. The parent only mounts it while `isEmptyBoard`, so it vanishes
 * the moment a real person exists.
 */
function SampleCard({
  colors: c,
  isDark,
  avatarTint,
  avatarInk,
  dragging,
  onDragStart,
  onDragEnd,
}: {
  colors: CirclesBoardProps['colors'];
  isDark: boolean;
  avatarTint: string;
  avatarInk: string;
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  return (
    <div
      className="dbc-card"
      aria-label={SAMPLE_CARD_LABEL}
      title="Sample friend — drag it to another circle to try re-ranking. Nothing is saved."
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        // A non-empty payload keeps the native drag alive; the `sample` DragInfo
        // (set in `onDragStart`) — not this string — is what routes the drop.
        e.dataTransfer.setData('text/plain', SAMPLE_DRAG_ID);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      style={{
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '10px 12px',
        minHeight: 44,
        background: c.surface,
        // Dashed border + softened opacity distinguish it from a real, solid card.
        border: `1px dashed ${c.borderStrong}`,
        borderRadius: 16,
        boxShadow: 'none',
        // Dim while being dragged, mirroring a real `BoardCard`.
        opacity: dragging ? 0.4 : 0.9,
        // Draggable affordance — `grab`, flipping to `grabbing` on press via HOVER_CSS.
        cursor: 'grab',
        boxSizing: 'border-box',
      }}>
      <span
        aria-hidden="true"
        style={{
          flex: '0 0 auto',
          width: 40,
          height: 40,
          borderRadius: 20,
          background: isDark ? c.surfaceAlt : avatarTint,
          color: avatarInk,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 14,
          fontWeight: 600,
          overflow: 'hidden',
        }}>
        {SAMPLE_PERSON.initials}
      </span>

      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span
          style={{
            fontSize: 14,
            fontWeight: 600,
            color: c.ink,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}>
          {SAMPLE_PERSON.name}
        </span>
        <span
          style={{
            fontSize: 12,
            color: c.muted,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}>
          {SAMPLE_PERSON.meta}
        </span>
      </span>

      {/* Explicit "Sample" badge — mirrors the "Updated" pill's shape so it reads
          as a card badge, making it obvious this is illustrative, not a contact. */}
      <span
        style={{
          alignSelf: 'flex-start',
          padding: '2px 8px',
          borderRadius: 999,
          fontSize: 10.5,
          fontWeight: 700,
          letterSpacing: 0.3,
          background: c.accentWash,
          color: c.accent,
        }}>
        Sample
      </span>

      {/* Same vertical grabber affordance real cards show, so it's obvious the
          sample can be dragged between circles to try the demo. Decorative
          (`aria-hidden`); the drag fires from the draggable card itself. */}
      <span
        aria-hidden="true"
        className="dbc-grabber"
        style={{
          flex: '0 0 auto',
          alignSelf: 'center',
          width: 4,
          height: 24,
          borderRadius: 2,
          background: c.border,
          cursor: 'grab',
        }}
      />
    </div>
  );
}

/** The three phases of the empty-board sample demo banner. */
export type SamplePhase = 'gliding' | 'try' | 'success';

/** Call-to-action shown once the auto-glide has completed its 3 runs. */
export const SAMPLE_TRY_HEADING = 'Try it now';

/**
 * Success headline shown once the user has actually dragged the sample card. It
 * references the sample person (Alex Rivera) so the payoff feels concrete.
 */
export const SAMPLE_SUCCESS_HEADING =
  'Great job. Now Alex is in a new circle. Dunbar will automatically remind you when you want to connect with Alex Rivera.';

/** Label for the success-state primary button that goes to connections. */
export const SAMPLE_ADD_CONTACTS_LABEL = 'Next, add your contacts.';

/**
 * NON-BLOCKING empty-board instructions banner, rendered beside the draggable
 * SAMPLE card and vertically CENTERED in the board (mid-height). It has no
 * dismiss button — it advances through three phases on its own:
 *  - `gliding`: the teaching line ("Drag anyone to another circle to re-rank
 *    them") while the sample auto-glides.
 *  - `try`: just the "Try it now" call-to-action, once the glide finishes its 3
 *    runs (or can't animate).
 *  - `success`: a congratulatory message + an "Add your contacts" button that
 *    hands off to connections, once the user drags the sample card.
 *
 * The wrapper and text are `pointer-events: none`, so they never block the sample
 * card or the ‹ / › nav arrows. ONLY the success button re-enables pointer events
 * (it's the sole interactive child).
 */
function SampleInstructions({
  colors: c,
  phase,
  onAddContacts,
}: {
  colors: CirclesBoardProps['colors'];
  phase: SamplePhase;
  onAddContacts: () => void;
}) {
  const isSuccess = phase === 'success';
  const heading =
    phase === 'success'
      ? SAMPLE_SUCCESS_HEADING
      : phase === 'try'
        ? SAMPLE_TRY_HEADING
        : CIRCLES_DRAG_DEMO_CAPTION;
  return (
    <div
      style={{
        position: 'absolute',
        // Fill the board and center the panel BOTH ways so it sits mid-height.
        inset: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        // Non-blocking wrapper: the sample card and ‹ / › arrows stay draggable /
        // clickable straight through it. Only the success button (below) opts back
        // into pointer events.
        pointerEvents: 'none',
        zIndex: 6,
        padding: '0 20px',
        boxSizing: 'border-box',
      }}>
      <div
        role="status"
        aria-label="How to move contacts between circles"
        style={{
          maxWidth: 460,
          width: '100%',
          background: c.surface,
          border: `1px solid ${c.border}`,
          borderRadius: 14,
          padding: '16px 20px',
          boxShadow: '0 12px 32px rgba(0,0,0,0.24)',
          color: c.ink,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 12,
          boxSizing: 'border-box',
        }}>
        {/* Hint/helper copy — normal weight (no bold) across desktop-modal hints. */}
        <p style={{ margin: 0, fontSize: 15, fontWeight: 400, textAlign: 'center', lineHeight: '21px' }}>
          {heading}
        </p>
        {isSuccess ? (
          <button
            type="button"
            aria-label={SAMPLE_ADD_CONTACTS_LABEL}
            onClick={onAddContacts}
            style={{
              // Re-enable pointer events ONLY on this button; the rest of the
              // banner stays non-blocking.
              pointerEvents: 'auto',
              padding: '10px 22px',
              border: 'none',
              borderRadius: 999,
              background: c.accent,
              color: c.white,
              fontSize: 14,
              fontWeight: 700,
              cursor: 'pointer',
            }}>
            {SAMPLE_ADD_CONTACTS_LABEL}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** The shared action menu opened by the kebab button or a right-click context menu. */
function ActionMenu({
  menu,
  colors: c,
  moveTargets,
  circleColors,
  displayName,
  onClose,
  onOpen,
  onMessage,
  onDelete,
  onMove,
}: {
  menu: MenuState;
  colors: CirclesBoardProps['colors'];
  moveTargets: readonly CircleKey[];
  circleColors: CirclesBoardProps['circleColors'];
  displayName: (name: string) => string;
  onClose: () => void;
  onOpen: (p: Person) => void;
  onMessage: (p: Person) => void;
  onDelete: (p: Person) => void;
  onMove: (target: CircleKey) => void;
}) {
  const { person, from, x, y } = menu;
  const name = person.name;
  const targets = moveTargets.filter((t) => t !== from);
  // Clamp within the viewport when we're actually in a browser; degrade gracefully
  // (no clamp) if `window` isn't present (e.g. under a non-DOM test renderer).
  const vw = typeof window !== 'undefined' ? window.innerWidth : 0;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 0;
  return (
    <>
      {/* Full-screen backdrop: an outside click / right-click / Escape dismisses the menu. */}
      <div
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
        style={{ position: 'fixed', inset: 0, zIndex: 999 }}
      />
      <div
        role="menu"
        aria-label={`Actions for ${name}`}
        style={{
          position: 'fixed',
          top: vh ? Math.min(y, vh - 8) : y,
          left: vw ? Math.min(x, vw - 8) : x,
          transform: 'translate(-4px, 4px)',
          minWidth: 200,
          maxHeight: '70vh',
          overflowY: 'auto',
          zIndex: 1000,
          background: c.surface,
          border: `1px solid ${c.borderStrong}`,
          borderRadius: 12,
          boxShadow: '0 10px 28px rgba(0,0,0,0.28)',
          padding: 6,
          color: c.ink,
        }}>
        <MenuItem colors={c} label={`Open ${displayName(name)}`} text="Open" onClick={() => onOpen(person)} />
        <MenuItem colors={c} label={`Message ${name}`} text="Message" onClick={() => onMessage(person)} />
        <div style={{ height: 1, background: c.border, margin: '6px 4px' }} />
        <p
          style={{
            margin: '2px 8px 4px',
            fontSize: 11,
            fontWeight: 700,
            letterSpacing: 0.4,
            textTransform: 'uppercase',
            color: c.faint,
          }}>
          Move to
        </p>
        {targets.map((t) => {
          const view = circleColors[t];
          return (
            <MenuItem
              key={t}
              colors={c}
              label={`Move ${name} to ${view?.label ?? t}`}
              text={view?.label ?? t}
              dotColor={view?.color}
              onClick={() => onMove(t)}
            />
          );
        })}
        <div style={{ height: 1, background: c.border, margin: '6px 4px' }} />
        <MenuItem
          colors={c}
          label={`Delete ${name}`}
          text="Delete"
          danger
          onClick={() => onDelete(person)}
        />
      </div>
    </>
  );
}

function MenuItem({
  colors: c,
  label,
  text,
  onClick,
  dotColor,
  danger,
}: {
  colors: CirclesBoardProps['colors'];
  label: string;
  text: string;
  onClick: () => void;
  dotColor?: string;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-label={label}
      // Suppress focus on a POINTER press so a mouse click never leaves a ring on
      // the item (keyboard roving focus still shows one via `:focus-visible`).
      onMouseDown={preventPointerFocus}
      onClick={onClick}
      className="dbc-menuitem"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        width: '100%',
        textAlign: 'left',
        padding: '8px 10px',
        fontSize: 13.5,
        border: 'none',
        // No inline outline override — the pointer-path ring is suppressed via the
        // `.dbc-menuitem:focus:not(:focus-visible)` rule so keyboard focus stays visible.
        borderRadius: 8,
        background: 'transparent',
        cursor: 'pointer',
        color: danger ? c.danger : c.ink,
      }}>
      {dotColor ? (
        <span
          aria-hidden="true"
          style={{ width: 8, height: 8, borderRadius: 4, background: dotColor }}
        />
      ) : null}
      {text}
    </button>
  );
}

/**
 * Desktop-only per-circle KEBAB (⋮) menu on the RIGHT of each column header.
 * Actions: Rename (real circle mutation), Reach-out frequency (an additional entry
 * point into the same rhythm editor the header's rhythm label opens), Split
 * (undock a grouped circle — only when it currently shares a column), and Delete
 * (real mutation with member reassignment). A proper `role="menu"` with
 * `role="menuitem"` children: opens on click, is keyboard-navigable (↑/↓/Home/End
 * rove focus), and closes on Escape (restoring focus to the trigger) or an outside
 * click. The pop-out is position:`fixed` (anchored to the button's rect) so the
 * section's `overflow: hidden` never clips it.
 */
function CircleHeaderMenu({
  colors: c,
  label,
  canSplit,
  pushRight,
  onRename,
  onOpenRhythm,
  onSplit,
  onDelete,
  onShare,
}: {
  colors: CirclesBoardProps['colors'];
  label: string;
  canSplit: boolean;
  pushRight: boolean;
  /** Absent → the "Rename" item is not rendered (e.g. the synthetic "You" column). */
  onRename?: () => void;
  /** Absent → the "Reach-out frequency" item is not rendered. */
  onOpenRhythm?: () => void;
  onSplit: () => void;
  /** Absent → the "Delete" item is not rendered (e.g. the synthetic "You" column). */
  onDelete?: () => void;
  /** Config-gated: absent → the "Share circle" item is not rendered. */
  onShare?: () => void;
}) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // The button's viewport rect at open time (null = closed). Fixed positioning off
  // this escapes the header section's `overflow: hidden`.
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const open = anchor != null;
  // Whether the CURRENT open was initiated by a POINTER (mousedown) vs the
  // KEYBOARD (Enter/Space). Drives Esc-close focus handling below: restoring a
  // `:focus-visible` ring on the trigger is only desirable when the user opened
  // via keyboard — a mouse-opener should be left with no ring after Esc.
  const pointerOpenedRef = useRef(false);

  // Close on Esc. When the menu was opened by KEYBOARD, RESTORE focus to the
  // trigger so the user isn't stranded — the restored focus matches
  // `:focus-visible` (a legitimate keyboard ring). When it was opened by POINTER,
  // BLUR instead (the Esc keypress would otherwise flip `:focus-visible` true on
  // the refocused trigger, leaving a stray ring a mouse user never wanted).
  const close = useCallback(() => {
    setAnchor(null);
    if (pointerOpenedRef.current) {
      (typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null)?.blur?.();
      buttonRef.current?.blur?.();
    } else {
      buttonRef.current?.focus?.();
    }
  }, []);

  // Close WITHOUT refocusing the trigger — used for POINTER dismissal (outside
  // click / right-click). Refocusing on a mouse-driven close is what left the
  // trigger with a lingering focus ring after blur; a pointer close should leave
  // nothing focused.
  const dismiss = useCallback(() => {
    setAnchor(null);
  }, []);

  // Close on Escape while open, and return focus to the trigger.
  useEffect(() => {
    if (!open) return;
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, close]);

  // On open, move focus to the MENU CONTAINER (not the first item) so a POINTER
  // open never paints a visible ring on "Rename": programmatic focus of a
  // menuitem matches Chromium's `:focus-visible` heuristic and the
  // `.dbc-menuitem:focus:not(:focus-visible)` suppressor can't catch it. The
  // container carries the roving-focus keydown handler + `tabIndex={-1}` and its
  // own outline is suppressed, so keyboard users still press ↓ to focus the first
  // item (which then shows a real `:focus-visible` ring) — a11y is preserved.
  useEffect(() => {
    if (!open) return;
    menuRef.current?.focus?.();
  }, [open]);

  const openMenu = () => {
    const rect = buttonRef.current?.getBoundingClientRect?.();
    setAnchor(rect ? { x: rect.right, y: rect.bottom } : { x: 0, y: 0 });
  };

  // ↑/↓/Home/End roving focus across the menu items.
  const onMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    const items = Array.from(
      menuRef.current?.querySelectorAll?.('[role="menuitem"]') ?? [],
    ) as HTMLElement[];
    if (items.length === 0) return;
    e.preventDefault();
    const activeEl =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    const idx = items.findIndex((el) => el === activeEl);
    let next: number;
    if (e.key === 'ArrowDown') next = idx < 0 ? 0 : (idx + 1) % items.length;
    else if (e.key === 'ArrowUp') next = idx <= 0 ? items.length - 1 : idx - 1;
    else if (e.key === 'Home') next = 0;
    else next = items.length - 1;
    items[next]?.focus?.();
  };

  const runAndClose = (fn: () => void) => {
    setAnchor(null);
    fn();
  };

  const vw = typeof window !== 'undefined' ? window.innerWidth : 0;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 0;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="dbc-hdrbtn"
        aria-label={circleOptionsLabel(label)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Circle options"
        onMouseDown={(e) => {
          pointerOpenedRef.current = true;
          preventPointerFocus(e);
        }}
        onKeyDown={(e) => {
          // Keyboard activation (Enter/Space) opens the menu; mark it so Esc-close
          // restores the trigger's focus ring (a11y) rather than blurring.
          if (e.key === 'Enter' || e.key === ' ') pointerOpenedRef.current = false;
        }}
        onClick={() => (open ? close() : openMenu())}
        style={pushRight ? { ...kebabButtonStyle(c), marginLeft: 'auto' } : kebabButtonStyle(c)}>
        <span aria-hidden="true">⋮</span>
      </button>
      {anchor ? (
        <>
          {/* Full-screen backdrop: an outside click / right-click dismisses the menu.
              Uses `dismiss` (no trigger refocus) so a pointer close leaves no
              lingering focus ring on the kebab. */}
          <div
            onClick={dismiss}
            onContextMenu={(e) => {
              e.preventDefault();
              dismiss();
            }}
            style={{ position: 'fixed', inset: 0, zIndex: 999 }}
          />
          <div
            ref={menuRef}
            role="menu"
            aria-label={circleOptionsLabel(label)}
            // Focusable container (holds focus on open so no menuitem shows a
            // pointer-induced ring) but never in the Tab order, and its own focus
            // outline is suppressed since it's a non-interactive wrapper.
            tabIndex={-1}
            onKeyDown={onMenuKeyDown}
            style={{
              position: 'fixed',
              top: vh ? Math.min(anchor.y + 4, vh - 8) : anchor.y + 4,
              left: vw ? Math.min(anchor.x, vw - 8) : anchor.x,
              // Right-align the menu under the ⋮ button.
              transform: 'translateX(-100%)',
              minWidth: 160,
              zIndex: 1000,
              background: c.surface,
              border: `1px solid ${c.borderStrong}`,
              borderRadius: 12,
              boxShadow: '0 10px 28px rgba(0,0,0,0.28)',
              padding: 6,
              color: c.ink,
              outline: 'none',
            }}>
            {onRename ? (
              <MenuItem
                colors={c}
                label={`Rename ${label}`}
                text="Rename"
                onClick={() => runAndClose(onRename)}
              />
            ) : null}
            {onOpenRhythm ? (
              <MenuItem
                colors={c}
                label={reachOutFrequencyLabel(label)}
                text="Reach-out frequency"
                onClick={() => runAndClose(onOpenRhythm)}
              />
            ) : null}
            {canSplit ? (
              <MenuItem
                colors={c}
                label={splitColumnLabel(label)}
                text="Split"
                onClick={() => runAndClose(onSplit)}
              />
            ) : null}
            {onShare ? (
              <MenuItem
                colors={c}
                label={`Share ${label} as a pooled circle`}
                text="Share circle"
                onClick={() => runAndClose(onShare)}
              />
            ) : null}
            {onDelete ? (
              <>
                <div style={{ height: 1, background: c.border, margin: '6px 4px' }} />
                <MenuItem
                  colors={c}
                  label={`Delete ${label}`}
                  text="Delete"
                  danger
                  onClick={() => runAndClose(onDelete)}
                />
              </>
            ) : null}
          </div>
        </>
      ) : null}
    </>
  );
}

/**
 * Centered modal to RENAME a circle from its header kebab. Mirrors the native
 * `manage-circles` rename input UX (prefilled name, Save/Cancel). Submits the
 * trimmed value (empty → cancel). Closes on Escape or a backdrop click.
 */
function RenameCircleDialog({
  colors: c,
  label,
  onCancel,
  onSubmit,
}: {
  colors: CirclesBoardProps['colors'];
  label: string;
  onCancel: () => void;
  onSubmit: (label: string) => void;
}) {
  const [value, setValue] = useState(label);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus?.();
    inputRef.current?.select?.();
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCancel();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const submit = () => {
    const trimmed = value.trim();
    if (trimmed) onSubmit(trimmed);
    else onCancel();
  };

  return (
    <>
      <div onClick={onCancel} style={dialogBackdropStyle} />
      <div role="dialog" aria-modal="true" aria-label="Rename circle" style={dialogCardStyle(c)}>
        <h2 style={{ margin: '0 0 12px', fontSize: 16, fontWeight: 700, color: c.ink }}>
          Rename circle
        </h2>
        <input
          ref={inputRef}
          aria-label="Circle name"
          placeholder="Circle name"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              submit();
            }
          }}
          style={{
            width: '100%',
            boxSizing: 'border-box',
            padding: '10px 12px',
            fontSize: 14,
            borderRadius: 10,
            border: `1px solid ${c.borderStrong}`,
            background: c.surfaceAlt,
            color: c.ink,
            marginBottom: 16,
          }}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button
            type="button"
            onClick={onCancel}
            onMouseDown={preventPointerFocus}
            style={dialogButtonStyle(c, false)}>
            Cancel
          </button>
          <button
            type="button"
            aria-label="Save circle name"
            onClick={submit}
            onMouseDown={preventPointerFocus}
            style={dialogButtonStyle(c, true)}>
            Save
          </button>
        </div>
      </div>
    </>
  );
}

/**
 * Centered modal to DELETE a circle from its header kebab. Mirrors the native
 * `manage-circles` delete flow: a circle's members must be REASSIGNED to another
 * circle (never a silent delete). When the circle has members the user picks the
 * destination; when empty a single confirm deletes it (reassigning to the first
 * available circle, which has no members to move). Closes on Escape / backdrop.
 */
function DeleteCircleDialog({
  colors: c,
  label,
  count,
  targets,
  onCancel,
  onConfirm,
}: {
  colors: CirclesBoardProps['colors'];
  label: string;
  count: number;
  targets: { key: CircleKey; label: string; color: string }[];
  onCancel: () => void;
  onConfirm: (reassignToKey: string) => void;
}) {
  useEffect(() => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCancel();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <>
      <div onClick={onCancel} style={dialogBackdropStyle} />
      <div role="dialog" aria-modal="true" aria-label={`Delete ${label}`} style={dialogCardStyle(c)}>
        <h2 style={{ margin: '0 0 12px', fontSize: 16, fontWeight: 700, color: c.ink }}>
          Delete {label}?
        </h2>
        {count > 0 ? (
          <>
            <p style={{ margin: '0 0 12px', fontSize: 13.5, color: c.muted }}>
              {`Move its ${count} ${count === 1 ? 'contact' : 'contacts'} to:`}
            </p>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                maxHeight: 240,
                overflowY: 'auto',
                marginBottom: 4,
              }}>
              {targets.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  aria-label={`Move contacts to ${t.label} and delete`}
                  onClick={() => onConfirm(t.key)}
                  onMouseDown={preventPointerFocus}
                  className="dbc-menuitem"
                  style={reassignRowStyle(c)}>
                  <span
                    aria-hidden="true"
                    style={{ width: 10, height: 10, borderRadius: 5, background: t.color }}
                  />
                  {t.label}
                </button>
              ))}
            </div>
          </>
        ) : (
          <p style={{ margin: '0 0 12px', fontSize: 13.5, color: c.muted }}>This circle is empty.</p>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
          <button
            type="button"
            onClick={onCancel}
            onMouseDown={preventPointerFocus}
            style={dialogButtonStyle(c, false)}>
            Cancel
          </button>
          {count === 0 ? (
            <button
              type="button"
              aria-label={`Delete ${label} circle`}
              onClick={() => onConfirm(targets[0]?.key ?? '')}
              onMouseDown={preventPointerFocus}
              style={dialogButtonStyle(c, true, true)}>
              Delete circle
            </button>
          ) : null}
        </div>
      </div>
    </>
  );
}

/**
 * Centered modal to DELETE a GROUP circle from its header kebab. Unlike the
 * closeness {@link DeleteCircleDialog}, a group has no members to reassign —
 * deleting it just removes the grouping (members keep their closeness ring) — so
 * this is a single destructive confirm. Closes on Escape / backdrop.
 */
function DeleteGroupCircleDialog({
  colors: c,
  label,
  onCancel,
  onConfirm,
}: {
  colors: CirclesBoardProps['colors'];
  label: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  useEffect(() => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCancel();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <>
      <div onClick={onCancel} style={dialogBackdropStyle} />
      <div role="dialog" aria-modal="true" aria-label={`Delete ${label}`} style={dialogCardStyle(c)}>
        <h2 style={{ margin: '0 0 12px', fontSize: 16, fontWeight: 700, color: c.ink }}>
          Delete {label}?
        </h2>
        <p style={{ margin: '0 0 12px', fontSize: 13.5, color: c.muted }}>
          This removes the group. Its contacts keep their circles.
        </p>
        <button
          type="button"
          aria-label={`Delete ${label} group`}
          onClick={onConfirm}
          onMouseDown={preventPointerFocus}
          style={dialogButtonStyle(c, true, true)}>
          Delete group
        </button>
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
          <button
            type="button"
            onClick={onCancel}
            onMouseDown={preventPointerFocus}
            style={dialogButtonStyle(c, false)}>
            Cancel
          </button>
        </div>
      </div>
    </>
  );
}

/** Styling for the column-header KEBAB (⋮) trigger — a quiet, muted glyph button. */
function kebabButtonStyle(c: CirclesBoardProps['colors']): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    border: 'none',
    background: 'transparent',
    padding: '2px 6px',
    borderRadius: 6,
    fontSize: 16,
    lineHeight: 1,
    fontWeight: 700,
    color: c.muted,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}

/** Full-screen dimmed backdrop shared by the circle rename / delete dialogs. */
const dialogBackdropStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 1200,
  background: 'rgba(0,0,0,0.35)',
};

/** Centered card container shared by the circle rename / delete dialogs. */
function dialogCardStyle(c: CirclesBoardProps['colors']): CSSProperties {
  return {
    position: 'fixed',
    top: '50%',
    left: '50%',
    transform: 'translate(-50%, -50%)',
    zIndex: 1201,
    width: 320,
    maxWidth: '90vw',
    background: c.surface,
    border: `1px solid ${c.borderStrong}`,
    borderRadius: 16,
    boxShadow: '0 18px 48px rgba(0,0,0,0.32)',
    padding: 20,
    boxSizing: 'border-box',
  };
}

/**
 * Shared button styling for the circle dialogs. `primary` fills with the accent
 * wash; `danger` overrides it to the danger color (destructive confirm).
 */
function dialogButtonStyle(
  c: CirclesBoardProps['colors'],
  primary: boolean,
  danger = false,
): CSSProperties {
  const accent = danger ? c.danger : c.accent;
  return {
    border: `1px solid ${primary ? accent : c.borderStrong}`,
    background: primary ? (danger ? c.danger : c.accentWash) : c.surface,
    padding: '8px 16px',
    borderRadius: 10,
    fontSize: 13.5,
    fontWeight: 700,
    color: primary ? (danger ? '#fff' : c.accent) : c.ink,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}

/** A reassignment-target row in the delete dialog (dot + circle label). */
function reassignRowStyle(c: CirclesBoardProps['colors']): CSSProperties {
  return {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    width: '100%',
    textAlign: 'left',
    padding: '10px 12px',
    fontSize: 13.5,
    border: `1px solid ${c.border}`,
    borderRadius: 10,
    background: c.surfaceAlt,
    cursor: 'pointer',
    color: c.ink,
  };
}

/**
 * Structural (no theme colors) card styling: the card reads as draggable via a
 * `grab` cursor that flips to `grabbing` while the pointer is pressed, and menu
 * items get a subtle hover wash. The vertical grabber pill inherits the same
 * cursor so the whole card signals drag intent.
 */
const HOVER_CSS = `
.dbc-card:active,
.dbc-card:active .dbc-grabber { cursor: grabbing; }
.dbc-grip { cursor: grab; }
.dbc-grip:active { cursor: grabbing; }
.dbc-grip:hover { background: rgba(127,127,127,0.14); }
.dbc-menuitem:hover { background: rgba(127,127,127,0.14); }
.dbc-hdrbtn:hover,
.dbc-hdrlink:hover { background: rgba(127,127,127,0.14); }
/* Suppress the focus ring ONLY on the pointer/programmatic path (mouse click, a
   drag of the group grip, or the focus restored to the kebab trigger after a
   mouse-driven close). A genuine KEYBOARD focus still matches :focus-visible and
   keeps the default ring, so keyboard a11y is preserved. This covers EVERY
   interactive control in the column header: the group drag GRIP (.dbc-grip),
   the kebab trigger (.dbc-hdrbtn), the rhythm / Message-all links (.dbc-hdrlink),
   and the role=menu items (.dbc-menuitem, roving focus). The grip is a native
   draggable handle, so it relies on this CSS alone (no onMouseDown preventDefault,
   which could interfere with the drag gesture) — the rule still catches the ring
   left after a click, a drag-end refocus, or a blur. */
.dbc-grip:focus:not(:focus-visible),
.dbc-hdrbtn:focus:not(:focus-visible),
.dbc-hdrlink:focus:not(:focus-visible),
.dbc-menuitem:focus:not(:focus-visible) { outline: none; }
@keyframes dbc-spin { to { transform: rotate(360deg); } }
.dbc-spinner { animation: dbc-spin 0.7s linear infinite; }
@media (prefers-reduced-motion: reduce) { .dbc-spinner { animation: none; } }
/* Drag-OUT feedback: a SMOKE cloud that trails the pointer while a pooled card is
   dragged out to be withdrawn, and a POOF puff at the release point. Purely
   decorative + GPU-friendly (opacity/transform/filter only) and never blocks the
   withdraw — both nodes are aria-hidden and pointer-events:none.

   .dbc-smoking just MARKS the source card as being dragged (it dims via inline
   opacity); the visible smoke is the fixed, pointer-tracking .dbc-smoke-follow
   cloud below — a pseudo on the source stays glued at the origin under native DnD. */
.dbc-smoking { position: relative; }
/* The trailing cloud. Positioned via a JS-driven transform (see the tracking
   effect); left/top stay 0 and the transform carries it to the pointer. It is
   LARGER than a card and sits under the browser's drag image (which always paints
   above page content), so it billows out from underneath the moving card. */
.dbc-smoke-follow {
  position: fixed;
  left: 0;
  top: 0;
  width: 220px;
  height: 220px;
  pointer-events: none;
  /* High enough to clear the board's own overlays; the native drag ghost still
     renders above this, keeping the smoke visually BENEATH the card. */
  z-index: 9998;
  border-radius: 50%;
  /* Layered radials → a thick, clearly-visible billow (not a faint wisp) that
     reads on the dark board, fading to nothing at the perimeter. */
  background:
    radial-gradient(closest-side, rgba(205,205,215,0.85), rgba(205,205,215,0) 68%),
    radial-gradient(closest-side, rgba(160,160,175,0.6) 40%, rgba(160,160,175,0) 78%);
  filter: blur(7px);
  will-change: transform, opacity;
  animation: dbc-smoke-billow 1.15s ease-in-out infinite;
}
@keyframes dbc-smoke-billow {
  0%   { opacity: 0.55; }
  50%  { opacity: 0.95; }
  100% { opacity: 0.6; }
}
.dbc-poof {
  position: fixed;
  pointer-events: none;
  /* Above every board overlay (rail frost, chevrons, sample card) so the puff is
     never hidden behind another stacked layer at the release point. */
  z-index: 9999;
  width: 168px;
  height: 168px;
  margin-left: -84px;
  margin-top: -84px;
  border-radius: 50%;
  background:
    radial-gradient(closest-side, rgba(215,215,225,0.9), rgba(215,215,225,0) 66%),
    radial-gradient(closest-side, rgba(165,165,180,0.65) 42%, rgba(165,165,180,0) 80%);
  animation: dbc-poof 760ms ease-out forwards;
}
@keyframes dbc-poof {
  0%   { opacity: 0;    transform: scale(0.45); filter: blur(2px); }
  22%  { opacity: 0.98; transform: scale(1);    filter: blur(4px); }
  100% { opacity: 0;    transform: scale(2);    filter: blur(14px); }
}
@media (prefers-reduced-motion: reduce) {
  /* No motion: keep the cloud steady but visible so the withdraw still reads. */
  .dbc-smoke-follow { animation: none; opacity: 0.5; filter: blur(5px); }
  .dbc-poof { animation: dbc-poof-fade 320ms ease-out forwards; }
}
@keyframes dbc-poof-fade { 0% { opacity: 0.7; } 100% { opacity: 0; } }
`;

/**
 * Board column min width + inter-column gap (kept in sync with the `.dbc-col`
 * `minWidth` and the column row's `gap`). Their sum is one full column PITCH —
 * used as the sample card's glide fallback so it always travels a whole column
 * over even before (or without) a live measurement.
 */
export const SAMPLE_COLUMN_MIN_WIDTH = 288;
export const SAMPLE_COLUMN_GAP = 14;
export const SAMPLE_TRAVEL_FALLBACK = SAMPLE_COLUMN_MIN_WIDTH + SAMPLE_COLUMN_GAP;

/**
 * Resolve the sample card's glide distance (px). Uses the measured column pitch
 * when it is a real, non-trivial distance; otherwise falls back to a full column
 * pitch so the card ALWAYS visibly travels (it can never animate 0 → 0). The
 * measured sign is preserved so the card glides toward the adjacent column in
 * whichever direction it actually sits.
 */
export function resolveSampleTravel(measured: number): number {
  if (Number.isFinite(measured) && Math.abs(measured) >= 1) return measured;
  return SAMPLE_TRAVEL_FALLBACK;
}

/**
 * CONCRETE-px Web Animations API keyframes for the empty-state SAMPLE card: it
 * rests in the demo circle's first-card slot, eases across one column pitch to
 * the SAME slot in the adjacent circle, pauses, then eases back — one full run.
 * The glide effect repeats this a fixed number of times (SAMPLE_GLIDE_ITERATIONS)
 * so the "switch circles to re-rank" idea reads at a glance, then stops.
 *
 * These are baked pixel values, NOT a CSS `var()` inside `@keyframes`: Chromium /
 * Electron will not interpolate an unregistered custom property used as a length,
 * and a running CSS animation won't re-resolve such a var when it's set after
 * measuring — which is exactly why the card previously "just sat there".
 */
export function sampleGlideKeyframes(travel: number): Keyframe[] {
  const rest = 'translateX(0px)';
  const away = `translateX(${travel}px)`;
  return [
    { transform: rest, offset: 0 },
    { transform: rest, offset: 0.12 },
    { transform: away, offset: 0.44 },
    { transform: away, offset: 0.56 },
    { transform: rest, offset: 0.88 },
    { transform: rest, offset: 1 },
  ];
}

/**
 * Number of times the empty-board sample card glides between circles before
 * stopping. After these runs finish (see the glide effect's `onfinish`), the
 * instructions banner switches to the "Try it now" call-to-action.
 */
export const SAMPLE_GLIDE_ITERATIONS = 3;

/**
 * Timing for the sample glide: a gentle 4s ease-in-out per run, repeated a FIXED
 * number of times (`SAMPLE_GLIDE_ITERATIONS`) and then stopping — it no longer
 * loops forever, so the demo settles and hands off to "Try it now".
 */
export const SAMPLE_GLIDE_TIMING: KeyframeAnimationOptions = {
  duration: 4000,
  iterations: SAMPLE_GLIDE_ITERATIONS,
  easing: 'ease-in-out',
};

/**
 * Dark-mode scrollbar styling for the board's scroll containers (the horizontal
 * column row + each column's member list, both `.dbc-scroll`). Thin and subtle:
 * a transparent track and a rounded thumb built from the theme's `borderStrong` /
 * `muted` tokens (no magic hex), so it blends with the dark surfaces instead of
 * showing the bright default scrollbar.
 *
 * Two layers, mirroring the desktop shell's working `.overlay-body` treatment
 * (`dunbar-desktop/renderer/styles.css`):
 *  1. The STANDARD `scrollbar-width` / `scrollbar-color` properties — honored by
 *     modern Chromium (the desktop Electron shell) and Firefox, and crucially
 *     applied to BOTH axes, so the HORIZONTAL column-row bar is themed too (the
 *     WebKit-only rules alone were leaving it as the light platform default).
 *  2. The `::-webkit-scrollbar` pseudo-elements for older WebKit fallback.
 *
 * Applied ONLY in dark mode; light mode keeps the platform default. Web-only
 * (this file never renders on native), so it can never affect the native swipe
 * pager.
 */
function darkScrollbarCss(c: CirclesBoardProps['colors']): string {
  return `
.dbc-scroll {
  scrollbar-width: thin;
  scrollbar-color: ${c.borderStrong} transparent;
}
.dbc-scroll::-webkit-scrollbar { width: 10px; height: 10px; }
.dbc-scroll::-webkit-scrollbar-track { background: transparent; }
.dbc-scroll::-webkit-scrollbar-thumb {
  background: ${c.borderStrong};
  border-radius: 8px;
  border: 2px solid transparent;
  background-clip: padding-box;
}
.dbc-scroll::-webkit-scrollbar-thumb:hover { background: ${c.muted}; }
.dbc-scroll::-webkit-scrollbar-corner { background: transparent; }
`;
}
