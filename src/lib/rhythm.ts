import type { CircleKey } from '@/constants/theme';
import type { Cadence } from '@/data/types';

export const DAY_MS = 24 * 60 * 60 * 1000;

/** How many days each cadence allows between reach-outs. */
export const CADENCE_DAYS: Record<Cadence, number> = {
  Weekly: 7,
  Monthly: 30,
  Quarterly: 90,
  Yearly: 365,
};

/** Closeness order — Inner is most important to keep warm. */
const CIRCLE_RANK: Record<CircleKey, number> = {
  inner: 0,
  close: 1,
  friends: 2,
  acquaintances: 3,
  network: 4,
};

/**
 * A reach-out becomes a nudge once rhythm progress crosses this line; below the
 * approaching line a relationship is comfortably in rhythm.
 */
export const NUDGE_THRESHOLD = 0.85;
export const APPROACHING_THRESHOLD = 0.5;

export type RhythmInput = {
  circle: CircleKey;
  cadence: Cadence;
  /** whole days since the last logged touchpoint */
  lastContactDays: number;
  /** user-configured days between reach-outs; overrides the cadence mapping */
  intervalDays?: number;
};

export function cadenceToIntervalDays(cadence: Cadence): number {
  return CADENCE_DAYS[cadence];
}

/** The effective reach-out interval: the user's custom value, else the cadence. */
export function rhythmIntervalDays(input: RhythmInput): number {
  return input.intervalDays && input.intervalDays > 0
    ? input.intervalDays
    : cadenceToIntervalDays(input.cadence);
}

/** Whole days between a past timestamp and now (never negative). */
export function daysSince(timestampMs: number, now: number = Date.now()): number {
  return Math.max(0, Math.floor((now - timestampMs) / DAY_MS));
}

/**
 * Raw progress toward the next reach-out. 0 = just connected, 1 = exactly due,
 * >1 = overdue. Not clamped, so it can be used for sorting urgency.
 */
export function rhythmProgress(input: RhythmInput): number {
  const interval = rhythmIntervalDays(input);
  if (interval <= 0) return 0;
  return Math.max(0, input.lastContactDays / interval);
}

/** Progress clamped to 0..1 for bar rendering. */
export function displayProgress(input: RhythmInput): number {
  return Math.min(1, rhythmProgress(input));
}

export function isOverdue(input: RhythmInput): boolean {
  return rhythmProgress(input) >= 1;
}

/** Whole days a person is past due (0 when still in rhythm). */
export function daysOverdue(input: RhythmInput): number {
  return Math.max(0, input.lastContactDays - rhythmIntervalDays(input));
}

export type RhythmStatus = 'in-rhythm' | 'approaching' | 'due' | 'overdue';

export function rhythmStatus(input: RhythmInput): RhythmStatus {
  const p = rhythmProgress(input);
  if (p >= 1) return 'overdue';
  if (p >= NUDGE_THRESHOLD) return 'due';
  if (p >= APPROACHING_THRESHOLD) return 'approaching';
  return 'in-rhythm';
}

/** A short status note + tone for cards, derived live from rhythm. */
export function deriveNote(input: RhythmInput): { note: string; tone: 'warm' | 'calm' } | null {
  switch (rhythmStatus(input)) {
    case 'overdue':
      return { note: "It's been a while", tone: 'warm' };
    case 'due':
      return { note: 'Coming due', tone: 'warm' };
    case 'approaching':
      return { note: 'On track', tone: 'calm' };
    default:
      return { note: 'In rhythm', tone: 'calm' };
  }
}

type Sortable = RhythmInput & { id: string };

/**
 * Order people by how much they need a reach-out: closer circles first, then
 * most overdue. Used as the shared comparator for nudges and the weekly list.
 */
function byUrgency(a: Sortable, b: Sortable): number {
  const rankDiff = CIRCLE_RANK[a.circle] - CIRCLE_RANK[b.circle];
  if (rankDiff !== 0) return rankDiff;
  return rhythmProgress(b) - rhythmProgress(a);
}

/** The day's ~3 reach-out nudges: due-or-overdue people, closest circles first. */
export function selectNudges<T extends Sortable>(people: T[], limit = 3): T[] {
  return people
    .filter((p) => rhythmProgress(p) >= NUDGE_THRESHOLD)
    .sort(byUrgency)
    .slice(0, limit);
}

/** "Also worth a hello" — approaching due but not yet a nudge. */
export function selectAlsoThisWeek<T extends Sortable>(
  people: T[],
  excludeIds: Iterable<string> = [],
  limit = 4,
): T[] {
  const exclude = new Set(excludeIds);
  return people
    .filter((p) => {
      const prog = rhythmProgress(p);
      return prog >= APPROACHING_THRESHOLD && prog < NUDGE_THRESHOLD && !exclude.has(p.id);
    })
    .sort((a, b) => rhythmProgress(b) - rhythmProgress(a))
    .slice(0, limit);
}

/** Count of relationships that are due or overdue (drifting away). */
export function driftingCount(people: RhythmInput[]): number {
  return people.filter((p) => rhythmProgress(p) >= NUDGE_THRESHOLD).length;
}
