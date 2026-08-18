/**
 * `DUNBAR_DEBUG`-gated tracing of who advances the USER-DATA version — the counter the paired call-home
 * reads to decide whether it may offer its cheap `/sync-digest.json` probe instead of pulling the whole
 * ~23.9MB snapshot (see `getUserDataVersion` in `data/store.ts` and `paired-callhome.ts`).
 *
 * WHY THIS EXISTS. The probe decision is made on the phone BEFORE it touches the network: the call-home
 * only offers `knownDigest` while `lastMergedVersion === getUserDataVersion()`. So any write to a
 * non-bookkeeping table between the last merge and the next pass silently withholds the probe, and the
 * only symptom is that sync stays expensive — nothing surfaces, and no desktop-side log can see it,
 * because the phone never sent anything. Attributing that to a specific job by inference across OTA
 * builds is exactly the slow guess-and-check loop this replaces: with the flag on, the phone itself
 * names the job and the delta it caused.
 *
 * SAFE TO SHIP. Every entry point returns immediately (or runs the work untraced) when the flag is off —
 * see `isDebugLoggingEnabled`, which is a single compare against a build-time-inlined literal on native.
 * The logs carry only job NAMES and integer counters: no person, contact, circle, message or setting
 * content, so there is nothing PII-shaped to leak in a shared log.
 */

import { getUserDataVersion } from '@/data/store';
import { isDebugLoggingEnabled } from '@/lib/debug-flag';
import {
  clearVersionMovers,
  recordForegroundDeferred,
  recordForegroundInline,
  recordInitInline,
  recordVersionMover,
} from '@/lib/user-data-version-record';

/** Shared log prefix, so a phone log can be filtered to just this trace. */
const TAG = '[udv]';

/** Name of the span covering the foreground maintenance battery — the one the sync header reports. */
export const FOREGROUND_SPAN = 'foregroundSync';

/**
 * Run `fn` and, when the flag is on, report how much it advanced the user-data version.
 *
 * The flag also decides whether the caller's `await` actually WAITS. Off, this starts `fn` and resolves
 * immediately without waiting for it, so a battery of `await`ed calls still runs its jobs concurrently
 * exactly as it does today. On, it awaits `fn` so the delta it reports is
 * genuinely that job's own — concurrent jobs would otherwise interleave their writes and every reading
 * would be attributed to whoever happened to settle last. Serializing only under the flag is the point:
 * the diagnostic build is allowed to be slower, production must be unchanged.
 */
export async function traceUserDataVersion<T>(name: string, fn: () => T | Promise<T>): Promise<T | void> {
  if (!isDebugLoggingEnabled()) {
    // Untraced path: START the work and resolve WITHOUT waiting for it, so an `await` at the call site is
    // satisfied on the next microtask. This is what keeps the production battery concurrent — returning
    // `fn()` from an async function would make every `await` genuinely wait, quietly serializing ~15
    // maintenance jobs that have always run in parallel and stretching each foreground out behind the
    // slowest of them. Errors stay exactly where they were: each job already swallows its own, and a
    // stray rejection is dropped here rather than becoming this wrapper's problem.
    void (async () => fn())().catch(() => {});
    return;
  }
  const before = getUserDataVersion();
  try {
    return await fn();
  } finally {
    const delta = getUserDataVersion() - before;
    // Only the movers are worth a line (or a header field); a battery of ~15 quiet jobs would otherwise
    // bury the one that isn't. The caller's summary still reports the total, so a silent job is
    // accounted for.
    if (delta !== 0) {
      console.log(`${TAG} ${name} +${delta}`);
      recordVersionMover(name, delta);
    }
  }
}

/**
 * Open a trace span, returning the function that closes it and logs the total.
 *
 * Used for the whole-battery and whole-init summaries, where the useful number is the NET movement over
 * a scope that contains its own traced steps.
 *
 * The closer also re-reads the version one macrotask later and reports it separately when it moved. That
 * second reading is the only way to catch a write whose change event is delivered ASYNCHRONOUSLY: the
 * suppression scopes (`runWhileApplyingSyncSnapshot`, `runWhileWritingDeviceLocalSetting`) are
 * synchronous depth counters, so they only cover the write if the native listener fires inline with it.
 * If `deferred` is ever nonzero while the inline total is 0, those scopes are leaking on this platform
 * and no amount of per-job skip-when-clean work can arm the gate — which is a completely different fix
 * from "some job still writes", and worth being able to tell apart from a log.
 */
export function beginUserDataVersionSpan(name: string): (note?: string) => void {
  if (!isDebugLoggingEnabled()) return () => {};
  const before = getUserDataVersion();
  // Each span reports the jobs IT contained, so the mover list describes the latest battery rather than
  // accumulating across every foreground of the session.
  clearVersionMovers();
  console.log(`${TAG} ${name} start v=${before}`);
  return (note?: string) => {
    const after = getUserDataVersion();
    const inline = after - before;
    const suffix = note ? ` ${note}` : '';
    console.log(`${TAG} ${name} end v=${after} (+${inline})${suffix}`);
    if (name === FOREGROUND_SPAN) recordForegroundInline(inline);
    else recordInitInline(inline);
    setTimeout(() => {
      const deferred = getUserDataVersion() - after;
      if (name === FOREGROUND_SPAN) recordForegroundDeferred(deferred);
      if (deferred !== 0) console.log(`${TAG} ${name} deferred +${deferred} (async change events)`);
    }, 0);
  };
}
