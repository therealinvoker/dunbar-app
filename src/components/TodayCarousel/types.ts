import type { ReactNode } from 'react';

import type { Palette } from '@/constants/theme';

/**
 * Props for the desktop-web Today deck carousel — a full-bleed horizontal band
 * of connect-cards that mirrors the Circles column board: the resting card
 * clears the translucent left nav rail, and paging / swiping slides cards
 * UNDERNEATH that rail (the band is full-bleed and its leading padding scrolls
 * with the content). The deck logic (which card is active, lazy-feed growth,
 * deep-link focus) stays in the `Today` screen; this component is the presentation
 * + swipe/chevron surface. WEB ONLY — the native sibling renders nothing.
 */
export type TodayCarouselProps = {
  /** Total loaded deck length. */
  count: number;
  /** Controlled active deck index (owned by `Today`). */
  activeIndex: number;
  /** Report a new active index — from a chevron, a dot, or a trackpad-swipe settle. */
  onActiveIndexChange: (index: number) => void;
  /**
   * Render one deck item's card body. Only called for items within the render
   * window (virtualization); off-window items keep their column width but mount
   * no card, so a huge reconnect feed stays light.
   */
  renderItem: (index: number) => ReactNode;
  /**
   * Stable key per item so React REMOUNTS a fresh card when the shown person
   * changes (advance / backfill / dot jump) — matching the native pager's keyed
   * pages, so a retired card never leaves its faded-out state on the next person.
   */
  itemKey: (index: number) => string;
  colors: Palette;
  isDark: boolean;
  /** Page header block (eyebrow / title / subhead), inset past the rail above the band. */
  header?: ReactNode;
  /** Left inset (px) that clears the desktop nav rail (`desktopRailInset()`); 0 on standalone web. */
  railInset: number;
  /** True while the reconnect feed can still grow — keeps Next enabled at the loaded end. */
  canGrowPastEnd: boolean;
  /** Pressing Next at the loaded end (when `canGrowPastEnd`) grows the lazy feed. */
  onRequestGrow: () => void;
  /** Max resting width (px) of a card column. Default {@link DEFAULT_COLUMN_MAX_WIDTH}. */
  columnMaxWidth?: number;
  /**
   * Virtualization radius: only items within this many of `activeIndex` mount a
   * card. Default 2 — so the neighbour that slides into the peek band on a swipe
   * is already mounted (not rendered only after the swipe settles).
   */
  renderWindow?: number;
};
