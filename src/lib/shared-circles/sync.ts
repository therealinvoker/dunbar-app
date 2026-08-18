/**
 * Sync scaffold for the SHARED (pooled) circles feature — the pure, testable
 * core of the E2E-encrypted op-sync loop, plus a best-effort orchestrator that
 * mirrors the throttled foreground pull of `info-request-sync.ts`.
 *
 * Convergence model:
 *  - Each local add/edit/delete becomes ONE signed + encrypted op (see
 *    {@link buildContributionOp}) posted to the relay's append-only log.
 *  - A pulled op is verified against the signing member's public key and
 *    decrypted with the circle key (see {@link verifyAndDecodeOp}).
 *  - Contributions converge by LAST-WRITER-WINS per `(contributorId,
 *    contributionId)` using `updatedAt`; deletes are tombstones (see
 *    {@link resolveContributionWrite}).
 *  - OWNERSHIP is enforced: only a contribution's own author may mutate it. An
 *    op is rejected unless the signer (verified pubkey) matches BOTH the op's
 *    `contributorId` AND the participant prefix of the contribution id.
 *  - MEMBERSHIP IS PULLED, NOT FROZEN AT JOIN (see {@link refreshRoster}). The
 *    local `shared_circle_members` roster is what an op's signature is checked
 *    against, so a member this device has never heard of can contribute nothing
 *    it will accept. Only the JOIN path used to write that roster — the inviter
 *    learned the invitee's key never — so pooled circles grew one-way: the
 *    joiner saw the owner's contacts, the owner never saw theirs. Every pull now
 *    re-reads the roster from the relay first.
 *  - REJECTIONS ARE CLASSIFIED (see {@link isTransientRejection}). A bad
 *    signature or a mismatched owner is PERMANENT — skip it and move the cursor
 *    past it, so a hostile op can never stall the log. `unknown-member` against
 *    a roster we could NOT refresh is TRANSIENT — hold the cursor so the op is
 *    retried once the roster is current, rather than losing it forever.
 *
 * This is a SEPARATE data path — it never touches `db-merge.ts` /
 * `sync-devices.ts`.
 */

import {
  getOpCursor,
  getSharedCircle,
  getSharedCircleContribution,
  getSharedCircleEviction,
  listSharedCircleMembers,
  setOpCursor,
  sharedContributionRowId,
  upsertSharedCircleContribution,
  upsertSharedCircleEviction,
  upsertSharedCircleMember,
} from '@/data/shared-circles';
import {
  decryptPayload,
  encryptPayload,
  fromBase64,
  getOrCreateParticipantIdentity,
  signMessage,
  verifyMessage,
} from '@/lib/shared-circles/crypto';
import {
  canonicalOp,
  getMembers,
  getOps,
  postOps,
  type OpPayload,
  type RelayMember,
  type RelayOp,
  type RequestSigner,
} from '@/lib/shared-circles/relay-client';
import { bumpVersion } from '@/data/store';

/**
 * LEGACY settings key prefix that used to hold the epoch-ms of the last pull per circle.
 *
 * No longer written — the throttle now lives in {@link lastPullAt}, in module memory. Kept exported
 * because rows written by earlier builds still exist in the `settings` table (and still ride the sync
 * snapshot) on every device that has run one; they are simply inert now, and `store.ts` still classifies
 * the prefix as device-local so a legacy row arriving in a merge can't dirty the sync gate either.
 */
export const SHARED_CIRCLE_LAST_PULL_PREFIX = 'shared_circle_last_pull:';

/** Poll at most this often per circle on foreground (mirrors info-request throttle). */
export const SHARED_CIRCLE_PULL_THROTTLE_MS = 3 * 60 * 1000;

