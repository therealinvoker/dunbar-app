/**
 * Networked half of the "information assistant" flow: minting a request on the
 * backend when it's sent, and polling for + applying the friend's answer later.
 *
 * TRANSPORT: every call routes through {@link relayFetch}, which prefers the
 * desktop main-process bridge (`window.__dunbarRelayFetch`) when running inside
 * the Electron shell and otherwise falls back to a direct {@link fetchWithTimeout}
 * on native / standalone web. This is REQUIRED, not cosmetic: inside the desktop
 * <webview> a corporate TLS-inspection proxy makes Chromium reject the re-signed
 * `thedunbar.app` cert, so EVERY direct HTTPS call fails at the TLS layer — which
 * is exactly how a minted-but-never-registered token became a dead link. The main
 * process uses the system trust store, so the bridge succeeds where the webview
 * can't (same fix already shipped for shared circles + geocoding).
 *
 * BEST-EFFORT vs FAIL-LOUD: the background poll + purge stay best-effort and
 * silently no-op when the backend isn't configured (`MINT_API_SECRET` empty) or a
 * transport error occurs — they must never surface an error. But {@link
 * mintInfoRequest} now REPORTS its outcome (`ok` / `dormant` / `failed`) and
 * {@link verifyInfoRequestRegistered} can confirm a token actually resolves, so
 * the user-initiated SEND path can gate on a registered token and refuse to hand
 * off a dead link.
 */

import {
  applyInfoRequestAnswer,
  expireStalePendingInfoRequests,
  getPerson,
  getSetting,
  listInfoRequestsToPoll,
  markInfoRequestDead,
  markInfoRequestExpired,
  markInfoRequestsChecked,
  setSetting,
} from '@/data/repository';
import type { InfoAnswers, InfoField, InfoRequest } from '@/data/types';
import { getOrCreateAnonId } from '@/lib/analytics';
import { firstNameOf } from '@/lib/broadcast';
import {
  FRIEND_UPDATE_BASE_URL,
  MINT_API_SECRET,
  isFriendUpdateBackendConfigured,
} from '@/lib/config';
import { relayFetch } from '@/lib/shared-circles/relay-fetch';
import { noteAssistantAnswerApplied } from '@/lib/store-review';
import { getUserDisplayName } from '@/hooks/use-user-display-name';
// [relayperf] TEMPORARY relay-storm attribution — remove with the rest of the perf instrumentation.
import { isDebugLoggingEnabled } from '@/lib/debug-flag';
import { perfLog, perfNow } from '@/lib/perf';

/** Settings key holding the epoch-ms of the last successful pull (throttle cursor). */
export const INFO_REQUESTS_LAST_PULL_KEY = 'info_requests_last_pull';

/** Poll at most this often on foreground so we don't hammer the backend. */
export const INFO_REQUESTS_PULL_THROTTLE_MS = 3 * 60 * 1000;

/**
 * How often {@link startInfoRequestAnswerPolling} re-invokes the (self-throttled)
 * pull WHILE the app stays open. The foreground battery only fires on mount + a
 * background→active transition, so an answer that lands while the user sits on an
 * already-foreground app — the "send a test link, then watch for it to appear"
 * flow — was never pulled until the app was backgrounded and brought back. This
 * tick closes that gap; the pull's own {@link INFO_REQUESTS_PULL_THROTTLE_MS}
 * cursor still bounds the real network rate, so a frequent tick is a cheap no-op.
 */
export const INFO_REQUESTS_POLL_INTERVAL_MS = 60 * 1000;

/**
 * Upper bound on how many tokens a single {@link pullInfoRequestAnswers} cycle
 * hits the backend for. WHY 200: the real network cadence is gated by
 * {@link INFO_REQUESTS_PULL_THROTTLE_MS} (~one batch per 3 min), so 200 requests
 * per batch is ≈1.1 req/s sustained — gentle on both the Worker and the client —
 * while still draining a 10k backlog in ~50 cycles (and age-out + terminal
 * retirement shrink the set each pass, so steady state is far smaller). The batch
 * is ordered oldest-checked-first (see {@link listInfoRequestsToPoll}) so a
 * backlog larger than the cap rotates across cycles without starving any row.
 */
