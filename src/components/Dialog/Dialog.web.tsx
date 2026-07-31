import { type CSSProperties, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import type { DialogProps } from './types';

/**
 * Web-only dialog: centers its children over a dimmed scrim. Dismissed by
 * outside-click (the scrim) or Escape. The child supplies its own card chrome, so
 * this only provides the scrim, centering, and a fade-in.
 *
 * With `fullHeight`, the card takes a bounded, definite height (a centered "sheet
 * as a card") so a `flex: 1` `<Screen>` body fills and scrolls inside it; without
 * it the card sizes to its content (compact confirmations / inputs).
 */
export function Dialog({ visible, onClose, children, label, fullHeight = false }: DialogProps) {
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
    zIndex: 1000,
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
        // A definite-height card so an inner `flex: 1` Screen fills & scrolls.
        width: 'min(94vw, 520px)',
        height: 'min(88vh, 760px)',
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 16,
        overflow: 'hidden',
        boxShadow: '0 18px 50px rgba(0,0,0,0.35)',
        transform: entered ? 'translateY(0)' : 'translateY(6px)',
        transition: 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1)',
      }
    : {
        maxWidth: 'min(92vw, 460px)',
        maxHeight: '88vh',
        overflowY: 'auto',
        transform: entered ? 'translateY(0)' : 'translateY(6px)',
        transition: 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1)',
      };

  const overlay = (
    <div aria-hidden onMouseDown={onClose} style={scrimStyle}>
      <div
        role="dialog"
        aria-modal
        aria-label={label}
        onMouseDown={(event) => event.stopPropagation()}
        style={cardWrapStyle}>
        {children}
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
