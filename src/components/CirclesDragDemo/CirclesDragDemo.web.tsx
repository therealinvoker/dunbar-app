import { useEffect } from 'react';

import type { CirclesDragDemoProps } from './types';

/** Test / query hook for the demo overlay root. */
export const CIRCLES_DRAG_DEMO_TESTID = 'circles-drag-demo';

/** The single caption teaching the desktop drag gesture. Exported for tests. */
export const CIRCLES_DRAG_DEMO_CAPTION = 'Drag anyone to another circle to re-rank them';

/** The supporting body line under the caption. Exported for tests. */
export const CIRCLES_DRAG_DEMO_BODY =
  'Grab a card and drop it in another circle — or right-click for the same move menu. Nothing is permanent.';

/**
 * DESKTOP-WEB first-run coach-mark shown ONCE over the Circles board, right after
 * the user finishes onboarding via "See my circles". It teaches the desktop
 * equivalent of the native swipe-to-move gesture: dragging a contact card from
 * one circle COLUMN to another, via a short instructional modal (a caption + a
 * supporting line).
 *
 * The overlay intentionally does NOT render its own animated card. The live
 * demonstration is the REAL illustrative SAMPLE card on the empty board (see
 * `SampleCard` in `CirclesBoard.web.tsx`), which glides between circle columns on
 * its own loop. So this modal is deliberately positioned toward the bottom of the
 * screen over a near-transparent scrim, leaving the board — and its animating
 * sample card — clearly visible behind/above the copy rather than dimmed out.
 *
 * WEB ONLY (the sibling `CirclesDragDemo.tsx` stub renders null on native, and
 * the Circles screen only mounts this under `Platform.OS === 'web'`), so native
 * phones never see it. Dismissible two ways — press "Got it" or hit Escape.
 *
 * NON-BLOCKING: the full-screen wrapper sets `pointer-events: none` and only the
 * bottom coach-mark card opts back in, so the board behind it stays fully
 * interactive — including DRAGGING the empty-board sample card between circles —
 * while the coach-mark is still up. (The always-present empty-board guidance now
 * lives inline with the sample card in `CirclesBoard.web.tsx`; this overlay is
 * just the first-run teaching moment.) Built from raw themed DOM (like
 * `CirclesBoard.web.tsx`) so it layers cleanly over the board; the one-shot
 * "seen" persistence lives in the parent.
 */
export function CirclesDragDemo({ colors: c, onDismiss }: CirclesDragDemoProps) {
  // Global Escape dismiss for real browsers. Guarded on `document` because the
  // React Native (node) Jest environment has no DOM — tests drive Escape through
  // the root's own `onKeyDown` instead, so this listener is UX-only.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onDismiss]);

  return (
    <div
      data-testid={CIRCLES_DRAG_DEMO_TESTID}
      role="dialog"
      aria-modal="true"
      aria-label="How to move contacts between circles"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onDismiss();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        display: 'flex',
        // Anchor the coach-mark toward the BOTTOM so the board above it — including
        // the sample card the user can drag between circles — stays visible, rather
        // than covering the board's center where that demo plays.
        alignItems: 'flex-end',
        justifyContent: 'center',
        padding: '0 0 40px',
        boxSizing: 'border-box',
        // NON-BLOCKING: the full-screen wrapper ignores pointer events so the board
        // (and dragging the sample card) stays fully interactive; only the coach-
        // mark card below opts back in. There is deliberately no dismiss scrim —
        // dismiss is the explicit "Got it" button or Escape.
        pointerEvents: 'none',
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',
      }}>
      <div
        role="document"
        style={{
          position: 'relative',
          // Re-enable pointer events for the interactive coach-mark card itself.
          pointerEvents: 'auto',
          maxWidth: 460,
          width: '90%',
          background: c.surface,
          border: `1px solid ${c.border}`,
          borderRadius: 18,
          padding: 24,
          boxShadow: '0 18px 48px rgba(0,0,0,0.34)',
          color: c.ink,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 16,
          boxSizing: 'border-box',
        }}>
        <p
          style={{
            margin: 0,
            fontSize: 16,
            fontWeight: 600,
            textAlign: 'center',
            lineHeight: '22px',
          }}>
          {CIRCLES_DRAG_DEMO_CAPTION}
        </p>
        <p
          style={{
            margin: 0,
            fontSize: 13,
            lineHeight: '19px',
            textAlign: 'center',
            color: c.muted,
          }}>
          {CIRCLES_DRAG_DEMO_BODY}
        </p>

        <button
          type="button"
          aria-label="Got it"
          onClick={onDismiss}
          style={{
            marginTop: 2,
            padding: '10px 22px',
            border: 'none',
            borderRadius: 999,
            background: c.accent,
            color: c.white,
            fontSize: 14,
            fontWeight: 700,
            cursor: 'pointer',
          }}>
          Got it
        </button>
      </div>
    </div>
  );
}
