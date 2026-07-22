import { useEffect } from 'react';

import type { CirclesDragDemoProps } from './types';

/** Test / query hook for the demo overlay root. */
export const CIRCLES_DRAG_DEMO_TESTID = 'circles-drag-demo';

/** The single caption teaching the desktop drag gesture. Exported for tests. */
export const CIRCLES_DRAG_DEMO_CAPTION = 'Drag anyone to another circle to re-rank them';

/**
 * DESKTOP-WEB first-run coach-mark shown ONCE over the Circles board, right after
 * the user finishes onboarding via "See my circles". It teaches the desktop
 * equivalent of the native swipe-to-move gesture: dragging a contact card from
 * one circle COLUMN to another. An animated "ghost" card glides column → column
 * (with an arrow) under a single caption, mirroring the intent of the native
 * `CirclesTour` demo step but for drag-and-drop.
 *
 * WEB ONLY (the sibling `CirclesDragDemo.tsx` stub renders null on native, and
 * the Circles screen only mounts this under `Platform.OS === 'web'`), so native
 * phones never see it. Dismissible three ways — click the scrim, press "Got it",
 * or hit Escape — and it never blocks the board's real drag-and-drop once
 * dismissed. Built from raw themed DOM (like `CirclesBoard.web.tsx`) so it layers
 * cleanly over the board; the one-shot "seen" persistence lives in the parent.
 */
export function CirclesDragDemo({ colors: c, isDark, onDismiss }: CirclesDragDemoProps) {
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

  const ghostCard = (opacity: number) => (
    <div
      aria-hidden="true"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        width: 132,
        padding: '8px 10px',
        background: c.surface,
        border: `1px solid ${isDark ? c.border : c.borderStrong}`,
        borderRadius: 12,
        boxShadow: isDark ? 'none' : '0 3px 9px rgba(0,0,0,0.14)',
        opacity,
        boxSizing: 'border-box',
      }}>
      <span
        style={{
          flex: '0 0 auto',
          width: 26,
          height: 26,
          borderRadius: 13,
          background: c.accentWash,
          color: c.accent,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 11,
          fontWeight: 700,
        }}>
        A
      </span>
      <span style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1 }}>
        <span style={{ height: 7, width: '80%', borderRadius: 4, background: c.border }} />
        <span style={{ height: 6, width: '55%', borderRadius: 4, background: c.border }} />
      </span>
    </div>
  );

  const column = (highlight: boolean) => (
    <div
      aria-hidden="true"
      style={{
        width: 156,
        height: 128,
        borderRadius: 14,
        background: c.surfaceAlt,
        border: `1px solid ${highlight ? c.accent : c.border}`,
        boxShadow: highlight ? `inset 0 0 0 1px ${c.accent}` : 'none',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: 12,
        boxSizing: 'border-box',
      }}>
      <span style={{ height: 8, width: 64, borderRadius: 4, background: c.borderStrong }} />
    </div>
  );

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
        alignItems: 'center',
        justifyContent: 'center',
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',
      }}>
      {/* Scrim — a single click anywhere dismisses. Kept light so the board stays
          visible behind the coach-mark; it never persists past the first click. */}
      <div
        aria-hidden="true"
        onClick={onDismiss}
        style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.28)' }}
      />

      {/* Keyframes for the ghost card glide + arrow pulse. Structural only (the
          travel distance spans the two mini-columns), no theme colors inside. */}
      <style>{GLIDE_CSS}</style>

      <div
        role="document"
        style={{
          position: 'relative',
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
        {/* Animated demo: two circle columns with a ghost card gliding from the
            left column into the (highlighted) right one, an arrow pulsing between. */}
        <div
          aria-hidden="true"
          style={{
            position: 'relative',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 24,
            padding: '8px 0 4px',
          }}>
          {column(false)}
          <span
            className="dbd-arrow"
            style={{ fontSize: 24, fontWeight: 700, color: c.accent }}>
            →
          </span>
          {column(true)}
          <div
            className="dbd-ghost"
            style={{ position: 'absolute', left: 12, top: 20, pointerEvents: 'none' }}>
            {ghostCard(1)}
          </div>
        </div>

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
          Grab a card and drop it in another circle — or right-click for the same
          move menu. Nothing is permanent.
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

/**
 * Structural keyframes (no theme colors): the ghost card glides from the left
 * mini-column into the right one and eases back, looping; the arrow gently
 * pulses in sync so the drag direction reads at a glance.
 */
const GLIDE_CSS = `
@keyframes dbd-glide {
  0%   { transform: translateX(0); opacity: 0.55; }
  10%  { opacity: 1; }
  45%  { transform: translateX(180px); opacity: 1; }
  60%  { transform: translateX(180px); opacity: 1; }
  100% { transform: translateX(0); opacity: 0.55; }
}
@keyframes dbd-arrow {
  0%, 100% { opacity: 0.35; }
  45%, 60% { opacity: 1; }
}
.dbd-ghost { animation: dbd-glide 2.8s ease-in-out infinite; }
.dbd-arrow { animation: dbd-arrow 2.8s ease-in-out infinite; }
@media (prefers-reduced-motion: reduce) {
  .dbd-ghost, .dbd-arrow { animation: none; }
}
`;
