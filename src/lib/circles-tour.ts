/**
 * Pure model for the first-run Circles guided tour. No I/O and no React — just
 * the step sequence, the page-index lookups, and the trigger predicate, so the
 * orchestration on the Circles screen stays thin and the logic is unit-testable
 * in isolation.
 */

import { INNER_CIRCLE_KEY, INTAKE_CIRCLE_KEY } from '@/lib/circles';

/** Settings key: one-time flag marking the guided tour as done ('1'). */
export const CIRCLES_TOUR_FLAG_KEY = 'circles_tour_completed';

/**
 * Settings key: one-time flag marking the DESKTOP-WEB "drag a contact between
 * circles" coach-mark as seen ('1'). Separate from the native swipe tour flag
 * because the desktop board teaches a different gesture (drag-and-drop between
 * columns) and never runs the native swipe tour. Web-only at the call site.
 */
export const CIRCLES_DRAG_DEMO_FLAG_KEY = 'circles_drag_demo_seen';

/**
 * A single stage of the Circles portion of the tour, resolved against the live
 * page order:
 * - `auto`: animate the pager to `key` and auto-advance after a dwell.
 * - `await-page`: wait for the USER to swipe to `key`, then advance. Shows an
 *   animated fingerprint swipe hint pointing the way (see `stepShowsSwipeHint`).
 * - `demo`: an animated contact-card demo on `key` (multi-stop move + a
 *   reverse-swipe delete with a live Undo), then a "Let me try" hand-off.
 * - `practice`: wait for the USER to perform a real move/delete on `key`.
 * - `handoff`: closing card that hands off into the Settings walkthrough.
 * - `closing`: the finale, shown after the Settings walkthrough finishes. Frames
 *   `key` (the Inner ring) and shows a single wrap-up card that ends the tour.
 */
export type TourStep =
  | { kind: 'auto'; key: string }
  | { kind: 'await-page'; key: string }
  | { kind: 'demo'; key: string }
  | { kind: 'practice'; key: string }
  | { kind: 'handoff' }
  | { kind: 'closing'; key: string };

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
 * Whether the DESKTOP-WEB drag demo (teaching how to move a contact card from
 * one circle column to another) should show: only once onboarding is complete
 * (i.e. the user has just landed on Circles from the "See my circles" finish)
 * and only until the one-time "seen" flag is set. Both inputs are the raw stored
 * setting strings (or undefined when unset). The caller additionally gates this
 * on `Platform.OS === 'web'` so native phones never see the desktop drag demo.
 */
export function shouldRunCirclesDragDemo(
  onboardingComplete: string | undefined,
  demoFlag: string | undefined,
): boolean {
  return onboardingComplete === '1' && demoFlag !== '1';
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
    steps.push({ kind: 'handoff' });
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
  steps.push({ kind: 'handoff' });
  return steps;
}

/**
 * Build the single-step finale that runs after the Settings walkthrough. It
 * frames the Inner ring — located by key in the live order, falling back to the
 * first page when Inner isn't currently visible — and shows one closing card.
 * Intentionally NOT the full `buildTourSteps` sequence: returning to Circles for
 * the finale must never replay the whole tour, only this closing step.
 */
export function buildClosingTourSteps(order: readonly string[]): TourStep[] {
  const key = order.includes(INNER_CIRCLE_KEY) ? INNER_CIRCLE_KEY : (order[0] ?? INNER_CIRCLE_KEY);
  return [{ kind: 'closing', key }];
}

/**
 * Whether a step should render the animated fingerprint swipe hint. Only the
 * manual-swipe (`await-page`) step does — it nudges the user to page outward to
 * the terminal circle by dragging a finger along the swipe path.
 */
export function stepShowsSwipeHint(step: TourStep | undefined): boolean {
  return step?.kind === 'await-page';
}

/**
 * The next step index, clamped to the final step. `total` is the step count
 * (`steps.length`). Kept pure so the advance rule is trivially testable. Shared
 * by both the Circles portion and the Settings walkthrough.
 */
export function nextTourIndex(index: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(index + 1, total - 1);
}

/**
 * A single stage of the Settings walkthrough — the second half of the guided
 * tour, running on the Settings screen after the Circles portion hands off. Each
 * step names one setting with a one-line description; `anchor` is the Settings
 * section id to scroll into view and highlight (null for the intro, which just
 * frames the walkthrough).
 */
export type SettingsTourStep = {
  key: string;
  title: string;
  body: string;
  anchor: string | null;
};

/**
 * The Settings walkthrough, in top-to-bottom screen order. Kept as data (not
 * derived) so it's trivially unit-testable and stays in lockstep with the rows
 * enumerated on the Settings screen. The intro folds in the old Circles wrap-up
 * messaging (we've guessed your circles; connect more sources; you can tune
 * everything here). The removed "Review your circles" row is intentionally
 * absent.
 */
export const SETTINGS_TOUR_STEPS: readonly SettingsTourStep[] = [
  {
    key: 'intro',
    anchor: null,
    title: 'Your circles, sorted',
    body: "We've already sorted your people into circles based on who you're closest to — connecting more sources like Calendar or Messages sharpens the guesses. Here's everything you can tune.",
  },
  {
    key: 'invite',
    anchor: 'invite',
    title: 'Invite a friend',
    body: 'Share Dunbar with someone you want to keep close.',
  },
  {
    key: 'connections',
    anchor: 'data',
    title: 'Connections',
    body: 'Add contacts, a calendar, or a spreadsheet — more sources sharpen your circles.',
  },
  {
    key: 'cleanup',
    anchor: 'data',
    title: 'Clean up contacts',
    body: 'Tidy names and numbers, and merge duplicate contacts.',
  },
  {
    key: 'manage',
    anchor: 'circles',
    title: 'Manage circles',
    body: 'Reorder your circles, or add a new one of your own.',
  },
  {
    key: 'rhythm',
    anchor: 'rhythm',
    title: 'Reach-out rhythm',
    body: 'Set how often you want to reach out to each circle.',
  },
  {
    key: 'rhythm-nudge',
    anchor: 'rhythm',
    title: 'Rhythm Nudge',
    body: 'Keep your daily rhythm nudge on, or mute it here when life gets busy.',
  },
  {
    key: 'appearance',
    anchor: 'appearance',
    title: 'Appearance',
    body: 'Switch between light and dark, and choose your circle colors.',
  },
  {
    key: 'privacy',
    anchor: 'privacy',
    title: 'On-device data',
    body: 'Your people, notes and history live on this device. Pair your phone and Mac and they sync directly between the two, over your own network with no server in between. Adding a contact by hand on your phone also notes where you are, to about a hundred metres — that reading never goes to a mapping service.',
  },
  {
    key: 'backup',
    anchor: 'privacy',
    title: 'Backup & sync',
    body: 'Encrypted backup with Sign in with Apple is coming soon.',
  },
  {
    key: 'export',
    anchor: 'privacy',
    title: 'Export my data',
    body: 'Share a full copy of your data whenever you like.',
  },
  {
    key: 'replay',
    anchor: 'support',
    title: 'Replay tips',
    body: 'Run this guided tour and the swipe hints again from here anytime.',
  },
  {
    key: 'request',
    anchor: 'support',
    title: 'Request a feature',
    body: 'Tell us what would make Dunbar better for you.',
  },
];
