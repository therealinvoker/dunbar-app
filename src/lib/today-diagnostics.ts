/**
 * TEMPORARY debugging instrument for the "Today tab shows no suggestions"
 * report. Pure computation of the people-pipeline + nudge counts the Today feed
 * derives from, so a diagnostic panel (see `@/components/TodayDiagnostics`) and
 * the on-mount `console.log` can show EXACTLY where the feed pipeline produces
 * an empty deck for a populated book. Additive only — reads the same live data
 * the Today screen uses, changes NO feed/selector logic. Remove once the
 * empty-feed bug is understood.
 */

import { INTAKE_CIRCLE_KEY, TERMINAL_CIRCLE_KEY } from '@/lib/circles';
import type { Person } from '@/data/types';
import { isSignalBlendCandidate, NUDGE_THRESHOLD, rhythmIntervalDays, rhythmProgress } from '@/lib/rhythm';

/** People-pipeline + nudge counts derived from the live `allPeople` list. */
export type PeopleDiagnostics = {
  /** total people loaded (length of `usePeople()` / `allPeople`) */
  total: number;
  /** people with a real cadence — `rhythmIntervalDays(p) > 0` */
  withRealCadence: number;
  /** people that are `isSignalBlendCandidate(p)` (high-signal "Never" people) */
  signalBlend: number;
  /** people in the intake ("new") staging circle */
  intakeNew: number;
  /** people in the terminal ("network") circle */
  network: number;
  /** count per circle key, e.g. { close, friends, acquaintances, network, ... } */
  byCircle: Record<string, number>;
  /** people with `rhythmProgress(p) >= NUDGE_THRESHOLD` (drifting / due) */
  aboveNudgeThreshold: number;
};

/**
 * Compute the people-pipeline + nudge diagnostic counts from the live people
 * list the Today screen uses. Pure and side-effect free so it can be unit
 * tested and reused by both the on-screen panel and the on-mount log.
 */
export function computePeopleDiagnostics(allPeople: readonly Person[]): PeopleDiagnostics {
  const byCircle: Record<string, number> = {};
  let withRealCadence = 0;
  let signalBlend = 0;
  let intakeNew = 0;
  let network = 0;
  let aboveNudgeThreshold = 0;

  for (const p of allPeople) {
    byCircle[p.circle] = (byCircle[p.circle] ?? 0) + 1;
    if (rhythmIntervalDays(p) > 0) withRealCadence += 1;
    if (isSignalBlendCandidate(p)) signalBlend += 1;
    if (p.circle === INTAKE_CIRCLE_KEY) intakeNew += 1;
    if (p.circle === TERMINAL_CIRCLE_KEY) network += 1;
    if (rhythmProgress(p) >= NUDGE_THRESHOLD) aboveNudgeThreshold += 1;
  }

  return {
    total: allPeople.length,
    withRealCadence,
    signalBlend,
    intakeNew,
    network,
    byCircle,
    aboveNudgeThreshold,
  };
}
