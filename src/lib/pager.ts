/**
 * Pure geometry for a horizontal, page-snapping carousel. Kept side-effect free
 * and worklet-safe so the Circles pager can compute the active page from the
 * live Reanimated scroll offset on the UI thread (no React re-render) while the
 * same logic stays trivially unit-testable off the UI thread.
 */

/** Floor for left/right edge hit zones that page the carousel. */
const EDGE_SWIPE_MIN = 48;
/** Cap so wide tablets don't steal half the card. */
const EDGE_SWIPE_MAX = 64;
/** Fraction of screen width used when it falls between min and max. */
const EDGE_SWIPE_FRACTION = 0.15;

/**
 * The active page index for a pager scrolled to `offset` (the pager row's
 * translateX — negative as it scrolls left). Rounds to the nearest page and
 * clamps into `[0, count - 1]`. Guards against a zero width / empty pager so a
 * pre-layout call can't divide by zero or return NaN.
 */
export function pageFromOffset(offset: number, width: number, count: number): number {
  'worklet';
  if (width <= 0 || count <= 0) return 0;
  const raw = Math.round(-offset / width);
  return Math.min(Math.max(raw, 0), count - 1);
}

/**
 * Width (pt) of the invisible left/right edge strips that own circle paging.
 * Larger than the list's old `Spacing.xl` gutter so a near-edge swipe pages
 * the carousel instead of dragging a contact card. Clamped so phone widths
 * land ~48–64pt (~15% of width).
 */
export function edgeSwipeWidth(screenWidth: number): number {
  if (screenWidth <= 0) return EDGE_SWIPE_MIN;
  return Math.round(
    Math.min(EDGE_SWIPE_MAX, Math.max(EDGE_SWIPE_MIN, screenWidth * EDGE_SWIPE_FRACTION)),
  );
}
