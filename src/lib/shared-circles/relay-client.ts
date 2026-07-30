/**
 * Client for the SHARED (pooled) circles relay — the Cloudflare Worker built in
 * parallel (contract-first). It brokers an end-to-end-encrypted, append-only op
 * log between participants; the relay only ever sees ciphertext + routing
 * metadata and authenticates every mutating request with a per-member ed25519
 * signature (NOT the app-wide friend-update secret).
 *
 * Gating + safety, mirroring `info-request-sync.ts`:
 *  - The whole path is DORMANT until `isSharedCircleRelayConfigured()` is true
 *    (see `@/lib/config`), so the feature ships inert before the backend is live.
 *  - Every call is BEST-EFFORT: it never throws to its caller. Failures (offline,
 *    non-2xx, TLS rejection, malformed JSON, not configured) resolve to `null`
 *    (or `false`), so the UI / sync loop is never blocked by the network.
 *  - Timeouts use `fetchWithTimeout`. The batch-abort-on-TLS-failure discipline
 *    lives in the sync loop that iterates circles (`sync.ts`), matching
 *    `pullInfoRequestAnswers`.
 *
 * SIGNING CANONICALIZATION is centralized in this module (the `canonical*`
 * builders below) so it is trivial to reconcile with the backend worker — change
 * it in ONE place. See {@link canonicalMessage} for the exact format.
 */

import { SHARED_CIRCLE_RELAY_BASE_URL, isSharedCircleRelayConfigured } from '@/lib/config';
import { fetchWithTimeout } from '@/lib/fetch-timeout';

// --- Signing canonicalization (centralized) --------------------------------

/**
 * Version tag baked into every signed message so the canonicalization can be
 * revised without silently accepting old-format signatures. Bump when the
 * format changes and coordinate with the backend.
 */
export const SIGNING_VERSION = 'v1';

/** Domain-separation prefix so a signature for one request type can't be replayed as another. */
const SIGNING_DOMAIN = 'dunbar.shared-circle';

/**
 * Deterministic JSON: object keys sorted alphabetically at every level, so the
 * same logical fields always serialize to the same bytes regardless of author,
 * platform, or insertion order. Arrays keep their order.
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries = keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`);
  return `{${entries.join(',')}}`;
}

/**
 * The exact string a signer runs `nacl.sign.detached` over for a given request
 * `type`. Format (documented for backend reconciliation):
 *
 *   `dunbar.shared-circle:v1:<type>:` + stableStringify(fields)
 *
 * The domain + version + type prefix provides replay/cross-type separation, and
 * the stable-stringified fields are byte-identical across clients.
 */
export function canonicalMessage(type: string, fields: Record<string, unknown>): string {
  return `${SIGNING_DOMAIN}:${SIGNING_VERSION}:${type}:${stableStringify(fields)}`;
}

/** Canonical message the OWNER signs to create a circle. */
export function canonicalCreateCircle(fields: {
  circleId: string;
  name: string;
  createdBy: string;
  createdAt: number;
}): string {
  return canonicalMessage('create', fields);
}

/** Canonical message the OWNER signs to mint an invite. */
export function canonicalInvite(fields: {
  circleId: string;
  token: string;
  role: string;
  wrappedKey: string;
  expiresAt: number;
}): string {
  return canonicalMessage('invite', fields);
}

/** Canonical message an INVITEE signs to join via a token. */
export function canonicalJoin(fields: {
  token: string;
  participantId: string;
  publicKey: string;
  displayName: string;
}): string {
  return canonicalMessage('join', fields);
}

/** Canonical message a MEMBER signs to pull ops. */
export function canonicalGetOps(fields: { circleId: string; sinceSeq: number }): string {
  return canonicalMessage('get-ops', fields);
}

/**
 * Canonical message a CONTRIBUTOR signs when posting an op: the RAW ciphertext
 * itself (base64). The relay stores `ciphertext` + `sig` and can verify the
 * signature against the member's public key without ever decrypting. Kept as the
 * raw ciphertext (not wrapped) per the plan, so op verification is dead simple
 * on both ends.
 */
export function canonicalOp(ciphertext: string): string {
  return ciphertext;
}

// --- Wire types ------------------------------------------------------------

/** A circle member as returned by the relay. */
export type RelayMember = {
  participantId: string;
  publicKey: string;
  displayName?: string;
  role?: string;
  status?: string;
  joinedAt?: number;
};

/** One encrypted op as returned by the relay's append-only log. */
export type RelayOp = {
  seq: number;
  contributorId: string;
  ciphertext: string;
  sig: string;
  createdAt?: number;
};

/** Owner-authenticated auth pair sent with signed requests. */
export type SignedAuth = { participantId: string; sig: string };

export type CreateCircleParams = {
  circleId: string;
  name: string;
  owner: { participantId: string; publicKey: string };
  createdAt: number;
  sig: string;
};

export type InvitePayload = {
  token: string;
  role: string;
  wrappedKey: string;
  expiresAt: number;
};

export type JoinPayload = {
  participantId: string;
  publicKey: string;
  displayName: string;
  sig: string;
};

export type OpPayload = {
  contributorId: string;
  ciphertext: string;
  sig: string;
};

