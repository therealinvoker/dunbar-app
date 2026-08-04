/**
 * Client for the SHARED (pooled) circles relay — the Cloudflare Worker built in
 * parallel. It brokers an end-to-end-encrypted, append-only op log between
 * participants; the relay only ever sees ciphertext + routing metadata and
 * authenticates every request with a per-member ed25519 signature (NOT the
 * app-wide friend-update secret).
 *
 * Gating + safety, mirroring `info-request-sync.ts`:
 *  - The whole path is DORMANT until `isSharedCircleRelayConfigured()` is true
 *    (see `@/lib/config`), so the feature ships inert before the backend is live.
 *  - Every call is BEST-EFFORT: it never throws to its caller. Failures (offline,
 *    non-2xx, TLS rejection, malformed JSON, not configured) resolve to `null`
 *    (or `false`), so the UI / sync loop is never blocked by the network.
 *  - Transport goes through `relayFetch` (see `relay-fetch.ts`): on the desktop
 *    web build it routes via the Electron main process (Node, system trust
 *    store) so a local TLS-inspection proxy can't break the webview's HTTPS;
 *    everywhere else it is a timeout-bounded `fetch`. The batch-abort-on-TLS-
 *    failure discipline lives in the sync loop that iterates circles (`sync.ts`).
 *
 * SIGNING CANONICALIZATION (see the `canonical*` builders below) is the CLIENT
 * side of the backend's ed25519 scheme and MUST match it byte-for-byte — the
 * BACKEND is the verifier. The authoritative contract lives in the sibling repo
 * at `dunbar-website/BACKEND.md`. The signed bytes are always
 * `UTF-8(JSON.stringify(parts))`, where `parts` is a FIXED-ORDER ARRAY whose
 * first element is the versioned action tag; number fields are JSON numbers.
 * Change it in ONE place here (and coordinate with the backend) if it ever moves.
 */

import { SHARED_CIRCLE_RELAY_BASE_URL, isSharedCircleRelayConfigured } from '@/lib/config';
import { relayFetch } from '@/lib/shared-circles/relay-fetch';

// --- Signing canonicalization (array-parts; matches dunbar-website/BACKEND.md) ---

/** Versioned action tags — the FIRST element of every signed parts array. */
export const CIRCLE_ACTION = {
  create: 'dunbar.circle.create.v1',
  invite: 'dunbar.circle.invite.v1',
  join: 'dunbar.circle.join.v1',
  op: 'dunbar.circle.op.v1',
  readOps: 'dunbar.circle.read-ops.v1',
  readMembers: 'dunbar.circle.read-members.v1',
  listInvites: 'dunbar.circle.list-invites.v1',
  revokeInvite: 'dunbar.circle.revoke-invite.v1',
  revokeMember: 'dunbar.circle.revoke-member.v1',
} as const;

/**
 * The canonical string a signer runs `nacl.sign.detached` over: the JSON of the
 * fixed-order parts array. The bytes actually signed are the UTF-8 encoding of
 * this string (crypto's `signMessage` handles the UTF-8 step). Number parts are
 * emitted as JSON numbers, string parts as JSON strings.
 */
function canonicalParts(parts: readonly (string | number)[]): string {
  return JSON.stringify(parts);
}

/**
 * OWNER, creating a circle. `createdAt` is an ISO-8601 STRING (per BACKEND.md
 * §"Signing": the create parts are all strings unless noted, and only
 * `expiresAt`/`since`/`timestamp` are numbers). It is signed as the SAME string
 * sent in the body (client send-value === signed-value), so the backend's
 * verbatim echo verifies. Sig is sent in the BODY.
 */
export function canonicalCreateCircle(fields: {
  circleId: string;
  name: string;
  participantId: string;
  publicKey: string;
  createdAt: string;
}): string {
  return canonicalParts([
    CIRCLE_ACTION.create,
    fields.circleId,
    fields.name,
    fields.participantId,
    fields.publicKey,
    fields.createdAt,
  ]);
}

