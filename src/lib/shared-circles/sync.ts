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
 *
 * This is a SEPARATE data path — it never touches `db-merge.ts` /
 * `sync-devices.ts`.
 */

import {
  getOpCursor,
  getSharedCircle,
  getSharedCircleContribution,
  listSharedCircleMembers,
  setOpCursor,
  sharedContributionRowId,
  upsertSharedCircleContribution,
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
 * therefore dirtied the gate and cost the next pass a full ~17MB snapshot pull instead of a 51-byte probe.
 *
 * It was briefly addressed by CLASSIFYING the key as device-local so the change listener would ignore the
 * write (`DEVICE_LOCAL_SETTING_KEYS` in `store.ts`). That classification is a SYNCHRONOUS depth counter,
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
};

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
  };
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

export type DecodedOp = { contributorId: string; payload: ContributionOpPayload };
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
 *  4. the decoded contribution is OWNED by the signer — its id prefix equals the
 *     `contributorId` — so a member can never mutate another member's row.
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

  const payload = decryptPayload<ContributionOpPayload>(op.ciphertext, circleKey);
  if (!payload || typeof payload.id !== 'string' || typeof payload.updatedAt !== 'number') {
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
 * Apply a decoded op to the contributions store under LWW. Reads the current row
 * and upserts only when {@link resolveContributionWrite} says the incoming op is
 * newer. Returns whether a write happened. Best-effort (no throw on no-db).
 */
export async function applyDecodedOp(
  sharedCircleId: string,
  decoded: DecodedOp,
): Promise<boolean> {
  const { payload, contributorId } = decoded;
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
  });
  return true;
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
 * Throttled, best-effort foreground pull for a single circle: fetch ops after
 * the local `opCursor`, verify each signature against the member pubkeys,
 * decrypt with the circle key, apply under LWW, and advance the cursor to the
 * relay's `latest`. Silently no-ops when the circle/identity/keys are missing.
 * NEVER throws — like `pullInfoRequestAnswers`.
 *
 * Returns the number of ops applied (0 when nothing was due/available), so a
 * caller/test can assert progress.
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

    const since = await getOpCursor(sharedCircleId);
    // The relay client builds the exact read-ops parts (with a fresh timestamp)
    // and signs them via this injected signer, keeping all canonicalization in
    // relay-client.ts.
    const signer: RequestSigner = {
      participantId: identity.participantId,
      sign: (message) => signMessage(message, identity.secretKey),
    };
    const pulled = await getOps(sharedCircleId, since, signer);
    if (!pulled) return 0;

    const members = await listSharedCircleMembers(sharedCircleId);
    const relayMembers: RelayMember[] = members.map((m) => ({
      participantId: m.participantId,
      publicKey: m.publicKey,
      displayName: m.displayName,
      role: m.role,
      status: m.status,
      joinedAt: m.joinedAt,
    }));

    let applied = 0;
    for (const op of pulled.ops) {
      const result = verifyAndDecodeOp(sharedCircleId, op, circleKey, relayMembers);
      // Rejected ops (bad sig, wrong owner, undecryptable) are skipped, not
      // fatal — a hostile/corrupt op must not stall the log.
      if (!result.ok) continue;
      if (await applyDecodedOp(sharedCircleId, result.decoded)) applied += 1;
    }

    // Advance the op cursor to the relay's high-water mark so the next pull only
    // fetches new ops. Done even when every op was skipped, since those seqs are
    // permanently rejected and re-fetching them wastes work.
    if (pulled.latest > since) await setOpCursor(sharedCircleId, pulled.latest);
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
