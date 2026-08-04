import { memo, useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type CircleKey, lightCardLift, type Palette, Radius, Spacing } from '@/constants/theme';
import type { Person } from '@/data/types';
import { useCircleSwipeMove } from '@/hooks/use-circle-swipe-move';
import { type PendingDelete } from '@/hooks/use-contact-selection';
import { useDisplayName } from '@/hooks/use-name-order';
import { usePendingCircleMoves } from '@/hooks/use-pending-circle-moves';
import { useCircleColors, useCircles, useColors, useIsDark, useThemedStyles } from '@/hooks/use-theme';
import {
  INSIGHTS_COMMIT_THRESHOLD,
  INSIGHTS_FAR_SWIPE_BAND,
  INTAKE_CIRCLE_KEY,
  neighborKey,
  TERMINAL_CIRCLE_KEY,
} from '@/lib/circles';
import {
  CLOSENESS_TOP_COUNT,
  type CircleClosenessGroup,
  groupClosenessByCircle,
  hasMore,
  nextVisibleCount,
} from '@/lib/closeness-by-circle';
import { pendingMoveLabel, type PendingMove } from '@/lib/pending-move';

import type { InsightsSelection } from '@/components/UpcomingBirthdays';

type Props = {
  /** The reactive people list (see `usePeople`); grouped + ranked here. */
  people: Person[];
  /** Open a person's detail page when their row is tapped. */
  onSelectFriend?: (personId: string) => void;
  /** Shared multi-select state from the host; omitted ⇒ swipe-move only. */
  selection?: InsightsSelection;
};

/**
 * Insights "Interactions by circle": every person foldered BY CIRCLE, each folder
 * ranked by closeness `score` (highest first), with the terminal "Network"
 * circle pinned first. Folders are collapsible and each shows its top 10 by
 * default with a "Show more" loader that reveals the rest in batches of 10.
 *
 * Every row reuses the EXACT same interaction set as the "Top friends by year"
 * view: the shared Circles-style horizontal swipe-to-move (`useCircleSwipeMove`
 * + `usePendingCircleMoves` Undo strip) and, when the host supplies a
 * `selection`, long-press multi-select (Merge/Delete via `useContactSelection`).
 * The pure grouping/sorting + slicing math lives in `@/lib/closeness-by-circle`.
 */
export function ClosenessByCircle({ people, onSelectFriend, selection }: Props) {
  const styles = useThemedStyles(makeStyles);
  const circles = useCircles();
  const circleColors = useCircleColors();
  const { width } = useWindowDimensions();

  // The ordered circle keys a swipe walks (closest → most distant), minus the
  // intake ("New") inbox — people move between real rings + Network, same as the
  // Birthdays and Top-friends rows.
  const orderKeys = useMemo(
    () => circles.map((v) => v.key).filter((k) => k !== INTAKE_CIRCLE_KEY),
    [circles],
  );

  const { pendingMoves, undoingIds, commitMove, undoMove } = usePendingCircleMoves();
  const handleMove = useCallback(
    (id: string, from: CircleKey, name: string, target: CircleKey) => {
      commitMove({ id, from, to: target, name });
    },
    [commitMove],
  );

  const selectionMode = selection?.selectionMode ?? false;
  const removedIds = selection?.removedIds;
  const pendingDeletes = selection?.pendingDeletes;

  // Exclude the intake ("New") inbox — it has its own triage screen — and any
  // rows optimistically dropped by a merge/delete until the reactive reload lands.
  const eligible = useMemo(
    () =>
      people.filter(
        (p) => p.circle !== INTAKE_CIRCLE_KEY && !(removedIds && removedIds.has(p.id)),
      ),
    [people, removedIds],
  );

  // Display order: the closest circle first ("Inner") through to "Network" pinned LAST, matching the
  // circle registry order (`orderKeys`) rather than leading with Network.
  const groups = useMemo(
    () => groupClosenessByCircle(eligible, orderKeys, { networkLastKey: TERMINAL_CIRCLE_KEY }),
    [eligible, orderKeys],
  );

  // The top (closest) circle — "Inner" — is the one folder open by default. `orderKeys` is closest →
  // most distant, so its first entry is that tier.
  const topKey = orderKeys[0];

  // Per-folder collapse overrides + reveal counts, keyed by circle so each folder
  // is independent. Only user taps write here; the DEFAULT (absent) is derived:
  // the top "Inner" folder starts expanded and every other circle (including Network) collapsed.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [shownByCircle, setShownByCircle] = useState<Record<string, number>>({});

  // A folder's effective collapsed state: an explicit user override if present,
  // else the default (expanded only for the top "Inner" circle).
  const isCollapsed = useCallback(
    (key: string) => collapsed[key] ?? key !== topKey,
    [collapsed, topKey],
  );

  const toggleCollapsed = useCallback(
    (key: string) => {
      setCollapsed((prev) => ({
        ...prev,
        // Flip relative to the effective state so the first tap always inverts what
        // the user currently sees (default expanded/collapsed included).
        [key]: !(prev[key] ?? key !== topKey),
      }));
    },
    [topKey],
  );

  const showMore = useCallback((key: string, total: number) => {
    setShownByCircle((prev) => ({
      ...prev,
      [key]: nextVisibleCount(prev[key] ?? CLOSENESS_TOP_COUNT, total),
    }));
  }, []);

  return (
    <View>
      <Eyebrow style={styles.sectionLabel}>Interactions by circle</Eyebrow>

      {groups.length === 0 ? (
        <Muted style={styles.empty}>
          Add or import people to see who you&apos;re closest to in each circle.
        </Muted>
      ) : (
        <View style={styles.folders}>
          {groups.map((group) => (
            <CircleFolder
              key={group.circle}
              group={group}
              label={circleColors[group.circle]?.label ?? group.circle}
              collapsed={isCollapsed(group.circle)}
              shown={shownByCircle[group.circle] ?? CLOSENESS_TOP_COUNT}
              orderKeys={orderKeys}
              width={width}
              pendingMoves={pendingMoves}
              undoingIds={undoingIds}
              onUndoMove={undoMove}
              onToggle={toggleCollapsed}
              onShowMore={showMore}
              onOpen={onSelectFriend}
              onMove={handleMove}
              selectionMode={selectionMode}
              selectedIds={selection?.selected}
              pendingDeletes={pendingDeletes}
              onToggleSelect={selection?.onToggleSelect}
              onLongPress={selection?.onEnterSelection}
              onCancelDelete={selection?.onCancelDelete}
            />
          ))}
        </View>
      )}
    </View>
  );
}

