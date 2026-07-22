import type { Palette } from '@/constants/theme';

/**
 * Props for the desktop-web "drag a contact between circles" coach-mark.
 *
 * The demo is WEB ONLY: on native the sibling `CirclesDragDemo.tsx` stub renders
 * nothing (native teaches the swipe gesture via the `CirclesTour` overlay). It is
 * a pure presentation layer — the Circles screen owns the first-run gating and
 * the persisted "seen" flag and just passes theme tokens + a dismiss callback.
 */
export type CirclesDragDemoProps = {
  /** The active base palette (surfaces, ink, borders, accent…). */
  colors: Palette;
  /** System dark mode — drives the scrim/card contrast. */
  isDark: boolean;
  /**
   * Dismiss the demo: click on the scrim, the "Got it" button, or Escape. The
   * Circles screen persists the one-time "seen" flag here so it never reappears.
   */
  onDismiss: () => void;
};
