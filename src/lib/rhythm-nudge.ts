/**
 * "Rhythm Nudge" is the user-facing framing of the legacy stored `paused` flag,
 * inverted at the label layer so the stored value keeps its original meaning:
 *
 * - Rhythm Nudge ON  = daily rhythm nudges active = NOT paused (stored !== '1')
 * - Rhythm Nudge OFF = paused (no nudges)         = stored === '1'
 *
 * We deliberately do NOT flip the stored value's meaning: someone who is
 * currently paused (`paused === '1'`) stays paused, which reads as Rhythm Nudge
 * OFF. The default (unset) stored value is not paused, so the effective default
 * is Rhythm Nudge ON.
 */

/** Stored setting key backing the Rhythm Nudge toggle (legacy "paused" flag). */
export const RHYTHM_NUDGE_SETTING = 'paused';

/**
 * User-facing copy for the setting. Both entry points — Settings ▸ Reach-out
 * rhythm and the Today "up to date" card's dialog — render these constants, so
 * the two surfaces can no more disagree on wording than they can on the stored
 * key above.
 */
export const RHYTHM_NUDGE_LABEL = 'Rhythm Nudge';
export const RHYTHM_NUDGE_DESCRIPTION = "A daily nudge when someone's due — mute it anytime";

/** Rhythm Nudge is ON unless the stored paused flag is explicitly '1'. */
export function isRhythmNudgeOn(pausedRaw: string | undefined | null): boolean {
  return pausedRaw !== '1';
}

/** Map a Rhythm Nudge on/off choice back to the stored paused flag ('0' | '1'). */
export function pausedValueForRhythmNudge(on: boolean): string {
  return on ? '0' : '1';
}
