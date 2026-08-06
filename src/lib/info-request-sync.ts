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
  getSetting,
  listInfoRequests,
  setSetting,
} from '@/data/repository';
import type { InfoAnswers, InfoField } from '@/data/types';
import {
  FRIEND_UPDATE_BASE_URL,
  MINT_API_SECRET,
  isFriendUpdateBackendConfigured,
} from '@/lib/config';
import { relayFetch } from '@/lib/shared-circles/relay-fetch';

/** Settings key holding the epoch-ms of the last successful pull (throttle cursor). */
export const INFO_REQUESTS_LAST_PULL_KEY = 'info_requests_last_pull';

/** Poll at most this often on foreground so we don't hammer the backend. */
export const INFO_REQUESTS_PULL_THROTTLE_MS = 3 * 60 * 1000;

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
 * Foreground hook: for each locally-pending info request, ask the backend
 * whether the friend has answered; if so, apply the answer (fills the person's
 * fields + reschedules birthday reminders when applicable) and purge the server
 * copy. Guarded by an in-flight flag and a settings-cursor throttle, and a
 * no-op when the backend is dormant. Best-effort throughout.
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
    await setSetting(INFO_REQUESTS_LAST_PULL_KEY, String(Date.now()));

    const pending = await listInfoRequests({ status: 'pending' });
    for (const req of pending) {
      try {
        const res = await relayFetch(
          `${FRIEND_UPDATE_BASE_URL}/api/friend-update/${req.token}/answer`,
          { headers: secretHeaders() },
        );
        // A non-OK HTTP response is per-request (e.g. that one token 404'd or
        // expired) — skip it and keep polling the rest.
        if (!res.ok) continue;
        const data: unknown = await res.json();
        const payload = data as { status?: string; answers?: InfoAnswers };
        if (payload?.status === 'received') {
          await applyInfoRequestAnswer(req.id, payload.answers ?? {});
          await purgeInfoRequest(req.token);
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
  } catch {
    // Best-effort background work — never surface an error here.
  } finally {
    inFlight = false;
  }
}
