import { Pressable, StyleSheet, View } from 'react-native';

import { type Palette, Radius } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

type Props = {
  value: boolean;
  onValueChange: (next: boolean) => void;
  /** Announced label for screen readers (the row's meaning). */
  accessibilityLabel: string;
  disabled?: boolean;
};

/**
 * A small, accessible on/off switch. Exposes `accessibilityRole="switch"` plus a
 * `checked`/`disabled` state so assistive tech (and tests) can read and toggle
 * it directly. Styling follows the theme accent when on, a neutral track when
 * off.
 */
export function Toggle({ value, onValueChange, accessibilityLabel, disabled = false }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  return (
    <Pressable
      onPress={() => onValueChange(!value)}
      disabled={disabled}
      hitSlop={8}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
      style={[
        styles.track,
        { backgroundColor: value ? c.accent : c.borderStrong },
        disabled && styles.disabled,
      ]}>
      <View style={[styles.knob, value ? styles.knobOn : styles.knobOff]} />
    </Pressable>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    track: {
      width: 46,
      height: 28,
      borderRadius: Radius.pill,
      justifyContent: 'center',
      padding: 3,
    },
    disabled: {
      opacity: 0.5,
    },
    knob: {
      width: 22,
      height: 22,
      borderRadius: Radius.pill,
      backgroundColor: c.white,
    },
    knobOn: {
      alignSelf: 'flex-end',
    },
    knobOff: {
      alignSelf: 'flex-start',
    },
  });
