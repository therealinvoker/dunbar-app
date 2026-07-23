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
 * one circle COLUMN to another. An animated SAMPLE friend card (mirroring the
 * illustrative "Alex Rivera / Sample contact" card shown on the empty desktop
 * board) glides back and forth between two mini circle columns under a single
 * caption, mirroring the intent of the native `CirclesTour` demo step but for
 * drag-and-drop.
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

  // The animated card mirrors the illustrative SAMPLE friend card on the empty
  // desktop board (see `SampleCard` in `CirclesBoard.web.tsx`): dashed border,
  // softened opacity, avatar disc with initials, name + meta, and a "Sample"
  // badge. Scaled down to sit inside the mini demo columns.
  const sampleCard = () => (
    <div
      aria-hidden="true"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        width: DEMO_CARD_WIDTH,
        padding: '8px 10px',
        background: c.surface,
        // Dashed border + softened opacity — matches the board's sample card.
        border: `1px dashed ${c.borderStrong}`,
        borderRadius: 14,
        opacity: 0.95,
        boxShadow: isDark ? 'none' : '0 3px 9px rgba(0,0,0,0.14)',
        boxSizing: 'border-box',
      }}>
      <span
        style={{
          flex: '0 0 auto',
          width: 28,
          height: 28,
          borderRadius: 14,
          background: isDark ? c.surfaceAlt : c.accentWash,
          color: c.accent,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 11,
          fontWeight: 600,
        }}>
        AR
      </span>
      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
        <span
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: c.ink,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}>
          Alex Rivera
        </span>
        <span
          style={{
            fontSize: 10.5,
            color: c.muted,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}>
          Sample contact
        </span>
      </span>
      <span
        style={{
          alignSelf: 'flex-start',
          flex: '0 0 auto',
          padding: '1px 6px',
          borderRadius: 999,
          fontSize: 9,
          fontWeight: 700,
          letterSpacing: 0.3,
          background: c.accentWash,
          color: c.accent,
        }}>
        Sample
      </span>
    </div>
  );

  const column = (highlight: boolean) => (
    <div
      aria-hidden="true"
      style={{
        width: DEMO_COLUMN_WIDTH,
        height: DEMO_COLUMN_HEIGHT,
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
        {/* Animated demo: two circle columns with the sample friend card gliding
            back and forth between the left and the (highlighted) right column,
            looping — the desktop equivalent of the native swipe-to-move. */}
        <div
          aria-hidden="true"
          style={{
            position: 'relative',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: DEMO_COLUMN_GAP,
            padding: '8px 0 4px',
          }}>
          {column(false)}
          {column(true)}
          <div
            className="dbd-ghost"
            style={{ position: 'absolute', left: 10, top: 38, pointerEvents: 'none' }}>
            {sampleCard()}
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

// Layout for the mini demo (two circle columns + the traveling sample card).
// The card's glide distance is exactly one column pitch (width + gap) so it
// lands in the same inset within the right column as it started in the left.
const DEMO_COLUMN_WIDTH = 176;
const DEMO_COLUMN_GAP = 20;
const DEMO_COLUMN_HEIGHT = 120;
const DEMO_CARD_WIDTH = 156;
const DEMO_TRAVEL = DEMO_COLUMN_WIDTH + DEMO_COLUMN_GAP;

/**
 * Structural keyframes (no theme colors): the sample card glides from the left
 * mini-column into the right one, pauses, and eases back — looping forever so
 * the round-trip drag reads at a glance. `--dbd-travel` is the column pitch.
 */
const GLIDE_CSS = `
@keyframes dbd-glide {
  0%   { transform: translateX(0); }
  8%   { transform: translateX(0); }
  46%  { transform: translateX(var(--dbd-travel)); }
  54%  { transform: translateX(var(--dbd-travel)); }
  92%  { transform: translateX(0); }
  100% { transform: translateX(0); }
}
.dbd-ghost {
  --dbd-travel: ${DEMO_TRAVEL}px;
  animation: dbd-glide 3s ease-in-out infinite;
}
@media (prefers-reduced-motion: reduce) {
  .dbd-ghost { animation: none; }
}
`;
