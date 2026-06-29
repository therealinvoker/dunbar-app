import { StyleSheet, View, type ViewProps } from 'react-native';

import { type Palette, Radius } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';

type Props = ViewProps & { padded?: boolean };

export function Card({ style, padded = true, ...rest }: Props) {
  const styles = useThemedStyles(makeStyles);
  return <View style={[styles.card, padded && styles.padded, style]} {...rest} />;
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    card: {
      backgroundColor: c.surface,
      borderRadius: Radius.xl,
      borderWidth: 1,
      borderColor: c.border,
    },
    padded: {
      padding: 15,
    },
  });
