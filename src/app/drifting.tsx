import { useRouter } from 'expo-router';
import { memo, useCallback, useEffect, useMemo } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { ContactSelectionBar } from '@/components/ContactSelectionBar';
import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { SidePanel } from '@/components/SidePanel';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { type CircleKey, type Palette, Radius, Spacing } from '@/constants/theme';
import type { Person } from '@/data/types';
import { useDrifting } from '@/hooks/use-dunbar-data';
import { useCircleSwipeMove } from '@/hooks/use-circle-swipe-move';
import { useContactSelection, type PendingDelete } from '@/hooks/use-contact-selection';
import { usePendingCircleMoves } from '@/hooks/use-pending-circle-moves';
import { useDisplayName } from '@/hooks/use-name-order';
import { useCircleColors, useCircleMap, useCircles, useColors, useThemedStyles } from '@/hooks/use-theme';
import {
  INSIGHTS_COMMIT_THRESHOLD,
  INSIGHTS_FAR_SWIPE_BAND,
  INTAKE_CIRCLE_KEY,
  neighborKey,
} from '@/lib/circles';
import { pendingMoveLabel, type PendingMove } from '@/lib/pending-move';
import { daysOverdue } from '@/lib/rhythm';

/** Breathing room above the bottom safe area for the anchored bar / snackbar. */
const BOTTOM_CLEARANCE = Spacing.md;

