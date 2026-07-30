import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import { Grabber } from '@/components/Grabber';
import { Dialog } from '@/components/Dialog';
import { InputDialog } from '@/components/InputDialog';
import { Screen } from '@/components/Screen';
import { SidePanel } from '@/components/SidePanel';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { deleteCircle, renameCircle, reorderCircles } from '@/data/repository';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';
import { isSharedCircleRelayConfigured } from '@/lib/config';
import { usePeople } from '@/hooks/use-dunbar-data';
import { type CircleView, useCircles, useColors, useThemedStyles } from '@/hooks/use-theme';

/** Fixed row geometry so the absolutely-positioned drag list can lay itself out. */
const CARD_HEIGHT = 56;
const CARD_GAP = 10;
const ROW_HEIGHT = CARD_HEIGHT + CARD_GAP;
/** Hold this long before a press turns into a reorder drag (vs. a stray tap). */
const LIFT_MS = 200;

/**
 * A single draggable ring row. Layout is driven entirely from the shared
 * `positions` map (key → index) on the UI thread, so a drag reorders every
 * other row with no React re-render. Long-press to lift, then drag: crossing a
 * row midpoint swaps positions live; releasing persists the new order.
 */
function DragRow({
  view,
  positions,
  draggingKey,
  count,
  onDrop,
  onDelete,
  onRename,
  onShare,
}: {
  view: CircleView;
  positions: SharedValue<Record<string, number>>;
  draggingKey: SharedValue<string | null>;
  count: number;
  onDrop: (orderedKeys: string[]) => void;
  onDelete: (view: CircleView) => void;
  onRename: (view: CircleView) => void;
  /** Config-gated share action — absent → no "Share" button is rendered. */
  onShare?: (view: CircleView) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const key = view.key;
  const translateY = useSharedValue((positions.value[key] ?? 0) * ROW_HEIGHT);
  const active = useSharedValue(false);
  const startY = useSharedValue(0);

  // Glide to the laid-out slot whenever this row's index changes because ANOTHER
  // row is being dragged past it. The dragged row drives its own translateY, so
  // skip it while active.
  useAnimatedReaction(
    () => positions.value[key],
    (index) => {
      if (index === undefined || active.value) return;
      translateY.value = withTiming(index * ROW_HEIGHT, { duration: 180 });
    },
  );

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activateAfterLongPress(LIFT_MS)
        .onStart(() => {
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          active.value = true;
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          draggingKey.value = key;
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          startY.value = translateY.value;
        })
        .onUpdate((e) => {
          const y = startY.value + e.translationY;
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          translateY.value = y;
          const current = positions.value[key];
          if (current === undefined) return;
          const next = Math.max(0, Math.min(count - 1, Math.round(y / ROW_HEIGHT)));
          if (next === current) return;
          // Shift the row currently occupying the target slot back into the one
          // this row is vacating (single-step displacement as the finger crosses
          // each midpoint), then claim the target.
          const updated = { ...positions.value };
          for (const k in updated) {
            if (updated[k] === next) updated[k] = current;
          }
          updated[key] = next;
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          positions.value = updated;
        })
        .onEnd(() => {
          const index = positions.value[key] ?? 0;
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          translateY.value = withTiming(index * ROW_HEIGHT, { duration: 180 });
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          active.value = false;
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          draggingKey.value = null;
          const map = positions.value;
          const keys = Object.keys(map);
          keys.sort((a, b) => (map[a] ?? 0) - (map[b] ?? 0));
          runOnJS(onDrop)(keys);
        })
        .onFinalize((_e, success) => {
          if (success) return;
          // Cancelled before release: settle back to the current slot.
          const index = positions.value[key] ?? 0;
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          translateY.value = withTiming(index * ROW_HEIGHT, { duration: 180 });
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          active.value = false;
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          draggingKey.value = null;
        }),
    [active, count, draggingKey, key, onDrop, positions, startY, translateY],
  );

  const rowStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }, { scale: active.value ? 1.03 : 1 }],
    zIndex: active.value ? 10 : 1,
    shadowOpacity: active.value ? 0.18 : 0,
  }));

  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={[styles.dragRow, rowStyle]}>
        <View style={styles.rowInner}>
          <View style={[styles.dot, { backgroundColor: view.color }]} />
          <Title style={styles.rowTitle} numberOfLines={1}>
            {view.label}
          </Title>
          <Pressable
            onPress={() => onRename(view)}
            hitSlop={8}
            style={styles.editBtn}
            accessibilityRole="button"
            accessibilityLabel={`Rename ${view.label}`}>
            <Text style={styles.editGlyph}>✎</Text>
          </Pressable>
          {onShare ? (
            <Pressable
              onPress={() => onShare(view)}
              hitSlop={8}
              style={styles.editBtn}
              accessibilityRole="button"
              accessibilityLabel={`Share ${view.label}`}>
              <Text style={styles.editGlyph}>↗</Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={() => onDelete(view)}
            hitSlop={8}
            style={styles.deleteBtn}
            accessibilityRole="button"
            accessibilityLabel={`Delete ${view.label}`}>
            <Text style={styles.deleteGlyph}>✕</Text>
          </Pressable>
          <View
            style={styles.grip}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants">
            <Text style={styles.gripGlyph}>≡</Text>
          </View>
        </View>
      </Animated.View>
    </GestureDetector>
  );
}

