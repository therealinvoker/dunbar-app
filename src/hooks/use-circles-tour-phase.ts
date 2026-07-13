import { useSyncExternalStore } from 'react';

/**
 * Which screen the first-run guided tour is currently running on. The tour spans
 * two screens: it starts on Circles (`'circles'`) and, once the Circles portion
 * finishes, hands off to a Settings walkthrough (`'settings'`). Both screens read
 * this so the tour state survives the tab navigation between them.
 *
 * This is only a *location* within an already-active tour — whether the tour
 * runs at all is still gated by the persisted `circles_tour_completed` flag (see
 * `shouldRunCirclesTour`). It resets to `'circles'` when the tour completes so a
 * later replay starts from the top.
 */
export type TourPhase = 'circles' | 'settings';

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