/**
 * Per-circle throttle cursor, IN MEMORY for the life of the JS runtime.
 *
 * WHY NOT THE `settings` TABLE, where this lived until now: `settings` is a SYNCED table, so every write
 * to it fires the native change listener and advances the USER-DATA counter that gates the paired
 * call-home's cheap `/sync-digest.json` probe. And this particular write is unavoidable churn — it stores
 * a FRESH `Date.now()` each time the window opens, so unlike a re-asserted flag the identical-value guard
 * in `setSetting` can never absorb it. Every foreground more than three minutes after the last one
 * therefore dirtied the gate and cost the next pass a full ~23.9MB snapshot pull instead of a 51-byte probe.
 *
 * It was briefly addressed by CLASSIFYING the key as device-local so the change listener would ignore the
 * write (`data/device-local-settings.ts`). That classification is a SYNCHRONOUS depth counter,
 * which only covers the write if the native change event is delivered inline with it — an assumption we
 * cannot verify on iOS and are actively investigating. Keeping the write and relying on the suppression
 * would mean this fix holds only if that assumption is true. Not writing at all is unconditional: there
 * is no row, no change event, and nothing to suppress.
 *
 * COST of dropping persistence: the throttle no longer survives a relaunch, so a cold start re-pulls each
 * joined circle once. That is exactly what a cold start should do — it has no in-memory state and the
 * relay is the source of truth — and the pull is cheap (an op-cursor read that returns nothing new when
 * the circle is idle). The throttle only ever needed to stop the ~15-job foreground battery from
 * re-polling the relay several times a minute within one session, which module memory does completely.
 */
const lastPullAt = new Map<string, number>();

/** Forget the in-memory throttle, so a suite's passes don't throttle each other. */
export function resetSharedCirclePullThrottleForTests(): void {
  lastPullAt.clear();
}

/**
 * The decrypted contribution payload carried inside an op's ciphertext. It is
 * the full contribution row MINUS purely-local fields (`sharedCircleId` is known
 * from the relay route; `contributorLocalPersonId` is meaningful only to the
 * author and is never shared). The `id` is the namespaced
 * `<participantId>:<localContribId>`.
 */
export type ContributionOpPayload = {
  id: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  note?: string | null;
  photoThumb?: string | null;
  updatedAt: number;
  /** 0 = live, 1 = tombstoned (withdrawn). */
  deleted: 0 | 1;
  /**
   * When the AUTHOR last DELIBERATELY (re-)added this contact to the pool (null
   * = never). Every member needs the same value because it is what decides
   * whether a peer's earlier EVICTION still hides this contribution — see
   * {@link import('@/lib/shared-circles/evictions').isContributionEvicted}.
   * Older clients simply ignore the field.
   */
  reAddedAt?: number | null;
};

/** A local contribution change the caller wants to publish as an op. */
export type LocalContributionChange = {
  /** the contributor's own local id for this contribution (NOT namespaced) */
  localContribId: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  note?: string | null;
  photoThumb?: string | null;
  updatedAt: number;
  deleted?: boolean;
  /** see {@link ContributionOpPayload.reAddedAt} — stamped only by a deliberate re-add */
  reAddedAt?: number | null;
};

/**
 * The decrypted EVICTION payload — one member's request that a contribution
 * CONTRIBUTED BY SOMEONE ELSE leave the shared pool.
 *
 * THE SECURITY SHAPE: the eviction's own `id` is minted in the EVICTOR's
 * namespace (`<evictorParticipantId>:<uuid>`), and it merely NAMES the
 * contribution it hides in {@link targetContributionId}. So the existing
 * "signer must equal the id prefix" check in {@link verifyAndDecodeOp} admits it
 * WITHOUT being relaxed, nobody ever writes into another participant's id space,
 * and the relay — which only checks the signature against the contributor's
 * registered key — needs no change at all.
 *
 * FORWARD COMPATIBILITY: `name` and `deleted` are not eviction concepts. They
 * are here so a client that predates this op kind decodes the payload as an
 * ordinary, already-tombstoned contribution under an id that collides with
 * nothing, applies it as an inert row, and moves its cursor on. Without them an
 * older client would try to write a contribution with no name and stall its own
 * pull. The eviction's real live/withdrawn state is {@link revoked}.
 */
export type EvictionOpPayload = {
  kind: 'eviction';
  /** `<evictorParticipantId>:<uuid>` */
  id: string;
  /** the WIRE id `<authorParticipantId>:<localContribId>` of the contribution to hide */
  targetContributionId: string;
  /** 0 = the removal stands, 1 = the evictor took it back (the contact returns) */
  revoked: 0 | 1;
  updatedAt: number;
  /** ALWAYS `''` — see the forward-compatibility note above */
  name: string;
  /** ALWAYS 1 — see the forward-compatibility note above */
  deleted: 1;
};

