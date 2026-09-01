import Svg, { Circle } from 'react-native-svg';

import { useColors } from '@/hooks/use-theme';

/**
 * Outer -> inner ring radii as a fraction of the max radius — the SAME concentric
 * bullseye motif as the {@link CirclesWatermark} brand mark, distilled to a compact
 * inline icon.
 */
const RINGS = [1, 0.72, 0.46, 0.22] as const;

type BullseyeGlyphProps = {
  /** Rendered edge size in px (square). Defaults to 14 to sit inline with a row subtitle. */
  size?: number;
  /**
   * Stroke/fill color for the rings + center dot. Defaults to the muted `faint`
   * subtitle token so the glyph tracks the theme and matches the rhythm-note text
   * it prefixes. Callers can tint it to any label color.
   */
  color?: string;
  /** Stable id for query hooks in tests; no accessibility node is added. */
  testID?: string;
};

/**
 * Dunbar's bullseye — the concentric-rings brand mark (see {@link CirclesWatermark})
 * rendered as a small inline icon via `react-native-svg`, so it works identically on
 * native and desktop web (the app ships no icon library; cf. {@link BellIcon}). Drawn
 * against a fixed 24-unit viewBox so the stroke widths stay proportional and read
 * cleanly at any rendered size (~14px by default). Purely decorative: it takes no
 * accessibility label and is not focusable, so it never adds a screen-reader node next
 * to the rhythm-status label it prefixes.
 */
export function BullseyeGlyph({ size = 14, color, testID }: BullseyeGlyphProps) {
  const c = useColors();
  const tint = color ?? c.faint;
  const cx = 12;
  const cy = 12;
  const maxR = 11;
  return (
    <Svg
      testID={testID}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no">
      {RINGS.map((r, i) => (
        <Circle key={i} cx={cx} cy={cy} r={maxR * r} stroke={tint} strokeWidth={1.6} fill="none" />
      ))}
      <Circle cx={cx} cy={cy} r={maxR * 0.14} fill={tint} />
    </Svg>
  );
}
