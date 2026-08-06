/**
 * The latest `[udv]` trace observations, held as plain state with NO database dependency.
 *
 * Split out of `user-data-version-trace.ts` deliberately. The tracer has to read the live counter, so it
 * imports `@/data/store`, which opens the SQLite handle on import. But the READERS of these observations
 * are transport modules — `sync-debug-header.ts`, and through it `full-db-server.native.ts`, which is
 * deliberately database-free so the raw-socket push client stays independent of the data layer. Keeping
 * the record here means attaching a diagnostic header never pulls the database into the wire code.
 *
 * See `sync-debug-header.ts` for why these observations have to leave the phone at all: the tracer logs
 * to the phone's console, and the desktop terminal is the only log this workflow can read.
 */

import { isDebugLoggingEnabled } from '@/lib/debug-flag';

/** One job that actually moved the counter, in the order it moved it. */
export type VersionMover = { name: string; delta: number };

/** The comparison the paired call-home made when it decided whether to offer its digest. */
export type ProbeDecision = {
  /** The counter value read at the decision. */
  versionBefore: number;
  /** The value memoized alongside the last merged payload's digest, or null when there is no memo. */
  lastMergedVersion: number | null;
  /** Whether the digest was offered, i.e. whether a cheap probe was sent at all. */
  offered: boolean;
  /**
   * Rows counted so far inside suppression scopes (`getSuppressedRowTotal()`).
   *
   * The single fact that says whether the store's row accounting is alive on this device. It is read
   * from SQLite's `total_changes()`, and both the async-delivery credit AND the watermark reseat are
   * built on it — so if this stays at 0 across a pass that applied a ~24k-row snapshot, neither
   * mechanism can work and the cause is the measurement itself, not the logic on top of it. Nothing
   * else we can observe from the desktop distinguishes those two.
   */
  suppressedRows?: number;
};

/** Everything the sync-debug header can report. */
export type UserDataVersionRecord = {
  /** Net movement observed INSIDE the foreground span (i.e. delivered synchronously with the writes). */
  foregroundInline: number | null;
  /** Movement that arrived a macrotask AFTER the span closed — the async-change-event signal. */
  foregroundDeferred: number | null;
  /** Net movement across the whole cold-start init. */
  initInline: number | null;
  /** Jobs with a nonzero delta, newest battery only. */
  movers: VersionMover[];
  /**
   * Which TABLES the counter was advanced for, tallied from the change events themselves.
   *
   * The mover list above attributes by WHICH JOB WAS AWAITING when the counter moved, which is only
   * causally true when the write's change event is delivered inline with the write. On iOS it is not, and
   * the difference is not academic: a calendar-import write landing during the daily-nudge job's long
   * native await was reported as `syncDailyNudgeFromSettings:2` for a job that contains no write at all,
   * and the fix was hunted in the wrong file. A table tally is immune to that, because it is taken at the
   * event, from the event's own `tableName` — so it names the writer no matter which tick delivers it, and
   * no matter which job happens to be open. Read the two together: the movers say WHEN, the tables say
   * WHAT, and when they disagree the tables are the ones telling the truth.
   */
  countedTables: Record<string, number>;
  /** The probe comparison, or null when no pass has reached it yet. */
  probe: ProbeDecision | null;
};

const record: UserDataVersionRecord = {
  foregroundInline: null,
  foregroundDeferred: null,
  initInline: null,
  movers: [],
  countedTables: {},
  probe: null,
};

/**
 * Cap on recorded movers. The header has to stay short enough to ride a raw-socket request head, and a
 * battery with more than a handful of movers has already told us what we needed to know.
 */
export const MAX_MOVERS = 6;

/** The latest recorded observations, for the sync-debug header. */
export function readUserDataVersionTrace(): Readonly<UserDataVersionRecord> {
  return record;
}

/** Note a job that moved the counter, up to {@link MAX_MOVERS}. */
export function recordVersionMover(name: string, delta: number): void {
  if (record.movers.length < MAX_MOVERS) record.movers.push({ name, delta });
}

/** Start a fresh battery: the mover list describes the latest foreground, not the whole session. */
export function clearVersionMovers(): void {
  record.movers = [];
  record.countedTables = {};
}

/**
 * Tally a table whose change event actually advanced the user-data version — i.e. one that was neither
 * bookkeeping nor covered by a suppression scope's credit. See {@link UserDataVersionRecord.countedTables}.
 *
 * Called from the store's change listener, so it must stay free of anything expensive: it runs only on the
 * events that already reached the counter (a suppressed snapshot apply's thousands of rows never get here),
 * and does nothing at all unless the debug flag is on.
 */
export function recordCountedTable(table: string): void {
  if (!isDebugLoggingEnabled()) return;
  record.countedTables[table] = (record.countedTables[table] ?? 0) + 1;
}

/** Record the foreground battery's inline delta, and reset the deferred reading as not-yet-observed. */
export function recordForegroundInline(delta: number): void {
  record.foregroundInline = delta;
  // Left null (not 0) until the deferred re-read lands, so the header can distinguish "measured as zero"
  // from "the re-read hasn't happened yet" — those two point the next fix at different layers.
  record.foregroundDeferred = null;
}

/** Record movement that arrived after the foreground span closed. */
export function recordForegroundDeferred(delta: number): void {
  record.foregroundDeferred = delta;
}

/** Accumulate an init span's inline delta. */
export function recordInitInline(delta: number): void {
  record.initInline = (record.initInline ?? 0) + delta;
}

/**
 * Record which version the paired call-home compared, and whether it could therefore offer its digest.
 * Called at the probe decision itself, so the header reports the REASON the probe was or wasn't sent
 * rather than leaving us to infer it from whether a body came back.
 */
export function recordProbeDecision(decision: ProbeDecision): void {
  if (!isDebugLoggingEnabled()) return;
  record.probe = decision;
}

/** Forget every recorded observation, so a suite starts clean. */
export function resetUserDataVersionTraceForTests(): void {
  record.foregroundInline = null;
  record.foregroundDeferred = null;
  record.initInline = null;
  record.movers = [];
  record.countedTables = {};
  record.probe = null;
}
