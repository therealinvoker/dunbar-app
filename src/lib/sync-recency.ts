/**
 * Cross-cutting "we just synced successfully" signal, shared by the three surfaces that must agree on it:
 *   - the paired call-home TRIGGER (`use-paired-call-home`) — so a foreground right after a success does
 *     NOT immediately re-probe a Mac we KNOW is there;
 *   - the "couldn't reach your Mac" NOTICE (`use-sync-unreachable`) — so a probe that fails in the busy
 *     window right after a success does not surface a FALSE unreachable warning;
 *   - the pairing/import completion path (`app/import.tsx`) — which records the success so both of the
 *     above read the SAME bookkeeping the background pass uses, rather than a parallel timer.
 *
 * The false-negative this exists to kill: right after a successful pair/converge, a paired call-home
 * fires while the Mac's single-threaded LAN server is STILL finishing the heavy post-pairing merge
 * (pulling + hydrating thousands of rows), so it can't answer the phone's ~3s reachability probe in
 * time → the probe times out → the phone shows "Couldn't reach your Mac" even though it just synced with
 * that exact Mac seconds earlier. Suppressing strictly within a short grace window AFTER a *successful*
 * sync removes the false warning without touching the genuine no-desktop case.
 *
 * Module-scoped: survives hook remounts (the trigger hook is root-mounted once) but dies on relaunch,
 * exactly like the call-home's in-memory memo. Deliberately dependency-free — the CALLERS supply the
 * store version so this module never drags the native-backed store into a plain import.
 */

/**
 * Grace window after a *successful* sync during which the false unreachable warning is suppressed and a
 * foreground re-entry is treated as not-due. Matched to `FOREGROUND_SYNC_MIN_INTERVAL_MS` (2 min) and the
 * call-home's `DESKTOP_UNREACHABLE_BACKOFF_MS` so all three cadences stay in lockstep: long enough to
 * cover the immediate post-pairing converge, short enough that a genuinely-vanished Mac (asleep / off the
 * network) is reported promptly once the window lapses.
 */
export const POST_SYNC_GRACE_MS = 2 * 60_000;

/**
 * When a pass genuinely REACHED + settled with the Mac (or a pairing/converge completed). `0` means
 * "no successful sync this session". NEVER set on an unreachable pass — the notice grace keys off this,
 * so arming it on a failure would suppress a genuine "couldn't reach your Mac" warning.
 */
let lastSuccessfulSyncAt = 0;

/**
 * The store version captured at that success, so a foreground can still tell whether there are unpushed
 * local edits made SINCE the success (the grace must never swallow an upload). `null` means the recorder
 * had no cheap version to hand (e.g. the import path), in which case "nothing pending" is assumed for the
 * brief window — right after a pairing there is nothing local left to push.
 */
let lastSuccessfulSyncVersion: number | null = null;

/**
 * Record that a sync genuinely succeeded just now. Called by the background pass on a reached outcome and
 * by `import.tsx` when a fresh pairing/converge completes — the SAME signal, one code path.
 */
export function markSyncSuccess(now: number = Date.now(), version: number | null = null): void {
  lastSuccessfulSyncAt = now;
  lastSuccessfulSyncVersion = version;
}

/** The last recorded success (instant + the store version at that moment). Exposed for the trigger gate. */
export function getLastSuccessfulSync(): { at: number; version: number | null } {
  return { at: lastSuccessfulSyncAt, version: lastSuccessfulSyncVersion };
}

/** Whether a successful sync happened within {@link POST_SYNC_GRACE_MS} of `now`. */
export function withinPostSyncGrace(now: number = Date.now()): boolean {
  return lastSuccessfulSyncAt !== 0 && now - lastSuccessfulSyncAt < POST_SYNC_GRACE_MS;
}

/**
 * Whether `now` is inside the post-success grace AND nothing has been written locally since that success
 * (so re-probing would only re-confirm a Mac we just reached). A moved store version — pending local
 * edits — falls OUT of this so an upload is never swallowed by the grace. An unknown success version
 * (the import path) counts as "nothing pending" for the brief window.
 */
export function withinPostSyncGraceAndSettled(currentVersion: number, now: number = Date.now()): boolean {
  if (!withinPostSyncGrace(now)) return false;
  return lastSuccessfulSyncVersion === null || currentVersion === lastSuccessfulSyncVersion;
}

/** Reset the module state so a suite starts from a known-cold signal (as if freshly relaunched). */
export function resetSyncRecencyForTests(): void {
  lastSuccessfulSyncAt = 0;
  lastSuccessfulSyncVersion = null;
}
