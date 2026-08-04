import { useCallback, useEffect, useRef, useState } from 'react';

import { ChevronNav } from '@/components/ChevronNav/ChevronNav.web';
import { Spacing } from '@/constants/theme';
import type { Palette } from '@/constants/theme';

import type { TodayCarouselProps } from './types';

/** Query hook for the horizontal card-scroll row (and `createNodeMock` key). */
export const TODAY_CAROUSEL_SCROLL_TESTID = 'today-carousel-scroll';
/** Query hooks for the ‹ / › edge chevrons (kept stable for the deck tests). */
export const TODAY_PREV_TESTID = 'today-prev';
export const TODAY_NEXT_TESTID = 'today-next';

/**
 * Resting width (px) of a card column. Caps the reading width on a wide desktop
 * window (the same intent as the old centered column) while the band stays
 * full-bleed so cards can slide under the rail. Mirrors the Circles column feel.
 */
export const DEFAULT_COLUMN_MAX_WIDTH = 560;

/** Inter-card gap — the app's standard `Spacing.lg`, matching the board gutter rhythm. */
const GAP = Spacing.lg;

/**
 * Fraction of a card that peeks on EACH side in the centered "peek" layout — a
 * clean ~14% sliver of the neighbouring cards, mid-range of the intended 12–18%.
 * The centred card fills the rest of the viewport (minus the two inter-card
 * gaps), so `cardWidth = (viewport − 2·GAP) / (1 + 2·PEEK_FRACTION)`.
 */
export const PEEK_FRACTION = 0.14;
/** `1 + 2·PEEK_FRACTION` — the viewport→card divisor for the peek width math. */
const PEEK_DIVISOR = 1 + 2 * PEEK_FRACTION;

/**
 * Max pager dots shown at once — the same bounded, iOS-style sliding window the
 * native pager + Circles use. Beyond this the strip re-centers on the active dot
 * and its windowed edges shrink to signal more pages just out of view.
 */
const MAX_DOTS = 7;

/** Debounce (ms) after horizontal scrolling stops before the settled card is reported. */
const SETTLE_MS = 90;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Scoped structural CSS: a thin, subtle scrollbar so the band reads as a clean carousel. */
function scrollbarCss(c: Palette, isDark: boolean): string {
  if (!isDark) return '';
  return `.tdc-scroll::-webkit-scrollbar{height:8px}
.tdc-scroll::-webkit-scrollbar-thumb{background:${c.borderStrong};border-radius:999px}
.tdc-scroll::-webkit-scrollbar-track{background:transparent}`;
}

/**
 * Desktop-web Today deck carousel (WEB ONLY).
 *
 * Presents the loaded deck as a full-bleed horizontal "peek" band: ONE card sits
 * CENTRED in the content region to the right of the translucent nav rail, with a
 * ~{@link PEEK_FRACTION} sliver of each neighbour peeking on either side. Native
 * horizontal scroll (trackpad swipe / drag) and the ‹ / › edge chevrons page one
 * card at a time — centring the new card and sliding the outgoing one UNDER the
 * rail exactly like the Circles column board. Viewport-relative leading/trailing
 * gutters let the edge cards centre too: card 0 rests centred with an empty
 * gutter on its left and card 1 peeking on the right, and the last card can
 * centre with a gutter on its right. `activeIndex` is controlled by the `Today`
 * screen (chevrons / dots / arrow keys / deep-link focus all flow through
 * `onActiveIndexChange`); a user trackpad-swipe settle reports the newly centred
 * card back the same way.
 */
