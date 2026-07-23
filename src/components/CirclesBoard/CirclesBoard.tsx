import type { CirclesBoardProps } from './types';

/**
 * Native no-op. The desktop-web multi-column circle board (drag-and-drop between
 * circles, hover / kebab / right-click card actions) renders ONLY on web — see
 * `CirclesBoard.web.tsx`. On iOS/Android the `Circles` screen keeps its native
 * swipe pager unchanged and never reaches this component; this stub exists only
 * so the shared `import { CirclesBoard }` resolves for the native bundle and for
 * `tsc` (which resolves the extension-less base file). It intentionally pulls in
 * no web-only (DOM) code.
 */
export function CirclesBoard(_props: CirclesBoardProps): null {
  return null;
}
