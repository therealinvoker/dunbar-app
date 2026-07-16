import { memo, useCallback, useMemo } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type CircleKey, type Palette, Radius, Spacing } from '@/constants/theme';
import { useCircleSwipeMove } from '@/hooks/use-circle-swipe-move';
import { type PendingDelete } from '@/hooks/use-contact-selection';
import { usePendingCircleMoves } from '@/hooks/use-pending-circle-moves';
import { useDisplayName } from '@/hooks/use-name-order';
import { useCircleColors, useCircles, useColors, useThemedStyles } from '@/hooks/use-theme';
import type { UpcomingBirthdayContact } from '@/lib/birthdays';
import {
  INSIGHTS_COMMIT_THRESHOLD,
  INSIGHTS_FAR_SWIPE_BAND,
  INTAKE_CIRCLE_KEY,
  neighborKey,
} from '@/lib/circles';
import { initialsFromName } from '@/lib/format';
import { pendingMoveLabel, type PendingMove } from '@/lib/pending-move';

/**
 * The shared contact multi-select state a host (the Insights screen) threads into
 * each list so long-press → Merge/Delete drives one bottom action bar across all
 * Insights lists. Optional so the list still renders standalone (swipe-move only).
 */
export type InsightsSelection = {
  selectionMode: boolean;
  selected: ReadonlySet<string>;
  removedIds: ReadonlySet<string>;
  pendingDeletes: Map<string, PendingDelete>;
  onEnterSelection: (id: string) => void;
  onToggleSelect: (id: string) => void;
  onCancelDelete: (id: string) => void;
};

type Props = {
  /** Upcoming birthdays, soonest first (see `selectUpcomingBirthdayContacts`). */
  birthdays: UpcomingBirthdayContact[];
  /** Open a person's detail page when their row is tapped. */
  onSelectFriend?: (personId: string) => void;
  /** Shared multi-select state from the host; omitted ⇒ swipe-move only. */
  selection?: InsightsSelection;
};

const MONTH_ABBR = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** "Jan 5" style short date for a 1-12 month / 1-31 day. */
export function birthdayDateLabel(month: number, day: number): string {
  const name = MONTH_ABBR[month - 1] ?? '';
  return name ? `${name} ${day}` : `${month}/${day}`;
}

/** "Today" / "Tomorrow" / "in N days" countdown for a whole-day offset. */
export function birthdayCountdownLabel(daysUntil: number): string {
  if (daysUntil <= 0) return 'Today';
  if (daysUntil === 1) return 'Tomorrow';
  return `in ${daysUntil} days`;
}

/**
 * Insights "Birthdays coming up": the contacts with a birthday in the next ~30
 * days, soonest first, each showing the date + a countdown. Every row supports
 * BOTH the Circles-style horizontal swipe-to-move between circles (shared
 * `useCircleSwipeMove` gesture + `usePendingCircleMoves` Undo strip) AND, when a
 * `selection` is supplied by the host, long-press multi-select (Merge/Delete via
 * the shared `useContactSelection` bar). Swipe is suspended while selecting so
 * the two never fight, and tap-to-open is preserved. The swipe uses the larger
 * Insights band geometry so crossing a circle takes a longer, deliberate drag.
 */
