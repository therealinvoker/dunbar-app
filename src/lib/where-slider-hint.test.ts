/// <reference types="jest" />
import {
  hintHandleRange,
  shouldShowWhereSliderHint,
  WHERE_SLIDER_HINT_CAPTION,
  WHERE_SLIDER_HINT_FLAG_KEY,
} from './where-slider-hint';

describe('shouldShowWhereSliderHint', () => {
  it('should show when the flag is unset', () => {
    const show = shouldShowWhereSliderHint(undefined);

    expect(show).toBe(true);
  });

  it('should show while the flag is explicitly cleared for a replay', () => {
    const show = shouldShowWhereSliderHint('0');

    expect(show).toBe(true);
  });

  it('should not show once the seen flag is set', () => {
    const show = shouldShowWhereSliderHint('1');

    expect(show).toBe(false);
  });
});

describe('hintHandleRange', () => {
  it('should sweep from the inset to the far edge inset', () => {
    const range = hintHandleRange(300, 18);

    expect(range).toEqual({ from: 18, to: 282 });
  });

  it('should collapse to a zero-length range at the inset for a too-narrow track', () => {
    const range = hintHandleRange(20, 18);

    expect(range).toEqual({ from: 18, to: 18 });
  });
});

describe('constants', () => {
  it('should key persistence on the Where hint flag', () => {
    const key = WHERE_SLIDER_HINT_FLAG_KEY;

    expect(key).toBe('where_slider_hint_seen');
  });

  it('should provide a single-line explanatory caption', () => {
    const caption = WHERE_SLIDER_HINT_CAPTION;

    expect(caption).toContain('scrub the timeline');
  });
});
