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

import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';

import {
  type CachedDeviceSync,
  commitDeviceSync,
  computeDeviceSyncCached,
  pushFullDbToPeer,
  requestPeerConverge,
  startFullDbServer,
} from './db-handoff';
import { getVersion } from '@/data/store';
import { beginSyncStatus, endSyncStatus } from '@/hooks/use-sync-status';
import { showInfoPill } from '@/hooks/use-success-toast';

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
  /** The Mac served a payload we already merged and nothing changed locally — no work was done. */
  | { status: 'unchanged' }
  | { status: 'decided'; decision: SyncDecision };

/**
 * UNCHANGED-PAYLOAD SHORT-CIRCUIT state (see {@link computeDeviceSyncCached}).
 *
 * The phone calls home on every foreground, and the Mac is usually idle between them: production logs
 * show consecutive syncs moving the whole ~17MB database and merging ~4,700 people + ~8,400
 * touchpoints to reach the same row counts it started with. Remembering the digest of the payload we
 * last merged lets the next pass stop right after the fetch.
 *
 * Two conditions must BOTH hold, because an unchanged remote says nothing about local edits:
 *   - the Mac's payload digests to `lastMergedDigest` (the Mac hasn't moved), AND
 *   - the reactive store version still equals `lastMergedVersion` (nothing was written locally since —
 *     every local write bumps it, including the sync's own apply).
 *
 * The FIRST condition is established without downloading anything when the Mac is new enough to answer
 * the `/sync-digest.json` probe (see {@link computeDeviceSyncCached}) — that's what takes an unchanged
 * pass from moving ~17.7MB down to ~90 bytes. The SECOND is purely local and unaffected by the probe, so
 * the gate below is exactly the gate that shipped: the probe made the skipping passes cheaper, it did not
 * make more passes skip. That distinction is what guarantees skipping the DOWNLOAD never skips an UPLOAD —
 * a pass that would have pushed still has a bumped store version, still withholds the digest, and so
 * never reaches the probe at all.
 *
 * When both hold, the previous pass already drove local and remote to the same union, so re-deriving
 * it can only reproduce that state. Anything that could invalidate the assumption — a local write, a
 * changed payload, an unreachable Mac, a pass that ended in a prompt rather than a settled union —
 * clears the memo, so the short-circuit can only ever skip provably-redundant work. Module-scoped and
 * memory-only: a relaunch starts cold and does one full pass, which is also what re-establishes the
 * memo after any change.
 */
let lastMergedDigest: string | null = null;
let lastMergedVersion: number | null = null;

/** Forget the short-circuit memo so the next pass does a full merge. */
function invalidateUnchangedMemo(): void {
  lastMergedDigest = null;
  lastMergedVersion = null;
}

/**
 * Remember that `digest` has been fully merged at the current store version. Called only when a pass
 * ends with local and remote genuinely converged (a `noop`, or an `auto-apply` that committed).
 *
 * A pull that reports no digest (an injected/legacy `computeSync`) simply CLEARS the memo rather than
 * recording an unusable one — the short-circuit is an optimisation, so "don't know" must degrade to
 * "do the full pass", never to a false match.
 */
function rememberMergedPayload(digest: string | undefined, version: number): void {
  if (!digest) {
    invalidateUnchangedMemo();
    return;
  }
  lastMergedDigest = digest;
  lastMergedVersion = version;
}

/** Exposed for tests so a suite can start from a known-cold memo. */
export function resetUnchangedMemoForTests(): void {
  invalidateUnchangedMemo();
}

/** How long the phone keeps serving its union after triggering the desktop converge (mirrors import.tsx). */
const CONVERGE_SERVE_GRACE_MS = 60_000;

/**
 * The converge RETURN-LEG is the phone's one fragile hop: after the phone fetches + merges the desktop
 * snapshot (a reliable OUTBOUND fetch), it stands up an ephemeral LAN server and asks the desktop to
 * pull our merged DB back — a fresh INBOUND connection the desktop makes during an otherwise-idle wait.
 * If iOS suspends the app in that window (screen auto-locks after the user sets the phone down, or they
 * background the app), the native TCP server goes dark and the desktop's pull gets NOTHING — the
 * observed `fetchFullDb … ETIMEDOUT ×3` where the phone's move never reaches the Mac. The outbound
 * snapshot fetch survives because it runs while the app is foreground-active; only this passive
 * pull-back is exposed. Holding a wake lock for the serve window blocks the idle auto-lock (the common
 * "set the phone down" suspend), and the cue tells the user not to switch away (which a wake lock can't
 * prevent). Neither can force iOS to keep a truly-backgrounded app alive — the durable fix is to make
 * the phone PUSH its union outbound instead of being pulled (see the investigation notes).
 */
