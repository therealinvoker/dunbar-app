import { useEffect } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';

import { Radius } from '@/constants/theme';
import { useColors, useIsDark } from '@/hooks/use-theme';

/** One full sweep-and-reset cycle of the hint, in ms. */
const LOOP_MS = 1500;

type Props = {
  /** Which way the finger sweeps — matches the swipe the user should perform. */
  direction: 'left' | 'right';
  /** How far (px) the fingerprint travels along the path. */
  distance?: number;
  /** Fingerprint diameter (px). */
  size?: number;
  /** Ridge / dot color; defaults to the theme accent. */
  color?: string;
  /** Extra positioning applied to the absolute container. */
  style?: ViewStyle;
};

/**
 * A tasteful, looping "swipe here" indicator: a fingerprint glyph that fades in,
 * sweeps a short distance in `direction`, then fades out and resets — nudging the
 * user to drag along the path. Reanimated-driven off a single looping progress
 * value (so travel and fade stay in lockstep), theme-aware, and purely
 * decorative (`pointerEvents="none"`) so touches pass through to the content
 * beneath.
 */
export function GestureHint({ direction, distance = 116, size = 46, color, style }: Props) {
  const colors = useColors();
  const isDark = useIsDark();
  // Read the hint as a light pill in dark mode (a dark fingerprint on a light
  // chip) and the reverse in light mode, so it stays high-contrast against
  // either background instead of sinking into the dark surface.
  const chipBg = isDark ? colors.ink : colors.surface;
  const tint = color ?? (isDark ? colors.bg : colors.ink);
  const sign = direction === 'left' ? -1 : 1;

  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = withRepeat(
      withTiming(1, { duration: LOOP_MS, easing: Easing.inOut(Easing.cubic) }),
      -1,
      false,
    );
    return () => cancelAnimation(progress);
  }, [progress]);

  const animStyle = useAnimatedStyle(() => {
    // Hold briefly at the origin, sweep across, fade out, then rest invisibly
    // until the loop restarts (both channels are 0 at the seam, so the reset is
    // never visible).
    const x = interpolate(
      progress.value,
      [0, 0.16, 0.72, 1],
      [0, 0, sign * distance, sign * distance],
      Extrapolation.CLAMP,
    );
    const opacity = interpolate(
      progress.value,
      [0, 0.12, 0.24, 0.6, 0.76, 1],
      [0, 0, 1, 1, 0, 0],
      Extrapolation.CLAMP,
    );
    return { opacity, transform: [{ translateX: x }] };
  });

  const chip = size + 14;
  const c = size / 2;

  return (
    <View
      pointerEvents="none"
      style={[styles.container, style]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      <Animated.View
        style={[
          styles.chip,
          {
            width: chip,
            height: chip,
            borderRadius: Radius.pill,
            backgroundColor: chipBg,
            borderColor: colors.borderStrong,
          },
          animStyle,
        ]}>
        <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          <Circle cx={c} cy={c} r={size * 0.4} stroke={tint} strokeWidth={2} fill="none" opacity={0.5} />
          <Circle cx={c} cy={c} r={size * 0.27} stroke={tint} strokeWidth={2} fill="none" opacity={0.75} />
          <Circle cx={c} cy={c} r={size * 0.14} stroke={tint} strokeWidth={2} fill="none" />
          <Circle cx={c} cy={c} r={size * 0.045} fill={tint} />
        </Svg>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  chip: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    shadowColor: '#000',
    shadowOpacity: 0.16,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
});
