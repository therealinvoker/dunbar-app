import Svg, { Circle, Line } from 'react-native-svg';

import { LightColors } from '@/constants/theme';

type SlidersIconProps = {
  /** Rendered edge size in px (square). Defaults to 18 to sit inside a compact icon button. */
  size?: number;
  /** Stroke color for the tracks and knobs. Defaults to the `muted` token. */
  color?: string;
  /**
   * Fill punched into each knob so the track doesn't read through it. Should be
   * whatever the icon is sitting ON, not the page background — the same trick
   * `TabBar`'s settings glyph uses.
   */
  background?: string;
};

/**
 * Three horizontal faders with offset knobs — the "adjust these settings"
 * idiom, and what people generally mean when they point at a control like this
 * and call it a filter.
 *
 * Deliberately the same visual family as `TabBar`'s settings glyph (tracks with
 * knobs on them), because this opens a slice of Settings: the Reach-out rhythm
 * editor. Three tracks rather than that glyph's two so the two never read as the
 * same control in the same app.
 *
 * Rendered via `react-native-svg` so it is identical on native and desktop web —
 * the app's own icon convention (cf. `BellIcon`, `BrandLogo`, the `TabBar`
 * glyphs); there is no icon library to draw from. Purely decorative: it carries
 * no accessibility label of its own, so the button wrapping it owns the
 * accessible name.
 */
export function SlidersIcon({
  size = 18,
  color = LightColors.muted,
  background = LightColors.surface,
}: SlidersIconProps) {
  const track = (y: number) => (
    <Line x1={3} y1={y} x2={21} y2={y} stroke={color} strokeWidth={1.9} strokeLinecap="round" />
  );
  const knob = (cx: number, cy: number) => (
    <Circle cx={cx} cy={cy} r={2.3} fill={background} stroke={color} strokeWidth={1.9} />
  );
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {track(6)}
      {knob(15, 6)}
      {track(12)}
      {knob(8, 12)}
      {track(18)}
      {knob(17, 18)}
    </Svg>
  );
}
