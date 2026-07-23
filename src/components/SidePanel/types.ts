import type { ReactNode } from 'react';

/**
 * Props for the web-only {@link SidePanel} overlay primitive.
 *
 * Mirrors the app's sheet API (`visible` + a close callback + `children`) so a
 * bottom-anchored route/detail sheet can be swapped for a right-hand desktop panel
 * mechanically. The panel slides in from the right over a scrim that keeps the
 * board/list visible behind it; outside-click or Escape closes it.
 */
export type SidePanelProps = {
  /** Whether the panel is shown. */
  visible: boolean;
  /** Called on outside-click, the close (✕) button, or Escape. */
  onClose: () => void;
  /** Panel body (the same content the native sheet/route renders). */
  children: ReactNode;
  /** Accessible label for the panel dialog. */
  label?: string;
};
