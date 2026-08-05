import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Radius, Spacing } from '@/constants/theme';
import { useColors } from '@/hooks/use-theme';

import type { PopoverProps } from './types';

/** Viewport margin kept between the popover and any screen edge. */
const EDGE_MARGIN = 8;

/**
 * Sit ABOVE the SidePanel drawer (scrim 1000 / panel 1001) so the picker is never painted behind
 * the drawer it opens over. Exported because the backdrop below is a transparent full-viewport
 * click target: anything meant to receive clicks OVER an open popover (a modal confirmation) has to
 * out-rank it, and `Dialog.web` asserts that against these numbers.
 */
export const POPOVER_BACKDROP_Z_INDEX = 1100;
export const POPOVER_CARD_Z_INDEX = 1101;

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
export function Popover({ visible, onClose, children, anchorRef, width, placement = 'auto' }: PopoverProps) {
  const c = useColors();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  // Which side of the anchor we placed on, decided ONCE per open and then kept stable across content
  // resizes. Without this, a picker whose list shrinks (e.g. the people list filtering down to zero)
  // can cross the bottom-overflow threshold and flip from ABOVE the anchor to BELOW it — a jarring
  // jump that reads as the modal "collapsing". Reset on hide/unmount so the next open re-decides.
  const placedAboveRef = useRef<boolean | null>(null);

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

  // Measure the card and clamp it inside the viewport. Runs once on open and
  // then only when the card's own size actually changes (e.g. a multi-step
  // picker swapping content) via a ResizeObserver — NOT on every parent
  // re-render. Keying this effect on `children` (which is a fresh element on
  // every keystroke of a picker's search field) made it re-run per keystroke,
  // and its cleanup reset `pos` to null — yanking the portaled card to its
  // off-screen `-9999`/opacity-0 start between the reset and the re-measure. On
  // real DOM that shifts the just-typed "Add …" row out from under the pointer,
  // so the ensuing click lands on the transparent backdrop and dismisses the
  // popover — which is why typing a NEW name (the only path that requires
  // typing) failed while linking a pre-listed person kept working. The position
  // is still reset in the cleanup on hide/unmount so the next open re-measures
  // from a hidden state instead of flashing at a stale spot.
  useLayoutEffect(() => {
    if (!visible) return;
    const card = cardRef.current;
    if (!card || typeof window === 'undefined') return;

    const measure = () => {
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
      // Decide above/below ONCE per open (from the first measured size) and keep it stable on later
      // resizes, so a shrinking/growing list can't flip the card to the other side of the anchor
      // mid-interaction (see placedAboveRef). Below: top pinned to the anchor bottom (constant, so
      // the card never moves as its height changes). Above: bottom pinned just over the anchor, so
      // it grows/shrinks upward smoothly instead of jumping.
      if (placement === 'below') {
        // Caller wants it to drop DOWN from the anchor — never flip above (the clamp below still
        // keeps it on-screen if the anchor sits near the bottom edge).
        placedAboveRef.current = false;
      } else if (placedAboveRef.current === null) {
        placedAboveRef.current = anchorBottom + EDGE_MARGIN + rect.height + EDGE_MARGIN > vh;
      }
      let top = placedAboveRef.current ? anchorTop - rect.height - EDGE_MARGIN : anchorBottom + EDGE_MARGIN;
      left = Math.min(Math.max(EDGE_MARGIN, left), Math.max(EDGE_MARGIN, vw - rect.width - EDGE_MARGIN));
      top = Math.min(Math.max(EDGE_MARGIN, top), Math.max(EDGE_MARGIN, vh - rect.height - EDGE_MARGIN));
      // Bail on an unchanged position so a resize callback can't churn state.
      setPos((prev) => (prev && prev.left === left && prev.top === top ? prev : { left, top }));
    };

    measure();

    // Re-measure only on real size changes (step swap, list grow/shrink),
    // guarded for environments without ResizeObserver (the node test renderer).
    const RO = (window as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    const observer = RO ? new RO(() => measure()) : null;
    observer?.observe(card);
    return () => {
      observer?.disconnect();
      placedAboveRef.current = null;
      setPos(null);
    };
  }, [visible, anchorRef, placement]);

  if (!visible) return null;

  const backdropStyle: CSSProperties = {
    position: 'fixed',
    inset: 0,
    zIndex: POPOVER_BACKDROP_Z_INDEX,
    background: 'transparent',
  };

  const cardStyle: CSSProperties = {
    position: 'fixed',
    left: pos?.left ?? -9999,
    top: pos?.top ?? -9999,
    zIndex: POPOVER_CARD_Z_INDEX,
    // A fixed width (when the caller pins one) keeps the card from narrowing and sliding sideways as
    // its content shrinks; otherwise it sizes to content between a sensible min/max.
    ...(width != null ? { width, maxWidth: '92vw' } : { minWidth: 240, maxWidth: 'min(92vw, 420px)' }),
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