export default function Drifting() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const displayName = useDisplayName();
  const people = useDrifting();
  const circles = useCircles();
  const { width } = useWindowDimensions();

  // The ordered circle keys a swipe walks (closest → most distant), minus the
  // intake ("New") inbox — drifting people move between real rings + Network.
  const orderKeys = useMemo(
    () => circles.map((v) => v.key).filter((k) => k !== INTAKE_CIRCLE_KEY),
    [circles],
  );

  // Swipe-to-move between circles (with its own inline Undo strip), sharing the
  // exact gesture + move/Undo lifecycle with Circles and the other Insights
  // lists via `useCircleSwipeMove` + `usePendingCircleMoves`.
  const { pendingMoves, undoingIds, commitMove, undoMove } = usePendingCircleMoves();
  const handleMove = useCallback(
    (id: string, from: CircleKey, name: string, target: CircleKey) => {
      commitMove({ id, from, to: target, name });
    },
    [commitMove],
  );

  // Long-press → multi-select Merge/Delete + Undo, sharing the exact
  // merge/delete + pending-delete Undo lifecycle with the Circles tab via the
  // shared `useContactSelection` hook, so behavior matches.
  const {
    selectionMode,
    selected,
    removedIds,
    pendingDeletes,
    snack,
    enterSelection,
    toggleSelect,
    exitSelection,
    cancelDelete,
    deleteSelected,
    mergeSelected,
    handleUndo,
    reconcileRemovedIds,
  } = useContactSelection();

  // Keep the optimistic removed-ids set in lockstep with the reactive drifting
  // list, which itself re-sorts/filters as data changes.
  useEffect(() => {
    reconcileRemovedIds(new Set(people.map((p) => p.id)));
  }, [people, reconcileRemovedIds]);

  // Hide merged/deleted rows immediately; a pending-delete row stays visible (it
  // shows its inline "Deleted · Undo" strip) until the deferred hide commits.
  const visiblePeople = useMemo(
    () => (removedIds.size ? people.filter((p) => !removedIds.has(p.id)) : people),
    [people, removedIds],
  );

  const openPerson = useCallback((id: string) => router.push(`/person/${id}`), [router]);
  const bottom = insets.bottom + BOTTOM_CLEARANCE;

  const content = (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        {/* Swipe-down hint: the sheet is dismissed by dragging down, so show the
            little grabber line at the top instead of a Close button. */}
        <Grabber />

        <Eyebrow>Losing rhythm</Eyebrow>
        <Display style={styles.headline}>
          {people.length === 0 ? (
            <>
              No one is <DisplayEm>drifting</DisplayEm>.
            </>
          ) : (
            <>
              {people.length} {people.length === 1 ? 'friend is' : 'friends are'}{' '}
              <DisplayEm>drifting</DisplayEm>.
            </>
          )}
        </Display>
        <Muted style={styles.subhead}>
          People you&apos;re due or overdue to reach out to, most urgent first. Tap someone
          to reconnect, or press and hold to select and merge or delete.
        </Muted>

        {people.length === 0 ? (
          <Card style={styles.emptyCard}>
            <Muted style={styles.emptyText}>
              Everyone&apos;s in rhythm right now. We&apos;ll flag people here as soon as a
              reach-out slips.
            </Muted>
          </Card>
        ) : (
          <View style={styles.cards}>
            {visiblePeople.map((p) => {
              const pendingDel = pendingDeletes.get(p.id);
              if (pendingDel) {
                return <PendingDeleteStrip key={p.id} del={pendingDel} onUndo={cancelDelete} />;
              }
              const pending = pendingMoves.get(p.id);
              if (pending) {
                return (
                  <DriftingMoveStrip
                    key={p.id}
                    move={pending}
                    undoing={undoingIds.has(p.id)}
                    onUndo={undoMove}
                  />
                );
              }
              return (
                <DriftingRow
                  key={p.id}
                  person={p}
                  orderKeys={orderKeys}
                  width={width}
                  selectionMode={selectionMode}
                  selected={selected.has(p.id)}
                  onOpen={openPerson}
                  onToggle={toggleSelect}
                  onLongPress={enterSelection}
                  onMove={handleMove}
                />
              );
            })}
          </View>
        )}
      </Screen>

      {selectionMode ? (
        <ContactSelectionBar
          count={selected.size}
          onCancel={exitSelection}
          onDelete={() => deleteSelected(people)}
          onMerge={mergeSelected}
          bottom={bottom}
        />
      ) : null}

      {snack ? (
        <View style={[styles.snackbarWrap, { bottom }]} pointerEvents="box-none">
          <View style={styles.snackbar} pointerEvents="auto">
            <Body style={styles.snackbarText} numberOfLines={1}>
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
    </View>
  );

  // Desktop web: present as a right-hand side panel instead of a bottom sheet.
  if (Platform.OS === 'web') {
    return (
      <SidePanel visible onClose={() => router.back()} label="Drifting">
        {content}
      </SidePanel>
    );
  }

  return content;
}

type RowProps = {
  person: Person;
  orderKeys: readonly CircleKey[];
  width: number;
  selectionMode: boolean;
  selected: boolean;
  onOpen: (id: string) => void;
  onToggle: (id: string) => void;
  onLongPress: (id: string) => void;
  onMove: (id: string, from: CircleKey, name: string, target: CircleKey) => void;
};

/**
 * A single drifting row: tap opens the person (or toggles it while multi-select
 * is active), press-and-hold enters multi-select, and a horizontal swipe moves
 * them between circles via the shared `useCircleSwipeMove` gesture (suspended in
 * selection mode so it can't fight the tap-to-toggle).
 */
const DriftingRow = memo(function DriftingRow({
  person,
  orderKeys,
  width,
  selectionMode,
  selected,
  onOpen,
  onToggle,
  onLongPress,
  onMove,
}: RowProps) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const displayName = useDisplayName();
  const circleMap = useCircleMap();
  const circleColors = useCircleColors();
  const overdue = daysOverdue({
    circle: person.circle,
    cadence: person.cadence,
    lastContactDays: person.lastContactDays,
    intervalDays: person.intervalDays,
  });
  const overdueLabel = overdue > 0 ? `${overdue}d overdue` : 'Due now';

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
          <Card style={[styles.row, selectionMode && selected && styles.rowSelected]}>
            <Pressable
              style={styles.headerRow}
              onPress={() => (selectionMode ? onToggle(person.id) : onOpen(person.id))}
              onLongPress={() => onLongPress(person.id)}
              accessibilityRole={selectionMode ? 'checkbox' : 'button'}
              accessibilityState={selectionMode ? { selected } : undefined}
              accessibilityLabel={
                selectionMode ? `${selected ? 'Deselect' : 'Select'} ${person.name}` : `Open ${person.name}`
              }
              accessibilityHint={
                selectionMode
                  ? undefined
                  : 'Swipe to move between circles, or press and hold to select and merge or delete contacts'
              }>
              {selectionMode ? (
                <View style={[styles.selectDot, selected && styles.selectDotOn]}>
                  {selected ? <Body style={styles.selectMark}>✓</Body> : null}
                </View>
              ) : null}
              <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={38} />
              <View style={styles.headerText}>
                <Title style={styles.name}>{displayName(person.name)}</Title>
                <Muted style={styles.meta} numberOfLines={1}>
                  {circleMap[person.circle]?.label ?? person.circle} · {person.cadence}
                </Muted>
              </View>
              <Body style={[styles.overdue, { color: c.accent }]}>{overdueLabel}</Body>
            </Pressable>
          </Card>
        </Animated.View>
      </GestureDetector>
    </View>
  );
});

