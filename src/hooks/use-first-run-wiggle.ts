import { useEffect, useRef } from 'react';
import { AccessibilityInfo } from 'react-native';
import {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import { useFirstRunHints } from '@/hooks/use-onboarding-hints';

/**
 * A subtle "tap me" wiggle for first-run hints: a gentle, damped horizontal
 * nudge on `translateX`, matching the Circles screen's swipe hints in
 * style/spirit. Small amplitude and ~430ms total — a hint, not a bounce. The
 * shared value rests at 0, so the transform composes cleanly and never shifts
 * the button's resting position or blocks taps.
 */
const WIGGLE_AMP = 8;
/** Let the screen/sheet finish presenting before the nudge plays. */
const WIGGLE_DELAY_MS = 320;

/**
 * Drives a one-shot first-run wiggle for a single control and returns the
 * animated style to spread onto its `Animated.View` wrapper. The nudge plays at
 * most once per mount, only while inside the first-run window
 * (`useFirstRunHints()` — the first 10 launches), and is skipped entirely when
 * the OS "reduce motion" setting is on. A fresh mount on a later launch replays
 * it until the window closes for good. Runs entirely on the UI thread via the
 * shared value, so it never triggers a React re-render — the returned style is
 * referentially stable, so wrapping a memoized button in it is free.
 */
export function useFirstRunWiggle() {
  const tx = useSharedValue(0);
  const firstRun = useFirstRunHints();
  // Guard so the hint fires at most once per mount even as the host re-renders.
  const startedRef = useRef(false);

  useEffect(() => {
    if (startedRef.current || !firstRun) return;
    startedRef.current = true;

    let cancelled = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduced) => {
      if (cancelled || reduced) return;
      tx.value = withDelay(
        WIGGLE_DELAY_MS,
        withSequence(
          withTiming(-WIGGLE_AMP, { duration: 90 }),
          withTiming(WIGGLE_AMP * 0.72, { duration: 110 }),
          withTiming(-WIGGLE_AMP * 0.4, { duration: 100 }),
          withTiming(0, { duration: 130 }),
        ),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [firstRun, tx]);

  return useAnimatedStyle(() => ({ transform: [{ translateX: tx.value }] }));
}
