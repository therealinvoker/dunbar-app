import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Body } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { clearSuccessToast, useSuccessToast } from '@/hooks/use-success-toast';
import { useThemedStyles } from '@/hooks/use-theme';

/** Plain-toast lifetime — matches the app's other transient confirmations. */
const VISIBLE_MS = 2500;

/**
 * App-wide, self-dismissing success toast. Root-mounted in `_layout.tsx` so a
 * confirmation raised the instant a screen navigates away (e.g. saving a new
 * contact, which either replaces onto the person or pops back to the list) still
 * renders on the destination screen.
 *
 * Non-blocking: the `box-none` wrapper only positions the pill and passes every
 * surrounding touch straight through, and the pill itself is `pointerEvents="none"`
 * (nothing to tap), so the screen behind stays fully interactive while it's up.
 * Fades in/out via Reanimated and clears itself after `VISIBLE_MS`.
 */
export function SuccessToast() {
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const toast = useSuccessToast();

  // Restart the auto-dismiss timer whenever a new toast arrives (a fresh object
  // identity per trigger, so re-firing the same message resets the clock) and
  // clear it on unmount / change, so the timer can never update the store after
  // this toast is gone.
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => clearSuccessToast(), VISIBLE_MS);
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
        pointerEvents="none"
        // Neutral info is a polite "status"; success/error stay assertive "alert"s
        // so a genuine confirmation/failure interrupts, but a gentle instruction
        // ("Pan or zoom to a city…") doesn't announce itself as one. Uses the ARIA
        // `role` prop (not `accessibilityRole`, whose RN type omits 'status').
        role={toast.tone === 'info' ? 'status' : 'alert'}
        accessibilityLiveRegion="polite">
        <View
          style={[
            styles.dot,
            toast.tone === 'error' && styles.dotError,
            toast.tone === 'info' && styles.dotInfo,
          ]}
        />
        <Body style={styles.text} numberOfLines={2}>
          {toast.message}
        </Body>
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
      alignItems: 'center',
      zIndex: 50,
    },
    toast: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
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
    dot: {
      width: 9,
      height: 9,
      borderRadius: 5,
      backgroundColor: c.sage,
    },
    dotError: {
      backgroundColor: c.accent,
    },
    // Neutral leading dot for the Info pill — a muted token, deliberately NOT the
    // success `sage` or the error `accent`, so a neutral instruction reads as
    // neither a confirmation nor a failure.
    dotInfo: {
      backgroundColor: c.muted,
    },
    text: {
      color: c.bg,
      flexShrink: 1,
      fontSize: 13,
      fontWeight: '600',
    },
  });
