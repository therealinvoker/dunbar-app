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
  probeDesktopReachable,
  pushFullDbToPeer,
  readRelayRowFingerprint,
  requestPeerConverge,
  startFullDbServer,
} from './db-handoff';
import {
  getSuppressedRowTotal,
  getUserDataVersion,
  INITIAL_USER_DATA_VERSION,
  whenChangeEventsSettle,
} from '@/data/store';
import { recordProbeDecision } from '@/lib/user-data-version-record';
// TEMPORARY (cold-start diagnostic): CONFIRM on-device that the reachability
// probe is async and not holding the JS thread. No-op when `UNDO_DEBUG` is off.
import { noteProbe, notePerf } from '@/lib/undo-debug';
import { beginSyncStatus, endSyncStatus } from '@/hooks/use-sync-status';
import { showInfoPill } from '@/hooks/use-success-toast';

import type { FullDbServerHandle } from './full-db-server.native';
import { readLocalDbGeneration } from './local-db-generation';
import {
  type PairedDesktop,
  readPairedDesktop,
  updatePairedDesktopConnection,
  writePairedDesktopMergedDigest,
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
import { peerNeedsOurSnapshot } from './sync-devices';

/** The coords a review-prompt navigation needs (fed to the existing `/import?mode=syncdevices` route). */
export type ReviewCoords = { host: string; port: number | string; token: string };

/** Outcome of a call-home pass, so the caller (hook) can react (e.g. to `unreachable`). */
export type CallHomeOutcome =
  | { status: 'not-paired' }
  | { status: 'already-running' }
  | { status: 'unreachable' }
  /** The Mac served a payload we already merged and nothing changed locally — no work was done. */
  | { status: 'unchanged' }
  /**
   * The Mac served a payload we already merged, but we DID have local edits it hasn't seen. So nothing
   * was downloaded and the union was never recomputed — we only ran the return-leg push. See the
   * `synced.unchanged` branch of {@link runPairedCallHome}.
   */
  | { status: 'pushed-only' }
  | { status: 'decided'; decision: SyncDecision };

/**
 * UNCHANGED-PAYLOAD SHORT-CIRCUIT state (see {@link computeDeviceSyncCached}).
 *
 * The phone calls home on every foreground, and the Mac is usually idle between them: production logs
 * show consecutive syncs moving the whole ~23.9MB database and merging ~4,700 people + ~8,400
 * touchpoints to reach the same row counts it started with. Remembering the digest of the payload we
 * last merged lets the next pass stop right after the fetch.
 *
 * TWO INDEPENDENT FACTS, each gating a DIFFERENT half of the pass — they are not one condition:
 *   - REMOTE: the Mac's payload digests to `lastMergedDigest`, so the body it would serve is one we have
 *     already merged. This gates the DOWNLOAD (and everything below it: parse, local read, merge, diff).
 *   - LOCAL: the USER-DATA change counter still equals `lastMergedVersion`, so nothing a sync must carry
 *     was written here since. This gates the UPLOAD. We pair the digest with `getUserDataVersion()` — NOT
 *     the UI store version — precisely because this pass's own `updatePairedDesktopConnection` bookkeeping
 *     write (and its native change-listener echo) bump the UI version on EVERY pass; keying off that would
 *     re-dirty the signal every time and defeat the short-circuit entirely (the bug this replaces). The
 *     user-data counter excludes those bookkeeping tables, so only a real local edit moves it.
 *
 * The REMOTE fact is established without downloading anything when the Mac is new enough to answer the
 * `/sync-digest.json` probe (see {@link computeDeviceSyncCached}) — that's what takes an unchanged pass
 * from moving ~23.9MB down to ~90 bytes.
 *
 * So the three states a pass can be in, and what each skips:
 *   1. REMOTE matches, LOCAL unmoved → nothing to do either way. The previous pass already drove both
 *      sides to the same union, so re-deriving it can only reproduce that state: skip the whole pass.
 *   2. REMOTE matches, LOCAL moved → the Mac has nothing to tell us (we already merged that exact body,
 *      so the union of it and our database IS our database), but we have something to tell IT. Skip the
 *      DOWNLOAD, still do the UPLOAD. Previously this state withheld the digest and re-pulled the whole
 *      ~23.9MB body to re-learn rows it already held — measured at five of twenty-one pulls over a
 *      21-hour window, ~120MB, about a quarter of all pull traffic.
 *   3. REMOTE differs → pull, always. The memo is never trusted on its own: the skip in (1) and (2) is
 *      adjudicated by the PEER in the current pass (it names its live digest), so a Mac that has moved
 *      answers with a different digest and we take this branch. That is the invariant that makes a stale
 *      memo harmless — it can withhold nothing, only fail to save work.
 *
 * Anything that could invalidate what the memo RECORDS — a changed payload, a pass that ended in a prompt
 * rather than a settled union — clears it, so the short-circuit only ever skips provably-redundant work.
 *
 * An UNREACHABLE pass deliberately does NOT clear it. Nothing happened on such a pass (no fetch, no
 * merge, no apply, no local write), so what the memo records is still true; and because the memo is only
 * ever a hint the peer adjudicates — `computeDeviceSyncCached` skips solely when the Mac vouches its
 * current body matches the offered digest — a Mac that moved while unreachable simply answers with a
 * different digest. Clearing it there cost the WHOLE SESSION, because the re-hydration below runs at most
 * once per session and so could never refill it.
 *
 * The in-memory memo is module-scoped and dies on every relaunch. To stop each cold JS start (app
 * launch / OTA reload / iOS having killed the app) from forcing a full ~23.9MB pull, the digest is ALSO
 * persisted on the (non-synced) paired-desktop record and re-hydrated on the first pass of a session,
 * paired with the launch-baseline user-data version — so a cold start can offer it to the probe and
 * skip when the Mac hasn't moved and nothing was written locally since launch.
 */
let lastMergedDigest: string | null = null;
let lastMergedVersion: number | null = null;

/**
 * WHAT THE MEMO IS ABOUT — the (local database × pairing) its claim is scoped to, or null when there is
 * no memo. Compared at the top of every pass; a mismatch throws the memo away.
 *
 * The memo above does not say "digest D exists". It says THIS DATABASE is the merge of the body that
 * digests to D, as agreed with THIS MAC. Both halves can be falsified without a single line of this
 * module running, because both live outside it:
 *
 *   - `resetDatabaseSync()` (Settings ▸ Reset app) and `installDatabaseBytes()` (the `mode=fulldb`
 *     mirror) replace the database wholesale. The pairing record goes with it, but module state does
 *     not, and neither call reloads the JS bundle on its own.
 *   - `clearPairedDesktop()` (Settings ▸ Unpair) forgets the peer, and the user may then pair to the
 *     same Mac again, or to a different one.
 *
 * Left unscoped, the memo outlived the database it described, and the consequence was not a wasted pull
 * but LOST DATA ON THE MAC: erase-then-re-pair leaves a window before `import.tsx` reaches
 * {@link seedMergedDigestForFreshPair} in which a foreground call-home finds the stale memo matching the
 * Mac's unchanged digest, skips the pull on the strength of a merge that no longer exists, sees the
 * counter moved by the re-seed, and takes the `pushed-only` branch — handing the Mac an EMPTY database
 * that `hydrateFromBytes` applies wholesale.
 *
 * Scoping it is self-enforcing, which is the whole point: erase, unpair→re-pair to the SAME Mac, and
 * pairing to a DIFFERENT Mac all move the scope on their own, so a future wipe route or a future call
 * site cannot reintroduce the hole by forgetting to clear anything. It also only ever costs work — a
 * changed scope forces one full pull — so being wrong here is wasteful, never destructive.
 *
 * `pairedAt` is load-bearing rather than decorative: the LAN token is the desktop's and is stable across
 * a re-pair to the same Mac, so the pairing timestamp is the only field that distinguishes "still the
 * pairing we merged under" from "paired again since". The database generation covers the erase itself,
 * independently of whatever the re-pair happens to write.
 */
let lastMergedScope: string | null = null;

/** The scope {@link lastMergedScope} records — see there for why each component is present. */
function memoScope(paired: PairedDesktop): string {
  return `${readLocalDbGeneration()}\u0000${paired.pairedAt}\u0000${paired.token}`;
}

/**
 * The user-data version at JS launch. A persisted digest is only trustworthy for a cold-start skip
 * while NOTHING has been written locally since launch, so the re-hydrated memo is paired with this
 * baseline: any local write before the first foreground moves the counter past it and withholds the
 * digest.
 *
 * Read from the store's documented origin rather than snapshotted with `getUserDataVersion()` at import
 * time. A snapshot silently depends on WHEN this module is evaluated relative to startup's writes — today
 * it is eagerly evaluated from `_layout.tsx`'s import graph (via `use-paired-call-home`), which is
 * strictly before `initDatabaseSync()` runs in the first render, so the snapshot was 0 and startup's
 * writes correctly withheld the digest. But nothing enforced that ordering, and flipping it would fold
 * startup's writes INTO the baseline and re-arm the probe over local repairs the desktop never received.
 */
const LAUNCH_USER_DATA_VERSION = INITIAL_USER_DATA_VERSION;

/**
 * The relay-row fingerprint (see `readRelayRowFingerprint`) as of the last push the desktop ACCEPTED —
 * i.e. what we can prove it holds of the pooled `shared_circle_contributions` / `shared_circle_evictions`.
 * `null` means "no push has succeeded this session", which the gate below treats as "must push".
 *
 * Needed because the push gate's snapshot comparison is blind to these tables by construction: they ride
 * NO JSON snapshot, so `POST /sync-push` carrying the whole database is the ONLY way they cross to a
 * paired desktop, and a snapshot-only gate would have silently stopped delivering them. Comparing the
 * fingerprint against this watermark answers the one question the snapshot can't: "does the desktop
 * already have our relay rows?"
 *
 * Module-scoped and dies on relaunch, like the digest memo — so the first push of every session goes out
 * unconditionally. That is the deliberate direction to be wrong in: a redundant push is wasteful, a
 * skipped one loses data.
 */
let lastPushedRelayFingerprint: string | null = null;

/**
 * Record what a completed return leg proves about the relay rows. Only a push the desktop ACCEPTED shows
 * it holds them, and only a fingerprint we could actually READ is worth recording (empty is
 * `readRelayRowFingerprint`'s "couldn't read", which must never be mistaken for "nothing there"). A failed
 * push, or the legacy pull fallback the desktop completes on its own schedule, leaves the watermark where
 * it was so the next pass tries again.
 *
 * Shared by BOTH pushing paths (the auto-apply return leg and the skip-the-download upload) so the two can
 * never drift into disagreeing about what the desktop has.
 */
function noteRelayRowsDelivered(pushed: boolean, fingerprint: string): void {
  if (pushed && fingerprint !== '') lastPushedRelayFingerprint = fingerprint;
}

/** Have we tried to re-hydrate the persisted digest yet this session? (Reset by the test hook.) */
let hydratedFromStore = false;

/** Mirror of the digest currently persisted on disk, so idle passes don't rewrite an identical value. */
let persistedDigest: string | null = null;

/** Forget the IN-MEMORY short-circuit memo so the next pass does a full merge. Leaves the persisted digest. */
function invalidateUnchangedMemo(): void {
  lastMergedDigest = null;
  lastMergedVersion = null;
  lastMergedScope = null;
}

/**
 * Throw away every cross-pass fact that was about a DIFFERENT database or a DIFFERENT pairing than the
 * one this pass is running against. See {@link lastMergedScope} for what a changed scope means and why
 * this is the mechanism rather than clearing state from the erase/unpair call sites.
 *
 * A cold scope (`null`) is not a mismatch — there is no claim to invalidate, and the first pass of a
 * session legitimately adopts whatever scope it finds.
 *
 * The memo is the one that loses data, but it is not the only fact here that was learned under the old
 * scope, and each of the others only ever suppresses work:
 *   - the persisted-digest MIRROR would otherwise still name the previous pairing's digest and swallow
 *     the write that persists the new one, leaving the record's column stale for the next cold start;
 *   - the relay-row WATERMARK claims the desktop already holds our pooled contributions, which a
 *     newly-paired Mac certainly does not;
 *   - the unreachable BACKOFF suppresses probes for two minutes on the strength of a different Mac
 *     being asleep.
 * All three re-earn themselves within a pass or two, so forgetting them is cheap and one-directional.
 */
function discardMemoOutsideScope(scope: string, storedDigest: string | null): void {
  if (lastMergedScope === null || lastMergedScope === scope) return;
  invalidateUnchangedMemo();
  persistedDigest = storedDigest;
  lastPushedRelayFingerprint = null;
  lastUnreachableAt = 0;
}

/**
 * On the FIRST pass of a session, seed the cold in-memory memo from the digest persisted last session
 * (on the non-synced paired-desktop record), paired with the launch baseline. Idempotent per session.
 * Only seeds when the in-memory memo is genuinely cold, so it never clobbers a memo an earlier pass
 * already established.
 *
 * Scoped to the pairing the digest was READ FROM, so the re-hydrated claim carries the same binding a
 * freshly-merged one would and a later re-pair invalidates it identically.
 */
function hydratePersistedDigest(storedDigest: string | null, scope: string): void {
  if (hydratedFromStore) return;
  hydratedFromStore = true;
  persistedDigest = storedDigest;
  if (lastMergedDigest === null && storedDigest !== null) {
    lastMergedDigest = storedDigest;
    lastMergedVersion = LAUNCH_USER_DATA_VERSION;
    lastMergedScope = scope;
  }
}

/**
 * Remember that `digest` has been fully merged at the current store version. Called only when a pass
 * ends with local and remote genuinely converged (a `noop`, or an `auto-apply` that committed).
 *
 * A pull that reports no digest (an injected/legacy `computeSync`) simply CLEARS the memo rather than
 * recording an unusable one — the short-circuit is an optimisation, so "don't know" must degrade to
 * "do the full pass", never to a false match.
 *
 * `scope` binds the claim to the database + pairing it was established under (see
 * {@link lastMergedScope}). It is a parameter rather than something this function derives so the memo
 * can only ever be stamped with the scope the CALLER actually observed — a pass stamps the record it
 * read at the top, not one that may have been replaced underneath it while the pull was in flight.
 */
function rememberMergedPayload(digest: string | undefined, version: number, scope: string): void {
  if (!digest) {
    invalidateUnchangedMemo();
    return;
  }
  lastMergedDigest = digest;
  lastMergedVersion = version;
  lastMergedScope = scope;
  // Persist so a cold start can offer this digest to the probe. Only write when it actually changed —
  // an idle Mac re-records the SAME digest every pass, and re-writing it each time would be a wasted
  // SQLite write + change-listener churn. A bookkeeping write, so it never dirties the user-data signal.
  if (persistedDigest !== digest) {
    writePairedDesktopMergedDigest(digest);
    persistedDigest = digest;
  }
}

/**
 * Re-pair the just-merged digest with the version the counter ACTUALLY settles at, once this pass's
 * change events have finished arriving.
 *
 * {@link rememberMergedPayload} is handed `versionBefore` — the counter as it stood before the pull —
 * which is only the right watermark if the pass's own apply moved the counter by exactly zero. That is
 * what the suppression scopes in `store.ts` are for, but the whole class of bug this guards against is
 * one of them failing to cover a write: the device has spent days at `version now 48409, last merged at
 * 24205`, a gap of exactly one apply's worth of rows, re-pulling ~23.9MB every foreground because the
 * watermark sat permanently one apply behind and nothing ever closed it. Suppression working is now the
 * FAST path, not the only path: whatever the counter ends up at, the digest still describes the DB state
 * the pass converged on, so pairing it with the settled value is correct and the gate self-heals within
 * one pass instead of never.
 *
 * TWO independent reasons the watermark may legitimately move, because there are two different ways the
 * counter can end up ahead of `versionBefore` and only one of them is suppression leaking:
 *
 * 1. THE SYNC'S OWN ROWS LEAKED PAST SUPPRESSION. Bounded by `getSuppressedRowTotal()`, which counts only
 *    rows written inside a suppression scope: if the counter rose by more than this pass's own scopes
 *    wrote, something outside the sync wrote and this reason does not apply.
 *
 * 2. LOCAL WRITES WERE CARRIED UP BY THIS PASS'S PUSH. This is the case the row bound structurally cannot
 *    cover, and the one that produced the treadmill on the device: a cold start's `initDatabaseSync()`
 *    repairs (an import-touchpoint reconcile + backfill — ~6 rows) run outside every suppression scope,
 *    correctly advance the counter, and are correctly pushed up by the pass they force. But the memo was
 *    re-paired with `versionBefore`, the value from BEFORE those writes, so the very next pass compared
 *    `version 6` against `last merged 0`, withheld the digest, and re-pulled ~23.9MB to carry up rows the
 *    previous pass had already delivered — then re-paired with the stale value again, forever. The device
 *    log shows exactly that: `withheld (version now 6, last merged at 0)` with a suppressed-row total of
 *    1, a watermark pinned at 0 with no way back.
 *
 *    `carriedVersion` closes it: a SUCCESSFUL push means the desktop has hydrated our whole DB as of that
 *    version, so every local write up to it is on the Mac and none of them needs a future pass. Pairing
 *    the digest with it is not a relaxation of the safety property — it is the same property, stated
 *    against what the desktop actually received rather than against what the sync itself wrote.
 *
 * Either way the watermark never goes past what is provably converged, so an edit made after the push
 * (settled > carriedVersion, outside the row budget) still leaves it behind and still forces the next
 * pull. Errors land on "pull again" (wasteful, correct), never on "skip a pass that had an edit".
 */
async function reseatMergedWatermark(
  digest: string,
  scope: string,
  versionBefore: number,
  suppressedRowsBefore: number,
  carriedVersion: number | null,
): Promise<void> {
  await whenChangeEventsSettle();
  // The memo moved on (a later pass, an unreachable blip, or a wipe/re-pair that changed the scope out
  // from under this pass) — whoever owns the memo now owns its watermark too.
  if (lastMergedDigest !== digest || lastMergedScope !== scope || lastMergedVersion === null) return;
  const settled = getUserDataVersion();
  // Nothing leaked: suppression held and the watermark this pass recorded is already the settled one.
  if (settled <= lastMergedVersion) return;
  const budget = getSuppressedRowTotal() - suppressedRowsBefore;
  if (settled - versionBefore <= budget) {
    lastMergedVersion = settled;
    return;
  }
  // Reason 2. Advance only as far as the push demonstrably delivered — never to `settled`, which may
  // include an edit made after the DB was read and therefore still owed a pass.
  if (carriedVersion !== null && carriedVersion > lastMergedVersion) {
    lastMergedVersion = Math.min(carriedVersion, settled);
  }
}

/**
 * Seed the unchanged-payload memo + persisted digest from a FRESH PAIR's first successful merge+apply
 * (the QR/review flow in `import.tsx`). A brand-new pairing otherwise leaves
 * `paired_desktop.last_merged_digest` NULL, so the FIRST automatic call-home can't probe (its gate
 * needs a known digest) and must do one full ~23.9MB seeding pull before the probe can ever fire. This
 * primes both halves at once so the very next call-home — including the first after a cold start — can
 * offer the digest to `/sync-digest.json` and skip that pull when the Mac hasn't moved.
 *
 * Reuses the SAME {@link rememberMergedPayload} the background pass uses, so the in-memory memo and the
 * persisted column stay in lockstep (no new chicken-and-egg where the column is set but the memo is
 * stale). `digest` MUST be computed with {@link snapshotDigest} over the exact `/sync-snapshot.json`
 * body the peer served — i.e. `computeDeviceSync(...).digest` — so a later probe compares like-for-like
 * and can actually match. Paired with the CURRENT user-data version: the fresh-pair apply runs inside
 * `runWhileApplyingSyncSnapshot` (so it hasn't advanced the counter), which lets a later same-session
 * pass with no user edit find `lastMergedVersion === versionBefore` and probe. Persistence relies on
 * `writePairedDesktopMergedDigest`'s `isPaired()` guard (the caller writes the pairing first), so it's a
 * no-op when unpaired.
 *
 * The same `isPaired()` ordering is what lets the seeded memo be SCOPED (see {@link lastMergedScope}):
 * the pairing this claim is about is the one on disk right now. Called with no pairing at all, there is
 * nothing to bind the claim to — so rather than leave an unscoped memo (exactly the hazard the scope
 * exists to close), it clears the memo and lets the next pass do a full pull.
 */
export function seedMergedDigestForFreshPair(digest: string): void {
  const paired = readPairedDesktop();
  if (!paired) {
    invalidateUnchangedMemo();
    return;
  }
  rememberMergedPayload(digest, getUserDataVersion(), memoScope(paired));
}

/**
 * The digest + user-data watermark the gate will compare against on the next pass. Exposed so a test can
 * assert the watermark directly — `lastMergedVersion === getUserDataVersion()` is the whole precondition
 * for arming, and asserting it explicitly names the failure instead of leaving it to be inferred from a
 * later pass doing a full pull.
 */
export function readUnchangedMemoForTests(): { digest: string | null; version: number | null } {
  return { digest: lastMergedDigest, version: lastMergedVersion };
}

/** Exposed for tests so a suite can start from a known-cold memo (as if freshly relaunched). */
export function resetUnchangedMemoForTests(): void {
  invalidateUnchangedMemo();
  hydratedFromStore = false;
  persistedDigest = null;
  lastUnreachableAt = 0;
  lastPushedRelayFingerprint = null;
}

/** How long the phone keeps serving its union after triggering the desktop converge (mirrors import.tsx). */
const CONVERGE_SERVE_GRACE_MS = 60_000;

/**
 * Deadline for standing up the phone's LAN server on the legacy converge fallback.
 *
 * Generous — binding a socket and advertising over mDNS is normally sub-second, so anything near this is
 * already a stuck native call rather than a slow one. Sized to be far longer than a healthy start and far
 * shorter than the session it would otherwise wedge (see the call site).
 */
const START_SERVER_TIMEOUT_MS = 10_000;

/**
 * Resolve `p`, or null if it hasn't settled within `ms`.
 *
 * Deliberately resolves rather than rejects, so a timeout reads as "no handle" — the case the caller
 * already handles correctly — instead of needing a distinct branch. The loser's rejection is swallowed
 * so a late failure can't surface as an unhandled rejection after the pass has moved on, and the timer is
 * unref'd so it can never hold a test's event loop open.
 */
function withDeadline<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    if (typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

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
 * DORMANT BACKOFF after a desktop was found unreachable. Once a pass learns "nobody's home", every
 * subsequent foreground within this window short-circuits BEFORE the reachability probe (and before the
 * "Syncing…" chip), so a normally-off Mac stops costing even the ~3s probe on every open. Equal to the
 * hook's {@link FOREGROUND_SYNC_MIN_INTERVAL_MS} (2 min) so the two dormant windows stay in lockstep.
 *
 * ESCAPE HATCH: a moved user-data version (pending local edits the desktop hasn't received) always
 * attempts, even inside the window — mirroring how `foregroundDueForSync()` special-cases a moved
 * version — so an offline stretch can never swallow an upload once the Mac comes back.
 */
const DESKTOP_UNREACHABLE_BACKOFF_MS = 2 * 60_000;

/**
 * When the last pass found the desktop unreachable (module-scoped, dies on relaunch like the memo).
 * Reset to 0 on any pass that reaches the Mac so a later failure backs off fresh rather than being
 * suppressed by a stale window.
 */
let lastUnreachableAt = 0;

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
  /**
   * REACHABILITY PRE-CHECK run before committing to the full ~38s sync walk. Returns the resolved coords
   * when a paired desktop answers (any HTTP status, or an mDNS hit), or null when it is absent. Defaults
   * to {@link probeDesktopReachable}; injectable so tests drive reachable/absent without a live desktop.
   */
  probe?: typeof probeDesktopReachable;
  commit?: typeof commitDeviceSync;
  /**
   * Read the USER-DATA change counter — the "has anything a sync must carry been written locally?"
   * signal the unchanged-payload short-circuit pairs with the payload digest. Deliberately the
   * user-data counter (not the UI store version), so this pass's own `last_synced_at` bookkeeping write
   * can't dirty it. Injectable so tests can drive it.
   */
  getUserDataVersion?: () => number;
  startServer?: typeof startFullDbServer;
  requestConverge?: typeof requestPeerConverge;
  /**
   * DURABLE converge return-leg: PUSH our merged DB to the desktop OUTBOUND (finishes inside the active
   * call-home, before iOS can suspend us). Returns true when the desktop hydrated; false to fall back to
   * the {@link startServer} + {@link requestConverge} pull (older desktop / push failure). Injectable.
   */
  pushDb?: typeof pushFullDbToPeer;
  /**
   * Fingerprint the RELAY tables (pooled shared-circle contributions + evictions) so the push gate can
   * tell whether the desktop is behind on the one kind of state no snapshot comparison can see. Defaults
   * to {@link readRelayRowFingerprint}; injectable so tests drive "our relay rows changed" without a DB.
   */
  readRelayFingerprint?: () => string;
  /** Navigate to the existing review surface (import.tsx) for a prompt decision. */
  navigateToReview: (coords: ReviewCoords) => void;
  /** epoch-ms clock, injectable for deterministic tests. */
  now?: () => number;
  /** deferred teardown scheduler, injectable so tests don't leak real timers. */
  scheduleServerStop?: (stop: () => void, delayMs: number) => void;
  /**
   * Whether this pass may raise the non-blocking "Syncing…" pill. Defaults to FALSE: a routine
   * background / foreground-return reconcile runs SILENTLY — the phone calls home on every open, so a
   * pill on each one is pure noise. Only an explicit QR-PAIRING entry point sets it true (the pill is
   * that flow's affordance). Failures are unaffected — an unreachable Mac still surfaces its honest
   * notice via {@link onUnreachable} regardless of this flag.
   */
  showSyncPill?: boolean;
  /** Mark the non-blocking "Syncing…" indicator visible; defaults to the shared store. Only used when {@link showSyncPill}. */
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
 *
 * Reports the user-data version this pass demonstrably CARRIED UP to the desktop, or null when nothing
 * was carried (push declined/failed, or only the legacy pull fallback was offered — which completes
 * asynchronously on the desktop's schedule, so we can't claim it). {@link reseatMergedWatermark} needs
 * this: it is the only value that makes re-baselining the watermark provably safe. `pushed` states the
 * same outcome as a plain fact, for the caller's relay-fingerprint bookkeeping — which must only record
 * "the desktop has these rows" when the desktop actually received them.
 */
async function closeLoop(
  deps: Required<Pick<CallHomeDeps, 'startServer' | 'requestConverge'>> &
    Pick<
      CallHomeDeps,
      | 'scheduleServerStop'
      | 'keepAwake'
      | 'releaseWake'
      | 'onConvergeServing'
      | 'pushDb'
      | 'yield'
      | 'getUserDataVersion'
    >,
  desktop: ReviewCoords,
): Promise<{ carriedVersion: number | null; pushed: boolean }> {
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
    // Sampled BEFORE the push reads the DB, so it can only UNDER-state what the pushed bytes contain.
    // A write that lands mid-read may or may not make it into them; claiming the lower value costs at
    // most one extra pull next pass, while claiming the higher one could strand that write.
    //
    // Read through the SAME injectable reader the pass's gate uses, so "the version we carried" and "the
    // version we compared against" can never come from two different clocks. Identical in production
    // (both are `getUserDataVersion`); it matters because the skip-the-download path re-baselines the
    // memo onto this value, and a watermark from a different reader than the gate's would either loop or
    // falsely settle.
    const carrying = (deps.getUserDataVersion ?? getUserDataVersion)();
    // Hand the push the same yield seam the rest of the pass uses, so its VACUUM → read → upload phases
    // release the thread between each other instead of serializing the whole database as one block.
    const pushed = await pushDb(desktop, { yield: deps.yield });
    if (pushed) {
      releaseWake();
      return { carriedVersion: carrying, pushed: true };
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
    // Bounded: standing up the LAN server touches native networking (bind, mDNS advertise), and this was
    // the last await in the pass with no deadline. An unbounded one is a wedge — the same failure mode as
    // the snapshot-body stall, just rarer: the pass never returns, so `endPairedSync()` never runs and
    // EVERY later pass short-circuits on `already-running` for the rest of the session. A timeout routes
    // into the SAME `stop()` teardown as a bind failure, which is already the correct handling.
    const starting = deps.startServer();
    handle = await withDeadline(starting, START_SERVER_TIMEOUT_MS);
    if (!handle || !handle.host) {
      // On a TIMEOUT the start may still be in flight, and a server that comes up after we've given up
      // would sit there serving the whole DB with nobody to stop it. Chase it down when it lands.
      if (!handle) void starting.then((late) => late?.stop?.()).catch(() => {});
      stop();
      return { carriedVersion: null, pushed: false };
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
  // The desktop pulls on its own schedule after the ack, so nothing is proven carried on this path.
  return { carriedVersion: null, pushed: false };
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
  const probe = deps.probe ?? probeDesktopReachable;
  const commit = deps.commit ?? commitDeviceSync;
  const readVersion = deps.getUserDataVersion ?? getUserDataVersion;
  const startServer = deps.startServer ?? startFullDbServer;
  const requestConverge = deps.requestConverge ?? requestPeerConverge;
  const now = deps.now ?? Date.now;
  const showSyncPill = deps.showSyncPill ?? false;
  const onSyncStart = deps.onSyncStart ?? beginSyncStatus;
  const onSyncEnd = deps.onSyncEnd ?? endSyncStatus;
  const onUnreachable = deps.onUnreachable ?? (() => notifyUnreachableDefault(now()));
  const yieldThread = deps.yield ?? yieldToEventLoop;
  const readRelayFingerprint = deps.readRelayFingerprint ?? readRelayRowFingerprint;

  // Only clear the "Syncing…" chip in the `finally` if this pass actually raised it. It stays down for
  // an absent-desktop pass (short-circuited by the backoff, or by a null reachability probe) AND for
  // every routine background pass (`showSyncPill` is false unless a QR-pairing caller opts in), so
  // `onSyncStart`/`onSyncEnd` stay balanced and a normal foreground-return sync flashes nothing.
  let chipShown = false;
  const beginChip = () => {
    if (!showSyncPill) return;
    onSyncStart();
    chipShown = true;
  };

  try {
    // WHOSE DATABASE, WHICH PAIRING? Everything below is a claim about the pair of them, so establish
    // the scope FIRST and throw away anything learned under a different one — a wipe, an unpair, or a
    // re-pair. This is the guard that stops a memo from outliving the database it describes; without it
    // the window between a re-pair and `seedMergedDigestForFreshPair` can push a wiped database to the
    // Mac. See {@link lastMergedScope}.
    const scope = memoScope(paired);
    discardMemoOutsideScope(scope, paired.lastMergedDigest);

    // On the first pass of a session, re-hydrate the digest persisted last session so a COLD start can
    // still offer it to the probe (the in-memory memo died on relaunch). Seeded against the launch
    // baseline, so a local write since launch withholds it below. Cheap + chip-free — done before the
    // reachability gate so the backoff can consult the same pending-edits signal.
    hydratePersistedDigest(paired.lastMergedDigest, scope);

    // Offer the digest of the payload we last merged WHENEVER we have one. It answers a question purely
    // about the REMOTE — "would the Mac serve a body we've already merged?" — so a local edit is no reason
    // to withhold it. Withholding on a moved counter is what forced five of twenty-one pulls in a measured
    // 21-hour window to re-download ~23.9MB the phone already held: a matching digest is itself the proof
    // that the body was merged, so re-pulling it can only reproduce our own database. The local counter
    // still gates the UPLOAD, separately, below.
    const versionBefore = readVersion();
    // Baseline for the attribution bound in {@link reseatMergedWatermark}: rows this pass writes inside
    // a suppression scope are the only movement it is allowed to forgive itself for.
    const suppressedRowsBefore = getSuppressedRowTotal();
    const knownDigest = lastMergedDigest ?? undefined;
    // Record the comparison the gate just made, so the sync-debug header carries it to the desktop log
    // (see `sync-debug-header.ts`). `offered` is now false only for a genuinely cold memo, so the fact
    // worth reading here is the VERSION GAP: `versionBefore` vs `lastMergedVersion` is what separates
    // "skip the pass" from "skip the download, still push", and no desktop-side observation can recover
    // it (both look like a probe arriving). Debug-gated inside the recorder.
    recordProbeDecision({
      versionBefore,
      lastMergedVersion,
      offered: knownDigest !== undefined,
      suppressedRows: suppressedRowsBefore,
    });

    // PENDING LOCAL EDITS escape hatch (mirrors `foregroundDueForSync`): the user-data version has moved
    // past the last successful merge, so this pass has something to push and must always attempt — even
    // inside the dormant backoff. No memo at all counts as pending: we can't prove anything is delivered.
    //
    // Read straight off the watermark rather than from `knownDigest`, which used to encode both facts at
    // once. Now that the digest is offered regardless, this is the ONLY carrier of "we owe the Mac an
    // upload" — and it is what turns a matching digest into "skip the download, still do the upload"
    // instead of "skip the pass".
    const hasPendingLocalEdits = lastMergedDigest === null || lastMergedVersion !== versionBefore;

    // DORMANT BACKOFF: after a recent unreachable pass, an idle foreground with nothing to push
    // short-circuits BEFORE probing (and before the chip) — a normally-off Mac stops costing even the
    // ~3s probe on every open. The escape hatch above still lets a pending upload through.
    if (
      !hasPendingLocalEdits &&
      lastUnreachableAt !== 0 &&
      now() - lastUnreachableAt < DESKTOP_UNREACHABLE_BACKOFF_MS
    ) {
      return { status: 'unreachable' };
    }

    // REACHABILITY PRE-CHECK. Cheap ~3s probe before committing to the full ~38s walk. The coords the
    // probe resolves (primary host, a candidate, or an mDNS-found address after an IP change) are handed
    // straight to the full sync so it doesn't re-pay discovery. Never throws — null = absent.
    noteProbe('start');
    const probeStartedAt = Date.now();
    const reachable = await probe(
      {
        host: paired.lastKnownHost ?? '',
        port: paired.lastKnownPort ?? '',
        token: paired.token,
        // No QR candidate list on a stored pairing — the primary host + mDNS fallback cover it.
        hosts: [],
      },
      {},
    );
    noteProbe(`end reachable=${reachable !== null} ${Date.now() - probeStartedAt}ms`);
    if (reachable === null) {
      // Absent after the direct probe AND the mDNS fallback. Arm the backoff, surface the HONEST notice
      // (the "Syncing…" chip was never raised, so nothing implies a silent success), and — crucially —
      // KEEP THE MEMO: this pass did nothing, so "the payload we last merged digested to D at user-data
      // version V" is exactly as true as before, and the memo is only ever a hint the peer adjudicates.
      // Clearing it was a session-long regression (`hydratePersistedDigest` re-seeds at most once per
      // session), so a nulled memo re-pulled the whole ~23.9MB snapshot on every later pass.
      lastUnreachableAt = now();
      onUnreachable();
      return { status: 'unreachable' };
    }
    // Reachable — clear the backoff so this and later passes proceed normally.
    lastUnreachableAt = 0;

    // Show the non-blocking "Syncing…" indicator for the whole pull → merge → apply → converge window
    // (only now that we KNOW a desktop is there), and yield BEFORE the heavy work so the chip actually
    // paints and any queued tap is serviced first.
    beginChip();
    await yieldThread();

    let synced: CachedDeviceSync;
    try {
      synced = await computeSync(
        {
          // Hand the full sync the coords the probe already resolved, so it doesn't re-run discovery.
          host: reachable.resolved.host,
          port: reachable.resolved.port,
          token: paired.token,
          hosts: [],
        },
        // Yield the JS thread between the heavy synchronous compute phases (digest/parse/read/merge)
        // so a changed sync paints frames + services taps between them rather than blocking as one
        // long block — the remaining "feels blocked while syncing" work after the apply was already
        // made a single prepared-statement transaction (see snapshot-upsert.ts).
        { knownDigest, yield: yieldThread },
      );
    } catch {
      // The probe reached a server but the full pull then failed at the network level (a slow/stalled
      // Mac timing out on the ~23.9MB body, an interface that dropped between probe and pull). Treat it
      // exactly like an absent desktop: arm the backoff, surface the honest notice, and KEEP THE MEMO
      // (see the null-probe branch above — the same reasoning applies).
      lastUnreachableAt = now();
      onUnreachable();
      return { status: 'unreachable' };
    }

    const { resolved } = synced;

    // Refresh the stored coords + last-synced stamp on every successful connect, so the next open
    // reconnects fast to the address that actually answered. A good connect also clears the
    // unreachable-notice cooldown so a LATER failure notifies promptly instead of being throttled.
    updatePairedDesktopConnection({ host: resolved.host, port: resolved.port, syncedAt: now() });
    lastUnreachableNoticeAt = 0;

    if (synced.unchanged) {
      // The Mac would serve a body we have ALREADY merged. Nothing was parsed, read, merged or committed —
      // and when the digest came from the probe, nothing was even downloaded. Logged so the production sync
      // trace shows WHICH of the two short-circuits fired (the whole point of the endpoint is that it's the
      // first one).
      console.log(
        `[sync] call-home unchanged — ${synced.skippedTransfer ? 'skipped the snapshot transfer (digest probe)' : 'fetched then matched the digest'}`,
      );

      if (!hasPendingLocalEdits) {
        // Converged both ways: the Mac has nothing for us and we have nothing for it. Re-record against
        // the PRE-bookkeeping version so the skip can REPEAT — nothing was written this pass, so
        // `versionBefore` is still the live user-data version, and pairing the digest with it lets the
        // next idle pass short-circuit again (and re-persists it for the next cold start). Recording a
        // post-bookkeeping `readVersion()` here would be identical now that bookkeeping no longer moves
        // the counter, but `versionBefore` states the intent directly.
        rememberMergedPayload(synced.digest, versionBefore, scope);
        return { status: 'unchanged' };
      }

      // SKIP THE DOWNLOAD, STILL DO THE UPLOAD. The digest match proves the Mac holds nothing we haven't
      // merged, so there is no delta to compute and no reason to spend ~23.9MB re-learning our own rows —
      // but the moved counter says we hold something IT hasn't seen, and only a push can carry that. This
      // is deliberately unconditional rather than gated on `peerNeedsOurSnapshot`: that predicate needs
      // the remote body to compare against, which is exactly what we just declined to download. It would
      // also be redundant — a body we already merged, plus a counter that has moved since, IS the
      // definition of "the Mac is behind us".
      console.log('[sync] call-home has local edits the Mac lacks — pushing without pulling');
      notePerf('sync pull skipped (digest matched), pushing local edits');
      // Sampled BEFORE the push so it can only OVER-state what is owed (see the auto-apply gate).
      const relayFingerprint = readRelayFingerprint();
      const closed = await closeLoop(
        {
          startServer,
          requestConverge,
          scheduleServerStop: deps.scheduleServerStop,
          keepAwake: deps.keepAwake,
          releaseWake: deps.releaseWake,
          onConvergeServing: deps.onConvergeServing,
          pushDb: deps.pushDb,
          getUserDataVersion: readVersion,
          yield: deps.yield,
        },
        { host: resolved.host, port: resolved.port, token: paired.token },
      );
      noteRelayRowsDelivered(closed.pushed, relayFingerprint);

      // TERMINATION. Re-baseline the watermark onto the version the push demonstrably CARRIED, so this
      // state cannot repeat for the same edit. Without it, the case where the Mac's digest does NOT move
      // after hydrating us (its post-hydrate repair was a no-op, or our edit isn't visible in the served
      // snapshot at all) would find a matching digest and a still-moved counter on the very next
      // foreground, and push the whole database again, forever. With it, that pass reads
      // `lastMergedVersion === versionBefore` and takes the skip-everything branch above.
      //
      // Sound, not a relaxation: a successful push means the Mac has hydrated our whole database as of
      // `carriedVersion`, and it serves `synced.digest`, which we have merged — so "merged that body, at
      // that version" is simply true. It is the same argument `reseatMergedWatermark` makes for reason 2,
      // stated against what the desktop actually received. A push that FAILED (or fell back to the legacy
      // pull, which the desktop completes on its own schedule) carries nothing we can claim, so the memo
      // is left alone and the next pass retries the upload.
      //
      // `reseatMergedWatermark` is deliberately NOT run here. It exists to forgive counter movement caused
      // by a pass's own apply, and this pass applied nothing — so there is no leak to attribute, and it
      // could only move the watermark somewhere less provable than the value the push just established.
      if (closed.pushed && closed.carriedVersion !== null) {
        rememberMergedPayload(synced.digest, closed.carriedVersion, scope);
      }
      return { status: 'pushed-only' };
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
      // Pair the digest with the user-data version captured at the top of the pass. The commit's apply
      // (`applyMergedSnapshot`) rewrites thousands of user-data rows to equal the union, but it does so
      // inside `runWhileApplyingSyncSnapshot`, which keeps the change listener from counting those rows
      // as user edits — so `getUserDataVersion()` is unchanged by the apply and `versionBefore` still
      // names the live counter. That is what lets the NEXT idle pass find
      // `lastMergedVersion === versionBefore` and issue the cheap digest probe instead of re-pulling the
      // whole snapshot. (Only a genuine LOCAL user edit, made outside the apply scope, moves the counter
      // and correctly forces a full pull.) Pairing with `versionBefore` stays correct even though iOS
      // delivers the apply's change events a tick later: the scope credits the rows it wrote and those
      // late events spend the credit rather than advancing the counter past this value. If any of that
      // still leaks, `reseatMergedWatermark` below closes the gap once the events settle rather than
      // leaving the watermark permanently one apply behind.
      rememberMergedPayload(synced.digest, versionBefore, scope);

      // Release the thread again before the return leg. Without this the apply above and the push's
      // VACUUM + ~20MB read run back-to-back as one block, which is what a foreground return felt like.
      await yieldThread();

      // DOES THE DESKTOP ACTUALLY NEED ANYTHING FROM US? An `auto-apply` only means the union differs
      // from OUR database — which is equally true when the change came entirely FROM the desktop. In that
      // very common case the union already equals what the desktop served, so the return leg would upload
      // ~20MB carrying nothing it lacks. Two independent reasons to send it, because the push is the
      // transport for two different kinds of state:
      //   1. THE SNAPSHOT. `peerNeedsOurSnapshot` compares the desktop's own body against the union on
      //      the wire view of both, so it is true exactly when the upload would tell it something new.
      //   2. THE RELAY ROWS. The pooled contributions + evictions ride no snapshot, so (1) is structurally
      //      blind to them and a snapshot-only gate would quietly stop them ever reaching the desktop.
      //      A fingerprint that has moved since the last accepted push — or no accepted push yet this
      //      session — means the desktop is behind on them and the whole-DB push is the only way to fix
      //      that. Sampled BEFORE the push, so it can only over-state what is owed.
      const relayFingerprint = readRelayFingerprint();
      // An EMPTY fingerprint is `readRelayRowFingerprint`'s "I couldn't read the relay tables" — a device
      // with no shared circles still reports zero counts, so empty never means "nothing there". It is
      // therefore treated as UNKNOWN, and unknown must resolve to "push": the alternative is skipping an
      // upload on the strength of a read that failed.
      const desktopHasOurRelayRows =
        lastPushedRelayFingerprint !== null &&
        relayFingerprint !== '' &&
        relayFingerprint === lastPushedRelayFingerprint;
      const needsSnapshot = peerNeedsOurSnapshot(synced.remote, result.merged);
      let carriedVersion: number | null = null;
      if (needsSnapshot || !desktopHasOurRelayRows) {
        const closed = await closeLoop(
          {
            startServer,
            requestConverge,
            scheduleServerStop: deps.scheduleServerStop,
            keepAwake: deps.keepAwake,
            releaseWake: deps.releaseWake,
            onConvergeServing: deps.onConvergeServing,
            pushDb: deps.pushDb,
            getUserDataVersion: readVersion,
            yield: deps.yield,
          },
          { host: resolved.host, port: resolved.port, token: paired.token },
        );
        carriedVersion = closed.carriedVersion;
        noteRelayRowsDelivered(closed.pushed, relayFingerprint);
      } else {
        // Nothing to carry up. The desktop's own copy already IS the union — we adopted its changes and
        // it has our relay rows — so this pass converged both sides with a download alone.
        console.log('[sync] call-home converged from the desktop — skipped the return-leg push');
        notePerf('sync push skipped (desktop already holds the union)');
        // Nothing was uploaded, so nothing is provably carried; `reseatMergedWatermark` correctly
        // declines to advance the watermark on a push it can't attribute (see reason 2 in its docs).
      }
      // Deliberately NOT awaited: settling means waiting out a quiet period on the change-event stream,
      // and blocking the pass on that would hold the "Syncing…" chip and the wake lock open for seconds
      // after the work is done. It only ever moves an in-memory watermark, and re-checks that the memo
      // is still the one it started with, so it is safe to finish after the pass returns.
      void reseatMergedWatermark(
        synced.digest,
        scope,
        versionBefore,
        suppressedRowsBefore,
        carriedVersion,
      );
    } else if (decision === 'prompt-conflicts' || decision === 'prompt-enrichment') {
      // Hand the human-decision cases to the EXISTING review surface (import.tsx re-pulls + shows the
      // CircleConflictResolver / summary, then applies + converges on confirm).
      // Nothing is settled until the user decides, so the memo must NOT claim this payload is merged.
      invalidateUnchangedMemo();
      deps.navigateToReview({ host: resolved.host, port: resolved.port, token: paired.token });
    } else if (decision === 'noop') {
      // Already identical — the merge changed nothing (no local write this pass), so pair the digest
      // with the pre-bookkeeping `versionBefore` and a repeat of it can be short-circuited.
      rememberMergedPayload(synced.digest, versionBefore, scope);
    } else {
      // 'full-preview' can't occur here (paired === true), but never leave a stale memo behind.
      invalidateUnchangedMemo();
    }

    return { status: 'decided', decision };
  } finally {
    // Balanced with `beginChip()` — only clear the chip if this pass actually raised it (an
    // absent-desktop pass never did). The re-entry guard is always released, whatever the outcome.
    if (chipShown) onSyncEnd();
    endPairedSync();
  }
}
