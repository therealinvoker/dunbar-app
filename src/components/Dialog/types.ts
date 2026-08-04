import type { ReactNode } from 'react';

/**
 * Props for the web-only {@link Dialog} overlay primitive.
 *
 * Mirrors the app's sheet/modal API (`visible` + a close callback + `children`) so
 * a native centered `<Modal>` (or a bottom-sheet route) can be swapped for a
 * desktop dialog mechanically. The dialog centers its children over a scrim and
 * closes on outside-click or Escape. The child provides its own card chrome
 * (surface, radius, padding) — the Dialog only supplies the scrim + centering.
 */
export type DialogProps = {
  /** Whether the dialog is shown. */
  visible: boolean;
  /** Called on outside-click (the scrim) or Escape. */
  onClose: () => void;
  /** Dialog body (the same card content the native modal renders). */
  children: ReactNode;
  /** Accessible label for the dialog. */
  label?: string;
  /**
   * Render a taller, definite-height card (a centered "sheet as a card"). Use for
   * full route screens whose body is a `flex: 1` `<Screen>` — an auto-height card
   * would collapse that flex child to zero height, so the card needs a bounded
   * height for the inner scroll view to fill. Compact dialogs (confirmations,
   * inputs) omit this and size to their content.
   */
  fullHeight?: boolean;
  /**
   * Desktop cap for the card's width, in px (paired with a `94vw` floor so it stays
   * usable on narrow/mobile web). Defaults to 520 for `fullHeight` cards / 460 for
   * compact ones. Widen it when a form's controls need more horizontal room (e.g.
   * the new-circle rhythm chips fitting on a single row on desktop).
   */
  maxWidth?: number;
};
