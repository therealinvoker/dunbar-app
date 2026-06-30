import { View } from 'react-native';
import Svg, { Circle, G, Text as SvgText } from 'react-native-svg';

import { Fonts } from '@/constants/theme';
import { useColors } from '@/hooks/use-theme';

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
                stroke={ring.color ?? c.faintest}
                strokeWidth={strokeWidth}
                fill="none"
                opacity={opacity}
              />
              <SvgText
                x={cx}
                y={labelY}
                fill={ring.color ?? c.faint}
                fontSize={12}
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
          fontFamily={Fonts.serif}
          textAnchor="middle">
          {centerLabel}
        </SvgText>
      </Svg>
    </View>
  );
}
