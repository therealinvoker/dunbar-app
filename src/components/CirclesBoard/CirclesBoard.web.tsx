import { type CSSProperties, useCallback, useMemo, useRef, useState } from 'react';

import type { CircleKey } from '@/constants/theme';
import type { Person } from '@/data/types';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';
import { cadenceLabel, relativeDayLabel } from '@/lib/format';

import type { CirclesBoardProps } from './types';

/** Test / query hook for the board root (used by the native-regression guard test). */
export const CIRCLES_BOARD_TESTID = 'circles-board';

/** Accessible label for the illustrative empty-state SAMPLE card (test/query hook). */
export const SAMPLE_CARD_LABEL = 'Sample friend card';

/**
 * The single illustrative person shown on a completely empty board (e.g. after a
 * user skips connecting every onboarding source). Purely presentational — this
 * is NEVER a DB row, so it isn't counted, opened, messaged, moved, or persisted.
 */
const SAMPLE_PERSON = { name: 'Alex Rivera', initials: 'AR', meta: 'Sample contact' } as const;

/** What we're currently dragging — held in a ref so the native DnD `dragover`/`drop`
 *  (which can't read `dataTransfer` payload during `dragover`) still knows the source. */
type DragInfo = { id: string; from: CircleKey; name: string; index: number };

/** The open action menu (from the kebab button OR a right-click), anchored at (x, y). */
type MenuState = { person: Person; from: CircleKey; index: number; x: number; y: number };