/** OWNER, minting an invite. `expiresAt` is a number. Sig sent in HEADERS. */
export function canonicalInvite(fields: {
  circleId: string;
  participantId: string;
  token: string;
  role: string;
  wrappedKey: string;
  expiresAt: number;
}): string {
  return canonicalParts([
    CIRCLE_ACTION.invite,
    fields.circleId,
    fields.participantId,
    fields.token,
    fields.role,
    fields.wrappedKey,
    Number(fields.expiresAt),
  ]);
}

/**
 * INVITEE, joining. Binds `circleId` (taken from the getInvite response) even
 * though the endpoint path uses the token. `displayName` is `""` when absent.
 * Sig sent in the BODY.
 */
export function canonicalJoin(fields: {
  circleId: string;
  participantId: string;
  publicKey: string;
  displayName?: string;
}): string {
  return canonicalParts([
    CIRCLE_ACTION.join,
    fields.circleId,
    fields.participantId,
    fields.publicKey,
    fields.displayName ?? '',
  ]);
}

/**
 * CONTRIBUTOR, appending an op. The signature binds `circleId` + `contributorId`
 * + the raw `ciphertext` (this REPLACES the old raw-ciphertext-only signing).
 * Sig sent in the BODY.
 */
export function canonicalOp(fields: {
  circleId: string;
  contributorId: string;
  ciphertext: string;
}): string {
  return canonicalParts([
    CIRCLE_ACTION.op,
    fields.circleId,
    fields.contributorId,
    fields.ciphertext,
  ]);
}

/**
 * MEMBER, reading ops. Replay-protected: `since` + `timestamp` (both numbers)
 * are signed; the backend rejects a `timestamp` more than 5 min from its clock.
 * Sig + timestamp sent in HEADERS; `since` also goes in the `?since=` query.
 */
export function canonicalReadOps(fields: {
  circleId: string;
  participantId: string;
  since: number;
  timestamp: number;
}): string {
  return canonicalParts([
    CIRCLE_ACTION.readOps,
    fields.circleId,
    fields.participantId,
    Number(fields.since),
    Number(fields.timestamp),
  ]);
}

/** MEMBER, reading members. Replay-protected via signed `timestamp` (number). */
export function canonicalReadMembers(fields: {
  circleId: string;
  participantId: string;
  timestamp: number;
}): string {
  return canonicalParts([
    CIRCLE_ACTION.readMembers,
    fields.circleId,
    fields.participantId,
    Number(fields.timestamp),
  ]);
}

/** OWNER, listing pending invites. Replay-protected via signed `timestamp`. */
export function canonicalListInvites(fields: {
  circleId: string;
  participantId: string;
  timestamp: number;
}): string {
  return canonicalParts([
    CIRCLE_ACTION.listInvites,
    fields.circleId,
    fields.participantId,
    Number(fields.timestamp),
  ]);
}

/** OWNER, revoking a pending invite. Binds the `token`; timestamp is a number. */
export function canonicalRevokeInvite(fields: {
  circleId: string;
  participantId: string;
  token: string;
  timestamp: number;
}): string {
  return canonicalParts([
    CIRCLE_ACTION.revokeInvite,
    fields.circleId,
    fields.participantId,
    fields.token,
    Number(fields.timestamp),
  ]);
}

/** OWNER, ejecting a member. Binds the `targetId`; timestamp is a number. */
export function canonicalRevokeMember(fields: {
  circleId: string;
  participantId: string;
  targetId: string;
  timestamp: number;
}): string {
  return canonicalParts([
    CIRCLE_ACTION.revokeMember,
    fields.circleId,
    fields.participantId,
    fields.targetId,
    Number(fields.timestamp),
  ]);
}

// --- Signer abstraction ----------------------------------------------------

