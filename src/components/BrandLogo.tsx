import Svg, { Path } from 'react-native-svg';

import { BRAND_MARKS, type BrandMarkName } from '@/constants/brand-logos';

type BrandLogoProps = {
  /** Which vendored mark to render (see `src/constants/brand-logos.ts`). */
  name: BrandMarkName;
  /** Rendered edge size in px (square). Defaults to 20. */
  size?: number;
  /** Fill color for the single-path mark. Defaults to white (for the colored badge treatment). */
  color?: string;
  /**
   * Accessibility label. Defaults to the mark's brand/system name so screen readers announce the
   * source instead of a bare image. Pass an empty string to hide it when a parent already labels it.
   */
  accessibilityLabel?: string;
};

/**
 * Renders a single-path brand or system logo mark (Simple Icons for real brands, generic system
 * glyphs for iMessage/Contacts — see `brand-logos.ts` for the source + trademark notes) via
 * `react-native-svg` so it works identically on native and desktop web. Tinted white by default to
 * sit on the connection rows' colored rounded-square badges. The desktop Electron panel renders the
 * SAME path geometry from vendored `.svg` files so both surfaces match.
 */
export function BrandLogo({ name, size = 20, color = '#fff', accessibilityLabel }: BrandLogoProps) {
  const mark = BRAND_MARKS[name];
  const label = accessibilityLabel ?? mark.label;
  return (
    <Svg
      width={size}
      height={size}
      viewBox={mark.viewBox}
      accessibilityRole="image"
      accessibilityLabel={label || undefined}>
      <Path d={mark.path} fill={color} />
    </Svg>
  );
}