/** Contact-card meta line — mirrors the native `CircleContactCard`. */
function metaLabel(p: Person): string {
  return p.hasRealContact
    ? relativeDayLabel(p.lastContactAt)
    : `Added ${relativeDayLabel(p.createdAt ?? p.lastContactAt)}`;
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
  onMove,
  onOpen,
  onMessage,
  onDelete,
  onOpenRhythm,
  onMessageCircle,
  onNewContact,
  onNewCircle,
}: CirclesBoardProps) {
  const draggingRef = useRef<DragInfo | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  // Source circle of the in-flight drag, kept in STATE (not read from the ref
  // during render) so columns can highlight valid drop targets. The ref mirrors
  // it for the event-time `dragover`/`drop` handlers (which can't read state
  // reliably mid-gesture).
  const [dragFrom, setDragFrom] = useState<CircleKey | null>(null);
  const [overKey, setOverKey] = useState<CircleKey | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [query, setQuery] = useState('');
  // Focus drives the search field's desktop treatment: no outline ring, a drop
  // shadow, and a slightly lighter-grey fill (instead of a border ring).
  const [searchFocused, setSearchFocused] = useState(false);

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

  const q = query.trim().toLowerCase();
  const membersFor = useCallback(
    (key: CircleKey): Person[] => {
      const all = byCircle[key] ?? [];
      if (!q) return all;
      return all.filter((p) => p.name.toLowerCase().includes(q));
    },
    [byCircle, q],
  );

  const closeMenu = useCallback(() => setMenu(null), []);

  const handleDrop = useCallback(
    (targetKey: CircleKey) => {
      const d = draggingRef.current;
      draggingRef.current = null;
      setDragId(null);
      setDragFrom(null);
      setOverKey(null);
      if (d && canDrop(d.from, targetKey)) {
        onMove(d.id, d.from, d.name, targetKey, d.index);
      }
    },
    [canDrop, onMove],
  );

  return (
    <div
      data-testid={CIRCLES_BOARD_TESTID}
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        boxSizing: 'border-box',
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

      <div style={{ padding: '16px 20px 8px', display: 'flex', alignItems: 'center', gap: 12 }}>
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>Circles</h1>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setSearchFocused(true)}
          onBlur={() => setSearchFocused(false)}
          placeholder="Search all contacts"
          aria-label="Search all contacts"
          style={{
            // Narrower than the header and right-justified.
            marginLeft: 'auto',
            width: 240,
            padding: '9px 12px',
            fontSize: 14,
            color: c.ink,
            // No focus outline/ring; on focus swap to a lighter-grey fill and a
            // drop shadow instead of a border ring.
            outline: 'none',
            border: '1px solid transparent',
            borderRadius: 11,
            background: searchFocused ? c.surfaceAlt : c.surface,
            boxShadow: searchFocused
              ? '0 2px 10px rgba(0,0,0,0.18)'
              : `inset 0 0 0 1px ${c.borderStrong}`,
            transition: 'background 120ms ease-out, box-shadow 120ms ease-out',
          }}
        />
        {/* Global add-contact action. Sits immediately to the RIGHT of the search
            box (a board-wide control, not scoped to any one circle), opening the
            same `/new-contact` Dialog. Being global it targets the default
            (Network) destination — it passes NO circle, unlike the per-circle
            callers the new-contact route still supports. Labelled "+ Friend" to
            match Dunbar's people-are-friends framing. */}
        <button
          type="button"
          className="dbc-hdrbtn"
          aria-label="New friend"
          onClick={() => onNewContact()}
          style={{ ...headerButtonStyle(c), padding: '9px 14px', fontSize: 14 }}>
          + Friend
        </button>
        {/* Global create-circle action, sitting beside "+ Friend". Both are
            board-wide controls (not scoped to any column), so they live together
            beside the search box. Opens the SAME `/new-circle` Dialog the native
            "manage circles" surface uses; on success the new circle column
            appears once the Circles screen reloads. */}
        <button
          type="button"
          className="dbc-hdrbtn"
          aria-label="Add circle"
          onClick={() => onNewCircle()}
          style={{ ...headerButtonStyle(c), padding: '9px 14px', fontSize: 14 }}>
          + Circle
        </button>
      </div>

      <div
        className="dbc-scroll"
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'row',
          gap: 14,
          padding: '8px 20px 20px',
          overflowX: 'auto',
          alignItems: 'stretch',
          boxSizing: 'border-box',
        }}>
        {order.map((key) => {
          const view = circleColors[key];
          const label = view?.label ?? key;
          const color = view?.color ?? c.faint;
          const tint = view?.tint ?? c.surfaceAlt;
          const total = counts[key] ?? 0;
          const members = membersFor(key);
          const isOver = overKey === key;
          const droppable = dragFrom ? canDrop(dragFrom, key) : false;
          // Mirror the native header rule: the intake ("New Friends") inbox has no
          // reach-out rhythm, "Message all", or "+ New" — those belong only to the
          // real circles you file into and reach out from. Every other column is a
          // real circle and gets the full set of controls.
          const isIntake = key === INTAKE_CIRCLE_KEY;
          const days = cadenceDays[key] ?? 0;
          return (
            <section
              key={key}
              aria-label={`${label} circle`}
              className="dbc-col"
              onDragOver={(e) => {
                const d = draggingRef.current;
                if (d && canDrop(d.from, key)) {
                  // preventDefault is REQUIRED for the element to be a valid drop target.
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (overKey !== key) setOverKey(key);
                }
              }}
              onDragLeave={(e) => {
                // Only clear when the pointer truly leaves this column (not when moving
                // between the column's own children).
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setOverKey((cur) => (cur === key ? null : cur));
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                handleDrop(key);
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
                background: c.surfaceAlt,
                border: `1px solid ${isOver && droppable ? color : c.border}`,
                boxShadow: isOver && droppable ? `inset 0 0 0 1px ${color}` : 'none',
                borderRadius: 16,
                overflow: 'hidden',
                transition: 'border-color 120ms ease',
              }}>
              {/* Column header — a SINGLE compact row. Left cluster: the circle's
                  color dot, label, and (real circles only) the tappable reach-out
                  RHYTHM text sitting right beside the name — a QUIET muted-text
                  button that opens the circle-settings / rhythm Popover (the same
                  destination the native cadence label opens). Right side: "Message
                  all" alone, pushed to the far right (`marginLeft: 'auto'`) — also a
                  quiet muted-text button (not a filled pill), shown only when the
                  circle has members (mirroring native's count>0 rule). Adding a
                  contact is a GLOBAL action, so it lives beside the search box (see
                  header above), not per column. The per-circle friend counter is
                  intentionally gone. The intake ("New Friends") inbox keeps just the
                  dot + label. */}
              <header
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '10px 14px',
                  borderBottom: `1px solid ${c.border}`,
                }}>
                <span
                  aria-hidden="true"
                  style={{ width: 10, height: 10, borderRadius: 5, background: color }}
                />
                <span style={{ fontSize: 14, fontWeight: 700, color }}>{label}</span>
                {!isIntake ? (
                  <button
                    type="button"
                    className="dbc-hdrlink"
                    aria-label={`Change reach-out rhythm for ${label}`}
                    onClick={() => onOpenRhythm(key)}
                    style={quietHeaderButtonStyle(c)}>
                    {days > 0 ? cadenceLabel(days) : 'No Rhythm'}
                  </button>
                ) : null}
                {!isIntake && total > 0 ? (
                  <button
                    type="button"
                    className="dbc-hdrlink"
                    aria-label={`Message everyone in ${label}`}
                    onClick={() => onMessageCircle(key)}
                    style={{ ...quietHeaderButtonStyle(c), marginLeft: 'auto' }}>
                    Message all
                  </button>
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
                {isEmptyBoard && !q && key === demoCircleKey ? (
                  // Empty board (no real contacts): show ONE illustrative sample
                  // card here so a brand-new user sees what a friend card looks
                  // like instead of a blank board. It is purely presentational —
                  // never draggable, clickable, counted, or persisted — and it
                  // disappears the instant a real person exists (isEmptyBoard).
                  <SampleCard
                    colors={c}
                    isDark={isDark}
                    avatarTint={tint}
                    avatarInk={color}
                  />
                ) : members.length === 0 ? (
                  <p style={{ margin: 0, padding: '8px 4px', fontSize: 13, color: c.faint }}>
                    {q ? 'No matches here.' : `Drag a card here to move someone to ${label}.`}
                  </p>
                ) : (
                  members.map((person, index) => (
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
                  ))
                )}
              </div>
            </section>
          );
        })}
      </div>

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
    </div>
  );
}

