/**
 * Foreground orchestrator for the SHARED (pooled) circles sync loop — the
 * throttled, best-effort scheduler that mirrors `pullInfoRequestAnswers` in
 * `info-request-sync.ts`. It iterates every shared circle this device has
 * joined and hands each to {@link flushPendingOps} (push whatever this device
 * still owes the relay) and then to the Phase 0 {@link pullAndApply}, which
 * already owns the per-circle throttle, signature verification, decryption, LWW
 * apply, and op-cursor advance.
 *
 * The pass used to PULL ONLY, which is what made an offline write silently
 * permanent: the local row landed, the one best-effort push failed, and no code
 * path ever looked at it again. The flush is that missing leg.
 *
 * Gating + safety (identical discipline to `info-request-sync.ts`):
 *  - The whole path is DORMANT until `isSharedCircleRelayConfigured()` is true,
 *    so the feature ships inert before the relay is live.
 *  - Every call is BEST-EFFORT and NEVER throws to its caller (`pullAndApply`
 *    already swallows per-circle errors), so a launch/foreground pass is never
 *    blocked by the network.
 *  - A module-level in-flight flag coalesces overlapping foreground passes into
 *    one run (each circle also has its own coalescing guard in `sync.ts`).
 *
 * This is a SEPARATE data path — it never touches `db-merge.ts` /
 * `sync-devices.ts`.
 */

import { listSharedCircles } from '@/data/shared-circles';
import { isSharedCircleRelayConfigured } from '@/lib/config';
import { flushPendingOps } from '@/lib/shared-circles/outbox';
import { pullAndApply } from '@/lib/shared-circles/sync';
// [relayperf] TEMPORARY relay-storm attribution — remove with the rest of the perf instrumentation.
import { isDebugLoggingEnabled } from '@/lib/debug-flag';
import { perfLog, perfNow } from '@/lib/perf';

/**
 * How often {@link startSharedCirclePolling} re-invokes the (self-throttled)
 * pull WHILE the app stays open. The foreground battery in `_layout.tsx` only
 * fires on mount + a background→active `AppState` transition, so on desktop —
 * where the window sits open for hours and that transition never comes — a
 * peer's contribution was never pulled at all: the pooled cards on the board
 * simply never grew until the app was relaunched (or the shared-circle drawer,
 * the one other caller, was opened). This is the SAME defect already fixed for
 * the friend-update answer poll; see `startInfoRequestAnswerPolling`.
 *
 * Ticking often is near-free: {@link pullSharedCircles} returns immediately when
 * the relay is dormant, and each circle's own
 * {@link SHARED_CIRCLE_PULL_THROTTLE_MS} cursor still bounds the real network
 * rate, so most ticks do no IO at all.
 */
export const SHARED_CIRCLE_POLL_INTERVAL_MS = 60 * 1000;

// Coalesce overlapping foreground passes across ALL circles into one run.
let inFlight = false;

/**
 * Foreground hook: PUSH anything this device still owes the relay, then pull +
 * apply new ops, for every joined shared circle. A no-op when the relay is
 * dormant, guarded by an in-flight flag, and best-effort throughout (per-circle
 * failures are isolated inside {@link flushPendingOps} / {@link pullAndApply}
 * and never abort the pass). Returns the total number of ops applied across all
 * circles, so a caller/test can assert progress.
 *
 * THE FLUSH RIDES THIS PASS DELIBERATELY, rather than on a timer of its own: it
 * is the same "the app is awake, reconcile with the relay" moment, it is already
 * invoked from BOTH the 60s tick and the root layout's foreground battery, and a
 * second independent timer would double the wake-ups for no gain. It also runs
 * BEFORE the pull so a change made while offline reaches peers at the earliest
 * possible moment, and so this device's own echo comes back in the same pass.
 *
 * Unlike the pull, the flush is NOT throttled by
 * {@link SHARED_CIRCLE_PULL_THROTTLE_MS} — an unsent withdraw should not wait
 * out a three-minute read window — but it costs one indexed read per circle and
 * issues no network at all when the outbox is empty, which is the steady state.
 */
export async function pullSharedCircles(): Promise<number> {
  if (inFlight) return 0;
  if (!isSharedCircleRelayConfigured()) return 0;
  inFlight = true;
  try {
    const circles = await listSharedCircles();
    let applied = 0;
    // [relayperf] attribution: per-circle synchronous flush+apply cost vs the longtask marks. Remove
    // with the perf instrumentation.
    const __relayDbg = isDebugLoggingEnabled();
    const __start = __relayDbg ? perfNow() : 0;
    let __syncMsMax = 0;
    if (__relayDbg) perfLog('relay pullSharedCircles start', __start, { circles: circles.length });
    for (const circle of circles) {
      // Both are self-guarding + never throw; a slow/failed circle can't stall
      // the rest of the pass.
      const __cStart = __relayDbg ? perfNow() : 0;
      await flushPendingOps(circle.id);
      applied += await pullAndApply(circle.id);
      if (__relayDbg) {
        const __d = perfNow() - __cStart;
        if (__d > __syncMsMax) __syncMsMax = __d;
      }
    }
    if (__relayDbg) {
      perfLog('relay pullSharedCircles done', __start, {
        circles: circles.length,
        applied,
        perCircleMaxMs: Math.round(__syncMsMax),
      });
    }
    return applied;
  } catch {
    // Best-effort background work — never surface an error here.
    return 0;
  } finally {
    inFlight = false;
  }
}

/**
 * Keep pulling shared-circle ops WHILE the app is open, not just on foreground
 * transitions — the exact counterpart of `startInfoRequestAnswerPolling`.
 *
 * WHY THIS EXISTS: {@link pullSharedCircles} is invoked from the root layout's
 * foreground battery (mount + background→active) and from the shared-circle
 * drawer. On desktop the Electron window stays focused for hours, so no
 * background→active event ever fires, and a user who never opens that drawer
 * would sit on a board whose pooled cards never grew — a contact a peer added
 * an hour ago was still on the relay, unpulled. The pull's own per-circle
 * throttle still bounds the real network rate, so this tick is a cheap no-op
 * whenever nothing is due, and a total no-op while the relay is dormant.
 *
 * `poll` is injectable for tests; production passes the real pull. Returns a
 * cleanup that stops the tick.
 */
export function startSharedCirclePolling(
  intervalMs: number = SHARED_CIRCLE_POLL_INTERVAL_MS,
  poll: () => Promise<number> = pullSharedCircles,
): () => void {
  const id = setInterval(() => {
    void poll();
  }, intervalMs);
  return () => clearInterval(id);
}
