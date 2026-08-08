/**
 * EVICTIONS — removing a pooled contact that SOMEONE ELSE contributed.
 *
 * Shared circles are a pool anyone can add to, so anyone must be able to take
 * something back out; a stale or unwanted contact contributed by a peer was
 * previously unremovable by anybody but its author. The obvious implementation —
 * let B tombstone A's contribution — would require relaxing the one invariant
 * the whole feature rests on ("only a contribution's own author may mutate it",
 * enforced by the `contributor-mismatch` check in `verifyAndDecodeOp`). So it is
 * NOT what happens here.
 *
 * Instead an eviction is B's OWN row, in B's OWN id namespace
 * (`<B-participantId>:<uuid>`), that merely NAMES the contribution it hides in
 * `targetContributionId`. Consequences worth stating out loud:
 *
 *  - the ownership check passes with no exception carved out for evictions, and
 *    a forged one (B signing an eviction whose id claims A's prefix) is rejected
 *    by the SAME line that rejects a forged contribution;
 *  - A's contribution row is never written, and A's local `people` row — which
 *    this module, like the rest of `shared-circles/`, cannot even reach — is
 *    never involved. Removing a peer's contact from the pool does not delete
 *    anyone's contact;
 *  - the relay needs no change: it verifies B's signature against B's registered
 *    key and cannot read the payload at all;
 *  - evictions converge under the same last-writer-wins rule as contributions,
 *    and are reversible — a `revoked = 1` eviction un-hides its target.
 *
 * Visibility is therefore a SUBTRACTION applied at read time, never a mutation:
 * a contribution is in the pool iff its author has not withdrawn it AND no live
 * eviction targets it. {@link isContributionEvicted} is that second half, and
 * every surface that lists pooled contributions must apply it.
 */

import {
  enqueueSharedCircleOp,
  getSharedCircle,
  getSharedCircleContribution,
  listSharedCircleEvictions,
  upsertSharedCircleEviction,
  sharedContributionRowId,
} from '@/data/shared-circles';
import type { SharedCircleEvictionRow } from '@/data/schema';
import { bumpVersion } from '@/data/store';
import { getOrCreateParticipantIdentity } from '@/lib/shared-circles/crypto';
import { flushPendingOps } from '@/lib/shared-circles/outbox';

/** The eviction fields the visibility rule reads. Structural, so rows and op payloads both fit. */
export type EvictionFacts = {
  contributorId: string;
  targetContributionId: string;
  updatedAt: number;
  /** 0 = the removal stands, 1 = taken back. */
  revoked: number;
};

/** The contribution fields the visibility rule reads. */
export type EvictableContribution = {
  /** WIRE id `<authorParticipantId>:<localContribId>` — what an eviction targets. */
  wireId: string;
  /** When the author last DELIBERATELY (re-)added this contact, or null/undefined. */
  reAddedAt?: number | null;
};

/**
 * PURE: group evictions by the contribution they target, so a screen listing a
 * whole pool does one pass over the eviction table instead of a scan per card.
 */
export function buildEvictionIndex(
  evictions: readonly EvictionFacts[],
): Map<string, EvictionFacts[]> {
  const byTarget = new Map<string, EvictionFacts[]>();
  for (const eviction of evictions) {
    const bucket = byTarget.get(eviction.targetContributionId);
    if (bucket) bucket.push(eviction);
    else byTarget.set(eviction.targetContributionId, [eviction]);
  }
  return byTarget;
}

/**
 * PURE: is this contribution currently hidden from the pool by an eviction?
 *
 * An eviction hides its target when it is not revoked AND it is NEWER than the
 * author's last deliberate re-add. That second clause is the RESURRECTION RULE,
 * and it exists because contribution ids are deterministic
 * (`<author>:<personId>`): without it, one eviction would permanently bar the
 * author from ever contributing that person again — a griefing vector the
 * moment any member can evict. So a deliberate re-add out-ranks an earlier
 * removal, while a plain EDIT does not (an edit leaves `reAddedAt` alone, so the
 * eviction still out-ranks it and the contact stays out of the pool). `null`
 * means "never re-added", which is how every row written before this rule
 * existed behaves.
 *
 * ANY member's live eviction is enough to hide the contact — removal is not a
 * vote — and correspondingly one member revoking theirs does not override
 * another's.
 */
export function isContributionEvicted(
  contribution: EvictableContribution,
  evictions: readonly EvictionFacts[] | undefined,
): boolean {
  if (!evictions || evictions.length === 0) return false;
  const reAddedAt = contribution.reAddedAt ?? 0;
  return evictions.some(
    (eviction) =>
      eviction.targetContributionId === contribution.wireId &&
      eviction.revoked === 0 &&
      eviction.updatedAt > reAddedAt,
  );
}

