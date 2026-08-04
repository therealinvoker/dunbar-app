/**
 * Paired call-home ORCHESTRATION (mechanism B) — glue between "the phone became active" and "pull the
 * paired desktop's snapshot, decide, apply-or-prompt".
 *
 * Reuses the EXISTING sync-devices transport/handoff wholesale (`computeDeviceSync`,
 * `commitDeviceSync`, `startFullDbServer`, `requestPeerConverge` from `db-handoff.ts`) — no new
 * transport. The pure decision + delta detection live in `paired-sync.ts`; the pairing record in
 * `paired-desktop.ts`. This module is the imperative sequence tying them together, with every side
 * effect injectable so it's unit-testable WITHOUT a live desktop.
 *
 * Native-oriented: the closed-loop converge stands up the phone's LAN server (`full-db-server.native`),
 * so a real converge only happens on a native build. The pull + dry-run merge are pure JS/HTTP and
 * OTA-safe; the auto-apply commit is pure SQLite (OTA-safe).
 */

import {
  commitDeviceSync,
  computeDeviceSync,
  requestPeerConverge,
  startFullDbServer,
} from './db-handoff';
import { beginSyncStatus, endSyncStatus } from '@/hooks/use-sync-status';
import { showInfoPill } from '@/hooks/use-success-toast';

import type { DbSnapshot, MergeResult } from './db-merge';
import type { FullDbServerHandle } from './full-db-server.native';
import {
  readPairedDesktop,
  updatePairedDesktopConnection,
} from './paired-desktop';
import {
  beginPairedSync,
  decideSyncAction,
  endPairedSync,
  hasBlockingCircleConflict,
  hasEnrichmentDelta,
  hasSnapshotDelta,
  type SyncDecision,
} from './paired-sync';

/** The coords a review-prompt navigation needs (fed to the existing `/import?mode=syncdevices` route). */
export type ReviewCoords = { host: string; port: number | string; token: string };

/** Outcome of a call-home pass, so the caller (hook) can react (e.g. to `unreachable`). */
export type CallHomeOutcome =
  | { status: 'not-paired' }
  | { status: 'already-running' }
  | { status: 'unreachable' }
  | { status: 'decided'; decision: SyncDecision };

/** How long the phone keeps serving its union after triggering the desktop converge (mirrors import.tsx). */
const CONVERGE_SERVE_GRACE_MS = 60_000;

/** User-facing copy when a paired call-home can't reach the Mac (after the built-in mDNS fallback). */
const UNREACHABLE_NOTICE = 'Couldn’t reach your Mac to sync — is it open on the same Wi-Fi?';

/**
 * Don't nag on EVERY open when the Mac is simply asleep/off: surface the "couldn't reach" pill at most
 * once per this window. Reset to 0 on any successful connect (see below) so a fresh failure after a
 * good sync notifies promptly instead of being swallowed by a stale cooldown.
 */
const UNREACHABLE_NOTICE_COOLDOWN_MS = 10 * 60_000;
let lastUnreachableNoticeAt = 0;

/**
 * HONEST STATUS default: tell the user a background sync silently FAILED (the Mac was unreachable even
 * after the mDNS fallback) instead of only flashing "Syncing…" and quietly no-op'ing — otherwise recent
 * desktop changes never reach the phone and nothing signals why. Uses the neutral, self-dismissing
 * "info pill" (a polite `role="status"`, NOT an interrupting `role="alert"`) so a normally-off Mac never
 * pops an alarming alert on launch, and throttles to once per {@link UNREACHABLE_NOTICE_COOLDOWN_MS}.
 * Injectable via `deps.onUnreachable` so tests never touch the shared toast store.
 */
function notifyUnreachableDefault(now: number): void {
  if (now - lastUnreachableNoticeAt < UNREACHABLE_NOTICE_COOLDOWN_MS) return;
  lastUnreachableNoticeAt = now;
  showInfoPill(UNREACHABLE_NOTICE);
}

