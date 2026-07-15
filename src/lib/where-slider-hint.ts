/**
 * Pure model for the first-run "scrub the timeline" hint on the Where screen. No
 * I/O and no React — just the persistence key, the "should we still show it"
 * predicate, and the geometry the animated demo handle sweeps along — so the
 * component stays thin and this logic is unit-testable in isolation.
 */

/**
 * Settings key: one-time flag marking the Where timeline hint as seen ('1').
 * Persisted the SAME way as the Circles guided tour flag (`getSettingSync` /
 * `setSetting`), so the hint shows only on the user's first real visit.
 */
export const WHERE_SLIDER_HINT_FLAG_KEY = 'where_slider_hint_seen';

/** One-line explanation shown under the animated drag demo. */
export const WHERE_SLIDER_HINT_CAPTION =
  'Drag to scrub the timeline — see where and when you met people.';

/**
 * Whether the first-run hint should still play. It plays only until the one-time
 * flag is set; `flag` is the raw stored setting string (or undefined when
 * unset). A cleared value ('0', e.g. a future "replay tips" reset) re-arms it,
 * mirroring `shouldRunCirclesTour`.
 */
export function shouldShowWhereSliderHint(flag: string | undefined): boolean {
  return flag !== '1';
}

/** The horizontal endpoints (px) the demo handle sweeps between on the track. */
export type HintHandleRange = {
  /** Left endpoint — the track's usable start (its inset). */
  from: number;
  /** Right endpoint — the track's usable end. */
  to: number;
};

/**
 * The left/right endpoints the animated demo handle travels between, matching
 * the real scrubber's usable span: it runs from the track inset to
 * `trackWidth - inset`, exactly where the thumb can sit. Degenerate/narrow
 * tracks collapse to a zero-length range at the inset so the handle never
 * escapes the track bounds.
 */
export function hintHandleRange(trackWidth: number, inset: number): HintHandleRange {
  const to = Math.max(inset, trackWidth - inset);
  return { from: inset, to };
}
