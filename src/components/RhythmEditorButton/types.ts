import type { Palette } from '@/constants/theme';

/**
 * Props for the Today header's compact sliders button — the entry point to the
 * Reach-out rhythm editor (`RhythmNudgeDialog`).
 *
 * Split by platform for one reason: on web the control wants a real `title`
 * tooltip, and `react-native-web` does not forward `title` to the DOM (its
 * prop list is a whitelist, verified against the rendered markup). The web
 * sibling therefore renders a plain `<button>`; the native one a `Pressable`.
 * Both draw the same `SlidersIcon` and answer to the same accessible name.
 */
export type RhythmEditorButtonProps = {
  /** Theme palette (surface fill, border, muted glyph). */
  colors: Palette;
  /** Accessible name AND, on web, the tooltip — what the button opens. */
  label: string;
  /** Open the rhythm editor. */
  onPress: () => void;
  /** Optional query hook (`testID` on native, `data-testid` on web). */
  testID?: string;
};
