/**
 * Copy for the daily "nudge" local notification. Pure and deterministic so the
 * title can be unit-tested in isolation and so the scheduler (which runs outside
 * React in `notifications.ts`) can build a personalized title without any I/O.
 *
 * Names passed in are already FIRST names (extracted via `firstNameOf`). The
 * body line is constant across every case; only the title varies by how many
 * friends are due for a reach-out today.
 */

/** The single body line, identical for every nudge. */
export const NUDGE_BODY = 'A quick note is plenty to stay close.';

/** Title used when nobody is due (or no usable names) — never name-drops. */
export const NUDGE_FALLBACK_TITLE = 'A few friends would love to hear from you.';

/**
 * The ten warm, playful single-person titles. `{Name}` is replaced with the
 * person's first name. The scheduler rotates through these and avoids repeating
 * the immediately-previous one (see `buildNudgeTitle`).
 */
export const SINGLE_NUDGE_TITLES: readonly string[] = [
  'Miss {Name}? A quick hi goes a long way.',
  "It's been a while — say hey to {Name}? 👋",
  '{Name} would love to hear from you.',
  'Got a sec? Send {Name} a quick hello.',
  "Today's a good day to check in on {Name}.",
  'Keep the thread alive with {Name} 💬',
  'A little hello to {Name} could make their day.',
  "{Name}'s just one message away.",
  'No big deal — just a quick hi to {Name}? 👋',
  'When did you last catch up with {Name}? Maybe now. ☕',
];

/** Sentinel `variantIndex` for any title that isn't a rotating single-person one. */
export const NO_VARIANT = -1;

export type NudgeTitle = {
  /** The fully-substituted notification title. */
  title: string;
  /**
   * Index into `SINGLE_NUDGE_TITLES` when a rotating single-person title was
   * chosen, so the caller can persist it and exclude it next time. `NO_VARIANT`
   * for the 0 / 2 / 3+ cases (nothing to rotate).
   */
  variantIndex: number;
};

/**
 * Build the nudge title from the due-today first names, count-based:
 *  - 0 names → the fallback title (no name-drop).
 *  - 1 name  → the next single-person variant, rotating forward from
 *    `lastVariantIndex` so it never repeats the immediately-previous one.
 *  - 2 names → "Say hey to A & B today? 👋".
 *  - 3+ names → "A, B & N more are just a hello away." (N = count - 2).
 *
 * Pure and deterministic: given the same `names` and `lastVariantIndex` it
 * always returns the same title + index, so rotation is fully testable.
 */
export function buildNudgeTitle(
  names: string[],
  opts: { lastVariantIndex?: number } = {},
): NudgeTitle {
  const clean = names.map((n) => n.trim()).filter(Boolean);

  if (clean.length === 0) {
    return { title: NUDGE_FALLBACK_TITLE, variantIndex: NO_VARIANT };
  }

  if (clean.length === 1) {
    const last = opts.lastVariantIndex;
    const prev =
      typeof last === 'number' && last >= 0 && last < SINGLE_NUDGE_TITLES.length ? last : NO_VARIANT;
    // Step forward one slot (wrapping) so we never reuse the previous variant.
    const variantIndex = (prev + 1) % SINGLE_NUDGE_TITLES.length;
    const title = SINGLE_NUDGE_TITLES[variantIndex].replace(/\{Name\}/g, clean[0]);
    return { title, variantIndex };
  }

  if (clean.length === 2) {
    return { title: `Say hey to ${clean[0]} & ${clean[1]} today? 👋`, variantIndex: NO_VARIANT };
  }

  const more = clean.length - 2;
  return {
    title: `${clean[0]}, ${clean[1]} & ${more} more are just a hello away.`,
    variantIndex: NO_VARIANT,
  };
}