const KEEP_AWAKE_TAG = 'dunbar-converge';

/** Non-interrupting cue shown while the desktop pulls our union back, so the user doesn't background us. */
const CONVERGE_KEEP_OPEN_NOTICE = 'Finishing sync — keep Dunbar open until your Mac catches up.';

/** Hold the screen awake so an idle auto-lock can't suspend the app mid-converge. Never throws. */
function acquireConvergeWakeDefault(): void {
  void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {
    // keep-awake is best-effort; a converge without it is simply as fragile as before, never worse
  });
}

/** Release the converge wake lock. Never throws (deactivating an inactive tag is a no-op we swallow). */
function releaseConvergeWakeDefault(): void {
  try {
    deactivateKeepAwake(KEEP_AWAKE_TAG);
  } catch {
    // not held / already released
  }
}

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
  computeSync?: typeof computeDeviceSyncCached;
  commit?: typeof commitDeviceSync;
  /**
   * Read the reactive store version — the "has anything been written locally?" signal the
   * unchanged-payload short-circuit pairs with the payload digest. Injectable so tests can drive it.
   */
  getStoreVersion?: () => number;
  startServer?: typeof startFullDbServer;
  requestConverge?: typeof requestPeerConverge;
  /**
   * DURABLE converge return-leg: PUSH our merged DB to the desktop OUTBOUND (finishes inside the active
   * call-home, before iOS can suspend us). Returns true when the desktop hydrated; false to fall back to
   * the {@link startServer} + {@link requestConverge} pull (older desktop / push failure). Injectable.
   */
  pushDb?: typeof pushFullDbToPeer;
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
  /**
   * Acquire a wake lock for the converge serve window so an idle screen-lock can't suspend the app while
   * the desktop pulls our union back. Defaults to expo-keep-awake; injectable so tests don't touch native.
   */
  keepAwake?: () => void;
  /** Release the converge wake lock. Defaults to expo-keep-awake; always balanced with {@link keepAwake}. */
  releaseWake?: () => void;
  /**
   * Cue the user (once the desktop has ack'd and is pulling) to keep the app open until the Mac catches
   * up — a wake lock stops an idle auto-lock but can't stop a deliberate app switch. Defaults to a
   * neutral, self-dismissing info pill; injectable so tests assert it without the shared toast store.
   */
  onConvergeServing?: () => void;
};

/**
 * Close the loop so the desktop ends holding the same union. Two strategies, best-first:
 *
 *   1. PUSH (durable): POST our merged DB to the desktop OUTBOUND (`pushDb`). This completes INSIDE the
 *      active call-home — before iOS can suspend the app — so it isn't exposed to the suspension that
 *      blacks out the inbound pull. When the desktop hydrates (2xx) we're done.
 *   2. PULL (fallback): if push fails or the desktop is too old (404), stand up the phone's ephemeral
 *      LAN server and ask the desktop to `/sync-converge` pull it back, keeping it alive for a grace
 *      window (the legacy path — fragile to backgrounding, but a correct fallback for old desktops).
 *
 * The whole thing is wrapped in a wake lock (from {@link acquireConvergeWakeDefault}) so an idle
 * auto-lock can't suspend us mid-transfer. Never throws — a converge hiccup must not undo the
 * already-committed local union.
 */
