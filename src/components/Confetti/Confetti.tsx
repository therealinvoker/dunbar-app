import { useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';

/**
 * On-brand fallback ring colors (Bright theme: inner → network) used when a
 * caller doesn't pass theme-resolved colors. Real usage in the tour passes the
 * live circle colors so the burst tracks the active named theme.
 */
export const RING_CONFETTI_COLORS = [
  '#E23B3B',
  '#E8842B',
  '#3E9B54',
  '#1FA6A0',
  '#2F6FE0',
] as const;

const PIECE_COUNT = 32;
const MIN_DURATION_MS = 1500;
const MAX_DURATION_MS = 2500;
const MAX_STAGGER_MS = 420;

export type ConfettiPieceConfig = {
  startX: number;
  startY: number;
  driftX: number;
  fall: number;
  spin: number;
  size: number;
  round: boolean;
  color: string;
  delay: number;
  duration: number;
};

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

/**
 * Build a fixed-count set of piece configs for one burst: each starts near the
 * top-center and gets randomized horizontal drift, fall distance, spin, size,
 * shape, color, stagger, and duration. Count is deterministic; motion is not.
 */
export function buildConfettiPieces(
  count: number,
  width: number,
  height: number,
  colors: readonly string[],
): ConfettiPieceConfig[] {
  const centerX = width / 2;
  const spread = width * 0.28;
  const palette = colors.length > 0 ? colors : RING_CONFETTI_COLORS;
  return Array.from({ length: count }, (_, i) => ({
    startX: centerX + rand(-spread, spread),
    startY: rand(-16, height * 0.12),
    driftX: rand(-width * 0.32, width * 0.32),
    fall: rand(height * 0.7, height * 1.05),
    spin: rand(-720, 720),
    size: rand(7, 13),
    round: i % 2 === 0,
    color: palette[i % palette.length],
    delay: rand(0, MAX_STAGGER_MS),
    duration: rand(MIN_DURATION_MS, MAX_DURATION_MS),
  }));
}

/**
 * A single confetti piece. Owns its own shared value (kept local to satisfy the
 * Reanimated immutability lint) and animates a 0→1 progress once on mount,
 * deriving drift/fall/spin/fade on the UI thread — no per-frame React renders.
 */
function ConfettiPiece({ piece }: { piece: ConfettiPieceConfig }) {
  const progress = useSharedValue(0);

  useEffect(() => {
    progress.value = withDelay(
      piece.delay,
      withTiming(1, { duration: piece.duration, easing: Easing.out(Easing.quad) }),
    );
  }, [piece, progress]);

  const style = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.1, 0.72, 1], [0, 1, 1, 0]),
    transform: [
      { translateX: piece.driftX * progress.value },
      { translateY: piece.fall * progress.value },
      { rotate: `${piece.spin * progress.value}deg` },
    ],
  }));

  return (
    <Animated.View
      style={[
        {
          position: 'absolute',
          left: piece.startX,
          top: piece.startY,
          width: piece.size,
          height: piece.size,
          borderRadius: piece.round ? piece.size / 2 : 1.5,
          backgroundColor: piece.color,
        },
        style,
      ]}
    />
  );
}

type Props = {
  /** Number of pieces in the burst. */
  count?: number;
  /** Theme-resolved colors to draw from; falls back to the brand ring colors. */
  colors?: readonly string[];
};

/**
 * A one-shot celebratory confetti burst. Purely decorative: fills its parent,
 * never blocks touches (`pointerEvents="none"`), and plays a single staggered
 * burst on mount. Skipped entirely when the OS "reduce motion" setting is on.
 */
export function Confetti({ count = PIECE_COUNT, colors = RING_CONFETTI_COLORS }: Props) {
  const { width, height } = useWindowDimensions();
  const [play, setPlay] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduced) => {
      if (!cancelled && !reduced) setPlay(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const pieces = useMemo(
    () => buildConfettiPieces(count, width, height, colors),
    [count, width, height, colors],
  );

  if (!play) return null;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {pieces.map((piece, i) => (
        <ConfettiPiece key={i} piece={piece} />
      ))}
    </View>
  );
}
