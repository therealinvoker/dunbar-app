/// <reference types="jest" />
import { useEffect, type ReactElement } from 'react';
import { View } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import { BrightColors, type Palette } from '@/constants/theme';

import { TodayCarousel as TodayCarouselNative } from './TodayCarousel';
import {
  TodayCarousel as TodayCarouselWeb,
  TODAY_CAROUSEL_SCROLL_TESTID,
  TODAY_NEXT_TESTID,
  TODAY_PREV_TESTID,
} from './TodayCarousel.web';
import type { TodayCarouselProps } from './types';

const colors = BrightColors as Palette;

const byAria = (tree: TestRenderer.ReactTestRenderer, label: string): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props?.['aria-label'] === label);

const byTestID = (tree: TestRenderer.ReactTestRenderer, id: string): ReactTestInstance | undefined =>
  tree.root.findAll((n) => n.props?.['data-testid'] === id)[0];

const itemBoxes = (tree: TestRenderer.ReactTestRenderer): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props?.className === 'tdc-item');

function makeProps(overrides: Partial<TodayCarouselProps> = {}): TodayCarouselProps {
  return {
    count: 4,
    activeIndex: 0,
    onActiveIndexChange: jest.fn(),
    renderItem: (index: number) => <View testID={`card-${index}`} />,
    itemKey: (index: number) => `k-${index}`,
    colors,
    isDark: false,
    railInset: 0,
    canGrowPastEnd: false,
    onRequestGrow: jest.fn(),
    ...overrides,
  };
}

/** Scroll-node mock so the row reports geometry + records `scrollTo` (mirrors the Circles board test). */
const scrollNodeMock = () => ({
  scrollTo: jest.fn(),
  scrollLeft: 0,
  clientWidth: 500,
  scrollWidth: 1500,
  querySelector: () => ({ getBoundingClientRect: () => ({ width: 300 }) }),
});

function renderWeb(
  props: TodayCarouselProps,
  scrollMock?: ReturnType<typeof scrollNodeMock>,
): TestRenderer.ReactTestRenderer {
  const createNodeMock = (el: ReactElement) =>
    scrollMock && (el.props as { 'data-testid'?: string })['data-testid'] === TODAY_CAROUSEL_SCROLL_TESTID
      ? scrollMock
      : null;
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<TodayCarouselWeb {...props} />, { createNodeMock });
  });
  return tree;
}

describe('TodayCarousel (native stub)', () => {
  it('should render nothing on native — the swipe pager is the native path', () => {
    const tree = TestRenderer.create(<TodayCarouselNative {...makeProps()} />);

    const json = tree.toJSON();

    expect(json).toBeNull();
  });
});

