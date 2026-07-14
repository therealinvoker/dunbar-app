import { Pressable, StyleSheet, Text, type ViewStyle } from 'react-native';

import { type Palette, Radius } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';

type Props = {
  label: string;
  onPress?: () => void;
  /** Optional secondary action bound to a long-press on the same button. */
  onLongPress?: () => void;
  variant?: 'primary' | 'ghost' | 'outline';
  /** Dims the button and blocks presses (e.g. while a gate is unmet). */
  disabled?: boolean;
  style?: ViewStyle;
};

export function Button({
  label,
  onPress,
  onLongPress,
  variant = 'primary',
  disabled = false,
  style,
}: Props) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.base,
        variant === 'primary' && styles.primary,
        variant === 'outline' && styles.outline,
        variant === 'ghost' && styles.ghost,
        pressed && styles.pressed,
        disabled && styles.disabled,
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
    disabled: {
      opacity: 0.45,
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
