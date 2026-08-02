import Svg, { Circle, Path } from 'react-native-svg';

import { LightColors } from '@/constants/theme';

type AssistantSparkleProps = {
  /** Rendered edge size in px (square). Defaults to 15 to sit inline with a 14px CTA label. */
  size?: number;
  /**
   * Stroke/fill color for the sparkle. Defaults to the `accent` token; callers
   * tint it to the adjacent label's color so the glyph tracks the theme.
   */
  color?: string;
};

/**
 * The Assistant four-point sparkle — the SAME glyph the Dunbar-for-Mac left-rail
 * "Assistant" nav item uses (a large 4-point star + a small corner dot). Ported
 * to `react-native-svg` (same custom-SVG convention as `BellIcon` / `BrandLogo`;
 * the app ships no icon library) so the app and desktop shell read as one
 * Assistant brand mark. Purely decorative: no accessibility label and not
 * focusable, so it never adds a screen-reader node beside the label it prefixes.
 */
export function AssistantSparkle({ size = 15, color = LightColors.accent }: AssistantSparkleProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 20 20">
      <Path
        d="M10 2.2l1.8 4.1 4.1 1.8-4.1 1.8L10 14l-1.8-4.1L4.1 8.1l4.1-1.8L10 2.2z"
        fill="none"
        stroke={color}
        strokeWidth={1.5}
        strokeLinejoin="round"
      />
      <Circle cx={15.6} cy={14.6} r={1.5} fill={color} />
    </Svg>
  );
}
