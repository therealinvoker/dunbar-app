import { memo, useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type CircleKey, lightCardLift, type Palette, Radius, Spacing } from '@/constants/theme';
import { useCircleSwipeMove } from '@/hooks/use-circle-swipe-move';
import { type PendingDelete } from '@/hooks/use-contact-selection';
import { usePendingCircleMoves } from '@/hooks/use-pending-circle-moves';
import { useDisplayName } from '@/hooks/use-name-order';
import { useCircleColors, useCircles, useColors, useIsDark, useThemedStyles } from '@/hooks/use-theme';
import {
  INSIGHTS_COMMIT_THRESHOLD,
  INSIGHTS_FAR_SWIPE_BAND,
  INTAKE_CIRCLE_KEY,
  neighborKey,
} from '@/lib/circles';
import { pendingMoveLabel, type PendingMove } from '@/lib/pending-move';
import type { FriendYearCount, YearInteractions } from '@/lib/top-interactions';

import type { InsightsSelection } from '@/components/UpcomingBirthdays';

type Props = {
  /** Per-year ranked friends, most-recent year first (see `computeTopInteractionsByYear`). */
  years: YearInteractions[];
  /**
   * True while the (heavy) year aggregation is still being computed off the first
   * paint. Renders a lightweight card-shaped skeleton so the rest of Insights
   * paints immediately instead of blocking on this ranking.
   */
  loading?: boolean;
  /** Open a person's detail page when their row is tapped. */
  onSelectFriend?: (personId: string) => void;
  /** Shared multi-select state from the host; omitted ⇒ swipe-move only. */
  selection?: InsightsSelection;
};

/**
 * Insights "Top 10 friend interactions by year": a horizontal year selector and
 * the selected year's top friends, ranked by interaction count. Every ranked row
 * supports BOTH the Circles-style horizontal swipe-to-move between circles
 * (shared `useCircleSwipeMove` gesture + `usePendingCircleMoves` Undo strip) AND,
 * when a `selection` is supplied by the host, long-press multi-select
 * (Merge/Delete). Aggregation happens upstream in the pure helper; this only
 * picks a year and renders. Defaults to the most recent year (first entry).
 */
export function TopInteractions({ years, loading = false, onSelectFriend, selection }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const isDark = useIsDark();
  const circles = useCircles();
  const { width } = useWindowDimensions();

  const availableYears = useMemo(() => years.map((y) => y.year), [years]);
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  // Default to (and fall back to) the most recent year; if the selected year
  // drops out after a data change, snap back to the newest available.
  const activeYear =
    selectedYear !== null && availableYears.includes(selectedYear)
      ? selectedYear
      : (availableYears[0] ?? null);

  const active = years.find((y) => y.year === activeYear);

  // The ordered circle keys a swipe walks (closest → most distant), minus the
  // intake ("New") inbox — top friends move between real rings + Network.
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

  const visibleFriends = useMemo(() => {
    const friends = active?.friends ?? [];
    return removedIds && removedIds.size
      ? friends.filter((f) => !removedIds.has(f.person.id))
      : friends;
  }, [active, removedIds]);

  return (
    <View>
      <Eyebrow style={styles.sectionLabel}>Top friends by year</Eyebrow>

      {loading ? (
        <View style={styles.rows} accessibilityLabel="Loading top friends">
          {[0, 1, 2].map((i) => (
            <Card key={i} style={[styles.row, !isDark && styles.cardLight, styles.skeletonRow]}>
              <View style={styles.skeletonRank} />
              <View style={styles.skeletonAvatar} />
              <View style={styles.skeletonText}>
                <View style={[styles.skeletonBar, styles.skeletonBarWide]} />
                <View style={[styles.skeletonBar, styles.skeletonBarNarrow]} />
              </View>
            </Card>
          ))}
        </View>
      ) : years.length === 0 ? (
        <Muted style={styles.empty}>
          Log reach-outs or import your calendar to see who you spent the most time with each year.
        </Muted>
      ) : (
        <>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chips}
          >
            {years.map((y) => {
              const selected = y.year === activeYear;
              return (
                <Pressable
                  key={y.year}
                  onPress={() => setSelectedYear(y.year)}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`Show top friends for ${y.year}`}
                  style={[
                    styles.chip,
                    { backgroundColor: selected ? c.accent : c.surfaceAlt },
                  ]}
                >
                  <Body style={[styles.chipLabel, { color: selected ? c.white : c.inkSecondary }]}>
                    {y.year}
                  </Body>
                </Pressable>
              );
            })}
          </ScrollView>

          <View style={styles.rows}>
            {visibleFriends.map((f, i) => {
              const pendingDel = pendingDeletes?.get(f.person.id);
              if (pendingDel) {
                return (
                  <PendingDeleteStrip
                    key={f.person.id}
                    del={pendingDel}
                    onUndo={selection!.onCancelDelete}
                  />
                );
              }
              const pending = pendingMoves.get(f.person.id);
              if (pending) {
                return (
                  <FriendMoveStrip
                    key={f.person.id}
                    move={pending}
                    undoing={undoingIds.has(f.person.id)}
                    onUndo={undoMove}
                  />
                );
              }
              return (
                <FriendRow
                  key={f.person.id}
                  friend={f}
                  rank={i + 1}
                  year={active!.year}
                  orderKeys={orderKeys}
                  width={width}
                  onOpen={onSelectFriend}
                  onMove={handleMove}
                  selectionMode={selectionMode}
                  selected={selection?.selected.has(f.person.id) ?? false}
                  onToggle={selection?.onToggleSelect}
                  onLongPress={selection?.onEnterSelection}
                />
              );
            })}
          </View>
        </>
      )}
    </View>
  );
}