type FolderProps = {
  group: CircleClosenessGroup<Person>;
  label: string;
  collapsed: boolean;
  shown: number;
  orderKeys: readonly CircleKey[];
  width: number;
  pendingMoves: Map<string, PendingMove>;
  undoingIds: ReadonlySet<string>;
  onUndoMove: (id: string) => void;
  onToggle: (key: string) => void;
  onShowMore: (key: string, total: number) => void;
  onOpen?: (personId: string) => void;
  onMove: (id: string, from: CircleKey, name: string, target: CircleKey) => void;
  selectionMode: boolean;
  selectedIds?: ReadonlySet<string>;
  pendingDeletes?: Map<string, PendingDelete>;
  onToggleSelect?: (id: string) => void;
  onLongPress?: (id: string) => void;
  onCancelDelete?: (id: string) => void;
};

/**
 * A single circle folder: a collapsible header (label + count) and, when
 * expanded, its ranked rows sliced to `shown`, plus a "Show more" loader while
 * rows remain hidden.
 */
const CircleFolder = memo(function CircleFolder({
  group,
  label,
  collapsed,
  shown,
  orderKeys,
  width,
  pendingMoves,
  undoingIds,
  onUndoMove,
  onToggle,
  onShowMore,
  onOpen,
  onMove,
  selectionMode,
  selectedIds,
  pendingDeletes,
  onToggleSelect,
  onLongPress,
  onCancelDelete,
}: FolderProps) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();

  const total = group.people.length;
  const visible = collapsed ? [] : group.people.slice(0, shown);
  const remaining = total - shown;

  return (
    <View style={styles.folder}>
      <Pressable
        onPress={() => onToggle(group.circle)}
        accessibilityRole="button"
        accessibilityState={{ expanded: !collapsed }}
        accessibilityLabel={`${label}, ${collapsed ? 'expand' : 'collapse'}`}
        style={styles.folderHeader}>
        <View style={styles.folderHeaderMain}>
          <Title accessibilityRole="header" style={styles.folderLabel}>
            {label}
          </Title>
          <Body style={[styles.chevron, !collapsed && styles.chevronOpen, { color: c.faint }]}>
            ›
          </Body>
        </View>
      </Pressable>

      {collapsed ? null : (
        <View style={styles.rows}>
          {visible.map((person) => {
            const pendingDel = pendingDeletes?.get(person.id);
            if (pendingDel && onCancelDelete) {
              return <PendingDeleteStrip key={person.id} del={pendingDel} onUndo={onCancelDelete} />;
            }
            const pending = pendingMoves.get(person.id);
            if (pending) {
              return (
                <CircleMoveStrip
                  key={person.id}
                  move={pending}
                  undoing={undoingIds.has(person.id)}
                  onUndo={onUndoMove}
                />
              );
            }
            return (
              <PersonRow
                key={person.id}
                person={person}
                orderKeys={orderKeys}
                width={width}
                onOpen={onOpen}
                onMove={onMove}
                selectionMode={selectionMode}
                selected={selectedIds?.has(person.id) ?? false}
                onToggle={onToggleSelect}
                onLongPress={onLongPress}
              />
            );
          })}

          {hasMore(total, shown) ? (
            <Pressable
              onPress={() => onShowMore(group.circle, total)}
              accessibilityRole="button"
              accessibilityLabel={`Show more people in ${label}, ${remaining} remaining`}
              style={styles.showMore}>
              <Body style={[styles.showMoreText, { color: c.accent }]}>
                Show more ({remaining})
              </Body>
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
});

type RowProps = {
  person: Person;
  orderKeys: readonly CircleKey[];
  width: number;
  onOpen?: (personId: string) => void;
  onMove: (id: string, from: CircleKey, name: string, target: CircleKey) => void;
  selectionMode: boolean;
  selected: boolean;
  onToggle?: (id: string) => void;
  onLongPress?: (id: string) => void;
};

/**
 * A single person row inside a circle folder: tap opens the person (or toggles
 * it while multi-select is active), press-and-hold enters multi-select, and a
 * horizontal swipe moves them between circles via the shared `useCircleSwipeMove`
 * gesture (suspended in selection mode). Mirrors the Top-friends `FriendRow` and
 * shares its exact hooks, so the interaction set stays identical. The trailing
 * value is the person's closeness score.
 */
const PersonRow = memo(function PersonRow({
  person,
  orderKeys,
  width,
  onOpen,
  onMove,
  selectionMode,
  selected,
  onToggle,
  onLongPress,
}: RowProps) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const isDark = useIsDark();
  const circleColors = useCircleColors();
  const displayName = useDisplayName();

  const name = displayName(person.name);
  const score = Math.round(person.score ?? 0);
  const closerKey = neighborKey(orderKeys, person.circle, 'closer');
  const distantKey = neighborKey(orderKeys, person.circle, 'distant');

  const { pan, distantRevealKey, closerRevealKey, cardStyle, distantHintStyle, closerHintStyle } =
    useCircleSwipeMove({
      id: person.id,
      name: person.name,
      fromCircle: person.circle,
      orderKeys,
      closerKey,
      distantKey,
      width,
      listIndex: 0,
      enabled: !selectionMode,
      commitThreshold: INSIGHTS_COMMIT_THRESHOLD,
      farSwipeBand: INSIGHTS_FAR_SWIPE_BAND,
      onMove,
    });

  return (
    <View style={styles.rowWrap}>
      {distantRevealKey ? (
        <Animated.View
          style={[
            styles.hint,
            styles.hintRight,
            { backgroundColor: circleColors[distantRevealKey]?.tint ?? c.surfaceAlt },
            distantHintStyle,
          ]}>
          <Body style={[styles.hintText, { color: circleColors[distantRevealKey]?.color ?? c.ink }]}>
            {`→  ${circleColors[distantRevealKey]?.label ?? distantRevealKey}`}
          </Body>
        </Animated.View>
      ) : null}
      {closerRevealKey ? (
        <Animated.View
          style={[
            styles.hint,
            styles.hintLeft,
            { backgroundColor: circleColors[closerRevealKey]?.tint ?? c.surfaceAlt },
            closerHintStyle,
          ]}>
          <Body style={[styles.hintText, { color: circleColors[closerRevealKey]?.color ?? c.ink }]}>
            {`${circleColors[closerRevealKey]?.label ?? closerRevealKey}  ←`}
          </Body>
        </Animated.View>
      ) : null}

      <GestureDetector gesture={pan}>
        <Animated.View style={cardStyle}>
          <Pressable
            onPress={() => (selectionMode ? onToggle?.(person.id) : onOpen?.(person.id))}
            onLongPress={() => onLongPress?.(person.id)}
            accessibilityRole={selectionMode ? 'checkbox' : 'button'}
            accessibilityState={selectionMode ? { selected } : undefined}
            accessibilityLabel={
              selectionMode
                ? `${selected ? 'Deselect' : 'Select'} ${name}`
                : `${name}, closeness score ${score}`
            }
            accessibilityHint={
              selectionMode
                ? undefined
                : 'Swipe to move between circles, or press and hold to select'
            }>
            <Card
              style={[
                styles.row,
                !isDark && styles.cardLight,
                selectionMode && selected && styles.rowSelected,
              ]}>
              {selectionMode ? (
                <View style={[styles.selectDot, selected && styles.selectDotOn]}>
                  {selected ? <Body style={styles.selectMark}>✓</Body> : null}
                </View>
              ) : null}
              <Avatar
                id={person.id}
                initials={person.initials}
                photoUri={person.photoUri}
                size={38}
              />
              <View style={styles.rowText}>
                <Title style={styles.name} numberOfLines={1}>
                  {name}
                </Title>
              </View>
              <Body style={[styles.score, { color: c.accent }]}>{score}</Body>
            </Card>
          </Pressable>
        </Animated.View>
      </GestureDetector>
    </View>
  );
});

/**
 * Inline confirm strip shown in place of a row while a move's Undo is still
 * available — mirrors the Top-friends / Birthdays strips (destination label +
 * Undo, with an "Undoing…" loader while reverting).
 */
const CircleMoveStrip = memo(function CircleMoveStrip({
  move,
  undoing,
  onUndo,
}: {
  move: PendingMove;
  undoing: boolean;
  onUndo: (id: string) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const circleColors = useCircleColors();
  const circles = useCircles();
  const order = useMemo(() => circles.map((v) => v.key), [circles]);
  const view = circleColors[move.to] ?? { color: c.faint, tint: c.surfaceAlt, label: move.to };
  const label = pendingMoveLabel(move.from, move.to, view.label, order);

  if (undoing) {
    return (
      <View style={[styles.strip, { backgroundColor: view.tint }]} accessibilityLabel="Undoing move">
        <ActivityIndicator size="small" color={view.color} />
        <Body style={[styles.stripLabel, { color: view.color }]}>Undoing…</Body>
      </View>
    );
  }

  return (
    <View
      style={[styles.strip, { backgroundColor: view.tint }]}
      accessibilityLabel={`Moving to ${view.label}. Tap Undo to reverse.`}>
      <Body style={[styles.stripLabel, { color: view.color }]} numberOfLines={1}>
        {label}
      </Body>
      <Pressable
        onPress={() => onUndo(move.id)}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel={`Undo move to ${view.label}`}>
        <Body style={[styles.stripUndo, { color: view.color }]}>Undo</Body>
      </Pressable>
    </View>
  );
});

/**
 * Inline confirm strip shown in place of a row after a multi-select delete
 * commits: a red "Deleted <name>" band with Undo, matching the other Insights
 * lists.
 */
const PendingDeleteStrip = memo(function PendingDeleteStrip({
  del,
  onUndo,
}: {
  del: PendingDelete;
  onUndo: (id: string) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const displayName = useDisplayName();
  return (
    <View
      style={[styles.strip, { backgroundColor: c.dangerWash }]}
      accessibilityLabel={`Deleted ${del.name}. Tap Undo to restore.`}>
      <Body style={[styles.stripLabel, { color: c.danger }]} numberOfLines={1}>
        Deleted {displayName(del.name)}
      </Body>
      <Pressable
        onPress={() => onUndo(del.id)}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel="Undo delete">
        <Body style={[styles.stripUndo, { color: c.danger }]}>Undo</Body>
      </Pressable>
    </View>
  );
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    sectionLabel: {
      marginTop: Spacing.xxl,
      marginBottom: 10,
    },
    empty: {
      marginTop: 4,
    },
    folders: {
      gap: Spacing.lg,
    },
    folder: {
      gap: 10,
    },
    folderHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      paddingVertical: 4,
    },
    folderHeaderMain: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    chevron: {
      fontSize: 20,
      marginTop: -1,
    },
    chevronOpen: {
      transform: [{ rotate: '90deg' }],
    },
    folderLabel: {
      fontSize: 15,
    },
    rows: {
      gap: 10,
    },
    rowWrap: {
      borderRadius: Radius.xl,
      overflow: 'hidden',
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 11,
      paddingHorizontal: 13,
    },
    // Light-only lift so each person card separates from the Insights
    // background; shared with every other tab surface. The stronger border
    // carries the separation here (the `rowWrap` clips the soft shadow), and
    // dark mode is left flat/untouched.
    cardLight: lightCardLift(c),
    rowSelected: {
      borderColor: c.accent,
      borderWidth: 1.5,
      backgroundColor: c.surfaceAlt,
    },
    rowText: {
      flex: 1,
      gap: 2,
    },
    name: {
      fontSize: 14,
    },
    score: {
      fontSize: 16,
      fontWeight: '700',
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
    showMore: {
      alignItems: 'center',
      paddingVertical: 11,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    showMoreText: {
      fontSize: 12.5,
      fontWeight: '600',
    },
    hint: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: Spacing.md,
      borderRadius: Radius.xl,
    },
    hintRight: {
      justifyContent: 'flex-start',
    },
    hintLeft: {
      justifyContent: 'flex-end',
    },
    hintText: {
      fontSize: 13,
      fontWeight: '700',
    },
    strip: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 16,
      paddingHorizontal: 15,
      borderRadius: Radius.xl,
    },
    stripLabel: {
      flex: 1,
      fontSize: 13.5,
      fontWeight: '600',
    },
    stripUndo: {
      fontSize: 14,
      fontWeight: '700',
    },
  });