export type GetInviteResult = {
  circleId: string;
  name: string;
  wrappedKey: string;
  members: RelayMember[];
};

export type GetOpsResult = {
  ops: RelayOp[];
  latest: number;
};

/** Headers carrying a signed request's identity + signature. */
function signedHeaders(auth: SignedAuth, extra: Record<string, string> = {}): Record<string, string> {
  return {
    'X-Circle-Participant': auth.participantId,
    'X-Circle-Signature': auth.sig,
    ...extra,
  };
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function baseUrl(): string {
  return SHARED_CIRCLE_RELAY_BASE_URL;
}

// --- Relay calls (all best-effort, never throw) ----------------------------

/**
 * Create a circle on the relay. Owner-signed via `params.sig` over
 * {@link canonicalCreateCircle}. Returns `true` on a 2xx, else `false` (offline,
 * rejected, dormant).
 */
export async function createCircle(params: CreateCircleParams): Promise<boolean> {
  if (!isSharedCircleRelayConfigured()) return false;
  try {
    const res = await fetchWithTimeout(`${baseUrl()}/api/circle/create`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(params),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Mint an invite on a circle. Owner-signed: `auth.sig` is over
 * {@link canonicalInvite}. Returns `true` on success.
 */
export async function invite(
  circleId: string,
  invitePayload: InvitePayload,
  auth: SignedAuth,
): Promise<boolean> {
  if (!isSharedCircleRelayConfigured()) return false;
  try {
    const res = await fetchWithTimeout(`${baseUrl()}/api/circle/${encodeURIComponent(circleId)}/invite`, {
      method: 'POST',
      headers: signedHeaders(auth, JSON_HEADERS),
      body: JSON.stringify(invitePayload),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Fetch an invite by token (circle name + wrapped key + current members) so an
 * invitee can preview + unwrap the circle key. Returns `null` on any failure.
 */
export async function getInvite(token: string): Promise<GetInviteResult | null> {
  if (!isSharedCircleRelayConfigured()) return null;
  try {
    const res = await fetchWithTimeout(
      `${baseUrl()}/api/circle-invite/${encodeURIComponent(token)}`,
    );
    if (!res.ok) return null;
    return (await res.json()) as GetInviteResult;
  } catch {
    return null;
  }
}

/**
 * Join a circle via an invite token, registering this device's member pubkey.
 * Invitee-signed: `member.sig` is over {@link canonicalJoin}. Returns the
 * relay's join result (typically the wrapped key + members), or `null`.
 */
export async function joinInvite(
  token: string,
  member: JoinPayload,
): Promise<GetInviteResult | null> {
  if (!isSharedCircleRelayConfigured()) return null;
  try {
    const res = await fetchWithTimeout(
      `${baseUrl()}/api/circle-invite/${encodeURIComponent(token)}`,
      {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(member),
      },
    );
    if (!res.ok) return null;
    return (await res.json()) as GetInviteResult;
  } catch {
    return null;
  }
}

/**
 * Append an encrypted op to the circle's log. Contributor-signed: `op.sig` is
 * over {@link canonicalOp} (the raw ciphertext). Returns the assigned monotonic
 * `{ seq }`, or `null` on failure.
 */
export async function postOps(
  circleId: string,
  op: OpPayload,
): Promise<{ seq: number } | null> {
  if (!isSharedCircleRelayConfigured()) return null;
  try {
    const res = await fetchWithTimeout(`${baseUrl()}/api/circle/${encodeURIComponent(circleId)}/ops`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(op),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { seq?: number };
    if (typeof data?.seq !== 'number') return null;
    return { seq: data.seq };
  } catch {
    return null;
  }
}

/**
 * Pull ops appended after `sinceSeq`. Member-signed: `auth.sig` is over
 * {@link canonicalGetOps}. Returns `{ ops, latest }`, or `null` on failure.
 *
 * A THROWN fetch here is a transport/TLS failure; the caller (the sync loop)
 * treats it as batch-fatal and aborts iterating the remaining circles, exactly
 * like `pullInfoRequestAnswers` — hence this rethrow-free method returns `null`
 * for non-2xx but the loop re-derives transport failure from repeated `null`s or
 * a dedicated raw path (see `sync.ts`).
 */
export async function getOps(
  circleId: string,
  sinceSeq: number,
  auth: SignedAuth,
): Promise<GetOpsResult | null> {
  if (!isSharedCircleRelayConfigured()) return null;
  try {
    const res = await fetchWithTimeout(
      `${baseUrl()}/api/circle/${encodeURIComponent(circleId)}/ops?since=${encodeURIComponent(sinceSeq)}`,
      { headers: signedHeaders(auth) },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { ops?: RelayOp[]; latest?: number };
    return { ops: data.ops ?? [], latest: typeof data.latest === 'number' ? data.latest : sinceSeq };
  } catch {
    return null;
  }
}

/** Fetch the current member list for a circle. Returns `null` on any failure. */
export async function getMembers(circleId: string): Promise<RelayMember[] | null> {
  if (!isSharedCircleRelayConfigured()) return null;
  try {
    const res = await fetchWithTimeout(
      `${baseUrl()}/api/circle/${encodeURIComponent(circleId)}/members`,
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { members?: RelayMember[] };
    return data.members ?? [];
  } catch {
    return null;
  }
}
