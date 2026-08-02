import { useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Body } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { CONTACT_DELETE_HOLD_MS } from '@/hooks/use-contact-selection';
import { useThemedStyles } from '@/hooks/use-theme';
import { clearUndoToast, useUndoToast } from '@/hooks/use-undo-toast';

/**
 * App-wide "Removed <name> · Undo" toast. Root-mounted in `_layout.tsx` so an
 * Undo raised by a screen that immediately navigates away still renders — and
 * stays tappable — on the destination screen. The person detail delete is the
 * motivating case: it pops back to the list, so an inline strip like the one the
 * multi-select list delete shows would die with the screen it was offered on.
 *
 * Visually and temporally it matches those strips: the same dark pill and
 * "Undo" action as the Drifting/Circles snackbar, held for the same
 * `CONTACT_DELETE_HOLD_MS` window, so both delete paths feel like one mechanism.
 * Unlike `SuccessToast` this one is interactive, so the pill accepts touches
 * while the `box-none` wrapper still passes everything around it through.
 */
export function UndoToast() {
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const toast = useUndoToast();

  // Restart the auto-dismiss whenever a new toast arrives (fresh `id` per
  // trigger) and clear it on unmount/change, so the timer can never dismiss a
  // later toast than the one it was started for.
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => clearUndoToast(), CONTACT_DELETE_HOLD_MS);
    return () => clearTimeout(t);
  }, [toast]);

  if (!toast) return null;

  return (
    <View style={[styles.wrap, { bottom: insets.bottom + 72 }]} pointerEvents="box-none">
      <Animated.View
        key={toast.id}
        entering={FadeIn.duration(180)}
        exiting={FadeOut.duration(200)}
        style={styles.toast}
        accessibilityLiveRegion="polite">
        <Body style={styles.text} numberOfLines={2}>
          {toast.message}
        </Body>
        <Pressable
          onPress={() => {
            toast.undo();
            clearUndoToast();
          }}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel={`${toast.actionLabel} — ${toast.message}`}>
          <Body style={styles.action}>{toast.actionLabel}</Body>
        </Pressable>
      </Animated.View>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    wrap: {
      position: 'absolute',
      left: Spacing.lg,
      right: Spacing.lg,
      // Above SuccessToast's anchor so an Undo offer is never buried by a
      // confirmation that raced it.
      zIndex: 51,
      // Center a COMPACT pill (matching SuccessToast) rather than stretching a
      // full-bleed bar edge-to-edge: on the wide desktop window a `flex:1` bar
      // spanned the whole corridor and read as a cut-off system bar. The pill
      // now sizes to its content up to `maxWidth`, centered, so it obeys the
      // theme and sits clear of the right rail's LinkedIn CTA.
      alignItems: 'center',
    },
    toast: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      // Cap the width so a long message wraps inside a sensible pill instead of
      // spanning the desktop corridor (no-op on phones, which are narrower).
      maxWidth: 480,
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
    text: {
      flexShrink: 1,
      color: c.bg,
      fontSize: 13.5,
    },
    action: {
      color: c.accentSoft,
      fontSize: 14,
      fontWeight: '700',
    },
  });
