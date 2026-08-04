import type { ChevronNavProps } from './types';

/**
 * Native no-op. The edge chevron is a desktop-web affordance for the full-bleed
 * horizontal carousels (Circles board, Today deck) — it renders ONLY on web (see
 * `ChevronNav.web.tsx`). On iOS/Android those surfaces keep their native swipe
 * pagers and never reach this component; the stub exists only so the shared
 * `import { ChevronNav }` resolves for the native bundle and for `tsc` (which
 * resolves the extension-less base file). It pulls in no web-only (DOM) code.
 */
export function ChevronNav(_props: ChevronNavProps): null {
  return null;
}
