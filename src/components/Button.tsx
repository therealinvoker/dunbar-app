import { Platform, Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';

import { type Palette, Radius } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';

/**
 * DESKTOP WEB ONLY. On native (phone) a footer/form CTA is meant to be
 * full-width — that's correct and left untouched. On desktop web (Expo Web in
 * the Electron shell) the window can be ~1000px+ wide, so an unconstrained
 * button stretches edge-to-edge and looks broken. Cap it to a comfortable
 * phone-column reading width and center it so every screen's Button benefits
 * without editing each screen. Sits just under the Today card column
 * (`WEB_COLUMN_MAX_WIDTH = 560`) so a lone CTA reads as a button, not a banner.
 */
export const WEB_MAX_WIDTH = 420;

type Props = {
  label: string;
  onPress?: () => void;
  /** Optional secondary action bound to a long-press on the same button. */
  onLongPress?: () => void;
  variant?: 'primary' | 'ghost' | 'outline';
  /** Dims the button and blocks presses (e.g. while a gate is unmet). */
  disabled?: boolean;
  /**
   * Render a decorative trailing right-arrow (→) after the label to signal a
   * forward/advance action. The glyph is hidden from assistive tech (the button
   * keeps `label` as its accessible name), so it reads cleanly.
   */
  trailingArrow?: boolean;
  style?: ViewStyle;
};

export function Button({
  label,
  onPress,
  onLongPress,
  variant = 'primary',
  disabled = false,
  trailingArrow = false,
  style,
}: Props) {
  const styles = useThemedStyles(makeStyles);
  const labelStyle = [
    styles.label,
    variant === 'primary' && styles.labelPrimary,
    (variant === 'outline' || variant === 'ghost') && styles.labelInk,
  ];
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      accessibilityRole="button"
      // Pin the accessible name to the label so the decorative arrow glyph is
      // never spoken; only set it when the arrow is present to leave every other
      // button's derived-from-children label untouched.
      accessibilityLabel={trailingArrow ? label : undefined}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.base,
        // Web-only: cap width + center so the CTA doesn't span the whole desktop
        // window. Native keeps its default full-width footer behavior.
        Platform.OS === 'web' && styles.webConstrain,
        variant === 'primary' && styles.primary,
        variant === 'outline' && styles.outline,
        variant === 'ghost' && styles.ghost,
        pressed && styles.pressed,
        disabled && styles.disabled,
        style,
      ]}>
      {trailingArrow ? (
        <View style={styles.rowContent}>
          <Text style={labelStyle}>{label}</Text>
          <Text
            style={labelStyle}
            importantForAccessibility="no"
            accessibilityElementsHidden>
            {'→'}
          </Text>
        </View>
      ) : (
        <Text style={labelStyle}>{label}</Text>
      )}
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
    // Desktop-web only (applied via `Platform.OS === 'web'`): fill up to a
    // comfortable phone-column width, then center. `width: '100%'` lets the
    // button expand to the cap; `maxWidth` stops it going edge-to-edge on a wide
    // window; `alignSelf: 'center'` centers it within a full-width parent column.
    webConstrain: {
      width: '100%',
      maxWidth: WEB_MAX_WIDTH,
      alignSelf: 'center',
    },
    rowContent: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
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