/**
 * Injected signer: a participant id plus a `sign` that returns a STANDARD-base64
 * ed25519 detached signature over the UTF-8 bytes of a canonical string. The
 * caller builds this from its identity (e.g. `(m) => signMessage(m, secretKey)`),
 * keeping this module free of any crypto/key dependency and easy to unit-test.
 */
export type RequestSigner = {
  participantId: string;
  sign: (canonicalMessage: string) => string;
};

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

/** Params for {@link createCircle} (the owner's identity is threaded via the signer). */
export type CreateCircleParams = {
  circleId: string;
  name: string;
  publicKey: string;
  /** ISO-8601 string — matches the backend's create `parts` contract (a string, not a number). */
  createdAt: string;
};

export type InvitePayload = {
  token: string;
  role: string;
  wrappedKey: string;
  expiresAt: number;
  /**
   * Optional invitee label ("Invited: Alex"). Owner-only metadata; NOT part of
   * the signed invite parts, so sending it never changes the signature. The
   * relay stores it and returns it only via {@link listInvites}.
   */
  label?: string | null;
};

/** One PENDING invite as returned by {@link listInvites} (the owner's view). */
export type RelayInvite = {
  token: string;
  label: string | null;
  createdAt: string | null;
  expiresAt: string;
  status: string;
};

/** Join params — `circleId` (from getInvite) is bound in the signature. */
export type JoinParams = {
  circleId: string;
  publicKey: string;
  displayName?: string;
};

/** A fully-built op ready to append (signed by {@link canonicalOp} upstream). */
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

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/** Auth headers for a signed request (+ optional replay `timestamp`). */
function signedHeaders(
  participantId: string,
  sig: string,
  timestamp?: number,
  extra: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Circle-Participant': participantId,
    'X-Circle-Signature': sig,
    ...extra,
  };
  if (timestamp !== undefined) headers['X-Circle-Timestamp'] = String(timestamp);
  return headers;
}

function baseUrl(): string {
  return SHARED_CIRCLE_RELAY_BASE_URL;
}

// --- Relay calls (all best-effort, never throw) ----------------------------

/**
 * Create a circle on the relay. Owner-signed over {@link canonicalCreateCircle};
 * the signature is sent in the BODY. Returns `true` when the circle is REGISTERED
 * afterwards: a 2xx (freshly INSERTed) OR a 409 `circle_exists` (the relay already
 * has it — e.g. a prior successful registration, possibly on another device). The
 * 409 case makes (re)registration idempotent and self-healing, so callers can
 * safely re-run this to heal a circle whose original create never persisted.
 */
