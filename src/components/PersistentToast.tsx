import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Body } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { clearPersistentToast, usePersistentToast } from '@/hooks/use-persistent-toast';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

/**
 * App-wide PERSISTENT, clickable toast — root-mounted in `_layout.tsx` alongside
 * `SuccessToast` / `UndoToast`. Unlike those it does NOT fade on a timer: it stays
 * in the bottom-right corner until the user taps it (runs `onPress`) or dismisses
 * it with the ✕ (runs `onDismiss`, then clears). Used for the FM "suggested
 * updates" review prompt, which should linger until acted on.
 *
 * The `box-none` wrapper positions the pill in the corner and passes surrounding
 * touches through; the pill itself is interactive (a `Pressable`), and the ✕ is a
 * separate press target so a dismiss never fires the body's `onPress`.
 */
export function PersistentToast() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const insets = useSafeAreaInsets();
  const toast = usePersistentToast();

  if (!toast) return null;

  const dismiss = () => {
    toast.onDismiss?.();
    clearPersistentToast();
  };

  return (
    <View style={[styles.wrap, { bottom: insets.bottom + 72 }]} pointerEvents="box-none">
      <Pressable
        style={styles.toast}
        onPress={toast.onPress}
        accessibilityRole="button"
        accessibilityLabel={`${toast.message} — review`}
        accessibilityLiveRegion="polite"
        role="alert">
        <View style={styles.dot} />
        <Body style={styles.text} numberOfLines={2}>
          {toast.message}
        </Body>
        <Body style={styles.action}>Review</Body>
        <Pressable
          hitSlop={10}
          onPress={dismiss}
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
          style={styles.dismiss}>
          <Body style={[styles.dismissText, { color: c.bg }]}>✕</Body>
        </Pressable>
      </Pressable>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    // Anchor the pill to the bottom-RIGHT (the standard corner for this standing
    // prompt), unlike the centered SuccessToast/UndoToast pills.
    wrap: {
      position: 'absolute',
      right: Spacing.lg,
      left: Spacing.lg,
      alignItems: 'flex-end',
      // Above the SuccessToast/UndoToast anchors so a standing review prompt is
      // never buried by a transient confirmation.
      zIndex: 52,
    },
    toast: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      maxWidth: 420,
      paddingVertical: 12,
      paddingLeft: 16,
      paddingRight: 8,
      borderRadius: Radius.lg,
      backgroundColor: c.ink,
      shadowColor: '#000',
      shadowOpacity: 0.18,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 6,
    },
    dot: {
      width: 9,
      height: 9,
      borderRadius: 5,
      backgroundColor: c.accentSoft,
    },
    text: {
      flexShrink: 1,
      color: c.bg,
      fontSize: 13,
      fontWeight: '600',
    },
    action: {
      color: c.accentSoft,
      fontSize: 13.5,
      fontWeight: '700',
    },
    dismiss: {
      width: 30,
      height: 30,
      borderRadius: 15,
      alignItems: 'center',
      justifyContent: 'center',
    },
    dismissText: {
      fontSize: 13,
      fontWeight: '700',
    },
  });
