import type { ChevronNavProps } from './types';

/**
 * A single circular edge chevron that pages a horizontal carousel row to the
 * previous (`prev`, ‹, left edge) or next (`next`, ›, right edge) item.
 * Absolutely pinned to its edge and vertically centered over the content. Themed
 * from tokens (surface fill, strong border, subtle shadow) with an accessible
 * label. When `disabled` (at that end — no wrap) it greys out and stops
 * intercepting pointer events, so it never blocks a drop / interaction on the
 * edge item.
 *
 * WEB ONLY. Shared by the Circles column board (`CirclesBoard.web`) and the
 * Today deck carousel (`TodayCarousel.web`) so both wear the identical chevron
 * affordance; the native sibling (`ChevronNav.tsx`) renders nothing.
 */
export function ChevronNav({
  direction,
  colors: c,
  disabled,
  onClick,
  leftInset = 0,
  prevLabel = 'Previous',
  nextLabel = 'Next',
  testID,
}: ChevronNavProps) {
  const isPrev = direction === 'prev';
  return (
    <button
      type="button"
      aria-label={isPrev ? prevLabel : nextLabel}
      aria-disabled={disabled}
      disabled={disabled}
      onClick={onClick}
      data-testid={testID}
      style={{
        position: 'absolute',
        top: '50%',
        transform: 'translateY(-50%)',
        // Nudged just inside the scroll area's horizontal padding; the ‹ chevron is additionally
        // pushed past the desktop nav rail (leftInset) so it never sits hidden/un-clickable under it.
        ...(isPrev ? { left: 10 + leftInset } : { right: 10 }),
        width: 36,
        height: 36,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 999,
        border: `1px solid ${c.borderStrong}`,
        background: c.surface,
        color: c.ink,
        fontSize: 20,
        lineHeight: '20px',
        fontWeight: 700,
        boxShadow: '0 3px 10px rgba(0,0,0,0.18)',
        // Above the content; disabled arrows also drop out of pointer events so
        // they can't sit on top of an edge item's interaction target.
        zIndex: 6,
        opacity: disabled ? 0.35 : 1,
        pointerEvents: disabled ? 'none' : 'auto',
        cursor: disabled ? 'default' : 'pointer',
        boxSizing: 'border-box',
      }}>
      <span aria-hidden="true">{isPrev ? '‹' : '›'}</span>
    </button>
  );
}
