import Svg, { Path } from 'react-native-svg';

import { LightColors } from '@/constants/theme';

type BellIconProps = {
  /** Rendered edge size in px (square). Defaults to 13 to sit inline with the header cadence label. */
  size?: number;
  /**
   * Fill color for the single-path bell. Defaults to the `muted` token the
   * circle-header cadence label reads in; callers tint it to the label's own
   * text color so the glyph tracks the theme.
   */
  color?: string;
};

/**
 * A themed monochrome notification bell rendered via `react-native-svg` so it
 * works identically on native and desktop web — the same custom-SVG convention
 * as the app's other icons (cf. `BrandLogo` and the `TabBar` glyphs; the app
 * ships no icon library). Purely decorative: it takes no accessibility label and
 * is not focusable, so it never adds a screen-reader node next to the cadence
 * label it prefixes. Tints via `fill` to match the label's text color, replacing
 * the old unicode emoji bell that couldn't follow the theme.
 */
export function BellIcon({ size = 13, color = LightColors.muted }: BellIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm6-6v-5c0-3.07-1.63-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5S10.5 3.17 10.5 4v.68C7.64 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z"
        fill={color}
      />
    </Svg>
  );
}