export const INFO_REQUESTS_MAX_POLL_PER_CYCLE = 200;

/** Authenticated JSON headers for the backend calls. */
function secretHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { 'X-Dunbar-Secret': MINT_API_SECRET, ...extra };
}

/**
 * PURE: whether a foreground pull is due, given the last-pull cursor and now.
 * An absent/unparseable cursor always allows a pull (first run / corrupted).
 */
export function shouldPullInfoRequests(
  lastPull: number | undefined,
  now: number,
  throttleMs: number = INFO_REQUESTS_PULL_THROTTLE_MS,
): boolean {
  if (lastPull === undefined || !Number.isFinite(lastPull)) return true;
  return now - lastPull >= throttleMs;
}

/** Params for {@link mintInfoRequest}, matching the backend `POST /mint` body. */
export type MintInfoRequestParams = {
  token: string;
  ownerRef: string;
  requesterName: string;
  firstName?: string;
  /** The friend's current known display name, pre-filled + editable on the form. */
  knownName?: string;
  fields: InfoField[];
  expiresAt: number;
  /**
   * Marks a self-test request minted from the "Test Dunbar Assistant" flow. The
   * website accepts (and can special-case) it; an extra field is harmless if the
   * server ignores it. Omitted from the POST body when unset (JSON.stringify
   * drops `undefined`), so real requests are byte-for-byte unchanged.
   */
  test?: boolean;
};

/**
 * The outcome of a mint attempt, so the SEND path can gate on a registered token:
 *   - `ok`      — the backend accepted the mint (the link now resolves);
 *   - `dormant` — the backend is not configured (`MINT_API_SECRET` empty), so the
 *                 feature is intentionally off; there is nothing to register with
 *                 and the caller must NOT block on it (ships-safely mode);
 *   - `failed`  — the backend is configured but the mint did not land (non-2xx or
 *                 a transport/TLS failure). The caller MUST treat the link as not
 *                 yet safe to send.
 */
export type MintResult = 'ok' | 'dormant' | 'failed';

/**
 * Register a freshly-minted request with the backend so the friend-update form
 * knows which fields to ask for, returning a {@link MintResult} so the SEND path
 * can refuse to hand off a dead link. Never throws (a transport/TLS failure maps
 * to `'failed'`), so a caller that wants the old best-effort behavior can simply
 * ignore the return value. No-ops (`'dormant'`) when the backend is dormant.
 *
 * Routes through {@link relayFetch} so on the desktop shell it uses the
 * main-process bridge (system trust store) rather than the webview's own fetch,
 * which a TLS-inspection proxy would otherwise reject — see the module header.
 */
export async function mintInfoRequest(params: MintInfoRequestParams): Promise<MintResult> {
  if (!isFriendUpdateBackendConfigured()) return 'dormant';
  try {
    const res = await relayFetch(`${FRIEND_UPDATE_BASE_URL}/api/friend-update/mint`, {
      method: 'POST',
      headers: secretHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(params),
    });
    return res.ok ? 'ok' : 'failed';
  } catch {
    // A thrown fetch is a transport-level failure (offline / DNS / timeout / a
    // TLS-proxy cert rejection). Report it so the SEND path can block + retry
    // rather than silently sending a link that was never registered.
    return 'failed';
  }
}

/**
 * Confirm a token is actually registered by doing the SAME public GET the
 * friend's browser will (`GET /api/friend-update/:token`) — a 2xx means the link
 * resolves. Used by the SEND path as a fallback when a mint attempt didn't report
 * `'ok'` (a prior attempt may have landed even though the response was lost), so a
 * genuinely-registered token isn't blocked on a flaky response. `true` when the
 * backend is dormant (nothing to verify against). Never throws.
 */