/**
 * Release the JS thread back to the event loop for one macrotask. A microtask (a
 * bare `await Promise.resolve()`) is NOT enough: microtasks drain before the loop
 * services the native input queue, so queued touches would still wait. A
 * `setTimeout(0)` yields far enough for React Native to dispatch a pending tap
 * BETWEEN the two heavy synchronous phases of a sync (the pure-JS merge and the
 * SQLite apply), which is what keeps buttons feeling responsive mid-sync. Purely a
 * scheduling change — it moves NO data and alters NO merge/apply semantics.
 */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Injectable side effects — real implementations by default; mocks in tests. */
export type CallHomeDeps = {
  computeSync?: typeof computeDeviceSync;
  commit?: typeof commitDeviceSync;
  startServer?: typeof startFullDbServer;
  requestConverge?: typeof requestPeerConverge;
  /** Navigate to the existing review surface (import.tsx) for a prompt decision. */
  navigateToReview: (coords: ReviewCoords) => void;
  /** epoch-ms clock, injectable for deterministic tests. */
  now?: () => number;
  /** deferred teardown scheduler, injectable so tests don't leak real timers. */
  scheduleServerStop?: (stop: () => void, delayMs: number) => void;
  /** Mark the non-blocking "Syncing…" indicator visible; defaults to the shared store. */
  onSyncStart?: () => void;
  /** Hide the "Syncing…" indicator; defaults to the shared store. Always balanced with `onSyncStart`. */
  onSyncEnd?: () => void;
  /**
   * Report an UNREACHABLE pass to the user (honest status) so a silently-failed sync isn't masked by
   * the "Syncing…" chip that implies success. Defaults to a throttled, neutral info pill; injectable so
   * tests can assert it without the shared toast store.
   */
  onUnreachable?: () => void;
  /** Yield the JS thread between heavy phases; injectable so tests stay synchronous. */
  yield?: () => Promise<void>;
};

/**
 * Close the loop so the desktop ends holding the same union: stand up the phone's LAN server (now
 * serving the merged union) and call the desktop's `/sync-converge` with our coords. Keeps serving for
 * a grace window so the desktop's async pull can finish, then stops. Never throws — a converge hiccup
 * must not undo the already-committed local union.
 */
async function closeLoop(
  deps: Required<Pick<CallHomeDeps, 'startServer' | 'requestConverge'>> &
    Pick<CallHomeDeps, 'scheduleServerStop'>,
  desktop: ReviewCoords,
): Promise<void> {
  let handle: FullDbServerHandle | null = null;
  const stop = () => {
    try {
      handle?.stop();
    } catch {
      // already stopped
    }
  };
  try {
    handle = await deps.startServer();
    if (!handle.host) {
      stop();
      return;
    }
    const ok = await deps.requestConverge(desktop, {
      host: handle.host,
      port: handle.port,
      token: handle.token,
    });
    // The desktop ACKs then pulls our /db.sqlite asynchronously — keep serving for a grace window so
    // that pull completes, then stop. On a non-ack, stop now (nothing is coming).
    if (ok) {
      const schedule = deps.scheduleServerStop ?? ((fn, ms) => setTimeout(fn, ms));
      schedule(stop, CONVERGE_SERVE_GRACE_MS);
    } else {
      stop();
    }
  } catch {
    stop();
  }
}

/**
 * Run one call-home pass. Called on `AppState` → active when the phone is paired:
 *   1. read the pairing, connect to the stored host/port (→ mDNS fallback inside `computeDeviceSync`);
 *   2. dry-run merge (`computeDeviceSync` returns the pure {@link MergeResult} without committing);
 *   3. refresh the stored host/port + `last_synced_at` on a successful connect;
 *   4. decide (empty / auto-apply / prompt) and either silently commit + converge, or navigate to the
 *      existing review surface.
 *
 * Guarded by the echo/loop flag so an apply/converge pass can't re-enter. Returns a {@link CallHomeOutcome}.
 */
