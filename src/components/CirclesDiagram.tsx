import { View } from 'react-native';
import Animated, { type SharedValue, useAnimatedProps } from 'react-native-reanimated';
import Svg, { Circle, G, Text as SvgText } from 'react-native-svg';

import { Fonts } from '@/constants/theme';
import { useColors } from '@/hooks/use-theme';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

export type Ring = {
  label: string;
  /** outer radius as a fraction of the max radius (0..1) */
  r: number;
  color?: string;
};

type Props = {
  size?: number;
  rings: Ring[];
  /** label for the center node */
  centerLabel?: string;
  /**
   * Place each label one ring further out (in the band toward the next-larger
   * ring) so the innermost label clears the center "You" node.
   */
  labelOutset?: boolean;
  /** Margin (px) reserved around the rings; smaller fills the box at compact sizes. */
  edgePadding?: number;
  /** Center disc radius as a fraction of the max ring radius. */
  centerRadiusFactor?: number;
  /** Font size of the center label; lower it to fit inside a small center disc. */
  centerLabelFontSize?: number;
  /**
   * Index into `rings` of the ring to emphasise (others dim). `null` dims all
   * rings (e.g. a circle with no ring). Omit entirely to disable highlighting
   * and render every ring uniformly (default / legacy behavior).
   */
  activeIndex?: number | null;
  /**
   * UI-thread driver for the active ring: a shared value holding the index into
   * `rings` to emphasise (`-1`/out-of-range dims all rings). When provided, the
   * highlight tracks this value on the UI thread — so a swipe-driven pager can
   * move it every frame without triggering a React re-render — and takes
   * precedence over `activeIndex`.
   */
  activeIndexSV?: SharedValue<number>;
};

/**
 * Concentric "Dunbar circles" diagram. Rings are drawn outer -> inner (the
 * `rings` prop is expected outermost-first) with a filled terracotta "You" node
 * at the center. Labels sit near the top of each ring.
 */
export function CirclesDiagram({
  size = 320,
  rings,
  centerLabel = 'You',
  labelOutset = false,
  edgePadding = 22,
  centerRadiusFactor = 0.16,
  centerLabelFontSize = 15,
  activeIndex,
  activeIndexSV,
}: Props) {
  const c = useColors();
  const cx = size / 2;
  const cy = size / 2;
  // Leave headroom at the top so the outermost ring's label isn't clipped.
  const maxR = size / 2 - edgePadding;
  const centerR = maxR * centerRadiusFactor;
  // Highlighting is opt-in: only when `activeIndex` is passed at all.
  const highlighting = activeIndex !== undefined;

  return (
    <View style={{ width: size, height: size }}>
      <Svg width={size} height={size}>
        {rings.map((ring, i) => {
          const r = maxR * ring.r;
          // By default the label hugs the inside-top of its own ring. With
          // `labelOutset`, seat each label just above its own ring line at 12
          // o'clock; because every ring has a different radius the labels fan
          // out evenly, and the innermost label clears the center "You" node.
          const labelY = labelOutset ? cy - r - 5 : cy - r + 14;
          const stroke = ring.color ?? c.faintest;
          const labelFill = ring.color ?? c.faint;
          // Shared-value driver wins: the active ring tracks a swipe on the UI
          // thread (bright + thick), the rest recede — no React re-render.
          if (activeIndexSV) {
            return (
              <ActiveRing
                key={`${ring.label}-${i}`}
                index={i}
                activeIndexSV={activeIndexSV}
                cx={cx}
                cy={cy}
                r={r}
                stroke={stroke}
                labelFill={labelFill}
                labelY={labelY}
                label={ring.label}
              />
            );
          }
          // When highlighting, the active ring reads bright + thick and the rest
          // recede; otherwise every ring renders uniformly (legacy behavior).
          const isActive = highlighting && i === activeIndex;
          const strokeWidth = highlighting ? (isActive ? 2.6 : 1.2) : 1.4;
          const opacity = highlighting ? (isActive ? 1 : 0.22) : 0.55;
          return (
            <G key={`${ring.label}-${i}`}>
              <Circle
                cx={cx}
                cy={cy}
                r={r}
                stroke={stroke}
                strokeWidth={strokeWidth}
                fill="none"
                opacity={opacity}
              />
              <SvgText
                x={cx}
                y={labelY}
                fill={labelFill}
                fontSize={12}
                fontFamily={Fonts.sans}
                fontWeight="600"
                textAnchor="middle">
                {ring.label}
              </SvgText>
            </G>
          );
        })}

        <Circle cx={cx} cy={cy} r={centerR} fill={c.accent} />
        <SvgText
          x={cx}
          y={cy + centerLabelFontSize / 3}
          fill={c.white}
          fontSize={centerLabelFontSize}
          fontFamily={Fonts.sans}
          textAnchor="middle">
          {centerLabel}
        </SvgText>
      </Svg>
    </View>
  );
}

/**
 * A single ring whose emphasis follows `activeIndexSV` on the UI thread: bright
 * and thick when it is the active index, dim and thin otherwise. Driving the
 * stroke via `useAnimatedProps` lets a swipe move the highlight every frame
 * without a React re-render.
 */
function ActiveRing({
  index,
  activeIndexSV,
  cx,
  cy,
  r,
  stroke,
  labelFill,
  labelY,
  label,
}: {
  index: number;
  activeIndexSV: SharedValue<number>;
  cx: number;
  cy: number;
  r: number;
  stroke: string;
  labelFill: string;
  labelY: number;
  label: string;
}) {
  const animatedProps = useAnimatedProps(() => {
    const isActive = activeIndexSV.value === index;
    return {
      strokeWidth: isActive ? 2.6 : 1.2,
      opacity: isActive ? 1 : 0.22,
    };
  });
  return (
    <G>
      <AnimatedCircle cx={cx} cy={cy} r={r} stroke={stroke} fill="none" animatedProps={animatedProps} />
      <SvgText
        x={cx}
        y={labelY}
        fill={labelFill}
        fontSize={12}
        fontFamily={Fonts.sans}
        fontWeight="600"
        textAnchor="middle">
        {label}
      </SvgText>
    </G>
  );
}
