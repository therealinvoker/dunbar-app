import { useSyncExternalStore } from 'react';

/**
 * Which screen the first-run guided tour is currently running on. The tour spans
 * three phases: it starts on Circles (`'circles'`); once the Circles portion
 * finishes it hands off to a Settings walkthrough (`'settings'`); and when that
 * walkthrough completes it returns to Circles for a one-card finale
 * (`'closing'`). All screens read this so the tour state survives the tab
 * navigation between them.
 *
 * This is only a *location* within an already-active tour — whether the tour
 * runs at all is still gated by the persisted `circles_tour_completed` flag (see
 * `shouldRunCirclesTour`). It resets to `'circles'` when the tour completes so a
 * later replay starts from the top. The `'closing'` phase renders ONLY the
 * finale step (not the full Circles tour), so returning to Circles never replays
 * the whole tour.
 */
export type TourPhase = 'circles' | 'settings' | 'closing';

// Module-level store, mirroring the success-toast / theme preference stores, so
// the phase is shared across the Circles and Settings screens (which live in
// different tab routes) without threading it through a provider.
let phase: TourPhase = 'circles';
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot(): TourPhase {
  return phase;
}

/** Advance the live tour from the Circles portion into the Settings walkthrough. */
export function advanceTourToSettings(): void {
  if (phase === 'settings') return;
  phase = 'settings';
  emit();
}

/**
 * Advance the live tour from the Settings walkthrough into the Circles finale.
 * The Circles screen renders only the closing step for this phase (see
 * `buildClosingTourSteps`), so this never replays the full Circles tour.
 */
export function advanceTourToClosing(): void {
  if (phase === 'closing') return;
  phase = 'closing';
  emit();
}

/**
 * Reset the tour location back to the Circles start. Called when the tour
 * completes or is skipped, so a subsequent replay begins on the Circles screen.
 */
export function resetTourPhase(): void {
  if (phase === 'circles') return;
  phase = 'circles';
  emit();
}

/** Reactive current tour phase. */
export function useTourPhase(): TourPhase {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