export async function runPairedCallHome(deps: CallHomeDeps): Promise<CallHomeOutcome> {
  const paired = readPairedDesktop();
  if (!paired) return { status: 'not-paired' };
  if (!beginPairedSync()) return { status: 'already-running' };

  const computeSync = deps.computeSync ?? computeDeviceSync;
  const commit = deps.commit ?? commitDeviceSync;
  const startServer = deps.startServer ?? startFullDbServer;
  const requestConverge = deps.requestConverge ?? requestPeerConverge;
  const now = deps.now ?? Date.now;
  const onSyncStart = deps.onSyncStart ?? beginSyncStatus;
  const onSyncEnd = deps.onSyncEnd ?? endSyncStatus;
  const onUnreachable = deps.onUnreachable ?? (() => notifyUnreachableDefault(now()));
  const yieldThread = deps.yield ?? yieldToEventLoop;

  try {
    // Show the non-blocking "Syncing…" indicator for the whole pull → merge → apply →
    // converge window, and yield BEFORE the heavy work so the chip actually paints and
    // any queued tap is serviced first. Inside the try so the `finally` always clears it.
    onSyncStart();
    await yieldThread();

    let synced: {
      result: MergeResult;
      remote: DbSnapshot;
      local: DbSnapshot;
      resolved: { host: string; port: number | string; token: string };
    };
    try {
      synced = await computeSync({
        host: paired.lastKnownHost ?? '',
        port: paired.lastKnownPort ?? '',
        token: paired.token,
        // No QR candidate list on a stored pairing — the primary host + mDNS fallback cover it.
        hosts: [],
      });
    } catch {
      // Truly unreachable AFTER the built-in mDNS fallback. Leave `last_synced_at` stale so Settings'
      // "Paired · last synced …" row is the gentle re-pair affordance, and surface an HONEST,
      // non-interrupting notice (throttled info pill) so the user can tell the sync silently failed
      // instead of trusting the "Syncing…" chip that just cleared. Never a blocking alert on every open.
      onUnreachable();
      return { status: 'unreachable' };
    }

    const { result, local, resolved } = synced;

    // Refresh the stored coords + last-synced stamp on every successful connect, so the next open
    // reconnects fast to the address that actually answered. A good connect also clears the
    // unreachable-notice cooldown so a LATER failure notifies promptly instead of being throttled.
    updatePairedDesktopConnection({ host: resolved.host, port: resolved.port, syncedAt: now() });
    lastUnreachableNoticeAt = 0;

    const decision = decideSyncAction({
      paired: true,
      emptyDelta: !hasSnapshotDelta(local, result.merged),
      // Only a BLOCKING conflict prompts — a one-sided circle move (e.g. moved on the desktop only)
      // auto-resolves to the mover's side and flows through to auto-apply. See hasBlockingCircleConflict.
      hasConflicts: hasBlockingCircleConflict(result.conflicts),
      hasEnrichment: hasEnrichmentDelta(local, result.merged),
    });

    if (decision === 'auto-apply') {
      // Release the thread before the heavy synchronous SQLite apply so a tap queued
      // during the (also synchronous) merge is serviced first — the merge and the
      // apply no longer run as one uninterrupted block. Semantics-preserving: it only
      // reschedules the SAME commit of the SAME merged union.
      await yieldThread();
      // Silently commit the unambiguous union, then close the loop so the desktop converges too.
      commit(result.merged);
      await closeLoop(
        { startServer, requestConverge, scheduleServerStop: deps.scheduleServerStop },
        { host: resolved.host, port: resolved.port, token: paired.token },
      );
    } else if (decision === 'prompt-conflicts' || decision === 'prompt-enrichment') {
      // Hand the human-decision cases to the EXISTING review surface (import.tsx re-pulls + shows the
      // CircleConflictResolver / summary, then applies + converges on confirm).
      deps.navigateToReview({ host: resolved.host, port: resolved.port, token: paired.token });
    }
    // 'noop' → nothing (silent). 'full-preview' can't occur here (paired === true).

    return { status: 'decided', decision };
  } finally {
    onSyncEnd();
    endPairedSync();
  }
}
