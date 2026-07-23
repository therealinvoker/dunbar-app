import type { SidePanelProps } from './types';

/**
 * Native stub for {@link SidePanel}. The side panel is a desktop-web-only
 * primitive; native platforms keep their existing bottom-sheet routes/modals, so
 * this renders nothing. The real implementation lives in `SidePanel.web.tsx`
 * (picked up by the bundler's platform resolution on web).
 */
export function SidePanel(_props: SidePanelProps): null {
  return null;
}
