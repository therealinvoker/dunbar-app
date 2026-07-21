import { StyleSheet, View, type ViewStyle } from 'react-native';

import { type Palette } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';

type Props = {
  /** Optional style override (e.g. a shorter bar on a card vs a column edge). */
  style?: ViewStyle | ViewStyle[];
};

/**
 * A small, decorative VERTICAL drag-handle "grabber" pill — the vertical
 * counterpart to the sheet `Grabber` bar. It hints that a surface can be swiped
 * horizontally (move between circles / swipe a card) without a vector-icon
 * library: it's just a short rounded `View` drawn in a faint border token so it
 * reads as a low-contrast affordance, never dominating the card or column.
 *
 * Purely decorative: it renders `pointerEvents="none"` so it never blocks a tap
 * or the surrounding swipe gesture, and it's hidden from screen readers.
 */
export function SwipeGrabber({ style }: Props) {
  const styles = useThemedStyles(makeStyles);

  return (
    <View
      style={[styles.bar, style]}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    // A thin, rounded vertical bar in the faint border color — subtle enough to
    // hint at swipeability without competing with the card content or avatar.
    bar: {
      width: 3,
      height: 28,
      borderRadius: 1.5,
      backgroundColor: c.border,
    },
  });
