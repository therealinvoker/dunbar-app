/// <reference types="jest" />
import { CIRCLES_TOUR_FLAG_KEY } from './circles-tour';
import { REPLAY_TIPS_FLAG_RESETS } from './replay-tips';
import { shouldShowWhereSliderHint, WHERE_SLIDER_HINT_FLAG_KEY } from './where-slider-hint';

describe('REPLAY_TIPS_FLAG_RESETS', () => {
  it('should re-arm the Where slider hint flag', () => {
    const reset = REPLAY_TIPS_FLAG_RESETS.find((r) => r.key === WHERE_SLIDER_HINT_FLAG_KEY);

    expect(reset).toEqual({ key: WHERE_SLIDER_HINT_FLAG_KEY, value: '0' });
  });

  it('should re-arm the Circles guided tour flag', () => {
    const reset = REPLAY_TIPS_FLAG_RESETS.find((r) => r.key === CIRCLES_TOUR_FLAG_KEY);

    expect(reset).toEqual({ key: CIRCLES_TOUR_FLAG_KEY, value: '0' });
  });

  it('should re-arm every flag to a non-seen value', () => {
    const seenValues = REPLAY_TIPS_FLAG_RESETS.filter((r) => r.value === '1');

    expect(seenValues).toHaveLength(0);
  });

  it('should leave the Where hint showable after its replay reset is applied', () => {
    const reset = REPLAY_TIPS_FLAG_RESETS.find((r) => r.key === WHERE_SLIDER_HINT_FLAG_KEY)!;

    const showable = shouldShowWhereSliderHint(reset.value);

    expect(showable).toBe(true);
  });
});
