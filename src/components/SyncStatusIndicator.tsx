import { ActivityIndicator, StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Body } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useSyncStatus } from '@/hooks/use-sync-status';
import { useThemedStyles } from '@/hooks/use-theme';
import { withAlpha } from '@/lib/circles';

/**
 * The chip background sits at 80% opacity (20% transparent) so the content behind
 * stays faintly visible while the sync runs. Only the background is translucent —
 * the spinner and text keep full opacity (see `spinner`/`text` below) so the
 * "Syncing…" message stays crisp and legible over any theme background.
 */
const CHIP_BG_ALPHA = 0.8;

/**
 * App-wide, non-blocking "Syncing…" chip. Root-mounted in `_layout.tsx` and shown
 * for the whole window of a paired device sync (pull → merge → apply → converge),
 * so the user understands why the UI may feel momentarily heavy instead of thinking
 * a tap was ignored.
 *
 * Deliberately does NOT disable any controls — the goal is communication +
 * responsiveness, not blocking the UI. The `box-none` wrapper only positions the
 * chip and passes every surrounding touch straight through, and the chip itself is
 * `pointerEvents="none"`, so the screen behind stays fully interactive while it's up.
 * Anchored to the TOP (the success/undo toasts own the bottom), and reported as a
 * polite `status` so assistive tech announces it without interrupting.
 */
export function SyncStatusIndicator() {
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const syncing = useSyncStatus();

  if (!syncing) return null;

  return (
    <View style={[styles.wrap, { top: insets.top + Spacing.sm }]} pointerEvents="box-none">
      <Animated.View
        entering={FadeIn.duration(180)}
        exiting={FadeOut.duration(200)}
        style={styles.chip}
        pointerEvents="none"
        role="status"
        accessibilityLiveRegion="polite">
        <ActivityIndicator size="small" color={styles.spinner.color} />
        <Body style={styles.text} numberOfLines={1}>
          Syncing…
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
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingVertical: 8,
      paddingHorizontal: 14,
      borderRadius: Radius.lg,
      // Themed pill background at 80% opacity — translucent so content behind
      // shows through faintly, while the text/spinner (full opacity) stay legible.
      backgroundColor: withAlpha(c.ink, CHIP_BG_ALPHA),
      shadowColor: '#000',
      shadowOpacity: 0.18,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 6,
    },
    // The spinner reads on the dark chip, matching the light text.
    spinner: {
      color: c.bg,
    },
    text: {
      color: c.bg,
      fontSize: 13,
      fontWeight: '600',
    },
  });