export function UpcomingBirthdays({ birthdays, onSelectFriend, selection }: Props) {
  const styles = useThemedStyles(makeStyles);
  const circles = useCircles();

  // The ordered circle keys a swipe walks (closest → most distant), minus the
  // intake ("New") inbox — birthdays move between real rings + Network.
  const orderKeys = useMemo(
    () => circles.map((v) => v.key).filter((k) => k !== INTAKE_CIRCLE_KEY),
    [circles],
  );

  const { width } = useWindowDimensions();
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
  // Hide rows optimistically dropped by a merge/delete until the reactive list
  // reload drops them for real.
  const visible = useMemo(
    () => (removedIds && removedIds.size ? birthdays.filter((b) => !removedIds.has(b.id)) : birthdays),
    [birthdays, removedIds],
  );

  return (
    <View>
      <Eyebrow style={styles.sectionLabel}>Birthdays coming up</Eyebrow>

      {birthdays.length === 0 ? (
        <Muted style={styles.empty}>
          No birthdays in the next month. Birthdays appear here once your contacts sync brings them in.
        </Muted>
      ) : (
        <View style={styles.rows}>
          {visible.map((b) => {
            const pendingDel = pendingDeletes?.get(b.id);
            if (pendingDel) {
              return (
                <PendingDeleteStrip key={b.id} del={pendingDel} onUndo={selection!.onCancelDelete} />
              );
            }
            const pending = pendingMoves.get(b.id);
            if (pending) {
              return (
                <BirthdayMoveStrip
                  key={b.id}
                  move={pending}
                  undoing={undoingIds.has(b.id)}
                  onUndo={undoMove}
                />
              );
            }
            return (
              <BirthdayRow
                key={b.id}
                contact={b}
                orderKeys={orderKeys}
                width={width}
                onOpen={onSelectFriend}
                onMove={handleMove}
                selectionMode={selectionMode}
                selected={selection?.selected.has(b.id) ?? false}
                onToggle={selection?.onToggleSelect}
                onLongPress={selection?.onEnterSelection}
              />
            );
          })}
        </View>
      )}
    </View>
  );
}

type RowProps = {
  contact: UpcomingBirthdayContact;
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
 * A single birthday row: tap opens the person (or toggles it while multi-select
 * is active), press-and-hold enters multi-select, and a horizontal swipe moves
 * them between circles via the shared `useCircleSwipeMove` gesture. The swipe is
 * suspended in selection mode so it can't fight the tap-to-toggle.
 */
const BirthdayRow = memo(function BirthdayRow({
  contact,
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
  const circleColors = useCircleColors();
  const displayName = useDisplayName();

  const name = displayName(contact.name);
  const date = birthdayDateLabel(contact.month, contact.day);
  const countdown = birthdayCountdownLabel(contact.daysUntil);

  const closerKey = neighborKey(orderKeys, contact.circle, 'closer');
  const distantKey = neighborKey(orderKeys, contact.circle, 'distant');

  const { pan, distantRevealKey, closerRevealKey, cardStyle, distantHintStyle, closerHintStyle } =
    useCircleSwipeMove({
      id: contact.id,
      name: contact.name,
      fromCircle: contact.circle,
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
            onPress={() => (selectionMode ? onToggle?.(contact.id) : onOpen?.(contact.id))}
            onLongPress={() => onLongPress?.(contact.id)}
            accessibilityRole={selectionMode ? 'checkbox' : 'button'}
            accessibilityState={selectionMode ? { selected } : undefined}
            accessibilityLabel={
              selectionMode
                ? `${selected ? 'Deselect' : 'Select'} ${name}`
                : `${name}'s birthday ${countdown}, ${date}`
            }
            accessibilityHint={
              selectionMode
                ? undefined
                : 'Swipe to move between circles, or press and hold to select'
            }>
            <Card style={[styles.row, selectionMode && selected && styles.rowSelected]}>
              {selectionMode ? (
                <View style={[styles.selectDot, selected && styles.selectDotOn]}>
                  {selected ? <Body style={styles.selectMark}>✓</Body> : null}
                </View>
              ) : null}
              <Avatar id={contact.id} initials={initialsFromName(contact.name)} size={38} />
              <View style={styles.rowText}>
                <Title style={styles.name} numberOfLines={1}>
                  {name}
                </Title>
                <Muted style={styles.rowMeta} numberOfLines={1}>
                  {date}
                </Muted>
              </View>
              <Body style={[styles.countdown, { color: c.accent }]}>{countdown}</Body>
            </Card>
          </Pressable>
        </Animated.View>
      </GestureDetector>
    </View>
  );
});

/**
 * The inline confirm strip shown in place of a birthday row while a move's Undo
 * is still available: the destination label + an Undo control (tap to reverse,
 * matching the Insights ▸ Drifting strip). Shows an "Undoing…" loader while the
 * revert is in flight.
 */
const BirthdayMoveStrip = memo(function BirthdayMoveStrip({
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
      <View
        style={[styles.strip, { backgroundColor: view.tint }]}
        accessibilityLabel="Undoing move">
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
 * Inline confirm strip shown in place of a birthday row after a multi-select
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
    rowMeta: {
      fontSize: 12,
      color: c.faint,
    },
    countdown: {
      fontSize: 13,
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
