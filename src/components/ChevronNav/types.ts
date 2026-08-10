import type { Palette } from '@/constants/theme';

/**
 * Props for the shared desktop-web edge chevron — the tall rounded-rectangle
 * ‹ / › control that pages a full-bleed horizontal carousel (the Circles column
 * board and the Today deck) one item at a time. WEB ONLY: the native sibling
 * renders nothing.
 */
export type ChevronNavProps = {
  /** `prev` = ‹ pinned to the left edge; `next` = › pinned to the right edge. */
  direction: 'prev' | 'next';
  /** Theme palette (surface fill, strong border, ink glyph). */
  colors: Palette;
  /** At that end (no wrap): greys out + stops intercepting pointer events. */
  disabled: boolean;
  /** Page one item toward `direction`. */
  onClick: () => void;
  /** Extra px to push the `prev` (‹) chevron right of the desktop nav rail; ignored for `next`. */
  leftInset?: number;
  /** Accessible label for the prev (‹) button. Default `'Previous'`. */
  prevLabel?: string;
  /** Accessible label for the next (›) button. Default `'Next'`. */
  nextLabel?: string;
  /** Optional query hook, forwarded as `data-testid` on the button. */
  testID?: string;
};
