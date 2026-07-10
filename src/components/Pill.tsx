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

export function Pill({ label, tone = 'neutral', color, style }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const t = tones(c, useIsDark())[tone];
  const bg = color ?? t.bg;
  const fg = color ? c.white : t.fg;
  return (
    <View style={[styles.pill, { backgroundColor: bg }, style]}>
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
    label: {
      fontSize: 11.5,
      fontWeight: '600',
    },
  });
