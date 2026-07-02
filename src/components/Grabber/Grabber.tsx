import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { type Palette, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';

type Props = {
  /**
   * Pin the handle to the top of the sheet (absolute) instead of letting it
   * flow with content. Used on scrollable sheets where it should stay visible.
   */
  fixed?: boolean;
  /**
   * Optional tap action (e.g. scroll-to-top). When provided the handle becomes
   * an accessible button; otherwise it's a purely decorative visual hint.
   */
  onPress?: () => void;
  style?: ViewStyle;
};

/**
 * The little drag "grabber" line shown at the top of bottom-sheet modals. The
 * sheet is dismissed by swiping down (native), so this is the visual hint that
 * replaces a Close button. Comes in two variants: the default flows with the
 * sheet content; `fixed` pins it to the top of a scrollable sheet.
 */
export function Grabber({ fixed = false, onPress, style }: Props) {
  const styles = useThemedStyles(makeStyles);

  // A tappable handle (scroll-to-top) is exposed as a labelled button; the hit
  // area follows the variant. The decorative bar itself carries no a11y role.
  if (onPress) {
    return (
      <Pressable
        onPress={onPress}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Scroll to top"
        style={[fixed ? styles.fixedHit : styles.inlineHit, style]}>
        <View style={styles.bar} />
      </Pressable>
    );
  }

  if (fixed) {
    return (
      <View style={[styles.fixedHit, style]} pointerEvents="none">
        <View style={styles.bar} />
      </View>
    );
  }

  return <View style={[styles.bar, styles.inline, style]} />;
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    // The canonical handle: a short, rounded bar in the strong border color.
    bar: {
      width: 40,
      height: 5,
      borderRadius: 3,
      backgroundColor: c.borderStrong,
    },
    // Default in-flow placement: centered, with the standard spacing below it
    // before the sheet's first row of content.
    inline: {
      alignSelf: 'center',
      marginBottom: Spacing.md,
    },
    // Tappable in-flow hit area, centering the bar with matching bottom spacing.
    inlineHit: {
      alignSelf: 'center',
      alignItems: 'center',
      marginBottom: Spacing.md,
    },
    // Fixed hit area pinned to the top of a scrollable sheet, above content.
    fixedHit: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      alignItems: 'center',
      paddingTop: 8,
      paddingBottom: 10,
      zIndex: 10,
    },
  });
