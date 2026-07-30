/**
 * Foreground orchestrator for the SHARED (pooled) circles pull loop — the
 * throttled, best-effort scheduler that mirrors `pullInfoRequestAnswers` in
 * `info-request-sync.ts`. It iterates every shared circle this device has
 * joined and hands each to the Phase 0 {@link pullAndApply}, which already
 * owns the per-circle throttle, signature verification, decryption, LWW apply,
 * and op-cursor advance.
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
import { pullAndApply } from '@/lib/shared-circles/sync';

// Coalesce overlapping foreground passes across ALL circles into one run.
let inFlight = false;

/**
 * Foreground hook: pull + apply new ops for every joined shared circle. A no-op
 * when the relay is dormant, guarded by an in-flight flag, and best-effort
 * throughout (per-circle failures are isolated inside {@link pullAndApply} and
 * never abort the pass). Returns the total number of ops applied across all
 * circles, so a caller/test can assert progress.
 */
export async function pullSharedCircles(): Promise<number> {
  if (inFlight) return 0;
  if (!isSharedCircleRelayConfigured()) return 0;
  inFlight = true;
  try {
    const circles = await listSharedCircles();
    let applied = 0;
    for (const circle of circles) {
      // `pullAndApply` is self-throttled + never throws; a slow/failed circle
      // can't stall the rest of the pass.
      applied += await pullAndApply(circle.id);
    }
    return applied;
  } catch {
    // Best-effort background work — never surface an error here.
    return 0;
  } finally {
    inFlight = false;
  }
}
