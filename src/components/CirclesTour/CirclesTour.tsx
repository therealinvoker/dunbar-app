import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Body, Eyebrow, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useCircleMap, useThemedStyles } from '@/hooks/use-theme';
import {
  buildTourSteps,
  circleTourPageIndex,
  nextTourIndex,
  type TourStep,
} from '@/lib/circles-tour';

/** Dwell (ms) on the very first auto stop — a beat longer so Inner reads. */
const FIRST_DWELL_MS = 1600;
/** Dwell (ms) on each subsequent auto stop as the pager glides outward. */
const AUTO_DWELL_MS = 1200;

type Props = {
  /** Live visible page order (closest → most distant), located by key. */
  order: readonly string[];
  /** Drive the parent pager to a page index (owns the shared values). */
  animateToPage: (index: number) => void;
  /** React mirror of the live active page — used to detect the manual swipe. */
  activePageIdx: number;
  /** Monotonic counter bumped on each real contact move/delete commit. */
  moveCount: number;
  /** Monotonic counter bumped on each Undo of a move/delete. */
  undoCount: number;
  /** Mark the tour done (persist the flag) and dismiss the overlay. */
  onFinish: () => void;
};

const AUTO_COPY: Record<string, string> = {
  inner: 'The few people who matter most. Keep this circle small.',
  close: 'People you want to stay close with and check in on often.',
  friends: 'Your wider group of real friends.',
  acquaintances: 'People you know, but only lightly.',
};

/**
 * First-run guided tour overlaid on the Circles screen. Auto-animates the pager
 * out through the closeness rings, hands off the final swipe to the user, then
 * teaches the contact-card gestures on the (populated) Network circle with a
 * real, undoable move. Skippable at every step. Rendered as an in-tree absolute
 * layer (not a Modal) so interactive steps let touches reach the pager/cards.
 */
