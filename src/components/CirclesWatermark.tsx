import { View } from 'react-native';
import Svg, { Circle, Text as SvgText } from 'react-native-svg';

import { Fonts } from '@/constants/theme';
import { useColors } from '@/hooks/use-theme';

/** Outer -> inner ring radii as a fraction of the max radius. */
const RINGS = [1, 0.72, 0.46, 0.22] as const;

type Props = {
  /** Diameter of the bullseye in px; the wordmark scales with it. */
  size?: number;
};

/**
 * Faint "Dunbar" brand watermark — a concentric bullseye above the wordmark —
 * drawn in a single subtle grey (`watermark` token: dark grey on the near-black
 * dark theme, very light grey on light) so it sits quietly behind the circle
 * pager without competing with cards.
 */
export function CirclesWatermark({ size = 240 }: Props) {
  const c = useColors();
  const tint = c.watermark;
  const cx = size / 2;
  const cy = size / 2;
  const maxR = size / 2 - 4;
  const wordSize = size * 0.16;
  // Room below the rings for the wordmark.
  const height = size + wordSize * 1.6;

  return (
    <View pointerEvents="none">
      <Svg width={size} height={height}>
        {RINGS.map((r, i) => (
          <Circle
            key={i}
            cx={cx}
            cy={cy}
            r={maxR * r}
            stroke={tint}
            strokeWidth={2.5}
            fill="none"
          />
        ))}
        <Circle cx={cx} cy={cy} r={maxR * 0.08} fill={tint} />
        <SvgText
          x={cx}
          y={size + wordSize}
          fill={tint}
          fontSize={wordSize}
          fontFamily={Fonts.serif}
          textAnchor="middle">
          Dunbar
        </SvgText>
      </Svg>
    </View>
  );
}