/**
 * Inline confirm strip shown in place of a drifting row while a swipe move's
 * Undo is still available: the destination label + an Undo control. Shows an
 * "Undoing…" loader while the revert is in flight. Mirrors the Birthdays /
 * Top-friends move strips.
 */
const DriftingMoveStrip = memo(function DriftingMoveStrip({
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
      <View style={[styles.moveStrip, { backgroundColor: view.tint }]} accessibilityLabel="Undoing move">
        <ActivityIndicator size="small" color={view.color} />
        <Body style={[styles.pendingLabel, { color: view.color }]}>Undoing…</Body>
      </View>
    );
  }

  return (
    <View
      style={[styles.moveStrip, { backgroundColor: view.tint }]}
      accessibilityLabel={`Moving to ${view.label}. Tap Undo to reverse.`}>
      <Body style={[styles.pendingLabel, { color: view.color }]} numberOfLines={1}>
        {label}
      </Body>
      <Pressable
        onPress={() => onUndo(move.id)}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel={`Undo move to ${view.label}`}>
        <Body style={[styles.pendingUndo, { color: view.color }]}>Undo</Body>
      </Pressable>
    </View>
  );
});

/**
 * Inline confirm strip shown in place of a drifting row after a delete commits:
 * a red "Deleted <name>" band with Undo. The shared hook defers the real hide
 * until the strip's window elapses, so tapping Undo (before then) cancels the
 * hide cleanly and the row reappears. Unlike the Circles carousel strip this one
 * is tap-only (no swipe-to-undo) since the drifting list has no pager to guard
 * against — the deferred-commit + Undo mechanism is otherwise identical.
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
      style={[styles.pendingStrip, { backgroundColor: c.dangerWash }]}
      accessibilityLabel={`Deleted ${del.name}. Tap Undo to restore.`}>
      <Body style={[styles.pendingLabel, { color: c.danger }]} numberOfLines={1}>
        Deleted {displayName(del.name)}
      </Body>
      <Pressable
        onPress={() => onUndo(del.id)}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel="Undo delete">
        <Body style={[styles.pendingUndo, { color: c.danger }]}>Undo</Body>
      </Pressable>
    </View>
  );
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
    },
    content: {
      gap: 0,
      // Modal sheet: sit near the top of the sheet (it doesn't underlap the
      // status bar), matching the person detail sheet.
      paddingTop: Spacing.sm,
    },
    headline: {
      marginTop: 4,
    },
    subhead: {
      marginTop: 10,
      marginBottom: Spacing.lg,
    },
    emptyCard: {
      marginTop: Spacing.sm,
    },
    emptyText: {
      fontSize: 13.5,
      lineHeight: 20,
    },
    cards: {
      gap: 12,
    },
    rowWrap: {
      borderRadius: Radius.lg,
      overflow: 'hidden',
    },
    row: {
      paddingVertical: 13,
      paddingHorizontal: 13,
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
      borderRadius: Radius.lg,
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
    moveStrip: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 16,
      paddingHorizontal: 15,
      borderRadius: Radius.lg,
    },
    rowSelected: {
      borderColor: c.accent,
      borderWidth: 1.5,
      backgroundColor: c.surfaceAlt,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    headerText: {
      flex: 1,
      gap: 2,
    },
    name: {
      fontSize: 14,
    },
    meta: {
      fontSize: 12,
    },
    overdue: {
      fontSize: 12.5,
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
    pendingStrip: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 16,
      paddingHorizontal: 15,
      borderRadius: Radius.xl,
    },
    pendingLabel: {
      flex: 1,
      fontSize: 13.5,
      fontWeight: '600',
    },
    pendingUndo: {
      fontSize: 14,
      fontWeight: '700',
    },
    snackbarWrap: {
      position: 'absolute',
      left: Spacing.lg,
      right: Spacing.lg,
      zIndex: 10,
      flexDirection: 'row',
      alignItems: 'center',
    },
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