/** A local eviction change the caller wants to publish as an op. */
export type LocalEvictionChange = {
  /** the eviction's own local id, NOT namespaced (`<uuid>`) */
  localEvictionId: string;
  targetContributionId: string;
  updatedAt: number;
  revoked?: boolean;
};

/** Either decrypted op body. Discriminated by the `kind` field, absent on a contribution. */
export type AnyOpPayload = ContributionOpPayload | EvictionOpPayload;

/** PURE: whether a decoded payload is an eviction rather than a contribution. */
export function isEvictionPayload(payload: AnyOpPayload): payload is EvictionOpPayload {
  return (payload as EvictionOpPayload).kind === 'eviction';
}

/** The identity fields {@link buildContributionOp} needs (from crypto's identity). */
export type SigningIdentity = {
  participantId: string;
  secretKey: Uint8Array;
};

/** PURE: the participant prefix of a namespaced contribution id (`<pid>:<local>`). */
export function contributorIdOf(contributionId: string): string {
  const idx = contributionId.indexOf(':');
  return idx === -1 ? contributionId : contributionId.slice(0, idx);
}

/**
 * PURE: build a signed + encrypted op from a local contribution change, ready to
 * hand to {@link postOps}. The contribution payload is JSON, encrypted with the
 * circle key, and the signature binds `circleId` + `contributorId` + the raw
 * `ciphertext` via {@link canonicalOp} (the backend's `dunbar.circle.op.v1`
 * parts) — NOT the bare ciphertext — so an op can't be replayed into another
 * circle or under another contributor.
 */
export function buildContributionOp(
  sharedCircleId: string,
  change: LocalContributionChange,
  circleKey: Uint8Array,
  identity: SigningIdentity,
): OpPayload {
  const payload: ContributionOpPayload = {
    id: `${identity.participantId}:${change.localContribId}`,
    name: change.name,
    phone: change.phone ?? null,
    email: change.email ?? null,
    note: change.note ?? null,
    photoThumb: change.photoThumb ?? null,
    updatedAt: change.updatedAt,
    deleted: change.deleted ? 1 : 0,
    reAddedAt: change.reAddedAt ?? null,
  };
  return sealOp(sharedCircleId, payload, circleKey, identity);
}

/**
 * PURE: build a signed + encrypted EVICTION op. Identical machinery to
 * {@link buildContributionOp} — same circle key, same {@link canonicalOp}
 * signature parts — and, critically, the same id rule: the payload id is
 * `<signer>:<localEvictionId>`, so the receive-side ownership check passes with
 * no exception carved out for this op kind.
 */
export function buildEvictionOp(
  sharedCircleId: string,
  change: LocalEvictionChange,
  circleKey: Uint8Array,
  identity: SigningIdentity,
): OpPayload {
  const payload: EvictionOpPayload = {
    kind: 'eviction',
    id: `${identity.participantId}:${change.localEvictionId}`,
    targetContributionId: change.targetContributionId,
    revoked: change.revoked ? 1 : 0,
    updatedAt: change.updatedAt,
    name: '',
    deleted: 1,
  };
  return sealOp(sharedCircleId, payload, circleKey, identity);
}

/** Encrypt a payload under the circle key and sign the canonical op parts over it. */
function sealOp(
  sharedCircleId: string,
  payload: AnyOpPayload,
  circleKey: Uint8Array,
  identity: SigningIdentity,
): OpPayload {
  const ciphertext = encryptPayload(payload, circleKey);
  const sig = signMessage(
    canonicalOp({ circleId: sharedCircleId, contributorId: identity.participantId, ciphertext }),
    identity.secretKey,
  );
  return { contributorId: identity.participantId, ciphertext, sig };
}

/** Why an op was rejected — surfaced for logging/tests, never thrown. */
export type OpRejectionReason =
  | 'unknown-member'
  | 'bad-signature'
  | 'undecryptable'
  | 'contributor-mismatch';

export type DecodedOp = { contributorId: string; payload: AnyOpPayload };
export type VerifyResult =
  | { ok: true; decoded: DecodedOp }
  | { ok: false; reason: OpRejectionReason };

