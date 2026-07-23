import type { DialogProps } from './types';

/**
 * Native stub for {@link Dialog}. The dialog is a desktop-web-only primitive;
 * native platforms keep their existing centered `<Modal>`s (or bottom-sheet
 * routes), so this renders nothing. The real implementation lives in
 * `Dialog.web.tsx` (picked up by the bundler's platform resolution on web).
 */
export function Dialog(_props: DialogProps): null {
  return null;
}