/**
 * Compact pill styling for the GLOBAL "+ Friend" / "+ Circle" buttons beside the
 * search box. A subtle bordered chip built from theme tokens (dark-mode aware via
 * `c.surface`/`c.borderStrong`).
 */
function headerButtonStyle(c: CirclesBoardProps['colors']): CSSProperties {
  return {
    border: `1px solid ${c.borderStrong}`,
    background: c.surface,
    padding: '4px 10px',
    borderRadius: 999,
    fontSize: 12,
    fontWeight: 600,
    color: c.ink,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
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
      onClick={() => onOpen(person)}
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
        {person.photoUri ? (
          <img
            src={person.photoUri}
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

/**
 * A purely presentational SAMPLE friend card rendered ONLY on a completely empty
 * board (no real contacts). It reuses the `BoardCard` visuals so a first-time
 * user can immediately see what a friend card looks like, but it is deliberately
 * INERT: not `draggable`, no click / context-menu / keyboard handlers, and it is
 * never part of `byCircle`/`counts`, so it can't be opened, messaged, edited,
 * moved, counted, or persisted. A dashed border, softened opacity, and an
 * explicit "Sample" badge mark it as illustrative. The parent only mounts it
 * while `isEmptyBoard`, so it vanishes the moment a real person exists.
 */
function SampleCard({
  colors: c,
  isDark,
  avatarTint,
  avatarInk,
}: {
  colors: CirclesBoardProps['colors'];
  isDark: boolean;
  avatarTint: string;
  avatarInk: string;
}) {
  return (
    <div
      aria-label={SAMPLE_CARD_LABEL}
      title="This is a sample friend. Add or connect friends to fill your circles."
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
        opacity: 0.9,
        // Inert: no grab/pointer affordance — it is illustrative, not interactive.
        cursor: 'default',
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
 * Structural (no theme colors) card styling: the card reads as draggable via a
 * `grab` cursor that flips to `grabbing` while the pointer is pressed, and menu
 * items get a subtle hover wash. The vertical grabber pill inherits the same
 * cursor so the whole card signals drag intent.
 */
const HOVER_CSS = `
.dbc-card:active,
.dbc-card:active .dbc-grabber { cursor: grabbing; }
.dbc-menuitem:hover { background: rgba(127,127,127,0.14); }
.dbc-hdrbtn:hover,
.dbc-hdrlink:hover { background: rgba(127,127,127,0.14); }
`;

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