/**
 * PURE: verify + decrypt a pulled op. Returns the decoded contribution on
 * success, or a typed rejection. Enforces, in order:
 *  1. the op's `contributorId` maps to a known member (with a public key),
 *  2. the op signature (over the {@link canonicalOp} parts, binding
 *     `sharedCircleId` + `contributorId` + `ciphertext`) verifies against THAT
 *     member's public key,
 *  3. the ciphertext decrypts under the circle key,
 *  4. the decoded row is OWNED by the signer — its id prefix equals the
 *     `contributorId` — so a member can never mutate another member's row.
 *
 * Step 4 applies UNCHANGED to both op kinds. An EVICTION is a row of the
 * evictor's own that merely names its target, so removing a peer's contact
 * needs no exception here: a forged eviction claiming someone else's id prefix
 * is rejected `contributor-mismatch` exactly like a forged contribution.
 */
export function verifyAndDecodeOp(
  sharedCircleId: string,
  op: RelayOp,
  circleKey: Uint8Array,
  members: readonly RelayMember[],
): VerifyResult {
  const member = members.find((m) => m.participantId === op.contributorId);
  if (!member || !member.publicKey) return { ok: false, reason: 'unknown-member' };

  let publicKey: Uint8Array;
  try {
    publicKey = fromBase64(member.publicKey);
  } catch {
    return { ok: false, reason: 'unknown-member' };
  }

  const opMessage = canonicalOp({
    circleId: sharedCircleId,
    contributorId: op.contributorId,
    ciphertext: op.ciphertext,
  });
  if (!verifyMessage(opMessage, op.sig, publicKey)) {
    return { ok: false, reason: 'bad-signature' };
  }

  const payload = decryptPayload<AnyOpPayload>(op.ciphertext, circleKey);
  if (!payload || typeof payload.id !== 'string' || typeof payload.updatedAt !== 'number') {
    return { ok: false, reason: 'undecryptable' };
  }
  // An eviction with no target names nothing and could only ever be applied as a
  // row that hides an undefined contribution — treat it as corrupt, not as a
  // contribution, since its `kind` already claims otherwise.
  if (isEvictionPayload(payload) && typeof payload.targetContributionId !== 'string') {
    return { ok: false, reason: 'undecryptable' };
  }

  if (contributorIdOf(payload.id) !== op.contributorId) {
    return { ok: false, reason: 'contributor-mismatch' };
  }

  return { ok: true, decoded: { contributorId: op.contributorId, payload } };
}

/**
 * PURE: last-writer-wins decision. Apply the incoming op only when there is no
 * existing row, or the incoming `updatedAt` is STRICTLY newer. Ties keep the
 * existing row (idempotent re-pulls are no-ops). Tombstones are ordinary
 * writes — a newer delete wins, a newer edit resurrects.
 */
export function resolveContributionWrite(
  existing: { updatedAt: number } | null | undefined,
  incoming: { updatedAt: number },
): boolean {
  if (!existing) return true;
  return incoming.updatedAt > existing.updatedAt;
}

/**
 * Apply a decoded op to the local store under LWW. Reads the current row and
 * upserts only when {@link resolveContributionWrite} says the incoming op is
 * newer. Returns whether a write happened. Best-effort (no throw on no-db).
 *
 * Both op kinds land in their OWN table and converge by the same rule, so an
 * eviction can never write over the contribution it hides — the target's row is
 * left byte-for-byte untouched and only the pooled VIEW subtracts it (see
 * `evictions.ts`).
 */