export function CirclesTour({
  order,
  animateToPage,
  activePageIdx,
  moveCount,
  undoCount,
  onFinish,
}: Props) {
  const styles = useThemedStyles(makeStyles);
  const circleMap = useCircleMap();
  const insets = useSafeAreaInsets();

  const steps = useMemo(() => buildTourSteps(order), [order]);
  const [stepIdx, setStepIdx] = useState(0);
  const step: TourStep | undefined = steps[stepIdx];

  const advance = useCallback(() => {
    setStepIdx((i) => nextTourIndex(i, steps.length));
  }, [steps.length]);

  // Baselines captured when the practice step begins, so a swipe/undo the user
  // did earlier can't pre-satisfy it. Held in state (not a ref) so the derived
  // "did it" copy is a legitimate render input.
  const [practiceBaseline, setPracticeBaseline] = useState<{ move: number; undo: number } | null>(
    null,
  );

  // Entrance fade for the narration card, replayed on each step change.
  const cardOpacity = useSharedValue(0);
  // Gentle horizontal nudge for the demo coach-mark arrow.
  const arrowShift = useSharedValue(0);

  // Step-entry side effects: frame the right page, arm auto-advance, and capture
  // practice baselines. Keyed on the step index so it runs once per step.
  useEffect(() => {
    if (!step) return;
    cardOpacity.value = withTiming(1, { duration: 260 });

    if (step.kind === 'auto') {
      const idx = circleTourPageIndex(order, step.key);
      if (idx >= 0) animateToPage(idx);
      const dwell = stepIdx === 0 ? FIRST_DWELL_MS : AUTO_DWELL_MS;
      const t = setTimeout(advance, dwell);
      return () => clearTimeout(t);
    }

    if (step.kind === 'demo') {
      // Guarantee we're framing the terminal page before teaching gestures.
      const idx = circleTourPageIndex(order, step.key);
      if (idx >= 0) animateToPage(idx);
      arrowShift.value = withRepeat(
        withSequence(
          withTiming(10, { duration: 520, easing: Easing.inOut(Easing.quad) }),
          withTiming(-10, { duration: 520, easing: Easing.inOut(Easing.quad) }),
        ),
        -1,
        true,
      );
      return;
    }

    if (step.kind === 'practice') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- capture the move/undo baselines at the moment the practice step begins
      setPracticeBaseline({ move: moveCount, undo: undoCount });
    }
    return;
    // moveCount / undoCount are intentionally read only at entry (baselines).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepIdx]);

  // Manual swipe detection: advance once the user reaches the awaited page.
  useEffect(() => {
    if (step?.kind !== 'await-page') return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- advance the tour once the user's swipe reaches the awaited page
    if (activePageIdx === circleTourPageIndex(order, step.key)) advance();
  }, [activePageIdx, step, order, advance]);

  const movedDuringPractice =
    step?.kind === 'practice' && practiceBaseline !== null && moveCount > practiceBaseline.move;
  const undoneDuringPractice =
    step?.kind === 'practice' && practiceBaseline !== null && undoCount > practiceBaseline.undo;

  const cardStyle = useAnimatedStyle(() => ({ opacity: cardOpacity.value }));
  const arrowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: arrowShift.value }] }));

  if (!step) return null;

  const blocking = step.kind === 'auto' || step.kind === 'demo' || step.kind === 'wrapup';
  const labelFor = (key: string) => circleMap[key]?.label ?? key;

  let eyebrow = 'Guided tour';
  let title = '';
  let body = '';
  let primaryLabel: string | null = null;
  let onPrimary: (() => void) | null = null;

  switch (step.kind) {
    case 'auto':
      title = labelFor(step.key);
      body = AUTO_COPY[step.key] ?? `${labelFor(step.key)} — one of your circles.`;
      break;
    case 'await-page':
      eyebrow = 'Your turn';
      title = 'Swipe to your Network';
      body = `Swipe left to reach your ${labelFor(step.key)} — everyone else you've imported.`;
      break;
    case 'demo':
      title = 'Sort with a swipe';
      body =
        'Swipe a card left to move someone one circle closer, or right to move them one farther. Here on Network, swiping right removes a contact. Either way an Undo appears — tap it or swipe it away.';
      primaryLabel = 'Let me try';
      onPrimary = advance;
      break;
    case 'practice':
      eyebrow = 'Your turn';
      if (movedDuringPractice) {
        title = undoneDuringPractice ? 'Nicely undone' : 'That worked';
        body = undoneDuringPractice
          ? "You moved someone and put them right back — that's the whole loop."
          : 'That was a real move. Tap Undo on the strip to put them back, or keep going.';
        primaryLabel = 'Continue';
        onPrimary = advance;
      } else {
        title = 'Try it yourself';
        body = 'Swipe any card left or right. Nothing is permanent — an Undo always appears.';
      }
      break;
    case 'wrapup':
      eyebrow = "You're set";
      title = 'Your circles, sorted';
      body =
        "We've already sorted your people into circles based on who you're closest to. Connecting more sources — Gmail, Google Calendar, Messages — sharpens the guesses. Anytime, you can customize circles in Settings → Manage circles, and tidy contacts in Settings → Clean up contacts.";
      primaryLabel = 'Got it';
      onPrimary = onFinish;
      break;
  }

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {blocking ? (
        // Swallow stray taps during auto / demo / wrap-up so the user can't
        // desync the pager mid-animation. Interactive steps skip the scrim so
        // touches reach the pager and cards below.
        <Pressable
          style={styles.scrim}
          onPress={() => {}}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        />
      ) : null}

      {step.kind === 'demo' ? (
        <View style={[styles.coachMark, { top: insets.top + 120 }]} pointerEvents="none">
          <Animated.View style={[styles.coachArrow, arrowStyle]}>
            <Body style={styles.coachArrowText}>{'\u2194'}</Body>
          </Animated.View>
        </View>
      ) : null}

      <Pressable
        onPress={onFinish}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel="Skip the tour"
        style={[styles.skip, { top: insets.top + Spacing.sm }]}>
        <Body style={styles.skipText}>Skip</Body>
      </Pressable>

      <Animated.View style={[styles.card, cardStyle]} pointerEvents="auto">
        <Eyebrow style={styles.eyebrow}>{eyebrow}</Eyebrow>
        <Title style={styles.title}>{title}</Title>
        <Body style={styles.body}>{body}</Body>
        {primaryLabel && onPrimary ? (
          <Pressable
            onPress={onPrimary}
            accessibilityRole="button"
            accessibilityLabel={primaryLabel}
            style={styles.primaryBtn}>
            <Body style={styles.primaryText}>{primaryLabel}</Body>
          </Pressable>
        ) : null}
      </Animated.View>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    scrim: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(0,0,0,0.28)',
    },
    skip: {
      position: 'absolute',
      right: Spacing.lg,
      paddingVertical: 6,
      paddingHorizontal: 12,
      borderRadius: Radius.pill,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.borderStrong,
    },
    skipText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.muted,
    },
    coachMark: {
      position: 'absolute',
      left: 0,
      right: 0,
      alignItems: 'center',
    },
    coachArrow: {
      width: 44,
      height: 44,
      borderRadius: Radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.accent,
      shadowColor: '#000',
      shadowOpacity: 0.18,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 3 },
    },
    coachArrowText: {
      color: c.white,
      fontSize: 22,
      fontWeight: '700',
      lineHeight: 26,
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
      shadowOpacity: 0.12,
      shadowRadius: 16,
      shadowOffset: { width: 0, height: 6 },
    },
    eyebrow: {
      color: c.accent,
    },
    title: {
      fontSize: 19,
    },
    body: {
      fontSize: 14,
      lineHeight: 20,
    },
    primaryBtn: {
      alignSelf: 'flex-start',
      marginTop: 6,
      paddingVertical: 10,
      paddingHorizontal: 20,
      borderRadius: Radius.pill,
      backgroundColor: c.accent,
    },
    primaryText: {
      color: c.white,
      fontWeight: '700',
      fontSize: 14,
    },
  });
