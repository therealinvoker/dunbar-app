import type { PopoverProps } from './types';

/**
 * Native stub for {@link Popover}. The popover is a desktop-web-only primitive;
 * native platforms keep their existing `<Modal>` sheets, so this renders nothing.
 * The real implementation lives in `Popover.web.tsx` (picked up by the bundler's
 * platform resolution on web).
 */
export function Popover(_props: PopoverProps): null {
  return null;
}