export async function applyDecodedOp(
  sharedCircleId: string,
  decoded: DecodedOp,
): Promise<boolean> {
  const { payload, contributorId } = decoded;
  if (isEvictionPayload(payload)) {
    const existingEviction = await getSharedCircleEviction(sharedCircleId, payload.id);
    if (!resolveContributionWrite(existingEviction, payload)) return false;
    await upsertSharedCircleEviction({
      id: sharedContributionRowId(sharedCircleId, payload.id),
      sharedCircleId,
      contributorId,
      targetContributionId: payload.targetContributionId,
      updatedAt: payload.updatedAt,
      revoked: payload.revoked ? 1 : 0,
    });
    return true;
  }
  // The op payload carries the per-circle WIRE id (`<participantId>:<localContribId>`);
  // the LOCAL row is keyed circle-scoped so the same person across two circles is
  // two distinct rows. `sharedCircleId` comes from the relay route we pulled from.
  const existing = await getSharedCircleContribution(sharedCircleId, payload.id);
  if (!resolveContributionWrite(existing, payload)) return false;
  await upsertSharedCircleContribution({
    id: sharedContributionRowId(sharedCircleId, payload.id),
    sharedCircleId,
    contributorId,
    name: payload.name,
    phone: payload.phone ?? null,
    email: payload.email ?? null,
    note: payload.note ?? null,
    photoThumb: payload.photoThumb ?? null,
    updatedAt: payload.updatedAt,
    deleted: payload.deleted ? 1 : 0,
    // Preserve the existing local-person link (author-only field); a peer's op
    // never carries it, so keep whatever this device already knew.
    contributorLocalPersonId: existing?.contributorLocalPersonId ?? null,
    // The author's re-add stamp DOES travel: it is what lets their deliberate
    // re-add out-rank an earlier eviction on every member's device. An op from a
    // client that predates the field reads null — "no re-add on record" — which
    // is exactly how those rows behaved before evictions existed.
    reAddedAt: payload.reAddedAt ?? null,
  });
  return true;
}

// --- Membership roster -----------------------------------------------------

/** A roster row reduced to the fields the relay and the local table both carry. */
export type RosterMemberFields = {
  participantId: string;
  publicKey: string;
  displayName: string;
  role: 'owner' | 'member';
  status: 'invited' | 'active' | 'revoked';
  joinedAt: number;
};

/** What {@link diffRoster} decided to write, and who was brand new. */
export type RosterDiff = {
  /** Rows to upsert — new participants, plus known ones whose fields actually drifted. */
  writes: RosterMemberFields[];
  /** Participant ids the relay knows and this device had NEVER seen. */
  discovered: string[];
};

/**
 * PURE: reconcile the relay's roster against this device's, returning the
 * MINIMAL set of upserts plus the ids that are new here.
 *
 * WRITING ONLY REAL CHANGES IS LOAD-BEARING, not tidiness. `shared_circle_members`
 * is a SYNCED table, so every write to it fires the native change listener and
 * advances the user-data counter that gates the paired call-home's cheap
 * `/sync-digest.json` probe. Re-asserting the same roster on every poll would
 * dirty that gate on a cadence and put the ~23.9MB snapshot pull back on a
 * treadmill — the exact regression the op-cursor split (`shared_circle_op_cursors`)
 * was made to kill. Hence also the care with `joinedAt`: the relay may omit it,
 * and defaulting an absent value to `now` would differ on every single refresh
 * and write forever, so an absent value keeps whatever this device already had.
 *
 * A member present LOCALLY but absent from the relay roster is left alone, never
 * deleted: the revoke path (`revokeCircleMember`) owns that teardown explicitly,
 * and a stale extra row is harmless — the relay has already deleted that
 * contributor's ops, so there is nothing left for it to admit.
 */
export function diffRoster(
  local: readonly RosterMemberFields[],
  remote: readonly RelayMember[],
  now: number,
): RosterDiff {
  const byId = new Map(local.map((m) => [m.participantId, m]));
  const writes: RosterMemberFields[] = [];
  const discovered: string[] = [];
  for (const member of remote) {
    if (!member.participantId || !member.publicKey) continue;
    const existing = byId.get(member.participantId);
    const next: RosterMemberFields = {
      participantId: member.participantId,
      publicKey: member.publicKey,
      displayName: member.displayName ?? existing?.displayName ?? '',
      role: member.role === 'owner' ? 'owner' : 'member',
      // `GET /members` serves ACTIVE members only (BACKEND.md §2g), so anything
      // in this list is active by construction.
      status: 'active',
      joinedAt: member.joinedAt ?? existing?.joinedAt ?? now,
    };
    if (!existing) {
      discovered.push(member.participantId);
      writes.push(next);
      continue;
    }
    const drifted =
      existing.publicKey !== next.publicKey ||
      existing.displayName !== next.displayName ||
      existing.role !== next.role ||
      existing.status !== next.status ||
      existing.joinedAt !== next.joinedAt;
    if (drifted) writes.push(next);
  }
  return { writes, discovered };
}

