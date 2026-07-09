/**
 * Overall contacts-import progress mapping (0..1) published by `startContactsImport`.
 *
 * Phases (documented so UI copy / banner % stay consistent):
 *   • import  (fetch + photo persist + insert): 0.05 → 0.55
 *   • scoring (identity merge + rescore):         0.55 → 1.00
 *
 * Within scoring, `recomputeAllScores` further splits its own 0..1 into
 * merge (~0–0.35) then rescore (~0.35–1); that local fraction is what
 * `phaseFraction` receives for `'score'`.
 */

export type ContactsImportPhase = 'import' | 'score';

const IMPORT_START = 0.05;
const IMPORT_END = 0.55;
const SCORE_START = 0.55;
const SCORE_END = 1;

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

/** Map a phase-local 0..1 into the overall contacts-import fraction. */
export function contactsImportOverallFraction(
  phase: ContactsImportPhase,
  phaseFraction: number,
): number {
  const f = clamp01(phaseFraction);
  if (phase === 'import') {
    return IMPORT_START + f * (IMPORT_END - IMPORT_START);
  }
  return SCORE_START + f * (SCORE_END - SCORE_START);
}

/**
 * Map merge + rescore work inside `recomputeAllScores` onto a single 0..1
 * callback fraction. Merge occupies [0, MERGE_END); rescore occupies [MERGE_END, 1].
 */
export const SCORE_MERGE_END = 0.35;

export function scoreRecomputeFraction(
  stage: 'merge' | 'rescore',
  stageFraction: number,
): number {
  const f = clamp01(stageFraction);
  if (stage === 'merge') {
    return f * SCORE_MERGE_END;
  }
  return SCORE_MERGE_END + f * (1 - SCORE_MERGE_END);
}
