/// <reference types="jest" />
import {
  customRhythmPrompt,
  MODIFY_REMINDERS_ROW_LABEL,
  parseCustomRhythmDays,
  REACH_OUT_RHYTHM_DESCRIPTION,
  REACH_OUT_RHYTHM_LABEL,
  RHYTHM_PRESETS,
  rhythmChipState,
  rhythmSummary,
  rhythmValueLabel,
} from './reach-out-rhythm';

describe('rhythmSummary', () => {
  it('should read as never when the circle has no rhythm', () => {
    const never = rhythmSummary(0);

    expect(never).toBe('never');
  });

  it('should gloss the week / month / year presets in plain language', () => {
    expect(rhythmSummary(7)).toBe('weekly');
    expect(rhythmSummary(14)).toBe('every 2 weeks');
    expect(rhythmSummary(30)).toBe('about monthly');
    expect(rhythmSummary(90)).toBe('every 3 months');
    expect(rhythmSummary(365)).toBe('about yearly');
  });

  it('should gloss a custom multiple of a week in weeks', () => {
    const odd = rhythmSummary(21);

    expect(odd).toBe('every 3 weeks');
  });

  it('should fall back to a day count for a custom interval that is not a whole week', () => {
    const odd = rhythmSummary(5);

    expect(odd).toBe('every 5 days');
  });
});

describe('rhythmValueLabel', () => {
  it('should read Never for a circle with no rhythm', () => {
    const label = rhythmValueLabel(0);

    expect(label).toBe('Never');
  });

  it('should pair the day count with its gloss', () => {
    const label = rhythmValueLabel(30);

    expect(label).toBe('30d · about monthly');
  });
});

describe('rhythmChipState', () => {
  it('should light the Never chip at zero', () => {
    const state = rhythmChipState(0);

    expect(state).toEqual({ isNever: true, isPreset: false, isCustom: false });
  });

  it('should light a preset chip for a value on the ladder', () => {
    const state = rhythmChipState(14);

    expect(state).toEqual({ isNever: false, isPreset: true, isCustom: false });
  });

  it('should light the Custom chip for a value off the ladder', () => {
    const state = rhythmChipState(21);

    expect(state).toEqual({ isNever: false, isPreset: false, isCustom: true });
  });
});

describe('parseCustomRhythmDays', () => {
  it('should accept a whole number of days', () => {
    const days = parseCustomRhythmDays('21');

    expect(days).toBe(21);
  });

  it('should round a fractional entry to the nearest day', () => {
    const days = parseCustomRhythmDays('20.6');

    expect(days).toBe(21);
  });

  it('should reject blank, non-numeric, zero, and negative entries', () => {
    expect(parseCustomRhythmDays('')).toBeNull();
    expect(parseCustomRhythmDays('soon')).toBeNull();
    expect(parseCustomRhythmDays('0')).toBeNull();
    expect(parseCustomRhythmDays('-7')).toBeNull();
  });
});

describe('customRhythmPrompt', () => {
  it('should name the circle being edited', () => {
    const message = customRhythmPrompt('Inner');

    expect(message).toBe('Days between reach-outs for Inner.');
  });
});

// Settings ▸ Reach-out rhythm and the Today card's dialog both render these, so
// pinning them here keeps the two entry points from drifting apart in wording
// the way they can't drift apart in state.
describe('Reach-out rhythm copy', () => {
  it('should name and describe the section exactly once, for both entry points', () => {
    expect(REACH_OUT_RHYTHM_LABEL).toBe('Reach-out rhythm');
    expect(REACH_OUT_RHYTHM_DESCRIPTION).toBe('Days between reach-outs for each circle');
  });

  it('should label the Today card row as the action it performs', () => {
    expect(MODIFY_REMINDERS_ROW_LABEL).toBe('Modify reminders by circle');
  });
});

describe('RHYTHM_PRESETS', () => {
  it('should offer one ascending preset ladder to every surface', () => {
    expect(RHYTHM_PRESETS).toEqual([3, 7, 14, 30, 60, 90, 180, 365]);
    expect([...RHYTHM_PRESETS].sort((a, b) => a - b)).toEqual([...RHYTHM_PRESETS]);
  });
});
