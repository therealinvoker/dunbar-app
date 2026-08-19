/**
 * Shared pieces of the "Reach-out rhythm" editor — the per-circle cadence
 * controls (Never / preset days / a Custom day count) plus the Rhythm Nudge
 * master toggle that governs them.
 *
 * The editor is rendered from TWO places: Settings ▸ Notifications (the
 * collapsible section) and the Today up-to-date card's dialog. Neither owns any
 * cadence state — that lives in the circle registry, reached through
 * `useCadenceDays` / `setCadenceDaysForCircle` — so everything that COULD drift
 * between the two surfaces (the preset ladder, the summary wording, the Custom
 * prompt, how a typed day count is validated) lives here instead of being
 * written twice.
 *
 * The nudge's own stored flag and copy live in `./rhythm-nudge`.
 */

/** Section heading, matching the Settings row that expands the editor. */
export const REACH_OUT_RHYTHM_LABEL = 'Reach-out rhythm';

/** One-line explanation of the section, matching the same Settings row. */
export const REACH_OUT_RHYTHM_DESCRIPTION = 'Days between reach-outs for each circle';

/**
 * Name of the Today header's sliders button that opens the editor. Phrased as
 * the action it performs rather than the section's name, and kept short.
 *
 * That button is icon-only, so this string is the whole of its accessible name
 * — it is what a screen reader announces and what the web tooltip shows, and
 * nothing about the control says it otherwise.
 */
export const CHANGE_NOTIFICATIONS_LABEL = 'Change notifications';

/** Day presets offered as chips, in ascending order. */
export const RHYTHM_PRESETS = [3, 7, 14, 30, 60, 90, 180, 365] as const;

/** Plain-language gloss of a day count, e.g. `7` → "weekly". */
export function rhythmSummary(days: number): string {
  if (days <= 0) return 'never';
  if (days % 365 === 0) return days === 365 ? 'about yearly' : `every ${days} days`;
  if (days % 30 === 0) return days === 30 ? 'about monthly' : `every ${days / 30} months`;
  if (days % 7 === 0) return days === 7 ? 'weekly' : `every ${days / 7} weeks`;
  return `every ${days} days`;
}

/** How a circle's current cadence reads next to its name. */
export function rhythmValueLabel(days: number): string {
  return days <= 0 ? 'Never' : `${days}d · ${rhythmSummary(days)}`;
}

/** Which chip a circle's current cadence lights up. */
export function rhythmChipState(days: number): {
  isNever: boolean;
  isPreset: boolean;
  isCustom: boolean;
} {
  const isNever = days === 0;
  const isPreset = (RHYTHM_PRESETS as readonly number[]).includes(days);
  return { isNever, isPreset, isCustom: !isNever && !isPreset };
}

/** Message body for the Custom-days prompt, naming the circle being edited. */
export function customRhythmPrompt(circleLabel: string): string {
  return `Days between reach-outs for ${circleLabel}.`;
}

/**
 * Validate a typed Custom day count. Returns the rounded day count, or `null`
 * when the entry isn't a usable interval (blank, non-numeric, zero, negative) —
 * in which case the caller leaves the existing cadence alone. "Never" is set
 * with the Never chip, not by typing 0.
 */
export function parseCustomRhythmDays(value: string): number | null {
  const days = Math.round(Number(value));
  if (!Number.isFinite(days) || days <= 0) return null;
  return days;
}