export async function createCircle(
  params: CreateCircleParams,
  signer: RequestSigner,
): Promise<boolean> {
  if (!isSharedCircleRelayConfigured()) return false;
  try {
    const sig = signer.sign(
      canonicalCreateCircle({
        circleId: params.circleId,
        name: params.name,
        participantId: signer.participantId,
        publicKey: params.publicKey,
        createdAt: params.createdAt,
      }),
    );
    const body = {
      circleId: params.circleId,
      name: params.name,
      owner: { participantId: signer.participantId, publicKey: params.publicKey },
      createdAt: params.createdAt,
      sig,
    };
    const res = await relayFetch(`${baseUrl()}/api/circle/create`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
    // 2xx = created; 409 = the relay already has this circle. Both mean the
    // circle (and its owner member row) are REGISTERED, so treat 409 as success
    // to keep (re)registration idempotent.
    return res.ok || res.status === 409;
  } catch {
    return false;
  }
}

/**
 * Mint an invite on a circle. Owner-signed over {@link canonicalInvite}; the
 * signature is sent in the HEADERS (`X-Circle-Participant`/`-Signature`).
 */
export async function invite(
  circleId: string,
  invitePayload: InvitePayload,
  signer: RequestSigner,
): Promise<boolean> {
  if (!isSharedCircleRelayConfigured()) return false;
  try {
    const sig = signer.sign(
      canonicalInvite({
        circleId,
        participantId: signer.participantId,
        token: invitePayload.token,
        role: invitePayload.role,
        wrappedKey: invitePayload.wrappedKey,
        expiresAt: invitePayload.expiresAt,
      }),
    );
    // The label is sent alongside the signed fields but is intentionally OUTSIDE
    // the signature (owner-only metadata; keeps the invite sig back-compatible).
    const body: Record<string, unknown> = {
      token: invitePayload.token,
      role: invitePayload.role,
      wrappedKey: invitePayload.wrappedKey,
      expiresAt: invitePayload.expiresAt,
    };
    if (invitePayload.label != null && invitePayload.label !== '') body.label = invitePayload.label;
    const res = await relayFetch(`${baseUrl()}/api/circle/${encodeURIComponent(circleId)}/invite`, {
      method: 'POST',
      headers: signedHeaders(signer.participantId, sig, undefined, JSON_HEADERS),
      body: JSON.stringify(body),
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
    const res = await relayFetch(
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
 * Invitee-signed over {@link canonicalJoin} (binds the `circleId` from
 * getInvite); the signature is sent in the BODY. Returns the relay's join result
 * (wrapped key + members), or `null`.
 */
export async function joinInvite(
  token: string,
  params: JoinParams,
  signer: RequestSigner,
): Promise<GetInviteResult | null> {
  if (!isSharedCircleRelayConfigured()) return null;
  try {
    const displayName = params.displayName ?? '';
    const sig = signer.sign(
      canonicalJoin({
        circleId: params.circleId,
        participantId: signer.participantId,
        publicKey: params.publicKey,
        displayName,
      }),
    );
    const body = {
      participantId: signer.participantId,
      publicKey: params.publicKey,
      displayName,
      sig,
    };
    const res = await relayFetch(
      `${baseUrl()}/api/circle-invite/${encodeURIComponent(token)}`,
      {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      },
    );
    if (!res.ok) return null;
    return (await res.json()) as GetInviteResult;
  } catch {
    return null;
  }
}

/**
 * Append an encrypted op to the circle's log. The op is pre-signed over
 * {@link canonicalOp} by `buildContributionOp` (binding circleId +
 * contributorId + ciphertext); the signature rides in the BODY. Returns the
 * assigned monotonic `{ seq }`, or `null`.
 */
export async function postOps(
  circleId: string,
  op: OpPayload,
): Promise<{ seq: number } | null> {
  if (!isSharedCircleRelayConfigured()) return null;
  try {
    const res = await relayFetch(`${baseUrl()}/api/circle/${encodeURIComponent(circleId)}/ops`, {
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
 * Pull ops appended after `sinceSeq`. Member-signed over {@link canonicalReadOps}
 * with a fresh `timestamp` (replay protection); the participant id, signature,
 * and timestamp ride in the `X-Circle-*` HEADERS, and `since` also goes in the
 * `?since=` query. Returns `{ ops, latest }`, or `null`.
 */
export async function getOps(
  circleId: string,
  sinceSeq: number,
  signer: RequestSigner,
): Promise<GetOpsResult | null> {
  if (!isSharedCircleRelayConfigured()) return null;
  try {
    const timestamp = Date.now();
    const sig = signer.sign(
      canonicalReadOps({ circleId, participantId: signer.participantId, since: sinceSeq, timestamp }),
    );
    const res = await relayFetch(
      `${baseUrl()}/api/circle/${encodeURIComponent(circleId)}/ops?since=${encodeURIComponent(sinceSeq)}`,
      { headers: signedHeaders(signer.participantId, sig, timestamp) },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { ops?: RelayOp[]; latest?: number };
    return { ops: data.ops ?? [], latest: typeof data.latest === 'number' ? data.latest : sinceSeq };
  } catch {
    return null;
  }
}

/**
 * Fetch the current member list for a circle. Member-signed over
 * {@link canonicalReadMembers} with a fresh `timestamp`; identity, signature, and
 * timestamp ride in the `X-Circle-*` HEADERS. Returns `null` on any failure.
 */
export async function getMembers(
  circleId: string,
  signer: RequestSigner,
): Promise<RelayMember[] | null> {
  if (!isSharedCircleRelayConfigured()) return null;
  try {
    const timestamp = Date.now();
    const sig = signer.sign(
      canonicalReadMembers({ circleId, participantId: signer.participantId, timestamp }),
    );
    const res = await relayFetch(
      `${baseUrl()}/api/circle/${encodeURIComponent(circleId)}/members`,
      { headers: signedHeaders(signer.participantId, sig, timestamp) },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { members?: RelayMember[] };
    return data.members ?? [];
  } catch {
    return null;
  }
}

/**
 * OWNER: list the circle's PENDING invites (issued, not joined, not revoked, not
 * expired). Owner-signed over {@link canonicalListInvites} with a fresh
 * `timestamp`; identity/signature/timestamp ride in the `X-Circle-*` HEADERS.
 * Returns the invite list, or `null` on any failure (dormant/unreachable/403).
 */
export async function listInvites(
  circleId: string,
  signer: RequestSigner,
): Promise<RelayInvite[] | null> {
  if (!isSharedCircleRelayConfigured()) return null;
  try {
    const timestamp = Date.now();
    const sig = signer.sign(
      canonicalListInvites({ circleId, participantId: signer.participantId, timestamp }),
    );
    const res = await relayFetch(
      `${baseUrl()}/api/circle/${encodeURIComponent(circleId)}/invites`,
      { headers: signedHeaders(signer.participantId, sig, timestamp) },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { invites?: RelayInvite[] };
    return data.invites ?? [];
  } catch {
    return null;
  }
}

/**
 * OWNER: revoke a pending invite by token. Owner-signed over
 * {@link canonicalRevokeInvite} with a fresh `timestamp`; auth rides in the
 * `X-Circle-*` HEADERS. Returns `true` when the relay confirmed the revoke (2xx),
 * else `false` (dormant/unreachable/403/404).
 */
export async function revokeInvite(
  circleId: string,
  token: string,
  signer: RequestSigner,
): Promise<boolean> {
  if (!isSharedCircleRelayConfigured()) return false;
  try {
    const timestamp = Date.now();
    const sig = signer.sign(
      canonicalRevokeInvite({ circleId, participantId: signer.participantId, token, timestamp }),
    );
    const res = await relayFetch(
      `${baseUrl()}/api/circle/${encodeURIComponent(circleId)}/invite/${encodeURIComponent(token)}`,
      { method: 'DELETE', headers: signedHeaders(signer.participantId, sig, timestamp) },
    );
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * OWNER: eject an already-joined member by participant id. Owner-signed over
 * {@link canonicalRevokeMember} with a fresh `timestamp`; auth rides in the
 * `X-Circle-*` HEADERS. Returns `true` when the relay confirmed the revoke (2xx),
 * else `false` (dormant/unreachable/403/404).
 */
export async function revokeMember(
  circleId: string,
  targetId: string,
  signer: RequestSigner,
): Promise<boolean> {
  if (!isSharedCircleRelayConfigured()) return false;
  try {
    const timestamp = Date.now();
    const sig = signer.sign(
      canonicalRevokeMember({ circleId, participantId: signer.participantId, targetId, timestamp }),
    );
    const res = await relayFetch(
      `${baseUrl()}/api/circle/${encodeURIComponent(circleId)}/members/${encodeURIComponent(targetId)}/revoke`,
      { method: 'POST', headers: signedHeaders(signer.participantId, sig, timestamp) },
    );
    return res.ok;
  } catch {
    return false;
  }
}
