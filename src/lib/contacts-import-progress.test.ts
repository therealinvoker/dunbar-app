/// <reference types="jest" />
import {
  SCORE_MERGE_END,
  contactsImportOverallFraction,
  scoreRecomputeFraction,
} from './contacts-import-progress';

describe('contactsImportOverallFraction', () => {
  it('should map import 0 to the import start band', () => {
    const result = contactsImportOverallFraction('import', 0);

    expect(result).toBeCloseTo(0.05);
  });

  it('should map import 1 to the import end band', () => {
    const result = contactsImportOverallFraction('import', 1);

    expect(result).toBeCloseTo(0.55);
  });

  it('should map score 0 to the score start band', () => {
    const result = contactsImportOverallFraction('score', 0);

    expect(result).toBeCloseTo(0.55);
  });

  it('should map score 1 to completion', () => {
    const result = contactsImportOverallFraction('score', 1);

    expect(result).toBeCloseTo(1);
  });

  it('should clamp out-of-range phase fractions', () => {
    const below = contactsImportOverallFraction('import', -1);
    const above = contactsImportOverallFraction('score', 2);

    expect(below).toBeCloseTo(0.05);
    expect(above).toBeCloseTo(1);
  });
});

describe('scoreRecomputeFraction', () => {
  it('should keep merge progress inside the merge band', () => {
    const start = scoreRecomputeFraction('merge', 0);
    const mid = scoreRecomputeFraction('merge', 0.5);
    const end = scoreRecomputeFraction('merge', 1);

    expect(start).toBeCloseTo(0);
    expect(mid).toBeCloseTo(SCORE_MERGE_END / 2);
    expect(end).toBeCloseTo(SCORE_MERGE_END);
  });

  it('should keep rescore progress from merge end to 1', () => {
    const start = scoreRecomputeFraction('rescore', 0);
    const mid = scoreRecomputeFraction('rescore', 0.5);
    const end = scoreRecomputeFraction('rescore', 1);

    expect(start).toBeCloseTo(SCORE_MERGE_END);
    expect(mid).toBeCloseTo(SCORE_MERGE_END + 0.5 * (1 - SCORE_MERGE_END));
    expect(end).toBeCloseTo(1);
  });
});
