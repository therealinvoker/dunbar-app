import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Radius, Spacing } from '@/constants/theme';
import { useColors } from '@/hooks/use-theme';

import type { PopoverProps } from './types';

/** Viewport margin kept between the popover and any screen edge. */
const EDGE_MARGIN = 8;

/**
 * Most recent pointer-down position. A popover opened from a trigger anchors here
 * (the user just clicked the trigger), so we get "near the trigger" placement with
 * no ref threading through the value-returning pickers.
 */
const lastPointer = { x: 0, y: 0, tracked: false };
let pointerListenerAttached = false;
function ensurePointerTracking(): void {
  if (pointerListenerAttached || typeof document === 'undefined') return;
  pointerListenerAttached = true;
  document.addEventListener(
    'pointerdown',
    (event) => {
      lastPointer.x = event.clientX;
      lastPointer.y = event.clientY;
      lastPointer.tracked = true;
    },
    true,
  );
}

/**
 * Web-only popover: a floating themed card anchored near its trigger, dismissed by
 * outside-click or Escape. Provides its own card chrome (surface, border, radius,
 * shadow) and padding, so callers pass just the inner picker body as `children`.
 */
export function Popover({ visible, onClose, children, anchorRef }: PopoverProps) {
  const c = useColors();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  ensurePointerTracking();

  // Escape closes the popover.
  useEffect(() => {
    if (!visible || typeof document === 'undefined') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [visible, onClose]);

  // Measure the card and clamp it inside the viewport once it mounts. The
  // position is reset in the effect cleanup (on hide/unmount) so the next open
  // re-measures from a hidden state instead of flashing at a stale spot.
  useLayoutEffect(() => {
    if (!visible) return;
    const card = cardRef.current;
    if (!card || typeof window === 'undefined') return;

    const rect = card.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // Anchor: prefer the anchor element's rect, else the last pointer position,
    // else the upper-center of the viewport.
    const anchorEl = anchorRef?.current as { getBoundingClientRect?: () => DOMRect } | null | undefined;
    const anchorRect = anchorEl?.getBoundingClientRect?.();
    let anchorX = vw / 2;
    let anchorBottom = vh / 3;
    let anchorTop = vh / 3;
    if (anchorRect) {
      anchorX = anchorRect.left;
      anchorBottom = anchorRect.bottom;
      anchorTop = anchorRect.top;
    } else if (lastPointer.tracked) {
      anchorX = lastPointer.x;
      anchorBottom = lastPointer.y;
      anchorTop = lastPointer.y;
    }

    let left = anchorX;
    let top = anchorBottom + EDGE_MARGIN;
    // Flip above the anchor when the card would overflow the bottom edge.
    if (top + rect.height + EDGE_MARGIN > vh) {
      const above = anchorTop - rect.height - EDGE_MARGIN;
      top = above > EDGE_MARGIN ? above : Math.max(EDGE_MARGIN, vh - rect.height - EDGE_MARGIN);
    }
    left = Math.min(Math.max(EDGE_MARGIN, left), Math.max(EDGE_MARGIN, vw - rect.width - EDGE_MARGIN));
    top = Math.min(Math.max(EDGE_MARGIN, top), Math.max(EDGE_MARGIN, vh - rect.height - EDGE_MARGIN));
    setPos({ left, top });
    return () => setPos(null);
  }, [visible, anchorRef, children]);

  if (!visible) return null;

  // Sit ABOVE the SidePanel drawer (scrim 1000 / panel 1001) so the picker is
  // never painted behind the drawer it opens over.
  const backdropStyle: CSSProperties = {
    position: 'fixed',
    inset: 0,
    zIndex: 1100,
    background: 'transparent',
  };

  const cardStyle: CSSProperties = {
    position: 'fixed',
    left: pos?.left ?? -9999,
    top: pos?.top ?? -9999,
    zIndex: 1101,
    minWidth: 240,
    maxWidth: 'min(92vw, 420px)',
    maxHeight: '85vh',
    overflowY: 'auto',
    boxSizing: 'border-box',
    padding: Spacing.md,
    background: c.surface,
    border: `1px solid ${c.borderStrong}`,
    borderRadius: Radius.lg,
    boxShadow: '0 12px 32px rgba(0,0,0,0.28)',
    opacity: pos ? 1 : 0,
    transition: 'opacity 90ms ease-out',
  };

  const overlay = (
    <>
      {/* Transparent full-screen backdrop closes on outside-click. */}
      <div aria-hidden onMouseDown={onClose} style={backdropStyle} />
      <div
        ref={cardRef}
        role="dialog"
        style={cardStyle}
        onMouseDown={(event) => event.stopPropagation()}>
        {children}
      </div>
    </>
  );

  // Portal the overlay to <body> so its `position: fixed` anchors to the VIEWPORT.
  // The person-detail route renders inside the SidePanel drawer, whose slide-in
  // `transform` (a non-`none` transform, even `translateX(0)` once settled) makes
  // that drawer the containing block for any fixed descendant — which would pin
  // this popover to the ~440px drawer box on the right edge and push it
  // off-screen. Escaping the transformed subtree keeps our viewport-based
  // coordinates (lastPointer / window clamp) correct. In non-DOM environments
  // (Jest's node renderer) `document` is absent, so fall back to inline render.
  if (typeof document !== 'undefined' && document.body) {
    return createPortal(overlay, document.body);
  }
  return overlay;
}
