import type { CirclesDragDemoProps } from './types';

/**
 * Native no-op. The desktop-web drag coach-mark (teaching how to drag a contact
 * card from one circle column to another) renders ONLY on web — see
 * `CirclesDragDemo.web.tsx`. On iOS/Android the first-run gesture teaching is the
 * native swipe tour (`CirclesTour`), so this stub renders nothing and exists only
 * so the shared `import { CirclesDragDemo }` resolves for the native bundle and
 * for `tsc` (which resolves the extension-less base file). It pulls in no web-only
 * (DOM) code.
 */
export function CirclesDragDemo(_props: CirclesDragDemoProps): null {
  return null;
}