/** The roster a pull will verify against, plus how much it can be trusted. */
export type RosterRefresh = {
  /** The relay's roster when we got one, else this device's last-known rows. */
  members: RelayMember[];
  /**
   * True only when `members` came from a SUCCESSFUL relay read that includes
   * THIS device. Only then is "the contributor is not a member" authoritative
   * enough to permanently skip their op; otherwise the miss is treated as a
   * stale-roster problem and the op is deferred.
   */
  authoritative: boolean;
  /** Participant ids the relay knows that this device had never seen. */
  discovered: string[];
};

/**
 * Re-read the circle's roster from the relay and fold it into the local table,
 * so ops signed by a member who joined AFTER this device did can be verified.
 *
 * WHY EVERY PULL, rather than lazily on a membership miss: a lazy refresh only
 * fires once an unknown member has already CONTRIBUTED something, so a peer who
 * joins and contributes nothing yet stays invisible in the members list
 * indefinitely — and the roster is what the shared-circle drawer renders. Doing
 * it unconditionally costs one small signed GET per circle per throttle window
 * (the same order as the `/ops` GET already issued right after it, and gated by
 * the same {@link SHARED_CIRCLE_PULL_THROTTLE_MS}), which buys a roster that is
 * never more than one window stale for BOTH purposes. The DB cost is zero in
 * steady state because {@link diffRoster} writes only genuine changes.
 *
 * Never throws: a failed read degrades to the local roster with
 * `authoritative: false`, which makes the caller DEFER unresolvable ops instead
 * of dropping them.
 */
export async function refreshRoster(
  sharedCircleId: string,
  signer: RequestSigner,
  now: number = Date.now(),
): Promise<RosterRefresh> {
  const local: RosterMemberFields[] = (await listSharedCircleMembers(sharedCircleId)).map((m) => ({
    participantId: m.participantId,
    publicKey: m.publicKey,
    displayName: m.displayName,
    role: m.role,
    status: m.status,
    joinedAt: m.joinedAt,
  }));
  const remote = await getMembers(sharedCircleId, signer);
  if (!remote || remote.length === 0) {
    return { members: local, authoritative: false, discovered: [] };
  }
  // A roster this device is NOT in contradicts the fact that the relay just
  // authenticated our signed read (every member endpoint requires
  // `status = 'active'`). Something is wrong upstream, so refuse to treat it as
  // authoritative — otherwise one bad response would permanently skip every op
  // in the log. Degrading to the local roster loses nothing: the ops are simply
  // retried on the next pull.
  if (!remote.some((m) => m.participantId === signer.participantId)) {
    return { members: local, authoritative: false, discovered: [] };
  }
  const { writes, discovered } = diffRoster(local, remote, now);
  for (const row of writes) {
    await upsertSharedCircleMember({ sharedCircleId, ...row });
  }
  return { members: remote, authoritative: true, discovered };
}

/**
 * PURE: whether a rejected op should be RETRIED later (hold the cursor) rather
 * than skipped for good (advance past it).
 *
 * Only `unknown-member` is ever transient, and only while the roster is not
 * authoritative. Everything else — a forged signature, an op claiming to mutate
 * another member's contribution, a payload that won't decrypt — is a property of
 * the op itself and can never become valid, so it must keep advancing the cursor
 * or one hostile append would freeze the circle for everyone.
 *
 * The `authoritative` qualifier is what BOUNDS the hold. Given a roster we
 * successfully read from the relay (and that contains us), "this contributor is
 * not a member" is the relay's own final answer — an ejected member, or a forged
 * `contributorId` — so the op is permanently unresolvable and we move past it.
 * The cursor therefore only ever pauses while the relay is unreachable, and the
 * first successful roster read resolves every held op one way or the other. That
 * is a strictly better bound than a retry counter or an age cutoff, both of which
 * would keep re-fetching an op that is already known-dead, and would eventually
 * discard one that was merely waiting on a roster.
 */
export function isTransientRejection(reason: OpRejectionReason, authoritative: boolean): boolean {
  return reason === 'unknown-member' && !authoritative;
}

/** PURE: whether a foreground pull is due for a circle (mirrors info-request throttle). */
export function shouldPull(
  lastPull: number | undefined,
  now: number,
  throttleMs: number = SHARED_CIRCLE_PULL_THROTTLE_MS,
): boolean {
  if (lastPull === undefined || !Number.isFinite(lastPull)) return true;
  return now - lastPull >= throttleMs;
}

