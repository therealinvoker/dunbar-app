import type { ReactNode, RefObject } from 'react';

/**
 * Props for the web-only {@link Popover} overlay primitive.
 *
 * Mirrors the app's sheet API (`visible` + a close callback + `children`) so a
 * native `<Modal>` sheet can be swapped for a desktop popover mechanically. The
 * popover anchors NEAR its trigger: pass an `anchorRef` to a DOM/host element, or
 * omit it and the popover falls back to the last pointer-down position (i.e. wherever
 * the user just clicked the trigger), then clamps itself inside the viewport.
 */
export type PopoverProps = {
  /** Whether the popover is shown. */
  visible: boolean;
  /** Called on outside-click or Escape. */
  onClose: () => void;
  /** Popover body (the same content the native sheet renders). */
  children: ReactNode;
  /**
   * Optional element to anchor to (its bounding rect drives placement). When
   * omitted, the popover anchors to the last pointer-down position.
   */
  anchorRef?: RefObject<unknown>;
  /**
   * Optional fixed card width (px). When set, the card holds this exact width instead of sizing
   * to its content between min/max — so a picker whose list filters down can't visibly shrink and
   * slide sideways. Still clamped to `92vw` on narrow viewports.
   */
  width?: number;
  /**
   * Placement relative to the anchor. `'auto'` (default) flips above/below to fit the viewport;
   * `'below'` always drops down from the anchor (still clamped inside the viewport).
   */
  placement?: 'auto' | 'below';
};
