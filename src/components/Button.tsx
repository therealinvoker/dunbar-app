import { Pressable, StyleSheet, Text, type ViewStyle } from 'react-native';

import { type Palette, Radius } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';

type Props = {
  label: string;
  onPress?: () => void;
  variant?: 'primary' | 'ghost' | 'outline';
  style?: ViewStyle;
};

export function Button({ label, onPress, variant = 'primary', style }: Props) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.base,
        variant === 'primary' && styles.primary,
        variant === 'outline' && styles.outline,
        variant === 'ghost' && styles.ghost,
        pressed && styles.pressed,
        style,
      ]}>
      <Text
        style={[
          styles.label,
          variant === 'primary' && styles.labelPrimary,
          (variant === 'outline' || variant === 'ghost') && styles.labelInk,
        ]}>
        {label}
      </Text>
    </Pressable>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    base: {
      borderRadius: Radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 14,
      paddingHorizontal: 16,
    },
    primary: {
      backgroundColor: c.accent,
    },
    outline: {
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.borderStrong,
    },
    ghost: {
      backgroundColor: 'transparent',
    },
    pressed: {
      opacity: 0.8,
    },
    label: {
      fontSize: 15,
      fontWeight: '600',
    },
    labelPrimary: {
      color: c.white,
    },
    labelInk: {
      color: c.ink,
      fontSize: 13,
    },
  });
