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
import {
  APPROACHING_THRESHOLD,
  isSignalBlendCandidate,
  NUDGE_THRESHOLD,
  rhythmIntervalDays,
  rhythmProgress,
} from '@/lib/rhythm';

/**
 * Per-circle rhythm breakdown — the discrepancy hunt for "why is `>= NUDGE`
 * zero?". For one circle key it contrasts the PHASE-AWARE displayed progress
 * (`person.rhythmProgress`, which already folds in the placeholder-anchor phase
 * stagger) against the PHASE-LESS progress the current selection path actually
 * sees (`rhythmProgress(person)` — the `Person` object carries no `phase`
 * field, so smoothing is dropped before selection). A gap between `duePhaseAware`
 * and `dueSelection` is exactly the smoothing-dropped-before-selection bug.
 */
export type CircleRhythmBreakdown = {
  /** the circle key this row summarizes */
  circle: string;
  /** people in this circle */
  count: number;
  /** people whose last-contact anchor is a REAL touchpoint (`hasRealContact`) */
  realDated: number;
  /** people on a placeholder import anchor (the rest) */
  placeholder: number;
  /** smallest `lastContactDays` in the circle */
  minDays: number;
  /** median `lastContactDays` in the circle (rounded) */
  medianDays: number;
  /** largest `lastContactDays` in the circle */
  maxDays: number;
  /**
   * count the CURRENT selection path would mark due: phase-LESS
   * `rhythmProgress(person) >= NUDGE_THRESHOLD` (exactly what `selectNudges`
   * sees today, since `Person` has no `phase`).
   */
  dueSelection: number;
  /**
   * count due by the DISPLAYED, phase-aware, clamped progress:
   * `person.rhythmProgress >= NUDGE_THRESHOLD`.
   */
  duePhaseAware: number;
  /** count in [APPROACHING_THRESHOLD, NUDGE_THRESHOLD) by `person.rhythmProgress` */
  approaching: number;
};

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
  /**
   * per-circle rhythm breakdown, ordered inner→close→friends→acquaintances→
   * custom→network→new; only circles actually present in the data are listed.
   */
  perCircle: CircleRhythmBreakdown[];
};

/**
 * Ordering rank for the per-circle breakdown: built-in rings closest first,
 * then custom circles, then the terminal Network group, then the intake "new"
 * staging circle. Unknown/custom keys land in the custom band (4) and break
 * ties by key so the order is stable.
 */
function circleBreakdownRank(circle: string): number {
  switch (circle) {
    case 'inner':
      return 0;
    case 'close':
      return 1;
    case 'friends':
      return 2;
    case 'acquaintances':
      return 3;
    case TERMINAL_CIRCLE_KEY:
      return 5;
    case INTAKE_CIRCLE_KEY:
      return 6;
    default:
      return 4; // custom circle_*
  }
}

/** Median of a numeric list (rounded); 0 for an empty list. */
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const raw =
    sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
  return Math.round(raw);
}

/**
 * Build the per-circle rhythm breakdown from the live people list. Diagnostic
 * only — reads the same fields selection reads, changes no selection behavior.
 */
function computeCircleBreakdown(allPeople: readonly Person[]): CircleRhythmBreakdown[] {
  const byCircle = new Map<string, Person[]>();
  for (const p of allPeople) {
    const group = byCircle.get(p.circle);
    if (group) group.push(p);
    else byCircle.set(p.circle, [p]);
  }

  const rows: CircleRhythmBreakdown[] = [];
  for (const [circle, people] of byCircle) {
    let realDated = 0;
    let dueSelection = 0;
    let duePhaseAware = 0;
    let approaching = 0;
    const days: number[] = [];
    for (const p of people) {
      if (p.hasRealContact) realDated += 1;
      days.push(p.lastContactDays);
      // Phase-LESS progress: exactly what selectNudges sees (Person has no phase).
      if (rhythmProgress(p) >= NUDGE_THRESHOLD) dueSelection += 1;
      // Phase-AWARE displayed progress (already clamped 0..1, includes phase).
      if (p.rhythmProgress >= NUDGE_THRESHOLD) duePhaseAware += 1;
      else if (p.rhythmProgress >= APPROACHING_THRESHOLD) approaching += 1;
    }
    rows.push({
      circle,
      count: people.length,
      realDated,
      placeholder: people.length - realDated,
      minDays: Math.min(...days),
      medianDays: median(days),
      maxDays: Math.max(...days),
      dueSelection,
      duePhaseAware,
      approaching,
    });
  }

  return rows.sort((a, b) => {
    const rankDiff = circleBreakdownRank(a.circle) - circleBreakdownRank(b.circle);
    if (rankDiff !== 0) return rankDiff;
    return a.circle.localeCompare(b.circle);
  });
}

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
    perCircle: computeCircleBreakdown(allPeople),
  };
}
