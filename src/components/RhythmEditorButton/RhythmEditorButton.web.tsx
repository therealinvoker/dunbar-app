import { SlidersIcon } from '@/components/SlidersIcon';
import { Radius, Spacing } from '@/constants/theme';

import type { RhythmEditorButtonProps } from './types';

/** Edge of the click target, matching the native chip. */
const SIZE = 36;

/**
 * Compact icon button that opens the Reach-out rhythm editor, sitting under the
 * Today header's subtitle.
 *
 * WEB ONLY. A plain DOM `<button>` rather than a `Pressable` so it can carry a
 * `title` tooltip: an icon-only control gives a sighted mouse user no wording at
 * all, and `react-native-web` drops `title` (its forwarded-prop list is a
 * whitelist), so there is no way to get one through the shared component. The
 * same string is the tooltip AND the accessible name, so hover and screen
 * reader can't drift apart. The glyph is hidden from assistive tech — the
 * button owns the name.
 *
 * See `RhythmEditorButton.tsx` for the native sibling.
 */
export function RhythmEditorButton({
  colors: c,
  label,
  onPress,
  testID,
}: RhythmEditorButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onPress}
      data-testid={testID}
      style={{
        width: SIZE,
        height: SIZE,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: Radius.md,
        border: `1px solid ${c.borderStrong}`,
        background: c.surface,
        marginTop: Spacing.xs,
        padding: 0,
        cursor: 'pointer',
        boxSizing: 'border-box',
      }}>
      <SlidersIcon size={18} color={c.inkSecondary} background={c.surface} />
    </button>
  );
}