/**
 * Circle-management modal: drag to reorder the ring circles (closest → most
 * distant), with the terminal Network group pinned last and non-draggable, plus
 * an entry point to add a new circle. Lives in its own modal (not the Settings
 * ScrollView) so the drag list never fights a parent scroll.
 */
export default function ManageCircles() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const circles = useCircles();
  const people = usePeople();

  // The special intake ("New") circle is never manageable here — not
  // reorderable, renamable, or deletable — so it's excluded from the draggable
  // rings (and from the terminal row, which it isn't).
  const rings = useMemo(
    () => circles.filter((v) => !v.isTerminal && v.key !== INTAKE_CIRCLE_KEY),
    [circles],
  );
  const terminal = useMemo(() => circles.find((v) => v.isTerminal), [circles]);
  // Members per circle, so a delete can tell the user how many contacts move.
  const counts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const p of people) map[p.circle] = (map[p.circle] ?? 0) + 1;
    return map;
  }, [people]);
  // The circle pending deletion (its confirm/reassign sheet is open).
  const [deleting, setDeleting] = useState<CircleView | null>(null);
  // The circle being renamed (its input dialog is open).
  const [renaming, setRenaming] = useState<CircleView | null>(null);

  const confirmRename = (label: string) => {
    if (renaming) void renameCircle(renaming.key, label);
    setRenaming(null);
  };
  const deletingCount = deleting ? (counts[deleting.key] ?? 0) : 0;
  // Never offer the intake ("New") circle as a reassignment target — deleted
  // circles' members shouldn't be dumped back into the triage inbox.
  const reassignTargets = deleting
    ? circles.filter((v) => v.key !== deleting.key && v.key !== INTAKE_CIRCLE_KEY)
    : [];

  const confirmDelete = (reassignToKey: string) => {
    if (deleting) void deleteCircle(deleting.key, reassignToKey);
    setDeleting(null);
  };
  // Stable signature of the current ring order — rebuild the shared positions
  // map only when the SET / ORDER of rings actually changes (add-circle, or the
  // post-drop store bump), never on unrelated re-renders.
  const ringSignature = rings.map((v) => v.key).join('|');

  const positions = useSharedValue<Record<string, number>>({});
  const draggingKey = useSharedValue<string | null>(null);

  useEffect(() => {
    const map: Record<string, number> = {};
    ringSignature
      .split('|')
      .filter(Boolean)
      .forEach((k, i) => {
        map[k] = i;
      });
    positions.value = map;
  }, [ringSignature, positions]);

  const persistOrder = (orderedKeys: string[]) => {
    void reorderCircles(orderedKeys);
  };

  // Share-circle (SHARED pooled circles) entry point — only wired when the
  // relay is configured, so the per-row "Share" action stays hidden until the
  // feature is live.
  const shareCircle = isSharedCircleRelayConfigured()
    ? (view: CircleView) =>
        router.push({ pathname: '/share-circle', params: { circle: view.key, label: view.label } })
    : undefined;

  // Shared delete-circle + reassign card content — identical on native and web.
  const deleteBody = (
    <>
      <Title style={styles.sheetHeading}>Delete {deleting?.label ?? 'circle'}?</Title>
      {deletingCount > 0 ? (
        <>
          <Muted style={styles.sheetSub}>
            Move its {deletingCount} {deletingCount === 1 ? 'contact' : 'contacts'} to:
          </Muted>
          <ScrollView style={styles.sheetOptions} showsVerticalScrollIndicator={false}>
            {reassignTargets.map((target) => (
              <Pressable
                key={target.key}
                onPress={() => confirmDelete(target.key)}
                style={styles.sheetOption}
                accessibilityRole="button"
                accessibilityLabel={`Move contacts to ${target.label} and delete`}>
                <View style={[styles.dot, { backgroundColor: target.color }]} />
                <Title style={styles.sheetOptionText}>{target.label}</Title>
              </Pressable>
            ))}
          </ScrollView>
        </>
      ) : (
        <>
          <Muted style={styles.sheetSub}>This circle is empty.</Muted>
          <Pressable
            onPress={() => confirmDelete(reassignTargets[0]?.key ?? '')}
            style={styles.deleteConfirm}
            accessibilityRole="button"
            accessibilityLabel={`Delete ${deleting?.label ?? 'circle'}`}>
            <Body style={styles.deleteConfirmText}>Delete circle</Body>
          </Pressable>
        </>
      )}
      <Pressable onPress={() => setDeleting(null)} style={styles.done} hitSlop={6}>
        <Body style={[styles.doneText, { color: c.muted }]}>Cancel</Body>
      </Pressable>
    </>
  );

  const content = (
    <View style={styles.root}>
      <Screen scroll={false} contentStyle={styles.content}>
        <Grabber />
        <Eyebrow>Circles</Eyebrow>
        <Display style={styles.headline}>
          Your <DisplayEm>circles</DisplayEm>.
        </Display>
        <Muted style={styles.subhead}>
          Tap ✎ to rename a circle. Press and hold, then drag to reorder — closest to the center
          at the top, most distant at the bottom. Network always sits last.
        </Muted>

        <View style={[styles.list, { height: rings.length * ROW_HEIGHT }]}>
          {rings.map((view) => (
            <DragRow
              key={view.key}
              view={view}
              positions={positions}
              draggingKey={draggingKey}
              count={rings.length}
              onDrop={persistOrder}
              onDelete={setDeleting}
              onRename={setRenaming}
              onShare={shareCircle}
            />
          ))}
        </View>

        {terminal ? (
          <View style={[styles.pinnedRow, { borderColor: c.border }]}>
            <View style={[styles.dot, { backgroundColor: terminal.color }]} />
            <Title style={styles.rowTitle} numberOfLines={1}>
              {terminal.label}
            </Title>
            <Pressable
              onPress={() => setRenaming(terminal)}
              hitSlop={8}
              style={styles.editBtn}
              accessibilityRole="button"
              accessibilityLabel={`Rename ${terminal.label}`}>
              <Text style={styles.editGlyph}>✎</Text>
            </Pressable>
            <View style={styles.pinnedTag}>
              <Text style={styles.pinnedTagText}>Pinned</Text>
            </View>
          </View>
        ) : null}

        <Pressable
          onPress={() => router.push('/new-circle')}
          accessibilityRole="button"
          accessibilityLabel="Add a circle"
          style={styles.addBtn}>
          <Body style={styles.addBtnText}>＋ Add a circle</Body>
        </Pressable>
        <Pressable onPress={() => router.back()} style={styles.done} hitSlop={8}>
          <Body style={[styles.doneText, { color: c.muted }]}>Done</Body>
        </Pressable>
      </Screen>

      <InputDialog
        visible={renaming !== null}
        title="Rename circle"
        placeholder="Circle name"
        initialValue={renaming?.label ?? ''}
        submitLabel="Save"
        autoCapitalize="words"
        onCancel={() => setRenaming(null)}
        onSubmit={confirmRename}
      />

      {/* Delete-circle + reassign. Web: a centered Dialog; native keeps the
          bottom-anchored Modal. Mutually exclusive with the rename InputDialog
          above (deleting vs renaming), so the two never stack. */}
      {Platform.OS === 'web' ? (
        <Dialog
          visible={deleting !== null}
          onClose={() => setDeleting(null)}
          label={`Delete ${deleting?.label ?? 'circle'}`}>
          <View style={styles.sheet}>{deleteBody}</View>
        </Dialog>
      ) : (
        <Modal
          visible={deleting !== null}
          transparent
          animationType="fade"
          onRequestClose={() => setDeleting(null)}>
          <Pressable style={styles.backdrop} onPress={() => setDeleting(null)}>
            <View style={styles.sheetWrap}>
              <Pressable style={styles.sheet} onPress={() => {}}>
                {deleteBody}
              </Pressable>
            </View>
          </Pressable>
        </Modal>
      )}
    </View>
  );

  // Desktop web: present as a right-hand side panel instead of a bottom sheet.
  if (Platform.OS === 'web') {
    return (
      <SidePanel visible onClose={() => router.back()} label="Manage circles">
        {content}
      </SidePanel>
    );
  }

  return content;
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
    },
    content: {
      paddingTop: Spacing.sm,
      paddingHorizontal: Spacing.xl,
    },
    headline: {
      marginTop: 4,
    },
    subhead: {
      marginTop: 10,
      marginBottom: Spacing.lg,
    },
    list: {
      position: 'relative',
    },
    dragRow: {
      position: 'absolute',
      left: 0,
      right: 0,
      top: 0,
      height: CARD_HEIGHT,
      borderRadius: Radius.lg,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
      justifyContent: 'center',
      shadowColor: '#000',
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 4,
    },
    rowInner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 15,
    },
    dot: {
      width: 12,
      height: 12,
      borderRadius: Radius.pill,
    },
    rowTitle: {
      flex: 1,
      fontSize: 15,
    },
    editBtn: {
      paddingHorizontal: 6,
      paddingVertical: 4,
    },
    editGlyph: {
      fontSize: 16,
      color: c.faint,
      fontWeight: '600',
    },
    deleteBtn: {
      paddingHorizontal: 6,
      paddingVertical: 4,
    },
    deleteGlyph: {
      fontSize: 15,
      color: c.faint,
      fontWeight: '700',
    },
    grip: {
      paddingLeft: Spacing.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    gripGlyph: {
      fontSize: 20,
      color: c.faintest,
      fontWeight: '600',
    },
    pinnedRow: {
      height: CARD_HEIGHT,
      marginTop: CARD_GAP,
      borderRadius: Radius.lg,
      borderWidth: 1,
      borderStyle: 'dashed',
      backgroundColor: c.surfaceAlt,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 15,
    },
    pinnedTag: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: Radius.pill,
      backgroundColor: c.bg,
    },
    pinnedTagText: {
      fontSize: 11.5,
      fontWeight: '700',
      color: c.faint,
    },
    addBtn: {
      marginTop: Spacing.xxl,
      borderRadius: Radius.md,
      backgroundColor: c.accent,
      alignItems: 'center',
      paddingVertical: 15,
    },
    addBtnText: {
      color: c.white,
      fontSize: 15,
      fontWeight: '700',
    },
    done: {
      alignItems: 'center',
      paddingVertical: 14,
      marginTop: 4,
    },
    doneText: {
      fontWeight: '600',
    },
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.4)',
      justifyContent: 'flex-end',
    },
    sheetWrap: {
      padding: Spacing.md,
    },
    sheet: {
      backgroundColor: c.surface,
      borderRadius: Radius.lg,
      padding: Spacing.lg,
      gap: 6,
    },
    sheetHeading: {
      fontSize: 17,
    },
    sheetSub: {
      fontSize: 13,
      marginBottom: 6,
    },
    sheetOptions: {
      maxHeight: 320,
    },
    sheetOption: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 12,
      paddingHorizontal: 10,
      borderRadius: Radius.md,
    },
    sheetOptionText: {
      fontSize: 15,
    },
    deleteConfirm: {
      marginTop: 6,
      borderRadius: Radius.md,
      backgroundColor: c.accentWash,
      alignItems: 'center',
      paddingVertical: 13,
    },
    deleteConfirmText: {
      color: c.accent,
      fontSize: 15,
      fontWeight: '700',
    },
  });
