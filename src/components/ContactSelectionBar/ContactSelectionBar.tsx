import { Pressable, StyleSheet, View } from 'react-native';

import { Body } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';

type Props = {
  /** Number of currently-selected contacts; drives the labels + enable thresholds. */
  count: number;
  /** Exit selection mode without acting. */
  onCancel: () => void;
  /** Delete the selection (enabled at 1+). */
  onDelete: () => void;
  /** Merge the selection into one contact (enabled at 2+). */
  onMerge: () => void;
  /** Distance from the bottom of the screen (tab bar / safe-area clearance). */
  bottom: number;
};

/**
 * The bottom action bar for contact multi-select: Cancel on the left, then the
 * destructive Delete beside the primary Merge on the right. Shared verbatim by
 * the Circles carousel and the Insights ▸ Drifting list so the labels,
 * accessibility strings, enable thresholds, and destructive styling match
 * exactly across both surfaces. Delete enables at 1+, Merge at 2+.
 */
export function ContactSelectionBar({ count, onCancel, onDelete, onMerge, bottom }: Props) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={[styles.selectionBar, { bottom }]} pointerEvents="box-none">
      <Pressable
        onPress={onCancel}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Cancel selection">
        <Body style={styles.selectionCancel}>Cancel</Body>
      </Pressable>
      <View style={styles.selectionActions}>
        <Pressable
          onPress={onDelete}
          disabled={count < 1}
          accessibilityRole="button"
          accessibilityLabel={`Delete ${count} selected ${count === 1 ? 'contact' : 'contacts'}`}
          accessibilityState={{ disabled: count < 1 }}
          style={styles.deleteBtn}>
          <Body style={styles.deleteBtnText}>Delete</Body>
        </Pressable>
        <Pressable
          onPress={onMerge}
          disabled={count < 2}
          accessibilityRole="button"
          accessibilityLabel={`Merge ${count} selected contacts`}
          accessibilityState={{ disabled: count < 2 }}
          style={[styles.mergeBtn, count < 2 && styles.mergeBtnDisabled]}>
          <Body style={styles.mergeBtnText}>Merge ({count})</Body>
        </Pressable>
      </View>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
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
  });