async function closeLoop(
  deps: Required<Pick<CallHomeDeps, 'startServer' | 'requestConverge'>> &
    Pick<CallHomeDeps, 'scheduleServerStop' | 'keepAwake' | 'releaseWake' | 'onConvergeServing' | 'pushDb'>,
  desktop: ReviewCoords,
): Promise<void> {
  const keepAwake = deps.keepAwake ?? acquireConvergeWakeDefault;
  const releaseWake = deps.releaseWake ?? releaseConvergeWakeDefault;
  const notifyServing = deps.onConvergeServing ?? (() => showInfoPill(CONVERGE_KEEP_OPEN_NOTICE));
  const pushDb = deps.pushDb ?? pushFullDbToPeer;

  // Hold the app awake for the WHOLE window (push attempt → optional fallback pull → teardown) so an
  // idle auto-lock can't suspend us and black out the return-leg.
  keepAwake();

  // STRATEGY 1 — durable outbound push. Finishes synchronously here (we await it), so a success means
  // the desktop already hydrated; nothing inbound is needed and we can release immediately.
  try {
    const pushed = await pushDb(desktop, {});
    if (pushed) {
      releaseWake();
      return;
    }
  } catch {
    // pushDb is contracted not to throw, but guard anyway so a surprise can't skip the wake release.
  }

  // STRATEGY 2 — legacy pull fallback (old desktop with no /sync-push, or a failed push).
  let handle: FullDbServerHandle | null = null;
  // Teardown ALWAYS releases the wake lock — whether we stop early (no host / non-ack / throw) or after
  // the grace window — so a converge can never leave the screen pinned awake.
  const stop = () => {
    try {
      handle?.stop();
    } catch {
      // already stopped
    }
    releaseWake();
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
      // Ack'd: the desktop is about to pull. Nudge the user to keep us open (a wake lock blocks an idle
      // auto-lock, but only the user can avoid switching away) and keep serving for the grace window.
      notifyServing();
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

  const computeSync = deps.computeSync ?? computeDeviceSyncCached;
  const commit = deps.commit ?? commitDeviceSync;
  const readVersion = deps.getStoreVersion ?? getVersion;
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

    // Offer the digest of the payload we last merged ONLY while nothing has been written locally
    // since. A local edit makes the union genuinely different even against an identical remote, so in
    // that case we withhold the digest and force the full pass.
    const versionBefore = readVersion();
    const knownDigest =
      lastMergedDigest !== null && lastMergedVersion === versionBefore ? lastMergedDigest : undefined;

    let synced: CachedDeviceSync;
    try {
      synced = await computeSync(
        {
          host: paired.lastKnownHost ?? '',
          port: paired.lastKnownPort ?? '',
          token: paired.token,
          // No QR candidate list on a stored pairing — the primary host + mDNS fallback cover it.
          hosts: [],
        },
        { knownDigest },
      );
    } catch {
      // Truly unreachable AFTER the built-in mDNS fallback. Leave `last_synced_at` stale so Settings'
      // "Paired · last synced …" row is the gentle re-pair affordance, and surface an HONEST,
      // non-interrupting notice (throttled info pill) so the user can tell the sync silently failed
      // instead of trusting the "Syncing…" chip that just cleared. Never a blocking alert on every open.
      onUnreachable();
      // A failed pull tells us nothing about what the Mac holds now, so don't keep trusting the memo.
      invalidateUnchangedMemo();
      return { status: 'unreachable' };
    }

    const { resolved } = synced;

    // Refresh the stored coords + last-synced stamp on every successful connect, so the next open
    // reconnects fast to the address that actually answered. A good connect also clears the
    // unreachable-notice cooldown so a LATER failure notifies promptly instead of being throttled.
    updatePairedDesktopConnection({ host: resolved.host, port: resolved.port, syncedAt: now() });
    lastUnreachableNoticeAt = 0;

    if (synced.unchanged) {
      // The Mac holds exactly what we merged last time and nothing was written locally in between, so the
      // union is already in place. Nothing was parsed, read, merged, committed or pushed — and when the
      // digest came from the probe, nothing was even downloaded. Logged so the production sync trace shows
      // WHICH of the two short-circuits fired (the whole point of the endpoint is that it's the first one).
      console.log(
        `[sync] call-home unchanged — ${synced.skippedTransfer ? 'skipped the snapshot transfer (digest probe)' : 'fetched then matched the digest'}`,
      );
      return { status: 'unchanged' };
    }

    const { result, local } = synced;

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
      // The commit just wrote (and bumped the store), so pair the digest with the version as it
      // stands AFTER the write — that is the state a later "nothing changed locally" check compares
      // against. Recorded before the converge, which only pushes what we already hold.
      rememberMergedPayload(synced.digest, readVersion());
      await closeLoop(
        {
          startServer,
          requestConverge,
          scheduleServerStop: deps.scheduleServerStop,
          keepAwake: deps.keepAwake,
          releaseWake: deps.releaseWake,
          onConvergeServing: deps.onConvergeServing,
          pushDb: deps.pushDb,
        },
        { host: resolved.host, port: resolved.port, token: paired.token },
      );
    } else if (decision === 'prompt-conflicts' || decision === 'prompt-enrichment') {
      // Hand the human-decision cases to the EXISTING review surface (import.tsx re-pulls + shows the
      // CircleConflictResolver / summary, then applies + converges on confirm).
      // Nothing is settled until the user decides, so the memo must NOT claim this payload is merged.
      invalidateUnchangedMemo();
      deps.navigateToReview({ host: resolved.host, port: resolved.port, token: paired.token });
    } else if (decision === 'noop') {
      // Already identical — the merge changed nothing, so this payload is genuinely "merged" and a
      // repeat of it can be short-circuited.
      rememberMergedPayload(synced.digest, readVersion());
    } else {
      // 'full-preview' can't occur here (paired === true), but never leave a stale memo behind.
      invalidateUnchangedMemo();
    }

    return { status: 'decided', decision };
  } finally {
    onSyncEnd();
    endPairedSync();
  }
}
