/**
 * Pure geometry for a horizontal, page-snapping carousel. Kept side-effect free
 * and worklet-safe so the Circles pager can compute the active page from the
 * live Reanimated scroll offset on the UI thread (no React re-render) while the
 * same logic stays trivially unit-testable off the UI thread.
 */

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