type RowProps = {
  friend: FriendYearCount;
  rank: number;
  year: number;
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
 * A single ranked friend row: tap opens the person (or toggles it while
 * multi-select is active), press-and-hold enters multi-select, and a horizontal
 * swipe moves them between circles via the shared `useCircleSwipeMove` gesture
 * (suspended in selection mode so it can't fight the tap-to-toggle).
 */
const FriendRow = memo(function FriendRow({
  friend,
  rank,
  year,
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

  const { person, count } = friend;
  const name = displayName(person.name);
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
                : `${name}, ${count} ${count === 1 ? 'interaction' : 'interactions'} in ${year}`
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
              ) : (
                <Muted style={styles.rank}>{rank}</Muted>
              )}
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
                <Muted style={styles.rowMeta} numberOfLines={1}>
                  {count} {count === 1 ? 'interaction' : 'interactions'}
                </Muted>
              </View>
              <Body style={[styles.count, { color: c.accent }]}>{count}</Body>
            </Card>
          </Pressable>
        </Animated.View>
      </GestureDetector>
    </View>
  );
});

/**
 * Inline confirm strip shown in place of a ranked row while a move's Undo is
 * still available: the destination label + an Undo control, matching the
 * Birthdays / Drifting strips. Shows an "Undoing…" loader while reverting.
 */
const FriendMoveStrip = memo(function FriendMoveStrip({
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
 * Inline confirm strip shown in place of a ranked row after a multi-select
 * delete commits: a red "Deleted <name>" band with Undo. The shared selection
 * hook defers the real hide until this dissolves, so tapping Undo restores it.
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
    chips: {
      flexDirection: 'row',
      gap: 8,
      paddingVertical: 2,
      paddingRight: Spacing.xl,
    },
    chip: {
      paddingHorizontal: 14,
      paddingVertical: 7,
      borderRadius: Radius.pill,
    },
    chipLabel: {
      fontSize: 13.5,
      fontWeight: '700',
    },
    rows: {
      gap: 10,
      marginTop: Spacing.lg,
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
    // Light-only lift so each ranked / skeleton card separates from the Insights
    // background; shared with every other tab surface. The stronger border
    // carries the separation here (the `rowWrap` clips the soft shadow), and
    // dark mode is left flat/untouched.
    cardLight: lightCardLift(c),
    rowSelected: {
      borderColor: c.accent,
      borderWidth: 1.5,
      backgroundColor: c.surfaceAlt,
    },
    // Lightweight placeholder rows shown while the heavy year aggregation is
    // still computing — a muted, card-shaped stand-in matching the ranked row's
    // layout (rank · avatar · two text lines) so the section doesn't jump.
    skeletonRow: {
      opacity: 0.6,
    },
    skeletonRank: {
      width: 18,
      height: 12,
      borderRadius: Radius.sm,
      backgroundColor: c.surfaceAlt,
    },
    skeletonAvatar: {
      width: 38,
      height: 38,
      borderRadius: 19,
      backgroundColor: c.surfaceAlt,
    },
    skeletonText: {
      flex: 1,
      gap: 6,
    },
    skeletonBar: {
      height: 10,
      borderRadius: Radius.sm,
      backgroundColor: c.surfaceAlt,
    },
    skeletonBarWide: {
      width: '60%',
    },
    skeletonBarNarrow: {
      width: '35%',
    },
    rank: {
      width: 18,
      fontSize: 13,
      fontWeight: '700',
      textAlign: 'center',
      color: c.faint,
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
    rowText: {
      flex: 1,
      gap: 2,
    },
    name: {
      fontSize: 14,
    },
    rowMeta: {
      fontSize: 12,
    },
    count: {
      fontSize: 16,
      fontWeight: '700',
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
