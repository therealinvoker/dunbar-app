import { StyleSheet, Text, View, type ViewStyle } from 'react-native';

import { type Palette, Radius } from '@/constants/theme';
import { useColors, useIsDark, useThemedStyles } from '@/hooks/use-theme';

type Props = {
  label: string;
  tone?: 'warm' | 'calm' | 'neutral' | 'accent';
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

export function Pill({ label, tone = 'neutral', style }: Props) {
  const styles = useThemedStyles(makeStyles);
  const t = tones(useColors(), useIsDark())[tone];
  return (
    <View style={[styles.pill, { backgroundColor: t.bg }, style]}>
      <Text style={[styles.label, { color: t.fg }]}>{label}</Text>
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
