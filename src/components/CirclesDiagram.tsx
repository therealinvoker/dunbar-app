import { View } from 'react-native';
import Animated, { type SharedValue, useAnimatedProps } from 'react-native-reanimated';
import Svg, { Circle, G, Text as SvgText } from 'react-native-svg';

import { Fonts, type RingEmphasisLevel } from '@/constants/theme';
import { useColors, useRingEmphasis } from '@/hooks/use-theme';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
// The emphasis (opacity) rides on the group so a ring and its label recede
// together; only the stroke weight is animated on the circle itself.
const AnimatedG = Animated.createAnimatedComponent(G);

export type Ring = {
  label: string;
  /** outer radius as a fraction of the max radius (0..1) */
  r: number;
  color?: string;
  /**
   * The circle KEY this ring represents. When present it — not the ring's
   * position — is what `activeKeySV` matches against, so a ring list whose
   * order or membership differs from the pager's pages can never light a
   * neighbouring circle's ring.
   */
  circleKey?: string;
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
   * UI-thread driver for the active ring, BY KEY: a shared value holding the
   * circle KEY to emphasise (`null`, or any key that matches no ring, dims every
   * ring). When provided, the highlight tracks this value on the UI thread — so a
   * swipe-driven pager can move it every frame without triggering a React
   * re-render — and takes precedence over `activeIndex`.
   *
   * Resolving by key (not by an index into `rings`) is deliberate: the pager's
   * page order and the ring list can legitimately differ — the intake "New"
   * page has no ring, and reordering during a sync shifts every page — so an
   * index would light whichever ring happens to sit at that slot in the OTHER
   * list. A key can only ever match its own ring.
   */
  activeKeySV?: SharedValue<string | null>;
};

/**
 * Concentric "Dunbar circles" diagram. Rings are drawn outer -> inner (the
 * `rings` prop is expected outermost-first) with a filled accent "You" node at
 * the center. Labels sit near the top of each ring.
 *
 * Emphasis contract when highlighting is on (`activeIndex`/`activeKeySV`):
 * the focused ring is fully lit and thick, every other ring stays drawn but
 * deeply recessive, and the center node is always fully lit whichever ring is
 * focused. All three levels come from the theme (`useRingEmphasis`) so they
 * hold in both the Earthtone and Bright palettes, light and dark.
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
  activeKeySV,
}: Props) {
  const c = useColors();
  const emphasis = useRingEmphasis();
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
          // thread (bright + thick), the rest recede — no React re-render. The
          // match is BY KEY, so the ring lit is always the one for the circle
          // whose key the pager reports — never a neighbour that shares its slot.
          if (activeKeySV) {
            return (
              <ActiveRing
                key={`${ring.label}-${i}`}
                circleKey={ring.circleKey}
                activeKeySV={activeKeySV}
                active={emphasis.active}
                inactive={emphasis.inactive}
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
          const level = highlighting ? (isActive ? emphasis.active : emphasis.inactive) : emphasis.uniform;
          return (
            <G key={`${ring.label}-${i}`} opacity={level.opacity}>
              <Circle
                cx={cx}
                cy={cy}
                r={r}
                stroke={stroke}
                strokeWidth={level.strokeWidth}
                fill="none"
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

        {/* The center node never follows the active index: it is the diagram's
            anchor, so it stays fully lit on every page. In the header bullseye
            — anchored to the header's bottom-left corner so only its top-right
            quarter shows — this disc IS the always-lit innermost quarter. */}
        <Circle cx={cx} cy={cy} r={centerR} fill={c.accent} opacity={emphasis.centerOpacity} />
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
 * A single ring whose emphasis follows `activeKeySV` on the UI thread, matched
 * BY KEY: fully lit and thick when the shared value equals this ring's
 * `circleKey`, deeply recessive otherwise (the `active`/`inactive` levels come
 * from the theme). Driving both the group opacity and the stroke weight via
 * `useAnimatedProps` lets a swipe move the highlight every frame without a React
 * re-render. A ring with no `circleKey` never lights (nothing can match it).
 */
function ActiveRing({
  circleKey,
  activeKeySV,
  active,
  inactive,
  cx,
  cy,
  r,
  stroke,
  labelFill,
  labelY,
  label,
}: {
  circleKey: string | undefined;
  activeKeySV: SharedValue<string | null>;
  active: RingEmphasisLevel;
  inactive: RingEmphasisLevel;
  cx: number;
  cy: number;
  r: number;
  stroke: string;
  labelFill: string;
  labelY: number;
  label: string;
}) {
  const groupProps = useAnimatedProps(() => ({
    opacity:
      circleKey !== undefined && activeKeySV.value === circleKey
        ? active.opacity
        : inactive.opacity,
  }));
  const circleProps = useAnimatedProps(() => ({
    strokeWidth:
      circleKey !== undefined && activeKeySV.value === circleKey
        ? active.strokeWidth
        : inactive.strokeWidth,
  }));
  return (
    <AnimatedG animatedProps={groupProps}>
      <AnimatedCircle cx={cx} cy={cy} r={r} stroke={stroke} fill="none" animatedProps={circleProps} />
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
    </AnimatedG>
  );
}
