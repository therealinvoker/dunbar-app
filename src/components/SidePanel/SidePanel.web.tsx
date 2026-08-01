import { type CSSProperties, useEffect, useState } from 'react';

import { useColors } from '@/hooks/use-theme';

import { SidePanelContext } from './context';
import { registerOverlayOpen } from './overlay-registry';
import type { SidePanelProps } from './types';

/**
 * Web-only side panel: slides in from the right over a scrim that keeps the
 * board/list visible behind it. Dismissed by outside-click (the scrim), the close
 * (✕) button, or Escape. Themed from the shared tokens.
 */
export function SidePanel({ visible, onClose, children, label }: SidePanelProps) {
  const c = useColors();
  // Drives the slide-in transition: mount off-screen, then animate to 0 on the
  // next frame.
  const [entered, setEntered] = useState(false);

  // Drive the slide-in on the next frame; reset in the cleanup (on hide/unmount)
  // so a re-open animates again. Web always provides rAF; the SidePanel never
  // renders on native (the stub is used there).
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

  // While this panel is open, suppress the global header search — an inline
  // slide-out (e.g. the Share-circle panel mounted in the Circles tab screen)
  // sits in a lower stacking context than the search box, so hiding the search
  // is the durable fix (see `overlay-registry`).
  useEffect(() => {
    if (!visible) return;
    return registerOverlayOpen();
  }, [visible]);

  if (!visible) return null;

  const scrimStyle: CSSProperties = {
    position: 'fixed',
    inset: 0,
    zIndex: 1000,
    background: 'rgba(0,0,0,0.35)',
    opacity: entered ? 1 : 0,
    transition: 'opacity 180ms ease-out',
  };

  const panelStyle: CSSProperties = {
    position: 'fixed',
    top: 0,
    right: 0,
    bottom: 0,
    zIndex: 1001,
    width: 'min(440px, 92vw)',
    display: 'flex',
    flexDirection: 'column',
    background: c.bg,
    borderLeft: `1px solid ${c.border}`,
    boxShadow: '-12px 0 32px rgba(0,0,0,0.28)',
    transform: entered ? 'translateX(0)' : 'translateX(100%)',
    transition: 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
  };

  const closeStyle: CSSProperties = {
    position: 'absolute',
    top: 10,
    right: 10,
    zIndex: 1,
    width: 32,
    height: 32,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 16,
    border: 'none',
    cursor: 'pointer',
    background: c.surfaceAlt,
    color: c.ink,
    fontSize: 18,
    lineHeight: '18px',
  };

  const bodyStyle: CSSProperties = {
    flex: 1,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
  };

  return (
    <>
      <div aria-hidden onMouseDown={onClose} style={scrimStyle} />
      <div role="dialog" aria-label={label} style={panelStyle}>
        <button type="button" aria-label="Close" onClick={onClose} style={closeStyle}>
          ✕
        </button>
        {/* Mark the subtree as inside a drawer so `Screen` skips the Electron
            rail inset — the panel sits on the RIGHT, clear of the left rail, so
            that inset would only strand content in a narrow right strip. */}
        <div style={bodyStyle}>
          <SidePanelContext.Provider value>{children}</SidePanelContext.Provider>
        </div>
      </div>
    </>
  );
}
