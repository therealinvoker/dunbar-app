import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import { nextTourIndex, SETTINGS_TOUR_STEPS, type SettingsTourStep } from '@/lib/circles-tour';

type Props = {
  /**
   * Fired on mount and on every step change with the active step. The Settings
   * screen uses it to scroll the relevant section into view and highlight it.
   */
  onStep: (step: SettingsTourStep) => void;
  /**
   * Fired when the walkthrough reaches its last step ("Done"). Hands off to the
   * Circles finale — it does NOT persist the completion flag; the finale card
   * does that on its own dismissal.
   */
  onComplete: () => void;
  /** Skip the whole tour now: persist the completion flag and dismiss. */
  onSkip: () => void;
};

/**
 * The second half of the first-run guided tour, running on the Settings screen.
 * Steps through every setting one-by-one (title + one-line description) with a
 * bottom narration card; the Settings screen scrolls to and highlights the
 * matching section on each step. Skippable, with Back/Next. Reaching the last
 * step hands off to the Circles finale (`onComplete`); Skip completes the tour
 * outright (`onSkip`).
 */
export function SettingsTour({ onStep, onComplete, onSkip }: Props) {
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();

  const steps = SETTINGS_TOUR_STEPS;
  const [stepIdx, setStepIdx] = useState(0);
  const step = steps[stepIdx]!;
  const isLast = stepIdx === steps.length - 1;

  const cardOpacity = useSharedValue(0);

  useEffect(() => {
    cardOpacity.value = withTiming(1, { duration: 240 });
    onStep(steps[stepIdx]!);
    // Only re-run when the step index changes; `onStep` identity is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepIdx]);

  const goNext = useCallback(() => {
    if (stepIdx >= steps.length - 1) {
      onComplete();
      return;
    }
    setStepIdx((i) => nextTourIndex(i, steps.length));
  }, [stepIdx, steps.length, onComplete]);

  const goBack = useCallback(() => {
    setStepIdx((i) => Math.max(0, i - 1));
  }, []);

  const cardStyle = useAnimatedStyle(() => ({ opacity: cardOpacity.value }));
  const counter = useMemo(() => `${stepIdx + 1} of ${steps.length}`, [stepIdx, steps.length]);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <Pressable
        onPress={onSkip}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel="Skip the tour"
        style={[styles.skip, { top: insets.top + Spacing.sm }]}>
        <Body style={styles.skipText}>Skip</Body>
      </Pressable>

      <Animated.View style={[styles.card, cardStyle]} pointerEvents="auto">
        <View style={styles.headerRow}>
          <Eyebrow style={styles.eyebrow}>Settings tour</Eyebrow>
          <Muted style={styles.counter}>{counter}</Muted>
        </View>
        <Title style={styles.title}>{step.title}</Title>
        <Body style={styles.body}>{step.body}</Body>
        <View style={styles.actions}>
          {stepIdx > 0 ? (
            <Pressable
              onPress={goBack}
              accessibilityRole="button"
              accessibilityLabel="Previous setting"
              style={styles.secondaryBtn}>
              <Body style={styles.secondaryText}>Back</Body>
            </Pressable>
          ) : (
            <View />
          )}
          <Pressable
            onPress={goNext}
            accessibilityRole="button"
            accessibilityLabel={isLast ? 'Finish the tour' : 'Next setting'}
            style={styles.primaryBtn}>
            <Body style={styles.primaryText}>{isLast ? 'Done' : 'Next'}</Body>
          </Pressable>
        </View>
      </Animated.View>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    skip: {
      position: 'absolute',
      right: Spacing.lg,
      paddingVertical: 6,
      paddingHorizontal: 12,
      borderRadius: Radius.pill,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.borderStrong,
      zIndex: 2,
    },
    skipText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.muted,
    },
    card: {
      position: 'absolute',
      left: Spacing.lg,
      right: Spacing.lg,
      bottom: Spacing.lg,
      backgroundColor: c.surface,
      borderRadius: Radius.lg,
      borderWidth: 1,
      borderColor: c.border,
      padding: Spacing.lg,
      gap: 8,
      shadowColor: '#000',
      shadowOpacity: 0.14,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 8 },
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    eyebrow: {
      color: c.accent,
    },
    counter: {
      fontSize: 12,
    },
    title: {
      fontSize: 19,
    },
    body: {
      fontSize: 14,
      lineHeight: 20,
    },
    actions: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: 6,
    },
    secondaryBtn: {
      paddingVertical: 10,
      paddingHorizontal: 18,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    secondaryText: {
      color: c.inkSecondary,
      fontWeight: '600',
      fontSize: 14,
    },
    primaryBtn: {
      paddingVertical: 10,
      paddingHorizontal: 22,
      borderRadius: Radius.pill,
      backgroundColor: c.accent,
    },
    primaryText: {
      color: c.white,
      fontWeight: '700',
      fontSize: 14,
    },
  });
