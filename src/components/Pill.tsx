import { StyleSheet, Text, View, type ViewStyle } from 'react-native';

import { type Palette, Radius } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

type Props = {
  label: string;
  tone?: 'warm' | 'calm' | 'neutral' | 'accent';
  style?: ViewStyle;
};

const tones = (c: Palette) =>
  ({
    warm: { bg: c.accentWash, fg: c.accent },
    calm: { bg: c.surfaceAlt, fg: c.sageInk },
    neutral: { bg: c.surfaceAlt, fg: c.muted },
    accent: { bg: c.accent, fg: c.white },
  }) as const;

export function Pill({ label, tone = 'neutral', style }: Props) {
  const styles = useThemedStyles(makeStyles);
  const t = tones(useColors())[tone];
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
