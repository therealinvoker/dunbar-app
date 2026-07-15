import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { Grabber } from '@/components/Grabber';
import { Body } from '@/components/Text';
import { type Palette, Radius } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';

type Props = {
  /** Dismiss the sheet (usually `router.back`). */
  onClose: () => void;
  style?: ViewStyle;
};

/**
 * Shared chrome for bottom-sheet modals: the centered drag `Grabber` (the
 * swipe-down hint) plus an explicit, always-visible Close button so the sheet
 * is dismissible even when a swipe isn't discoverable. Used across the
 * connection detail sheets so they all share the same top affordances.
 */
export function SheetHeader({ onClose, style }: Props) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={[styles.root, style]}>
      <Grabber />
      <Pressable
        onPress={onClose}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel="Close"
        style={styles.close}>
        <Body style={styles.closeText}>✕</Body>
      </Pressable>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      alignItems: 'center',
      justifyContent: 'center',
    },
    // Pinned top-right, clear of the centered grabber.
    close: {
      position: 'absolute',
      top: -2,
      right: 0,
      width: 30,
      height: 30,
      borderRadius: Radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.surfaceAlt,
    },
    closeText: {
      fontSize: 13,
      fontWeight: '700',
      color: c.muted,
    },
  });