export function TodayCarousel({
  count,
  activeIndex,
  onActiveIndexChange,
  renderItem,
  itemKey,
  colors: c,
  isDark,
  header,
  railInset,
  canGrowPastEnd,
  onRequestGrow,
  columnMaxWidth = DEFAULT_COLUMN_MAX_WIDTH,
  renderWindow = 2,
}: TodayCarouselProps) {
  // Centred "peek" layout math (WEB CSS). The active card is CENTRED within the
  // content region to the RIGHT of the nav rail (so it never hides under the
  // rail), with a ~PEEK_FRACTION sliver of each neighbour peeking. Both the card
  // width and the leading/trailing scroll gutters are viewport-relative (`vw`)
  // so an EDGE card can still sit centred at the scroll extremes: card 0 rests
  // centred (empty gutter left, card 1 peeking right) and card n−1 can centre
  // with a gutter on its right. The width caps at `columnMaxWidth` for reading
  // comfort on a wide window (the extra room becomes symmetric empty margin
  // around the centred trio). `halfCardCss` is exactly half the resolved width,
  // so with `scrollPaddingLeft = railInset` the browser centre-snap lands card
  // `i` at `scrollLeft = i · pitch` — keeping the pitch-based scroll/settle math
  // below unchanged.
  const cardWidthCss = `min(${columnMaxWidth}px, calc((100vw - ${2 * GAP}px) / ${PEEK_DIVISOR}))`;
  const halfCardCss = `min(${columnMaxWidth / 2}px, calc((100vw - ${2 * GAP}px) / ${2 * PEEK_DIVISOR}))`;
  // Leading gutter that centres card 0 in the post-rail region at scrollLeft 0
  // (`railInset/2` shifts the centre past the rail; `50vw − halfCard` centres it).
  const leadingPadCss = `calc(${railInset / 2}px + 50vw - ${halfCardCss})`;
  // Trailing gutter so the LAST card can also centre; a touch generous (it drops
  // the `railInset/2` term), which only adds harmless empty scroll room.
  const trailingPadCss = `calc(50vw - ${halfCardCss})`;
  const scrollRowRef = useRef<HTMLDivElement | null>(null);
  // Mirror the controlled index into a ref so the (stable) scroll handler reads
  // the live value without being re-bound each render. Synced in an effect (not
  // during render) so the ref write never races React's render pass.
  const activeIndexRef = useRef(activeIndex);
  useEffect(() => {
    activeIndexRef.current = activeIndex;
  }, [activeIndex]);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // True only while a REAL user scroll gesture (wheel / drag / touch) is in
  // flight. The settle handler trusts a reported card position ONLY when this is
  // set, so programmatic scrolls (our own `scrollToIndex`) and — critically — the
  // browser's scroll-anchoring reflow that fires when leading cards are PREPENDED
  // after an async data load can never hijack the controlled index. Reset once a
  // settle is consumed; a subsequent gesture re-arms it via the pointer handlers.
  const userScrollingRef = useRef(false);
  // The deck size the carousel last aligned to, so a change in `count` (the deck
  // composition changed — e.g. birthday/daily cards arrived and were prepended)
  // can re-assert the controlled index rather than following the anchored scroll.
  const alignedCountRef = useRef(count);
  // Mirror the growth props into refs so the (stable) settle handler always reads
  // their CURRENT values — these props can change between renders, and the handler
  // must never call a stale `onRequestGrow` nor read a stale `canGrowPastEnd`.
  const canGrowPastEndRef = useRef(canGrowPastEnd);
  useEffect(() => {
    canGrowPastEndRef.current = canGrowPastEnd;
  }, [canGrowPastEnd]);
  const onRequestGrowRef = useRef(onRequestGrow);
  useEffect(() => {
    onRequestGrowRef.current = onRequestGrow;
  }, [onRequestGrow]);

  // High-water mark of the furthest index the mount window has ever reached, so
  // every card the user has ALREADY reached stays mounted. The old symmetric
  // ±renderWindow band dropped cards BEHIND the active index: advancing then
  // swiping back re-mounted them, re-running each card's mount work (its avatar
  // reload, entrance animation, and any local state) — the reported "loaded
  // cards disappear and have to be re-loaded as the user swipes back". Instead
  // we mount every card from 0 up to `mountUpTo` = max(high-water, forward
  // window): the forward edge (`activeIndex + renderWindow`) still pre-mounts
  // the incoming neighbour the SAME render the index advances (no perceived
  // load), while retreating never shrinks the mounted set, so a revisited card
  // is still there. Bounded by how far the user has actually travelled (the deck
  // itself grows lazily), which is the intended memory-vs-UX trade: never lose a
  // loaded card when swiping back. The retained mark is held in state and bumped
  // in an effect (never mutated during render) so subsequent renders read it.
  const [maxMountedIndex, setMaxMountedIndex] = useState(activeIndex + renderWindow);
  const mountUpTo = Math.max(maxMountedIndex, activeIndex + renderWindow);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- monotonic high-water mark; grows the retained-mount window as the active index advances (the forward window still pre-mounts the incoming neighbour synchronously via `mountUpTo`)
    if (mountUpTo > maxMountedIndex) setMaxMountedIndex(mountUpTo);
  }, [mountUpTo, maxMountedIndex]);

  // One column's pitch: the live (responsive) card width + the inter-card gap,
  // measured from the first rendered item with the max-width constant as a
  // fallback (mirrors the Circles board's `pageColumns`).
  const measurePitch = useCallback(() => {
    const el = scrollRowRef.current;
    const first =
      el && typeof el.querySelector === 'function'
        ? (el.querySelector('.tdc-item') as HTMLElement | null)
        : null;
    const width = first?.getBoundingClientRect?.().width ?? columnMaxWidth;
    return width + GAP;
  }, [columnMaxWidth]);

  const scrollToIndex = useCallback(
    (index: number, smooth: boolean) => {
      const el = scrollRowRef.current;
      if (!el) return;
      const left = index * measurePitch();
      if (typeof el.scrollTo === 'function') {
        el.scrollTo({ left, behavior: smooth ? 'smooth' : 'auto' });
      } else if (typeof el.scrollLeft === 'number') {
        el.scrollLeft = left;
      }
    },
    [measurePitch],
  );

  // Bring the active card into view whenever the controlled index changes
  // (chevron / dot / arrow key / deep-link focus) with a smooth glide. The user's
  // own trackpad swipe settles here too, harmlessly re-aligning to the card it
  // just landed on.
  useEffect(() => {
    scrollToIndex(activeIndex, true);
  }, [activeIndex, scrollToIndex]);

  // Re-assert the controlled index when the DECK COMPOSITION changes (`count`).
  // On a fresh web open the people/nudges load asynchronously: the first paint's
  // deck is just the caught-up card (index 0), then birthday/daily cards arrive
  // and are PREPENDED, shifting the caught-up card to a higher index. Left to the
  // browser, scroll-anchoring keeps the caught-up card centred and the settle
  // handler would follow it — parking the deck on "you're up to date" instead of
  // the intended leading card. Snapping back to the controlled `activeIndex`
  // (instantly, so there's no visible glide) keeps the opening card correct.
  useEffect(() => {
    if (alignedCountRef.current === count) return;
    alignedCountRef.current = count;
    scrollToIndex(activeIndexRef.current, false);
  }, [count, scrollToIndex]);

  useEffect(
    () => () => {
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    },
    [],
  );

  // Arm the settle handler: a real user scroll gesture is starting (a trackpad
  // wheel, a scrollbar drag, or a touch pan). Bound to the scroll row so ONLY
  // user-initiated scrolls can later report a settled card — programmatic
  // scrolls and the browser's anchoring reflow never fire these.
  const markUserScroll = useCallback(() => {
    userScrollingRef.current = true;
  }, []);

  // Native horizontal scroll = swipe/pan. Debounced to the SETTLE point (fires
  // only once scrolling stops) so a trackpad swipe reports the newly centered
  // card back as the active index. A settle is trusted ONLY when it follows a
  // real user gesture (`userScrollingRef`); our own programmatic scrolls and the
  // scroll-anchoring reflow after an async deck-prepend never set that flag, so
  // they can't feed back and hijack the controlled index.
  //
  // A user swipe that reaches the last loaded card also GROWS the deck — exactly
  // like the › chevron's `handleNext` — so swiping/dragging to the end pulls in
  // new cards instead of dead-ending (only the chevron used to). Reads the growth
  // props from refs so it never acts on a stale `canGrowPastEnd`/`onRequestGrow`.
  const handleScroll = useCallback(() => {
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = setTimeout(() => {
      if (!userScrollingRef.current) return;
      userScrollingRef.current = false;
      const el = scrollRowRef.current;
      if (!el || typeof el.scrollLeft !== 'number') return;
      const nearest = clamp(Math.round(el.scrollLeft / measurePitch()), 0, Math.max(0, count - 1));
      if (nearest !== activeIndexRef.current) onActiveIndexChange(nearest);
      // Landing WITHIN ONE card of the last loaded card (not just ON it) while
      // the feed can still grow extends the deck early, so the next card already
      // exists — mounted in the ±renderWindow band — before the user swipes onto
      // it. Mirrors the chevron's grow-at-the-end intent, one card sooner.
      if (nearest >= count - 2 && canGrowPastEndRef.current) onRequestGrowRef.current();
    }, SETTLE_MS);
  }, [count, measurePitch, onActiveIndexChange]);

  const prevDisabled = activeIndex <= 0;
  const atLoadedEnd = activeIndex >= count - 1;
  const nextDisabled = atLoadedEnd && !canGrowPastEnd;

  const handlePrev = useCallback(() => {
    onActiveIndexChange(Math.max(0, activeIndex - 1));
  }, [activeIndex, onActiveIndexChange]);

  const handleNext = useCallback(() => {
    // At the loaded end while the feed can still grow, Next extends the deck
    // rather than dead-ending (the newly loaded card becomes reachable next).
    if (atLoadedEnd) {
      if (canGrowPastEnd) onRequestGrow();
      return;
    }
    onActiveIndexChange(activeIndex + 1);
  }, [atLoadedEnd, canGrowPastEnd, onRequestGrow, activeIndex, onActiveIndexChange]);

  // Clickable position strip: the same bounded, iOS-style sliding window the
  // native pager uses, each dot jumping the carousel to its represented card.
  const dotCount = Math.min(count, MAX_DOTS);
  const dotWindowStart =
    count > dotCount ? clamp(activeIndex - Math.floor(dotCount / 2), 0, count - dotCount) : 0;

  return (
    <div
      style={{
        // Full-bleed root painting the THEMED background so the band's transparent
        // content bleeds UNDER the Electron nav rail — the rail's backdrop-filter
        // then samples the cards scrolling beneath it (identical to the Circles
        // board's Option-B rail transparency). Content is inset by `gutterLeft` so
        // nothing rests hidden behind the rail.
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        boxSizing: 'border-box',
        background: c.bg,
        color: c.ink,
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',
      }}>
      <style>{scrollbarCss(c, isDark)}</style>

      {header ? (
        <div style={{ padding: '16px 20px 8px', paddingLeft: leadingPadCss }}>{header}</div>
      ) : null}

      {/* Card-scroll area wrapper: a relative box so the ‹ / › chevrons pin,
          vertically centered, to its edges over the cards (like the Circles board).
          `minHeight: 0` lets the inner scroll row size correctly in the flex column. */}
      <div style={{ position: 'relative', flex: 1, display: 'flex', minHeight: 0 }}>
        <div
          className="tdc-scroll"
          data-testid={TODAY_CAROUSEL_SCROLL_TESTID}
          ref={scrollRowRef}
          onScroll={handleScroll}
          onWheel={markUserScroll}
          onPointerDown={markUserScroll}
          onTouchStart={markUserScroll}
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'row',
            gap: GAP,
            paddingTop: 8,
            paddingBottom: 20,
            // Viewport-relative gutters (scroll WITH the content) that centre the
            // edge cards: the leading gutter parks card 0 centred at scrollLeft 0
            // (empty gutter left, card 1 peeking right), the trailing gutter lets
            // the last card centre. As the user pages, earlier cards pass UNDER
            // the translucent rail and show through its blur — the Circles effect.
            paddingLeft: leadingPadCss,
            paddingRight: trailingPadCss,
            // Snap cards to the centre of the region to the RIGHT of the rail, so
            // the active card is centred there rather than hidden under the rail.
            scrollPaddingLeft: railInset,
            overflowX: 'auto',
            // Stop the browser from preserving the previously-centred card's
            // scroll position when LEADING cards are prepended (the async data
            // load): without this, anchoring keeps the caught-up card centred and
            // the settle handler follows it off the intended leading card.
            overflowAnchor: 'none',
            alignItems: 'center',
            boxSizing: 'border-box',
            scrollSnapType: 'x mandatory',
          }}>
          {Array.from({ length: count }, (_, index) => {
            // Mount every card up to the high-water mark (see `mountUpTo`): all
            // previously-reached cards stay mounted so swiping BACK never
            // re-loads them, while the forward edge still pre-mounts the
            // incoming neighbour as the active index advances.
            const mounted = index <= mountUpTo;
            return (
              <div
                key={itemKey(index)}
                className="tdc-item"
                data-index={index}
                // Marks the resting card for assistive tech (and the deck tests);
                // neighbors stay mounted for the slide but only one is current.
                aria-current={index === activeIndex ? true : undefined}
                style={{
                  flex: '0 0 auto',
                  // Card width leaves room for a ~PEEK_FRACTION sliver of each
                  // neighbour; centred via `scrollSnapAlign: center` + the
                  // viewport-relative gutters above (see the layout math).
                  width: cardWidthCss,
                  scrollSnapAlign: 'center',
                  // Soft-lock to ONE card per swipe: `always` forces the scroll
                  // to STOP at this snap point even under a fast flick, so a
                  // single gesture can't skate past multiple cards — it always
                  // settles centred on the next card. Pairs with the container's
                  // `scroll-snap-type: x mandatory`. Purely CSS-native; the
                  // settle math, gesture gate, and grow logic are untouched.
                  scrollSnapStop: 'always',
                  display: 'flex',
                }}>
                {/* Virtualize FORWARD only: mount every card the user has reached
                    (≤ the high-water mark) plus the pre-mounted incoming
                    neighbour, so a large reconnect feed stays light AHEAD while
                    already-seen cards behind stay mounted (no reload on swipe
                    back). Off-window items keep their column width (empty) to
                    preserve the scroll geometry. */}
                {mounted ? <div style={{ width: '100%' }}>{renderItem(index)}</div> : null}
              </div>
            );
          })}
        </div>

        {/* Edge chevrons that page the deck one card at a time — the SAME shared
            affordance the Circles column board uses, for visual consistency. */}
        <ChevronNav
          direction="prev"
          colors={c}
          disabled={prevDisabled}
          onClick={handlePrev}
          prevLabel="Previous card"
          testID={TODAY_PREV_TESTID}
          leftInset={railInset}
        />
        <ChevronNav
          direction="next"
          colors={c}
          disabled={nextDisabled}
          onClick={handleNext}
          nextLabel="Next card"
          testID={TODAY_NEXT_TESTID}
        />
      </div>

      <div
        style={{
          display: 'flex',
          flexDirection: 'row',
          justifyContent: 'center',
          alignItems: 'center',
          gap: 7,
          paddingBottom: 20,
        }}>
        {Array.from({ length: dotCount }, (_, slot) => {
          const represented = dotWindowStart + slot;
          const active = represented === activeIndex;
          const shrunk =
            (slot === 0 && dotWindowStart > 0) ||
            (slot === dotCount - 1 && dotWindowStart + dotCount < count);
          return (
            <button
              key={slot}
              type="button"
              onClick={() => onActiveIndexChange(represented)}
              aria-label={`Go to card ${represented + 1}`}
              data-testid={active ? 'web-pager-dot-active' : 'web-pager-dot'}
              style={{
                border: 'none',
                padding: 0,
                cursor: 'pointer',
                borderRadius: 999,
                background: active ? c.accent : c.faintest,
                width: active ? 22 : shrunk ? 5 : 8,
                height: shrunk ? 5 : 8,
              }}
            />
          );
        })}
      </div>
    </div>
  );
}
