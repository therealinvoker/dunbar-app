/**
 * Pure model for the first-run Circles guided tour. No I/O and no React — just
 * the step sequence, the page-index lookups, and the trigger predicate, so the
 * orchestration on the Circles screen stays thin and the logic is unit-testable
 * in isolation.
 */

import { INTAKE_CIRCLE_KEY } from '@/lib/circles';

/** Settings key: one-time flag marking the guided tour as done ('1'). */
export const CIRCLES_TOUR_FLAG_KEY = 'circles_tour_completed';

/**
 * A single stage of the tour, resolved against the live page order:
 * - `auto`: animate the pager to `key` and auto-advance after a dwell.
 * - `await-page`: wait for the USER to swipe to `key`, then advance.
 * - `demo`: coach-mark teaching the contact-card gestures on `key`.
 * - `practice`: wait for the USER to perform a real move/delete on `key`.
 * - `wrapup`: closing card with a "Got it" button.
 */
export type TourStep =
  | { kind: 'auto'; key: string }
  | { kind: 'await-page'; key: string }
  | { kind: 'demo'; key: string }
  | { kind: 'practice'; key: string }
  | { kind: 'wrapup' };

/**
 * The zero-based page index of a circle `key` in the live visible page order, or
 * -1 when it isn't currently a page. Circle pages are located by key (never a
 * fixed number) because the intake "New" circle is pinned first only while it
 * has members.
 */
export function circleTourPageIndex(order: readonly string[], key: string): number {
  return order.indexOf(key);
}

/**
 * Whether the guided tour should run: only once onboarding is complete and only
 * until the one-time completion flag is set. Both inputs are the raw stored
 * setting strings (or undefined when unset).
 */
export function shouldRunCirclesTour(
  onboardingComplete: string | undefined,
  tourFlag: string | undefined,
): boolean {
  return onboardingComplete === '1' && tourFlag !== '1';
}

/**
 * Build the ordered tour steps from the live page order (closest → most
 * distant). The last page is the terminal Network circle — populated on first
 * run — so the contact-gesture demo and practice always land there. Auto stops
 * cover every page before it, skipping the transient intake ("New") circle so
 * the tour narrates real closeness rings. When there is a distinct last page to
 * reach, the tour hands control to the user for that final swipe.
 *
 * Degrades gracefully for tiny datasets: with a single page there are no auto
 * stops and no manual swipe, just the gesture demo/practice on that page, then
 * the wrap-up.
 */
export function buildTourSteps(order: readonly string[]): TourStep[] {
  const steps: TourStep[] = [];
  if (order.length === 0) {
    steps.push({ kind: 'wrapup' });
    return steps;
  }
  const lastKey = order[order.length - 1]!;
  const autoKeys = order.slice(0, -1).filter((k) => k !== INTAKE_CIRCLE_KEY);
  for (const key of autoKeys) steps.push({ kind: 'auto', key });
  // Only ask for a manual swipe when there is a real page before the terminal
  // one to swipe from; otherwise go straight to teaching the gestures.
  if (autoKeys.length > 0) steps.push({ kind: 'await-page', key: lastKey });
  steps.push({ kind: 'demo', key: lastKey });
  steps.push({ kind: 'practice', key: lastKey });
  steps.push({ kind: 'wrapup' });
  return steps;
}

/**
 * The next step index, clamped to the final step. `total` is the step count
 * (`steps.length`). Kept pure so the advance rule is trivially testable.
 */
export function nextTourIndex(index: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(index + 1, total - 1);
}
