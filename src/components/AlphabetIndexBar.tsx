import { memo, useCallback, useMemo, useRef, useState } from 'react';
import {
  type LayoutChangeEvent,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  Gesture,
  GestureDetector,
  type GestureType,
} from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useColors, useIsDark, useThemedStyles } from '@/hooks/use-theme';
import { withAlpha } from '@/lib/circles';
import { selectionAsync } from '@/lib/haptics';
import { ALPHABET } from '@/lib/section-index';

type Props = {
  /** Section letters actually present in the list; absent ones render dimmed. */
  letters: string[];
  /** The active circle's ring color, used to highlight the current letter. */
  activeColor: string;
  /** Fired (throttled to letter changes) as a letter is tapped or scrubbed to. */
  onSelectLetter: (letter: string) => void;
  /**
   * The pager pan ref — the bar's vertical scrub blocks it so scrubbing wins
   * over paging on the right edge (horizontal swipes elsewhere still page).
   */
  pagerRef: React.MutableRefObject<GestureType | undefined>;
};

/**
 * iOS-Contacts-style right-edge A–Z + `#` index bar. Tap or drag-scrub a letter
 * to jump the list to that section; a magnified center bubble mirrors the
 * current letter during a scrub. The letter column measures its own height to
 * map finger-Y → letter index; each letter is also an accessible button.
 */
export const AlphabetIndexBar = memo(function AlphabetIndexBar({
  letters,
  activeColor,
  onSelectLetter,
  pagerRef,
}: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const isDark = useIsDark();

  const present = useMemo(() => new Set(letters), [letters]);
  const lastIndexRef = useRef(-1);
  const [bubbleLetter, setBubbleLetter] = useState('');
  const bubbleProgress = useSharedValue(0);
  // Written on layout (JS), read per-frame by the scrub worklet (UI thread).
  const barHeight = useSharedValue(0);
  // UI-thread copy of the letter-change throttle, so a scrub only hops to the
  // JS thread when the finger actually crosses into a new letter (~5/s) rather
  // than on every pan frame (~60-120/s) with most hops discarded on arrival.
  const lastIndexSV = useSharedValue(-1);

  const onLayout = useCallback(
    (e: LayoutChangeEvent) => {
      barHeight.value = e.nativeEvent.layout.height;
    },
    [barHeight],
  );

  // Throttle to letter changes: only the first crossing into a new index fires
  // the callback, the haptic tick, and the bubble update. (The ref check also
  // dedupes a tap immediately followed by a scrub of the same letter.)
  const selectIndex = useCallback(
    (index: number) => {
      const clamped = Math.max(0, Math.min(ALPHABET.length - 1, index));
      if (clamped === lastIndexRef.current) return;
      lastIndexRef.current = clamped;
      const letter = ALPHABET[clamped]!;
      setBubbleLetter(letter);
      selectionAsync();
      onSelectLetter(letter);
    },
    [onSelectLetter],
  );

  const selectLetter = useCallback(
    (letter: string) => {
      selectIndex(ALPHABET.indexOf(letter));
    },
    [selectIndex],
  );

  const endScrub = useCallback(() => {
    lastIndexRef.current = -1;
  }, []);

  // Map finger-Y → letter index and throttle ON THE UI THREAD; only a genuine
  // letter change crosses to JS.
  const scrubTo = useCallback(
    (y: number) => {
      'worklet';
      const h = barHeight.value;
      if (h <= 0) return;
      const idx = Math.max(0, Math.min(ALPHABET.length - 1, Math.floor((y / h) * ALPHABET.length)));
      if (idx === lastIndexSV.value) return;
      lastIndexSV.value = idx;
      runOnJS(selectIndex)(idx);
    },
    [barHeight, lastIndexSV, selectIndex],
  );

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .blocksExternalGesture(pagerRef)
        .activeOffsetY([-6, 6])
        .onBegin((e) => {
          bubbleProgress.value = withTiming(1, { duration: 90 });
          scrubTo(e.y);
        })
        .onUpdate((e) => {
          scrubTo(e.y);
        })
        .onFinalize(() => {
          bubbleProgress.value = withTiming(0, { duration: 160 });
          lastIndexSV.value = -1;
          runOnJS(endScrub)();
        }),
    [pagerRef, bubbleProgress, scrubTo, lastIndexSV, endScrub],
  );

  const bubbleStyle = useAnimatedStyle(() => ({
    opacity: bubbleProgress.value,
    transform: [{ scale: 0.7 + bubbleProgress.value * 0.3 }],
  }));

  return (
    <View style={styles.container} pointerEvents="box-none">
      <Animated.View
        style={[styles.bubble, { backgroundColor: isDark ? c.surfaceAlt : c.surface }, bubbleStyle]}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants">
        <Text style={[styles.bubbleText, { color: activeColor }]}>{bubbleLetter}</Text>
      </Animated.View>

      <GestureDetector gesture={pan}>
        <View style={styles.column} onLayout={onLayout}>
          {ALPHABET.map((letter) => {
            const enabled = present.has(letter);
            return (
              <Pressable
                key={letter}
                onPress={() => selectLetter(letter)}
                disabled={!enabled}
                hitSlop={{ left: 8, right: 4 }}
                accessibilityRole="button"
                accessibilityState={{ disabled: !enabled }}
                accessibilityLabel={`Jump to ${letter === '#' ? 'number' : letter}`}
                style={styles.letterHit}>
                <Text
                  style={[
                    styles.letter,
                    { color: enabled ? withAlpha(activeColor, isDark ? 0.95 : 0.85) : c.faintest },
                  ]}>
                  {letter}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </GestureDetector>
    </View>
  );
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    // Overlays the right edge of the active page; only the letter column and the
    // bubble catch touches (the wrapper is box-none so the list scrolls through).
    container: {
      position: 'absolute',
      top: 0,
      bottom: 0,
      right: 0,
      justifyContent: 'center',
      alignItems: 'flex-end',
      zIndex: 6,
    },
    column: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: Spacing.sm,
      paddingHorizontal: 3,
      marginRight: 2,
    },
    letterHit: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 0.5,
    },
    letter: {
      fontSize: 11,
      fontWeight: '700',
      lineHeight: 13,
      textAlign: 'center',
      width: 16,
    },
    // Magnified current-letter bubble, centered vertically and nudged left of
    // the bar so the scrubbing finger doesn't cover it.
    bubble: {
      position: 'absolute',
      right: 34,
      width: 72,
      height: 72,
      borderRadius: Radius.xl,
      alignItems: 'center',
      justifyContent: 'center',
      shadowColor: '#000',
      shadowOpacity: 0.18,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 6,
    },
    bubbleText: {
      fontSize: 40,
      fontWeight: '800',
      textAlign: 'center',
    },
  });
