import { StyleSheet, Text, View, type ViewStyle } from 'react-native';

import { type Palette, Radius } from '@/constants/theme';
import { useColors, useIsDark, useThemedStyles } from '@/hooks/use-theme';

type Props = {
  label: string;
  tone?: 'warm' | 'calm' | 'neutral' | 'accent';
  /**
   * Explicit solid fill (e.g. a circle's ring color). When set it overrides the
   * `tone`: the pill is filled with this color and the label is white, so it
   * reads clearly in both light and dark mode.
   */
  color?: string;
  /**
   * Draw the pill OUTLINED instead of filled: transparent background, a 1px border and label in
   * `color` (or, with no `color`, the `tone`'s foreground). Lets a pill carry the same identifying
   * color as a filled one while staying visibly a different KIND of thing — used by the person
   * card's Circle row, where the personal circle is filled and its shared pools are outlined.
   */
  outline?: boolean;
  style?: ViewStyle;
};

const tones = (c: Palette, dark: boolean) =>
  ({
    // In dark mode the light accent wash + light accent text washes out, so use
    // a translucent accent fill with the bright accentSoft text for contrast.
    warm: dark
      ? { bg: 'rgba(224,149,112,0.22)', fg: c.accentSoft }
      : { bg: c.accentWash, fg: c.accent },
    calm: { bg: c.surfaceAlt, fg: c.sageInk },
    neutral: { bg: c.surfaceAlt, fg: dark ? c.inkSecondary : c.muted },
    accent: { bg: c.accent, fg: c.white },
  }) as const;

export function Pill({ label, tone = 'neutral', color, outline, style }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const t = tones(c, useIsDark())[tone];
  // Outlined: the identifying color moves from the fill to the border + label, so the pill still
  // names its circle without reading as the same kind of chip as a filled one.
  const edge = color ?? t.fg;
  const bg = outline ? 'transparent' : (color ?? t.bg);
  const fg = outline ? edge : color ? c.white : t.fg;
  return (
    <View
      style={[
        styles.pill,
        { backgroundColor: bg },
        outline && [styles.outlined, { borderColor: edge }],
        style,
      ]}>
      <Text style={[styles.label, { color: fg }]}>{label}</Text>
    </View>
  );
}

const makeStyles = (_c: Palette) =>
  StyleSheet.create({
    pill: {
      paddingHorizontal: 11,
      paddingVertical: 5,
      borderRadius: Radius.pill,
      alignSelf: 'flex-start',
    },
    // Compensate the border so an outlined pill keeps the exact height/width of a filled one
    // sitting beside it.
    outlined: {
      borderWidth: 1,
      paddingHorizontal: 10,
      paddingVertical: 4,
    },
    label: {
      fontSize: 11.5,
      fontWeight: '600',
    },
  });
