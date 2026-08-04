import type { TodayCarouselProps } from './types';

/**
 * Native no-op. The Today deck carousel (full-bleed under-rail card band with
 * ‹ / › chevrons + trackpad swipe) renders ONLY on web — see
 * `TodayCarousel.web.tsx`. On iOS/Android the `Today` screen keeps its native
 * horizontal swipe pager and never reaches this component; the stub exists only
 * so the shared `import { TodayCarousel }` resolves for the native bundle and for
 * `tsc` (which resolves the extension-less base file). It pulls in no web-only
 * (DOM) code.
 */
export function TodayCarousel(_props: TodayCarouselProps): null {
  return null;
}
