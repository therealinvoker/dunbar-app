/// <reference types="jest" />
import { isRhythmNudgeOn, pausedValueForRhythmNudge, RHYTHM_NUDGE_SETTING } from './rhythm-nudge';

describe('isRhythmNudgeOn', () => {
  it('should default to ON when the paused flag is unset (fresh install)', () => {
    const onUndefined = isRhythmNudgeOn(undefined);
    const onNull = isRhythmNudgeOn(null);

    expect(onUndefined).toBe(true);
    expect(onNull).toBe(true);
  });

  it('should be ON when the stored value is the not-paused default', () => {
    const on = isRhythmNudgeOn('0');

    expect(on).toBe(true);
  });

  it('should be OFF for an existing user who is paused', () => {
    const on = isRhythmNudgeOn('1');

    expect(on).toBe(false);
  });
});

describe('pausedValueForRhythmNudge', () => {
  it('should store not-paused when turning the nudge ON', () => {
    const stored = pausedValueForRhythmNudge(true);

    expect(stored).toBe('0');
  });

  it('should store paused when turning the nudge OFF', () => {
    const stored = pausedValueForRhythmNudge(false);

    expect(stored).toBe('1');
  });
});

describe('RHYTHM_NUDGE_SETTING', () => {
  it('should back onto the legacy paused key so existing paused state is preserved', () => {
    expect(RHYTHM_NUDGE_SETTING).toBe('paused');
  });
});