export async function verifyInfoRequestRegistered(token: string): Promise<boolean> {
  if (!isFriendUpdateBackendConfigured()) return true;
  try {
    // No secret header: mirror the friend's real (public) request exactly, so a
    // 2xx here is a true liveness signal for the link we're about to send.
    const res = await relayFetch(`${FRIEND_UPDATE_BASE_URL}/api/friend-update/${token}`);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Re-register a locally-`pending` request the backend has NO record of (its
 * `/answer` returned 404 — the token was never minted, typically a legacy link
 * created while the desktop build shipped an empty `MINT_API_SECRET`). Rebuilds
 * the mint body from the stored row plus the current requester identity (display
 * name + anon owner ref) and the friend's known name, then mints the SAME token
 * — so the exact link the friend already holds becomes live if it lands. Returns
 * the {@link MintResult}; `'failed'` when we can't even attempt it (no requester
 * name yet) so the caller can retire the dead row. Never throws.
 */
async function remintInfoRequest(req: InfoRequest): Promise<MintResult> {
  const requesterName = getUserDisplayName().trim();
  // Mint requires a non-empty requester name (the backend 400s without one);
  // if the user hasn't set theirs, the link is unrepairable → treat as failed.
  if (!requesterName) return 'failed';
  try {
    const ownerRef = await getOrCreateAnonId().catch(() => '');
    if (!ownerRef) return 'failed';
    const person = await getPerson(req.personId).catch(() => undefined);
    return await mintInfoRequest({
      token: req.token,
      ownerRef,
      requesterName,
      firstName: person ? firstNameOf(person.name) : undefined,
      knownName: person?.name,
      fields: req.fields,
      expiresAt: req.expiresAt,
    });
  } catch {
    return 'failed';
  }
}

/** Delete the server-side copy of an answered request once the app has applied it. */
async function purgeInfoRequest(token: string): Promise<void> {
  try {
    await relayFetch(`${FRIEND_UPDATE_BASE_URL}/api/friend-update/${token}/purge`, {
      method: 'POST',
      headers: secretHeaders(),
    });
  } catch {
    // Best-effort: the server sweeps expired requests on its own too.
  }
}

// Coalesce overlapping foreground pulls into one run.
let inFlight = false;

/**
 * Foreground hook: ask the backend whether the friend has answered, for a
 * BOUNDED batch of locally-pending info requests; if so, apply the answer (fills
 * the person's fields + reschedules birthday reminders when applicable) and purge
 * the server copy.
 *
 * SCALE-HARDENING (so a backlog of 10,000s of ignored requests can't poll
 * forever, one HTTPS call per token per cycle):
 *   - AGE-OUT: a cheap pre-pass retires every pending row past its `expiresAt` as
 *     `expired`, so timed-out links are never polled.
 *   - PER-CYCLE CAP + FAIRNESS: at most {@link INFO_REQUESTS_MAX_POLL_PER_CYCLE}
 *     rows are fetched, oldest-checked first, and each reached token is stamped
 *     `checked_at`, so a large backlog drains across cycles without starving any
 *     row.
 *   - TERMINAL RETIREMENT: 410 → `expired`; 404 → re-mint (revive the friend's
 *     existing link) or, failing that, `dead`. Both drop the row from the poll +
 *     the "Waiting on…" badge rather than looping forever. A 200 `{pending}` is
 *     the genuine not-answered-yet case and keeps polling; a 5xx is transient
 *     (skip); a thrown transport error aborts the batch (TLS-flood breaker).
 *
 * Guarded by an in-flight flag and a settings-cursor throttle, and a no-op when
 * the backend is dormant. Best-effort throughout.
 */
export async function pullInfoRequestAnswers(): Promise<void> {
  if (inFlight) return;
  if (!isFriendUpdateBackendConfigured()) return;
  inFlight = true;
  try {
    const lastStr = await getSetting(INFO_REQUESTS_LAST_PULL_KEY);
    const last = lastStr ? Number(lastStr) : undefined;
    if (!shouldPullInfoRequests(last, Date.now())) return;
    // Advance the cursor up front so an overlapping/next foreground doesn't
    // re-poll within the throttle window even if this run is slow.
    const now = Date.now();
    await setSetting(INFO_REQUESTS_LAST_PULL_KEY, String(now));

    // Age-out pre-pass (cheap + guarded): retire any pending row whose link has
    // already expired, so we never spend a request on a timed-out token and the
    // "Waiting on…" badge drops it. A no-op when nothing is stale.
    await expireStalePendingInfoRequests(now);

    // Bound the work per cycle: fetch at most INFO_REQUESTS_MAX_POLL_PER_CYCLE
    // live pending rows, oldest-checked first. A backlog larger than the cap
    // drains across successive cycles (each polled token is stamped `checked_at`
    // below so it rotates to the back) without starving any row.
    const batch = await listInfoRequestsToPoll(INFO_REQUESTS_MAX_POLL_PER_CYCLE, now);
    // Tokens we actually reached this cycle — stamped as checked at the end so the
    // round-robin advances even if a mid-batch transport failure cuts us short.
    const checked: string[] = [];
    // [relayperf] attribution: batch size + cumulative synchronous apply cost, to line up against the
    // `[perf] longtask …ms @…` marks during the relay window. Remove with the perf instrumentation.
    const __relayDbg = isDebugLoggingEnabled();
    const __batchStart = __relayDbg ? perfNow() : 0;
    let __applyMsTotal = 0;
    let __appliedCount = 0;
    let __applyMaxMs = 0;
    if (__relayDbg) perfLog('relay pullInfoRequestAnswers batch start', __batchStart, { batch: batch.length });
    for (const req of batch) {
      try {
        const res = await relayFetch(
          `${FRIEND_UPDATE_BASE_URL}/api/friend-update/${req.token}/answer`,
          { headers: secretHeaders() },
        );
        checked.push(req.token);
        // 410 GONE — the backend says this token is EXPIRED (its link has timed
        // out). Do NOT re-mint (the friend's link is genuinely dead of old age;
        // re-minting would register a link they were never given). Retire it as
        // `expired` so it stops polling and drops the "Waiting on…" badge.
        if (res.status === 410) {
          await markInfoRequestExpired(req.token);
          continue;
        }
        // A 404 is CATEGORICALLY different from the not-answered-yet case: the
        // backend returns `{status:'pending'}` with a 200 while it holds the
        // (unanswered) request, and only 404s when it has NO record of the token
        // at all — i.e. the link was never minted (a legacy link created while
        // the desktop build shipped an empty secret). Left alone, such a row is
        // re-polled every cycle forever (the endless-404 spam) and the link is
        // dead for the friend. Try to REGISTER the same token so the friend's
        // existing link comes alive; if that still can't land, RETIRE the row
        // (`dead`) so it stops polling and drops the false "Waiting on…" badge.
        if (res.status === 404) {
          const reminted = await remintInfoRequest(req);
          if (reminted === 'ok') continue; // repaired — next poll fetches its answer
          // Double-check it isn't live via the public GET before giving up, so a
          // transient mint failure can't retire a token that actually resolves.
          if (await verifyInfoRequestRegistered(req.token)) continue;
          await markInfoRequestDead(req.token);
          continue;
        }
        // Any OTHER non-OK response is a transient per-request error (e.g. a 5xx)
        // — skip it and keep polling the rest; the row stays pending for a retry.
        if (!res.ok) continue;
        const data: unknown = await res.json();
        const payload = data as { status?: string; answers?: InfoAnswers };
        if (payload?.status === 'received') {
          // [relayperf] time the synchronous DB apply per answer — this is the chunk suspected of
          // producing the post-paint longtask train. Remove with the perf instrumentation.
          const __applyStart = __relayDbg ? perfNow() : 0;
          const fieldsApplied = await applyInfoRequestAnswer(req.id, payload.answers ?? {});
          await purgeInfoRequest(req.token);
          if (__relayDbg) {
            const __d = perfNow() - __applyStart;
            __applyMsTotal += __d;
            __appliedCount += 1;
            if (__d > __applyMaxMs) __applyMaxMs = __d;
          }
          // Dunbar just did the thing it promises — a friend answered and their contact was updated
          // without the user touching anything. Only when a FIELD actually changed: an answer whose
          // every field was manually protected closes the request but changes nothing to be pleased
          // about. Fire-and-forget and self-gating (see `@/lib/store-review`).
          if (fieldsApplied) noteAssistantAnswerApplied();
        }
      } catch {
        // A THROWN fetch is a transport-level failure — offline, DNS, timeout, or
        // a TLS/cert rejection (e.g. a corporate SSL-inspection proxy whose root
        // CA the embedded Chromium doesn't trust). Every remaining request targets
        // the SAME host and would fail identically, so abort the whole batch rather
        // than emit one failed TLS handshake per pending request: on an inspected
        // network that turned N pending requests into an ~N-per-3-min flood of
        // Chromium `ssl_client_socket_impl` errors (ERR_CERT_AUTHORITY_INVALID).
        // The throttle cursor was already advanced, so a healthy later foreground
        // retries the full batch; when the network is fine this never trips.
        break;
      }
    }
    // [relayperf] summary: total wall time for the batch + how much of it was synchronous DB apply.
    // If applyMs ≈ wall time, the apply is the longtask; if wall ≫ applyMs, the cost is network/IPC.
    if (__relayDbg) {
      perfLog('relay pullInfoRequestAnswers batch done', __batchStart, {
        batch: batch.length,
        applied: __appliedCount,
        applyMsTotal: Math.round(__applyMsTotal),
        applyMaxMs: Math.round(__applyMaxMs),
      });
    }
    // Advance the round-robin cursor for every token we reached this cycle.
    await markInfoRequestsChecked(checked, now);
  } catch {
    // Best-effort background work — never surface an error here.
  } finally {
    inFlight = false;
  }
}

/**
 * Keep pulling answers WHILE the app is open, not just on foreground transitions.
 *
 * WHY THIS EXISTS: the friend-update answer poll ({@link pullInfoRequestAnswers})
 * is only invoked from the root layout's foreground battery, which runs on mount
 * and on a background→active `AppState` transition. That silently drops the most
 * common test flow: the user sends/previews a link, the friend fills it in
 * seconds later, and the app has stayed focused the whole time — so no
 * background→active event ever fires and the answer is never fetched (it just
 * sits `received` on the backend + `pending` locally forever). Worse, if the user
 * DOES flick back to the app within the 3-min throttle window, that one
 * foreground is throttled out and — with no later foreground — never retried.
 *
 * This installs a periodic tick that re-invokes the SELF-THROTTLED, in-flight-
 * guarded {@link pullInfoRequestAnswers}, so a completed link lands within one
 * throttle window with the app merely open. The pull's own cursor still bounds
 * the real network rate, so ticking often is a near-free no-op; when the backend
 * is dormant the pull returns immediately. Returns a cleanup that stops the tick.
 *
 * `poll` is injectable for tests; production passes the real pull.
 */
export function startInfoRequestAnswerPolling(
  intervalMs: number = INFO_REQUESTS_POLL_INTERVAL_MS,
  poll: () => Promise<void> = pullInfoRequestAnswers,
): () => void {
  const id = setInterval(() => {
    void poll();
  }, intervalMs);
  return () => clearInterval(id);
}