describe('TodayCarousel (web)', () => {
  it('should render the provided header block', () => {
    const tree = renderWeb(makeProps({ header: <View testID="today-header" /> }));

    // The header slot carries arbitrary (RN) nodes verbatim; the fixture marks
    // its View with a plain `testID` (not the DOM `data-testid` the chevrons use).
    const header = tree.root.findAll((n) => n.props.testID === 'today-header')[0];

    expect(header).toBeDefined();
  });

  it('should render one column box per deck item', () => {
    const tree = renderWeb(makeProps({ count: 4 }));

    const boxes = itemBoxes(tree);

    expect(boxes).toHaveLength(4);
  });

  it('should centre-snap each card for the peek layout', () => {
    const tree = renderWeb(makeProps({ count: 4 }));

    const firstBox = itemBoxes(tree)[0];

    expect(firstBox?.props.style.scrollSnapAlign).toBe('center');
  });

  it('should soft-lock swiping: mandatory snap type + always snap-stop on every card', () => {
    const tree = renderWeb(makeProps({ count: 4 }));

    const scrollRow = byTestID(tree, TODAY_CAROUSEL_SCROLL_TESTID);
    const boxes = itemBoxes(tree);
    const everyBoxStops = boxes.every((box) => box.props.style.scrollSnapStop === 'always');

    // Container enforces mandatory snapping; each card is an `always` snap-stop
    // so a single swipe can't flick past neighbours — it settles one card over.
    expect(scrollRow?.props.style.scrollSnapType).toBe('x mandatory');
    expect(everyBoxStops).toBe(true);
  });

  it('should start centred on the first card (index 0 is active on mount)', () => {
    const tree = renderWeb(makeProps({ activeIndex: 0, count: 4 }));

    const boxes = itemBoxes(tree);

    expect(boxes[0]?.props['aria-current']).toBe(true);
    expect(boxes[1]?.props['aria-current']).toBeUndefined();
  });

  it('should keep the centred card marked when the chevron advances by one', () => {
    // The chevron reports index+1; the parent re-renders with the new active
    // index, which is what marks (and centres) the next card.
    const tree = renderWeb(makeProps({ activeIndex: 2, count: 4 }));

    const boxes = itemBoxes(tree);

    expect(boxes[2]?.props['aria-current']).toBe(true);
    expect(boxes[1]?.props['aria-current']).toBeUndefined();
    expect(boxes[3]?.props['aria-current']).toBeUndefined();
  });

  it('should disable Prev on the first card and enable Next', () => {
    const tree = renderWeb(makeProps({ activeIndex: 0, count: 4 }));

    const prev = byTestID(tree, TODAY_PREV_TESTID);
    const next = byTestID(tree, TODAY_NEXT_TESTID);

    expect(prev?.props.disabled).toBe(true);
    expect(next?.props.disabled).toBe(false);
  });

  it('should advance the active index when Next is pressed', () => {
    const onActiveIndexChange = jest.fn();
    const tree = renderWeb(makeProps({ activeIndex: 0, count: 4, onActiveIndexChange }));

    act(() => {
      byTestID(tree, TODAY_NEXT_TESTID)?.props.onClick();
    });

    expect(onActiveIndexChange).toHaveBeenCalledWith(1);
  });

  it('should disable Next at the loaded end when the feed is exhausted', () => {
    const tree = renderWeb(makeProps({ activeIndex: 3, count: 4, canGrowPastEnd: false }));

    const next = byTestID(tree, TODAY_NEXT_TESTID);

    expect(next?.props.disabled).toBe(true);
  });

  it('should grow the feed (not advance) when Next is pressed at the loaded end while growable', () => {
    const onActiveIndexChange = jest.fn();
    const onRequestGrow = jest.fn();
    const tree = renderWeb(
      makeProps({ activeIndex: 3, count: 4, canGrowPastEnd: true, onActiveIndexChange, onRequestGrow }),
    );

    act(() => {
      byTestID(tree, TODAY_NEXT_TESTID)?.props.onClick();
    });

    expect(onRequestGrow).toHaveBeenCalledTimes(1);
    expect(onActiveIndexChange).not.toHaveBeenCalled();
  });

  it('should jump to a card when its dot is clicked', () => {
    const onActiveIndexChange = jest.fn();
    const tree = renderWeb(makeProps({ activeIndex: 0, count: 4, onActiveIndexChange }));

    // Small deck → dots map 1:1; the second dot represents deck index 1.
    const dots = tree.root.findAll(
      (n) => typeof n.props?.['data-testid'] === 'string' && n.props['data-testid'].startsWith('web-pager-dot'),
    );
    act(() => {
      dots[1]?.props.onClick();
    });

    expect(onActiveIndexChange).toHaveBeenCalledWith(1);
  });

  it('should virtualize: only render cards within the render window of the active index', () => {
    const renderItem = jest.fn((index: number) => <View testID={`card-${index}`} />);
    renderWeb(makeProps({ count: 6, activeIndex: 0, renderWindow: 1, renderItem }));

    const rendered = renderItem.mock.calls.map(([i]) => i);

    // window 1 around index 0 → cards 0 and 1 mount; a far card (3) does not.
    expect(rendered).toContain(0);
    expect(rendered).toContain(1);
    expect(rendered).not.toContain(3);
  });

  it('should default to a ±2 render window so the incoming neighbour is pre-mounted', () => {
    const renderItem = jest.fn((index: number) => <View testID={`card-${index}`} />);
    // No `renderWindow` override → the default applies.
    renderWeb(makeProps({ count: 6, activeIndex: 2, renderItem }));

    const rendered = renderItem.mock.calls.map(([i]) => i);

    // Default window (2) around index 2 → cards 0..4 mount, including index 4 —
    // the neighbour's neighbour that slides into the peek band on a swipe, so it
    // is already rendered rather than mounting only after the swipe settles. A
    // far card (5, distance 3) stays virtualized out.
    expect(rendered).toContain(4);
    expect(rendered).not.toContain(5);
  });

  it('should keep an already-seen card MOUNTED (not reloaded) after scrolling away and back', () => {
    // A card body that records each MOUNT (not re-render), so a remount — which
    // re-runs the real card's avatar reload / entrance animation / local state
    // (the reported "reload on swipe back") — is observable via a mount counter.
    const mounts: Record<number, number> = {};
    const MountTracker = ({ index }: { index: number }) => {
      useEffect(() => {
        mounts[index] = (mounts[index] ?? 0) + 1;
      }, [index]);
      return <View testID={`card-${index}`} />;
    };
    const renderItem = (index: number) => <MountTracker index={index} />;
    const base = { count: 8, renderWindow: 1, renderItem } as const;

    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<TodayCarouselWeb {...makeProps({ ...base, activeIndex: 0 })} />);
    });
    act(() => {
      // Swipe forward well past card 0 (out of the ±1 render window)…
      tree.update(<TodayCarouselWeb {...makeProps({ ...base, activeIndex: 5 })} />);
    });
    act(() => {
      // …then swipe back to card 0.
      tree.update(<TodayCarouselWeb {...makeProps({ ...base, activeIndex: 0 })} />);
    });

    // Card 0 mounted exactly ONCE across the round-trip: retained the whole time
    // rather than unmounted behind the active index and re-created (reloaded) on
    // the way back. Under the old symmetric ±window this read 2.
    expect(mounts[0]).toBe(1);
  });

  it('should report the settled card back after a trackpad swipe (native scroll)', () => {
    jest.useFakeTimers();
    try {
      const onActiveIndexChange = jest.fn();
      const scrollMock = scrollNodeMock();
      const tree = renderWeb(
        makeProps({ activeIndex: 0, count: 4, onActiveIndexChange }),
        scrollMock,
      );

      // A real trackpad swipe arms the settle handler (wheel), then scrolls two
      // columns over (pitch = 300 + 16 gap).
      const scrollRow = byTestID(tree, TODAY_CAROUSEL_SCROLL_TESTID);
      scrollMock.scrollLeft = 2 * (300 + 16);
      act(() => {
        scrollRow?.props.onWheel();
        scrollRow?.props.onScroll();
      });
      act(() => {
        jest.advanceTimersByTime(120);
      });

      expect(onActiveIndexChange).toHaveBeenCalledWith(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('should ignore a settle that is not preceded by a user gesture (programmatic / anchoring reflow)', () => {
    jest.useFakeTimers();
    try {
      const onActiveIndexChange = jest.fn();
      const scrollMock = scrollNodeMock();
      const tree = renderWeb(
        makeProps({ activeIndex: 0, count: 4, onActiveIndexChange }),
        scrollMock,
      );

      // A reflow (e.g. the browser's scroll-anchoring after a deck change) moves
      // scrollLeft but fires NO user gesture — and lands in the moments right
      // after our own mount scroll, so the settle must be a no-op rather than
      // hijacking the controlled index.
      scrollMock.scrollLeft = 2 * (300 + 16);
      act(() => {
        byTestID(tree, TODAY_CAROUSEL_SCROLL_TESTID)?.props.onScroll();
      });
      act(() => {
        jest.advanceTimersByTime(120);
      });

      expect(onActiveIndexChange).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('should follow a scroll that fires no gesture at all, long after our own last scroll', () => {
    jest.useFakeTimers();
    try {
      const onActiveIndexChange = jest.fn();
      const scrollMock = scrollNodeMock();
      const tree = renderWeb(
        makeProps({ activeIndex: 0, count: 4, onActiveIndexChange }),
        scrollMock,
      );

      // Dragging the browser's own scrollbar (and the scroll the browser runs
      // when focus tabs onto a control in an off-centre card) moves the row
      // without dispatching wheel / pointer / touch to it — the deck visibly
      // sits on a new card, so the indicator has to follow it there. Nothing
      // programmatic has happened for a while, which is what separates this
      // from the anchoring reflow above.
      act(() => {
        jest.advanceTimersByTime(2000);
      });
      scrollMock.scrollLeft = 2 * (300 + 16);
      act(() => {
        byTestID(tree, TODAY_CAROUSEL_SCROLL_TESTID)?.props.onScroll();
      });
      act(() => {
        jest.advanceTimersByTime(120);
      });

      expect(onActiveIndexChange).toHaveBeenCalledWith(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('should not re-report our own smooth scroll once it arrives, however long it glides', () => {
    jest.useFakeTimers();
    try {
      const onActiveIndexChange = jest.fn();
      const scrollMock = scrollNodeMock();
      const tree = renderWeb(
        makeProps({ activeIndex: 2, count: 8, onActiveIndexChange }),
        scrollMock,
      );

      // A long programmatic glide (a dot jump across the deck) outlives the
      // grace window, so it is the RESTING POSITION that has to identify it as
      // ours: it comes to rest exactly on the card we asked for.
      act(() => {
        jest.advanceTimersByTime(2000);
      });
      scrollMock.scrollLeft = 2 * (300 + 16);
      act(() => {
        byTestID(tree, TODAY_CAROUSEL_SCROLL_TESTID)?.props.onScroll();
      });
      act(() => {
        jest.advanceTimersByTime(120);
      });

      expect(onActiveIndexChange).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('should paint no scrollbar under the card band', () => {
    const tree = renderWeb(makeProps({ activeIndex: 0, count: 4 }));

    const css = tree.root
      .findAll((n) => n.type === 'style')
      .map((n) => String(n.children))
      .join('\n');
    const scrollRow = byTestID(tree, TODAY_CAROUSEL_SCROLL_TESTID);

    // Chrome painted a bar beneath the cards for what is deliberate carousel
    // overflow. The bar goes; the scrolling — and the snap that makes it page
    // one card at a time — stays.
    expect(css).toContain('.tdc-scroll::-webkit-scrollbar{display:none}');
    expect(css).toContain('scrollbar-width:none');
    expect(scrollRow?.props.style.overflowX).toBe('auto');
  });

  it('should grow the deck when a user swipe settles on the last loaded card while growable', () => {
    jest.useFakeTimers();
    try {
      const onRequestGrow = jest.fn();
      const scrollMock = scrollNodeMock();
      const tree = renderWeb(
        makeProps({ activeIndex: 0, count: 4, canGrowPastEnd: true, onRequestGrow }),
        scrollMock,
      );

      // A real trackpad swipe/drag arms the settle handler, then scrolls all the
      // way to the last loaded card (index 3; pitch = 300 + 16 gap).
      const scrollRow = byTestID(tree, TODAY_CAROUSEL_SCROLL_TESTID);
      scrollMock.scrollLeft = 3 * (300 + 16);
      act(() => {
        scrollRow?.props.onPointerDown();
        scrollRow?.props.onScroll();
      });
      act(() => {
        jest.advanceTimersByTime(120);
      });

      expect(onRequestGrow).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('should grow the deck one card early when a swipe settles WITHIN ONE card of the end', () => {
    jest.useFakeTimers();
    try {
      const onRequestGrow = jest.fn();
      const scrollMock = scrollNodeMock();
      const tree = renderWeb(
        makeProps({ activeIndex: 0, count: 5, canGrowPastEnd: true, onRequestGrow }),
        scrollMock,
      );

      // A real swipe settles on the SECOND-TO-LAST card (index 3 of 5; pitch =
      // 300 + 16 gap) — within one card of the end. The deck grows early so the
      // next card already exists (mounted in the ±window) before the user reaches
      // the edge, instead of mounting only once they land ON the last card.
      const scrollRow = byTestID(tree, TODAY_CAROUSEL_SCROLL_TESTID);
      scrollMock.scrollLeft = 3 * (300 + 16);
      act(() => {
        scrollRow?.props.onPointerDown();
        scrollRow?.props.onScroll();
      });
      act(() => {
        jest.advanceTimersByTime(120);
      });

      expect(onRequestGrow).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('should NOT grow the deck when a swipe settles more than one card from the end', () => {
    jest.useFakeTimers();
    try {
      const onRequestGrow = jest.fn();
      const scrollMock = scrollNodeMock();
      const tree = renderWeb(
        makeProps({ activeIndex: 0, count: 5, canGrowPastEnd: true, onRequestGrow }),
        scrollMock,
      );

      // Settle on index 2 of 5 — two cards from the end, outside the early-grow
      // threshold, so the deck must not grow yet.
      const scrollRow = byTestID(tree, TODAY_CAROUSEL_SCROLL_TESTID);
      scrollMock.scrollLeft = 2 * (300 + 16);
      act(() => {
        scrollRow?.props.onPointerDown();
        scrollRow?.props.onScroll();
      });
      act(() => {
        jest.advanceTimersByTime(120);
      });

      expect(onRequestGrow).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('should NOT grow the deck when a user swipe reaches the end but the feed is exhausted', () => {
    jest.useFakeTimers();
    try {
      const onRequestGrow = jest.fn();
      const scrollMock = scrollNodeMock();
      const tree = renderWeb(
        makeProps({ activeIndex: 0, count: 4, canGrowPastEnd: false, onRequestGrow }),
        scrollMock,
      );

      // Same swipe to the last loaded card, but the feed can't grow → no request.
      const scrollRow = byTestID(tree, TODAY_CAROUSEL_SCROLL_TESTID);
      scrollMock.scrollLeft = 3 * (300 + 16);
      act(() => {
        scrollRow?.props.onPointerDown();
        scrollRow?.props.onScroll();
      });
      act(() => {
        jest.advanceTimersByTime(120);
      });

      expect(onRequestGrow).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('should re-center on the controlled index when the deck grows, ignoring the anchored settle', () => {
    jest.useFakeTimers();
    try {
      const onActiveIndexChange = jest.fn();
      const scrollMock = scrollNodeMock();
      // Fresh open: the async load hasn't resolved, so the deck is a single card
      // (the caught-up card at index 0).
      const tree = renderWeb(
        makeProps({ activeIndex: 0, count: 1, onActiveIndexChange }),
        scrollMock,
      );
      scrollMock.scrollTo.mockClear();

      // Data loads: leading (birthday/daily) cards are prepended → count grows,
      // but the controlled index stays 0 (the new far-left card).
      act(() => {
        tree.update(
          <TodayCarouselWeb {...makeProps({ activeIndex: 0, count: 4, onActiveIndexChange })} />,
        );
      });

      // The carousel re-asserts the controlled index (scrolls back to it) rather
      // than following the anchored scroll position.
      expect(scrollMock.scrollTo).toHaveBeenCalled();

      // The anchoring reflow then fires a NON-user settle reporting the caught-up
      // card's shifted position (deck index 3) — it must NOT change the index.
      scrollMock.scrollLeft = 3 * (300 + 16);
      act(() => {
        byTestID(tree, TODAY_CAROUSEL_SCROLL_TESTID)?.props.onScroll();
      });
      act(() => {
        jest.advanceTimersByTime(120);
      });

      expect(onActiveIndexChange).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('should scroll the row to the active card on mount', () => {
    const scrollMock = scrollNodeMock();

    renderWeb(makeProps({ activeIndex: 0, count: 4 }), scrollMock);

    expect(scrollMock.scrollTo).toHaveBeenCalled();
  });

  it('should reflect the centred card in the pager dots', () => {
    // Small deck → dots map 1:1; with card index 1 centred, the active dot is
    // the one representing card 2 (index 1).
    const tree = renderWeb(makeProps({ activeIndex: 1, count: 4 }));

    const activeDot = byTestID(tree, 'web-pager-dot-active');

    expect(activeDot?.props['aria-label']).toBe('Go to card 2');
  });

  it('should expose accessible Previous/Next card controls', () => {
    const tree = renderWeb(makeProps({ activeIndex: 1, count: 4, canGrowPastEnd: true }));

    const prev = byAria(tree, 'Previous card');
    const next = byAria(tree, 'Next card');

    expect(prev).toHaveLength(1);
    expect(next).toHaveLength(1);
  });

  it('should wear the shared tall rounded-rectangle chevrons (consistent with the Circles board)', () => {
    const tree = renderWeb(makeProps({ activeIndex: 1, count: 4, canGrowPastEnd: true }));

    // The deck shares the Circles board's tall look: 40×60, borderRadius 10,
    // 30px glyph.
    const nextStyle = byAria(tree, 'Next card')[0].props.style;

    expect(nextStyle.width).toBe(40);
    expect(nextStyle.height).toBe(60);
    expect(nextStyle.borderRadius).toBe(10);
    expect(nextStyle.fontSize).toBe(30);
  });
});