// Coalesce overlapping foreground pulls of the SAME circle into one run.
const inFlight = new Set<string>();

/**
 * Publish a local contribution change: build the op and post it. Best-effort —
 * returns the assigned `seq` on success, else `null` (dormant relay, offline,
 * rejected). Advancing the local cursor from the returned seq is left to the
 * caller so it can also fold in whatever it pulls.
 */
export async function publishContributionChange(
  sharedCircleId: string,
  change: LocalContributionChange,
): Promise<number | null> {
  const circle = await getSharedCircle(sharedCircleId);
  if (!circle) return null;
  const identity = await getOrCreateParticipantIdentity();
  if (!identity) return null;
  let circleKey: Uint8Array;
  try {
    circleKey = fromBase64(circle.circleKey);
  } catch {
    return null;
  }
  const op = buildContributionOp(sharedCircleId, change, circleKey, {
    participantId: identity.participantId,
    secretKey: identity.secretKey,
  });
  const result = await postOps(sharedCircleId, op);
  return result?.seq ?? null;
}

/**
 * Publish a local eviction change (removing — or restoring — a contribution
 * contributed by someone else). Same best-effort contract as
 * {@link publishContributionChange}: the assigned `seq` on success, else `null`,
 * which is what makes the outbox hold the entry and retry.
 */
export async function publishEvictionChange(
  sharedCircleId: string,
  change: LocalEvictionChange,
): Promise<number | null> {
  const circle = await getSharedCircle(sharedCircleId);
  if (!circle) return null;
  const identity = await getOrCreateParticipantIdentity();
  if (!identity) return null;
  let circleKey: Uint8Array;
  try {
    circleKey = fromBase64(circle.circleKey);
  } catch {
    return null;
  }
  const op = buildEvictionOp(sharedCircleId, change, circleKey, {
    participantId: identity.participantId,
    secretKey: identity.secretKey,
  });
  const result = await postOps(sharedCircleId, op);
  return result?.seq ?? null;
}

/**
 * Throttled, best-effort foreground pull for a single circle: refresh the member
 * roster, fetch ops after the local `opCursor`, verify each signature against
 * the member pubkeys, decrypt with the circle key, apply under LWW, and advance
 * the cursor as far as is safe. Silently no-ops when the circle/identity/keys
 * are missing. NEVER throws — like `pullInfoRequestAnswers`.
 *
 * Returns the number of ops applied (0 when nothing was due/available), so a
 * caller/test can assert progress. A replay (see the backfill rewind below)
 * legitimately reports 0: every op loses its own LWW comparison.
 */