/**
 * PURE: the most recent eviction ever recorded against a contribution, live or
 * not — what the UI needs to say "this contact was removed from the pool by
 * someone, and is back because its contributor re-added it" instead of silently
 * resurrecting it. Returns `null` when the contact has never been removed.
 */
export function latestEvictionFor(
  contribution: EvictableContribution,
  evictions: readonly EvictionFacts[] | undefined,
): EvictionFacts | null {
  if (!evictions) return null;
  let latest: EvictionFacts | null = null;
  for (const eviction of evictions) {
    if (eviction.targetContributionId !== contribution.wireId) continue;
    if (!latest || eviction.updatedAt > latest.updatedAt) latest = eviction;
  }
  return latest;
}

/** PURE: mint the local (un-namespaced) id for a fresh eviction. */
export function newLocalEvictionId(now: number = Date.now()): string {
  return `ev_${now}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * PURE: the wire id of the eviction THIS participant already has against a
 * target, if any. Re-using it is what keeps an evict → un-evict → evict cycle to
 * ONE row (and one converging op stream) instead of minting a new eviction each
 * time, which would leave the earlier live rows hiding the contact forever.
 */
export function findOwnEviction(
  evictions: readonly SharedCircleEvictionRow[],
  participantId: string,
  targetContributionId: string,
): SharedCircleEvictionRow | null {
  return (
    evictions.find(
      (eviction) =>
        eviction.contributorId === participantId &&
        eviction.targetContributionId === targetContributionId,
    ) ?? null
  );
}

/**
 * Remove (`revoked = false`) or restore (`revoked = true`) a pooled contribution
 * contributed by ANOTHER member, by writing this participant's own eviction row
 * and publishing it durably.
 *
 * Returns `false` without writing when there is no device identity or the circle
 * is not in the local registry (no content key → the op could never be
 * published, and a local-only hide that no peer ever learns about is exactly the
 * silent divergence Part 1 set out to remove).
 *
 * The local row is written FIRST so the pool updates immediately, then the op is
 * ENQUEUED and flushed — so an eviction made offline is retried on the ordinary
 * scheduler tick like any other op, rather than being quietly lost.
 */
async function writeEviction(
  sharedCircleId: string,
  targetContributionId: string,
  revoked: boolean,
  now: number = Date.now(),
): Promise<boolean> {
  const circle = await getSharedCircle(sharedCircleId);
  if (!circle) return false;
  const identity = await getOrCreateParticipantIdentity();
  if (!identity) return false;

  const existing = await listSharedCircleEvictions(sharedCircleId);
  const own = findOwnEviction(existing, identity.participantId, targetContributionId);
  const localEvictionId = own
    ? own.id.slice(`${sharedCircleId}:${identity.participantId}:`.length)
    : newLocalEvictionId(now);
  const wireId = `${identity.participantId}:${localEvictionId}`;
  const rowId = sharedContributionRowId(sharedCircleId, wireId);

  await upsertSharedCircleEviction({
    id: rowId,
    sharedCircleId,
    contributorId: identity.participantId,
    targetContributionId,
    updatedAt: now,
    revoked: revoked ? 1 : 0,
  });
  bumpVersion();
  await enqueueSharedCircleOp({
    sharedCircleId,
    kind: 'eviction',
    subjectId: rowId,
    updatedAt: now,
  });
  await flushPendingOps(sharedCircleId);
  return true;
}

/**
 * Remove a peer's contributed contact from the shared pool. Never touches the
 * contribution row, the contributor's copy of the person, or any local `people`
 * row — see the module header.
 */
export async function evictSharedContribution(
  sharedCircleId: string,
  targetContributionId: string,
  now: number = Date.now(),
): Promise<boolean> {
  return writeEviction(sharedCircleId, targetContributionId, false, now);
}

/** Take back an eviction THIS participant made, returning the contact to the pool. */
export async function restoreEvictedContribution(
  sharedCircleId: string,
  targetContributionId: string,
  now: number = Date.now(),
): Promise<boolean> {
  return writeEviction(sharedCircleId, targetContributionId, true, now);
}

/**
 * Whether a contribution is currently hidden by an eviction, read straight from
 * the store — the convenience form of {@link isContributionEvicted} for the
 * single-contribution callers (the detail screen, the re-add check) that have no
 * pooled list to index.
 */
export async function isEvictedNow(
  sharedCircleId: string,
  wireContributionId: string,
): Promise<boolean> {
  const contribution = await getSharedCircleContribution(sharedCircleId, wireContributionId);
  const evictions = await listSharedCircleEvictions(sharedCircleId);
  return isContributionEvicted(
    { wireId: wireContributionId, reAddedAt: contribution?.reAddedAt ?? null },
    evictions,
  );
}
