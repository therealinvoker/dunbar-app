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
 * How the toggle is worded in SETTINGS ▸ Reach-out rhythm, where it is one row
 * among several: the section header row above it already says "Reach-out
 * rhythm", so this row names the switch itself and the sub-line explains what
 * switching it does — the ordinary grammar of a settings list.
 */
export const RHYTHM_NUDGE_LABEL = 'Rhythm Nudge';
export const RHYTHM_NUDGE_DESCRIPTION = "A daily nudge when someone's due — mute it anytime";

/**
 * How the SAME toggle is worded on the Today tab, which has no sibling rows to
 * be scanned against and no section header of its own. There, a heading plus a
 * sub-line plus a switch label plus a switch description were four ways of
 * saying one thing, so Today says it once, here.
 *
 * This one string names the WHOLE path: the sliders button in the Today header,
 * the dialog that button opens, and the switch inside it. Deliberately one
 * constant and not three matching literals — an icon-only button's name is
 * invisible until you hover or listen, so a copy of it left behind in a rename
 * is exactly the kind of drift nobody would notice.
 *
 * The two surfaces therefore disagree on wording where they cannot disagree on
 * behaviour: both write {@link RHYTHM_NUDGE_SETTING} through the same call.
 * Keep this separate from {@link RHYTHM_NUDGE_LABEL} rather than merging them —
 * the divergence is a deliberate response to the two contexts, and collapsing
 * them would silently rename Settings.
 */
export const REACH_OUT_NUDGE_LABEL = 'Reach-out Nudge';

/** Rhythm Nudge is ON unless the stored paused flag is explicitly '1'. */
export function isRhythmNudgeOn(pausedRaw: string | undefined | null): boolean {
  return pausedRaw !== '1';
}

/** Map a Rhythm Nudge on/off choice back to the stored paused flag ('0' | '1'). */
export function pausedValueForRhythmNudge(on: boolean): string {
  return on ? '0' : '1';
}