export async function pullAndApply(sharedCircleId: string): Promise<number> {
  if (inFlight.has(sharedCircleId)) return 0;
  inFlight.add(sharedCircleId);
  try {
    if (!shouldPull(lastPullAt.get(sharedCircleId), Date.now())) return 0;
    // Advance the throttle cursor up front so an overlapping foreground doesn't
    // re-poll within the window even if this run is slow. In-memory only — see
    // `lastPullAt`: this used to be a `settings` row, and writing it was the
    // per-foreground churn that withheld the sync digest probe.
    lastPullAt.set(sharedCircleId, Date.now());

    const circle = await getSharedCircle(sharedCircleId);
    if (!circle) return 0;
    const identity = await getOrCreateParticipantIdentity();
    if (!identity) return 0;

    let circleKey: Uint8Array;
    try {
      circleKey = fromBase64(circle.circleKey);
    } catch {
      return 0;
    }

    // The relay client builds the exact read parts (with a fresh timestamp) and
    // signs them via this injected signer, keeping all canonicalization in
    // relay-client.ts.
    const signer: RequestSigner = {
      participantId: identity.participantId,
      sign: (message) => signMessage(message, identity.secretKey),
    };

    // ROSTER FIRST, ops second. An op is only admitted if its signer is in the
    // roster, so pulling ops against a stale roster is what silently dropped a
    // late-joining member's every contribution. Sequential (not parallel with
    // the ops read) precisely so the backfill below can rewind the cursor BEFORE
    // we choose a `since` — on a reset pass a parallel ops read would have to be
    // thrown away and re-issued.
    const roster = await refreshRoster(sharedCircleId, signer, Date.now());

    // BACKFILL: meeting a member for the first time means this device may have
    // already pulled — and silently rejected as `unknown-member` — everything
    // they ever contributed, with the cursor advanced past it. Rewind to 0 so
    // their history is re-fetched. Safe to replay: ops are idempotent under LWW
    // (an identical `updatedAt` loses to the existing row, so a replay writes
    // nothing and reports 0 applied) and tombstones are ordinary ops, so a
    // withdrawn contact stays withdrawn. Self-limiting — the member is upserted
    // by the refresh above, so the next pass discovers nobody and never rewinds
    // again. This is what repairs a circle that has been running with the
    // one-way bug, with no marker to maintain and no user action.
    if (roster.discovered.length > 0) await setOpCursor(sharedCircleId, 0);

    const since = await getOpCursor(sharedCircleId);
    const pulled = await getOps(sharedCircleId, since, signer);
    if (!pulled) return 0;

    let applied = 0;
    // Seq of the first op we could not resolve YET (a stale-roster
    // `unknown-member`). The cursor may not pass it, or that op is lost for good.
    let deferredFrom: number | null = null;
    for (const op of pulled.ops) {
      const result = verifyAndDecodeOp(sharedCircleId, op, circleKey, roster.members);
      if (!result.ok) {
        // Permanent rejections (bad sig, wrong owner, undecryptable, or an
        // unknown member confirmed absent by an authoritative roster) are
        // skipped AND passed over, so a hostile/corrupt op can never stall the
        // log. A transient one holds the cursor instead — see
        // `isTransientRejection`.
        if (isTransientRejection(result.reason, roster.authoritative) && deferredFrom === null) {
          deferredFrom = op.seq;
        }
        continue;
      }
      // Ops AFTER a deferred one are still applied — they are independent, and
      // LWW orders contributions by `updatedAt`, not by seq. They will simply be
      // re-fetched (and re-applied as no-ops) until the held op resolves.
      if (await applyDecodedOp(sharedCircleId, result.decoded)) applied += 1;
    }

    // Advance the op cursor so the next pull only fetches new ops. Normally that
    // is the relay's high-water mark, even when every op was SKIPPED (those seqs
    // are permanently rejected and re-fetching them wastes work).
    //
    // BUT `GET /ops` is PAGED (the relay caps a response at 500 ops), so on a
    // backlog bigger than one page the last op we received sits BELOW `latest`.
    // Jumping the cursor to `latest` there would skip every op in the gap
    // FOREVER — a peer's contributions silently missing from the pool with no
    // error anywhere. Cap the advance at the highest seq actually received (ops
    // arrive `ORDER BY seq ASC`) so the next pull resumes exactly where this one
    // stopped. An empty page still advances to `latest`: there is no gap to
    // resume into (e.g. a revoked member's ops were deleted server-side). This
    // is also what lets the backfill rewind above drain a long history safely:
    // one page per pull, never skipping the tail.
    const lastSeq = pulled.ops.length > 0 ? pulled.ops[pulled.ops.length - 1].seq : 0;
    let nextCursor = pulled.ops.length > 0 ? Math.min(lastSeq, pulled.latest) : pulled.latest;
    // …and never past an op we still owe a retry. When the very first op of the
    // page is the deferred one this lands back on `since`, so nothing is written
    // and the cursor genuinely stays put.
    if (deferredFrom !== null) nextCursor = Math.min(nextCursor, deferredFrom - 1);
    if (nextCursor > since) await setOpCursor(sharedCircleId, nextCursor);
    // A pull that actually WROTE a contribution changed local state the same way
    // a local contribute/withdraw does — so bump the store version to invalidate
    // the version-reactive derived views (useSharedCircleRosters +
    // useSharedCircleIndicators). Without this, a contribution landed by a
    // background/foreground relay pull (e.g. a peer's add, or this device
    // re-materializing its own contribution after a full-DB hydrate wiped the
    // relay-only table) doesn't render on the circles board until some UNRELATED
    // action bumps the version — the reported "friend added to a shared circle
    // only appears after I move an unrelated contact". Bump once per batch (not
    // per op), and only when something was applied, so a no-op pull stays silent.
    if (applied > 0) bumpVersion();
    return applied;
  } catch {
    // Best-effort background work — never surface an error.
    return 0;
  } finally {
    inFlight.delete(sharedCircleId);
  }
}
