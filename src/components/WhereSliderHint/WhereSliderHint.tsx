import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

import { Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useColors, useIsDark, useThemedStyles } from '@/hooks/use-theme';
import { withAlpha } from '@/lib/circles';
import {
  hintHandleRange,
  WHERE_SLIDER_HINT_CAPTION,
} from '@/lib/where-slider-hint';

/** One full left→right→left sweep of the demo handle, in ms. */
const LOOP_MS = 1600;
/** Whole-hint fade in (mount) / out (dismiss) duration, in ms. */
const FADE_MS = 260;
/** Demo handle diameter (px) — a touch larger than the real thumb so it reads. */
const HANDLE_SIZE = 28;
/** Peak opacity of the hint; kept lower in dark mode so it stays light/subtle. */
const PEAK_OPACITY_LIGHT = 1;
const PEAK_OPACITY_DARK = 0.82;

type Props = {
  /** Parent's desire to show the hint; flipping to false fades it out. */
  visible: boolean;
  /** Called once the fade-out finishes so the parent can unmount the hint. */
  onHidden: () => void;
  /** Full scrubber track width (px) — the hint overlays this exactly. */
  trackWidth: number;
  /** Horizontal inset (px) where the usable track begins/ends. */
  trackInset: number;
  /** Scrubber track height (px) — used to center the handle on the track line. */
  trackHeight: number;
  /** One-line explanation; defaults to the shared caption copy. */
  caption?: string;
};

/**
 * First-run "scrub the timeline" hint for the Where screen. Overlays the real
 * scrubber track (same width/inset/height, so it's anchored to the actual thumb
 * path) and loops a handle sliding left↔right to demonstrate the drag gesture,
 * with a one-line caption above the track explaining what it does. Fades in on
 * mount and out on dismiss.
 *
 * Purely decorative and fully `pointerEvents="none"` (modelled on `GestureHint`)
 * so it NEVER eats the user's drag — the Where screen dismisses it from the
 * scrubber's own pan/tap gestures instead. Theme-aware, and deliberately lighter
 * in dark mode so it reads as a subtle nudge rather than a spotlight.
 */
export function WhereSliderHint({
  visible,
  onHidden,
  trackWidth,
  trackInset,
  trackHeight,
  caption = WHERE_SLIDER_HINT_CAPTION,
}: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const isDark = useIsDark();
  const peak = isDark ? PEAK_OPACITY_DARK : PEAK_OPACITY_LIGHT;

  const { from, to } = hintHandleRange(trackWidth, trackInset);

  // Looping travel progress (0→1→0) drives the handle across the track.
  const progress = useSharedValue(0);
  // Whole-hint opacity for the mount fade-in / dismiss fade-out.
  const fade = useSharedValue(0);

  useEffect(() => {
    progress.value = withRepeat(
      withTiming(1, { duration: LOOP_MS, easing: Easing.inOut(Easing.cubic) }),
      -1,
      true,
    );
    return () => cancelAnimation(progress);
  }, [progress]);

  useEffect(() => {
    if (visible) {
      fade.value = withTiming(peak, { duration: FADE_MS });
      return;
    }
    fade.value = withTiming(0, { duration: FADE_MS }, (finished) => {
      if (finished) runOnJS(onHidden)();
    });
  }, [visible, peak, fade, onHidden]);

  const containerStyle = useAnimatedStyle(() => ({ opacity: fade.value }));

  const handleStyle = useAnimatedStyle(() => {
    const x = from + (to - from) * progress.value;
    return { transform: [{ translateX: x - HANDLE_SIZE / 2 }] };
  });

  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.container, { width: trackWidth, height: trackHeight }, containerStyle]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      <View style={styles.captionWrap}>
        <View style={[styles.captionPill, isDark && styles.captionPillDark]}>
          <Muted style={styles.captionText}>{caption}</Muted>
        </View>
      </View>
      <Animated.View
        style={[
          styles.handle,
          {
            width: HANDLE_SIZE,
            height: HANDLE_SIZE,
            borderRadius: HANDLE_SIZE / 2,
            top: (trackHeight - HANDLE_SIZE) / 2,
            backgroundColor: c.accent,
            borderColor: c.surface,
          },
          handleStyle,
        ]}
      />
    </Animated.View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    container: {
      position: 'absolute',
      left: 0,
      top: 0,
    },
    captionWrap: {
      position: 'absolute',
      left: 0,
      right: 0,
      // Sit just above the track line, centered between the far-left/right axis
      // date labels (which are edge-aligned), so nothing collides.
      bottom: '100%',
      alignItems: 'center',
      paddingBottom: Spacing.xs,
    },
    captionPill: {
      maxWidth: '92%',
      paddingHorizontal: Spacing.md,
      paddingVertical: 6,
      borderRadius: Radius.pill,
      backgroundColor: withAlpha(c.surface, 0.92),
      borderWidth: 1,
      borderColor: c.borderStrong,
      shadowColor: '#000',
      shadowOpacity: 0.12,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 2 },
    },
    captionPillDark: {
      backgroundColor: withAlpha(c.surface, 0.7),
    },
    captionText: {
      fontSize: 12,
      lineHeight: 16,
      textAlign: 'center',
      color: c.inkSecondary,
    },
    handle: {
      position: 'absolute',
      left: 0,
      borderWidth: 3,
      shadowColor: '#000',
      shadowOpacity: 0.18,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: 2 },
    },
  });
