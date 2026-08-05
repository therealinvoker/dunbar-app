import { type CSSProperties, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { useColors } from '@/hooks/use-theme';

import { DialogContext } from './context';
import type { DialogProps } from './types';

/**
 * Themed, thin scrollbar for the fullHeight dialog's scrollable body — the same
 * treatment the Circles board uses for its desktop scroll regions (`.dbc-scroll`).
 * Scoped to `.dbc-dialog-body` (the portaled card) and its descendants so it never
 * touches the rest of the page. `!important` is required because the form's inner
 * React Native `ScrollView` renders with `showsVerticalScrollIndicator={false}`
 * (right for the native bottom sheet), which otherwise hides the bar on web too.
 * Built from theme tokens (no magic hex); the bar only appears when content
 * actually overflows.
 */
function dialogScrollbarCss(borderStrong: string, muted: string): string {
  return `
.dbc-dialog-body, .dbc-dialog-body * {
  scrollbar-width: thin !important;
  scrollbar-color: ${borderStrong} transparent !important;
}
.dbc-dialog-body *::-webkit-scrollbar { width: 10px !important; height: 10px !important; display: block !important; }
.dbc-dialog-body *::-webkit-scrollbar-track { background: transparent !important; }
.dbc-dialog-body *::-webkit-scrollbar-thumb {
  background: ${borderStrong} !important;
  border-radius: 8px !important;
  border: 2px solid transparent !important;
  background-clip: padding-box !important;
}
.dbc-dialog-body *::-webkit-scrollbar-thumb:hover { background: ${muted} !important; }
.dbc-dialog-body *::-webkit-scrollbar-corner { background: transparent !important; }
`;
}

/**
 * Where a modal dialog sits in the web overlay ladder.
 *
 * Above the `Popover` (backdrop 1100 / card 1101), because a Popover paints a TRANSPARENT
 * full-viewport backdrop that dismisses it on any outside mousedown. A dialog opened from a
 * still-open popover — the circle picker's "Stop sharing?" confirmation, say — was visible THROUGH
 * that backdrop but sat beneath it at 1000, so every click on the dialog (including its confirm
 * button) was swallowed by the popover's backdrop and read as "dismiss the popover" instead. A
 * modal confirmation is the most foreground thing on screen and has to hit-test that way.
 *
 * Still below the Circles board's drag layer (1200/1201), which is deliberately on top of
 * everything while a card is in flight.
 */
export const DIALOG_Z_INDEX = 1150;

/**
 * Web-only dialog: centers its children over a dimmed scrim. Dismissed by
 * outside-click (the scrim) or Escape. The child supplies its own card chrome, so
 * this only provides the scrim, centering, and a fade-in.
 *
 * With `fullHeight`, the card takes a bounded, definite height (a centered "sheet
 * as a card") so a `flex: 1` `<Screen>` body fills and scrolls inside it; without
 * it the card sizes to its content (compact confirmations / inputs).
 */
export function Dialog({
  visible,
  onClose,
  children,
  label,
  fullHeight = false,
  maxWidth,
}: DialogProps) {
  const c = useColors();
  // Drives the fade-in: mount transparent, then animate to 1 on the next frame.
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    if (!visible || typeof requestAnimationFrame === 'undefined') return;
    const raf = requestAnimationFrame(() => setEntered(true));
    return () => {
      cancelAnimationFrame(raf);
      setEntered(false);
    };
  }, [visible]);

  useEffect(() => {
    if (!visible || typeof document === 'undefined') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [visible, onClose]);

  if (!visible) return null;

  const scrimStyle: CSSProperties = {
    position: 'fixed',
    inset: 0,
    zIndex: DIALOG_Z_INDEX,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    boxSizing: 'border-box',
    background: 'rgba(0,0,0,0.45)',
    opacity: entered ? 1 : 0,
    transition: 'opacity 140ms ease-out',
  };

  const cardWrapStyle: CSSProperties = fullHeight
    ? {
        // A definite-height card (capped to the viewport) so an inner `flex: 1`
        // Screen fills & scrolls. It stays a definite `height` — not `max-height`
        // — because RN-Web flex children default to `min-height: 0` and would
        // collapse an auto-height card's body to zero. The desktop width cap is
        // configurable (`maxWidth`) but always floored by `94vw` so the card
        // still fits narrow / mobile-web viewports.
        width: `min(94vw, ${maxWidth ?? 520}px)`,
        height: 'min(85vh, 760px)',
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 16,
        overflow: 'hidden',
        boxShadow: '0 18px 50px rgba(0,0,0,0.35)',
        transform: entered ? 'translateY(0)' : 'translateY(6px)',
        transition: 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1)',
      }
    : {
        maxWidth: `min(92vw, ${maxWidth ?? 460}px)`,
        maxHeight: '88vh',
        overflowY: 'auto',
        transform: entered ? 'translateY(0)' : 'translateY(6px)',
        transition: 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1)',
      };

  const overlay = (
    <div aria-hidden onMouseDown={onClose} style={scrimStyle}>
      {/* Themed thin scrollbar for the fullHeight card's scrollable body. */}
      {fullHeight ? <style>{dialogScrollbarCss(c.borderStrong, c.muted)}</style> : null}
      <div
        role="dialog"
        aria-modal
        aria-label={label}
        className={fullHeight ? 'dbc-dialog-body' : undefined}
        onMouseDown={(event) => event.stopPropagation()}
        style={cardWrapStyle}>
        {/* Signal to descendant Screens that they're inside a centered dialog (not
            behind the nav rail) so they skip the desktop rail inset. */}
        <DialogContext.Provider value>{children}</DialogContext.Provider>
      </div>
    </div>
  );

  // Portal the scrim to <body> so its `position: fixed` anchors to the VIEWPORT
  // rather than the nearest transformed ancestor. Settings (and routes like
  // `/duplicates`) render inside a slide-in `SidePanel`/drawer whose `transform`
  // makes it the containing block for any fixed descendant — which pinned this
  // dialog to the drawer box (floating at its top, dimming only that region and
  // leaving the left rail bright). Escaping the transformed subtree restores a
  // true full-screen overlay centered in the viewport. In non-DOM environments
  // (the node test renderer) `document` is absent, so fall back to inline render.
  if (typeof document !== 'undefined' && document.body) {
    return createPortal(overlay, document.body);
  }
  return overlay;
}
