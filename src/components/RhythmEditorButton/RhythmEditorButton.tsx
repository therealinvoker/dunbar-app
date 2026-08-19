import { Pressable, StyleSheet } from 'react-native';

import { SlidersIcon } from '@/components/SlidersIcon';
import { Radius, Spacing, type Palette } from '@/constants/theme';

import type { RhythmEditorButtonProps } from './types';

/** Edge of the tap target. Comfortably past the 44pt minimum once the header gap is counted. */
const SIZE = 36;

/**
 * Compact icon button that opens the Reach-out rhythm editor, sitting under the
 * Today header's subtitle.
 *
 * Icon-only, so the accessible name is the ONLY name it has — `label` is
 * mandatory rather than optional for exactly that reason, and the glyph inside
 * is decorative. Quiet by design: a bordered surface chip rather than a filled
 * accent one, since the deck's own card CTA is the screen's main action.
 *
 * NATIVE. The web sibling (`RhythmEditorButton.web.tsx`) renders the same thing
 * as a DOM `<button>` so it can also carry a hover tooltip.
 */
export function RhythmEditorButton({
  colors: c,
  label,
  onPress,
  testID,
}: RhythmEditorButtonProps) {
  const styles = makeStyles(c);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
      <SlidersIcon size={18} color={c.inkSecondary} background={c.surface} />
    </Pressable>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    button: {
      width: SIZE,
      height: SIZE,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
      // Keeps the chip hugging the leading edge of the header rather than
      // stretching across it.
      alignSelf: 'flex-start',
      marginTop: Spacing.xs,
    },
    pressed: {
      opacity: 0.6,
    },
  });
