/**
 * Pure onboarding rules. No I/O — just the maths + copy for the first-run gate
 * so it can be unit-tested in isolation from the review screen.
 */

/**
 * The Inner circle is meant to hold the handful of people you most want to keep
 * close. A brand-new account must place at least this many there before it can
 * finish first-run onboarding, so nobody lands on an empty home screen.
 */
export const MIN_INNER_CIRCLE = 5;

export type InnerCircleGate = {
  /** People currently in the Inner circle (floored, never negative). */
  count: number;
  /** How many more are needed to reach the minimum (0 once satisfied). */
  remaining: number;
  /** True once the Inner circle meets the minimum. */
  satisfied: boolean;
};

/**
 * Evaluate the first-run Inner-circle gate for a given count. Coerces junk /
 * negative input to 0 so a bad count reads as "needs the full minimum" rather
 * than accidentally satisfying the gate.
 */
export function innerCircleGate(
  count: number,
  minimum: number = MIN_INNER_CIRCLE,
): InnerCircleGate {
  const safeCount = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  const remaining = Math.max(0, minimum - safeCount);
  return { count: safeCount, remaining, satisfied: remaining === 0 };
}

/**
 * Warm, friendly guidance telling the user how many more people to add to their
 * Inner circle. Empty string once the gate is satisfied.
 */
export function innerCirclePrompt(remaining: number): string {
  if (remaining <= 0) return '';
  return remaining === 1
    ? 'Add 1 more person to your Inner circle to finish.'
    : `Add ${remaining} more people to your Inner circle to finish.`;
}
