/**
 * Networked half of the "information assistant" flow: minting a request on the
 * backend when it's sent, and polling for + applying the friend's answer later.
 *
 * Every call here is BEST-EFFORT and silently no-ops when the backend isn't
 * configured (`MINT_API_SECRET` empty), so the feature ships safely before the
 * server is live: the user can still compose + send the friend-update link and
 * the request is tracked locally; only the round-trip is dormant. Nothing here
 * ever throws to its caller — the send flow must never be blocked by the
 * network, and the foreground pull swallows errors like `syncNewContacts`.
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
import { fetchWithTimeout } from '@/lib/fetch-timeout';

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
 * Register a freshly-minted request with the backend so the friend-update form
 * knows which fields to ask for. No-ops silently when the backend is dormant,
 * and swallows any error — the caller MUST NOT block the composer on this.
 */
export async function mintInfoRequest(params: MintInfoRequestParams): Promise<void> {
  if (!isFriendUpdateBackendConfigured()) return;
  try {
    await fetchWithTimeout(`${FRIEND_UPDATE_BASE_URL}/api/friend-update/mint`, {
      method: 'POST',
      headers: secretHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(params),
    });
  } catch {
    // Best-effort: a failed mint must never stop the user from sending.
  }
}

/** Delete the server-side copy of an answered request once the app has applied it. */
async function purgeInfoRequest(token: string): Promise<void> {
  try {
    await fetchWithTimeout(`${FRIEND_UPDATE_BASE_URL}/api/friend-update/${token}/purge`, {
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
        const res = await fetchWithTimeout(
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
