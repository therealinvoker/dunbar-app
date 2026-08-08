/**
 * DURABLE DELIVERY for the SHARED (pooled) circles op log — the retry half of
 * "a change you make offline still reaches everyone".
 *
 * THE GAP THIS CLOSES: a local add / edit / withdraw writes its own row, bumps
 * the store version so the UI reflects it instantly, and then calls
 * `publishContributionChange`. That publish is best-effort and returns `null`
 * whenever the relay is dormant or unreachable. Nothing recorded the failure and
 * nothing ever retried — the scheduler and `pullAndApply` ONLY PULL — so a
 * withdraw made offline was applied locally and never reached a single peer,
 * indefinitely, while the confirmation copy promised it had reached everyone.
 *
 * THE MECHANISM: every local write ENQUEUES its subject into
 * `shared_circle_outbox` (see the table's own doc comment for why an outbox
 * rather than a `published_at` column) and then attempts an immediate flush. A
 * flush that fails leaves the entry in place; the existing 60s scheduler tick —
 * which also carries the app-foreground pass — retries it. Retries are
 * INDEFINITE and uncapped: an op is a few hundred bytes and the alternative is
 * permanent, silent divergence.
 *
 * WHAT MAKES A DELAYED SEND SAFE: the flush re-reads the CURRENT row at send
 * time and publishes THAT, and convergence is last-writer-wins on `updatedAt`
 * with a strict `>` (see `resolveContributionWrite`). So an op that finally
 * lands an hour late carries the author's latest state, and even a stale one
 * loses to anything newer the same author has done since — it can never reach
 * back and remove a contact they have already re-added. Ordering is by
 * `updatedAt`, never by relay seq, so a late append is harmless.
 *
 * The queue is op-kind generic: an entry names a `kind` + the local row id of its
 * subject, so EVICTIONS (see `evictions.ts`) ride the identical retry path
 * without a second mechanism.
 *
 * This is a SEPARATE data path — it never touches `db-merge.ts` /
 * `sync-devices.ts`, and it never publishes a row this device does not own.
 */

import {
  clearSharedCircleOutboxEntry,
  dropSharedCircleOutboxEntry,
  getSharedCircleContributionByRowId,
  getSharedCircleEvictionByRowId,
  getSharedCircle,
  listSharedCircleOutbox,
  localContribIdOf,
} from '@/data/shared-circles';
import type { SharedCircleOutboxRow } from '@/data/schema';
import { getOrCreateParticipantIdentity } from '@/lib/shared-circles/crypto';
import {
  type LocalContributionChange,
  type LocalEvictionChange,
  publishContributionChange,
  publishEvictionChange,
} from '@/lib/shared-circles/sync';

/**
 * What one publish attempt concluded.
 *
 * The `unpublishable` / `deferred` split is the same discipline
 * `isTransientRejection` applies on the receive side, and it is what stops a
 * dead entry from wedging the queue: an op whose subject row or circle registry
 * is gone can never become sendable, so it is DROPPED, while a transport
 * failure holds its entry and stops the pass.
 */
type PublishOutcome = 'sent' | 'unpublishable' | 'deferred';

/**
 * Publish ONE outbox entry. Re-reads the subject at send time so the op always
 * carries the latest local state (which is what coalesces several offline edits
 * into one send). Never throws.
 */
async function publishOutboxEntry(entry: SharedCircleOutboxRow): Promise<PublishOutcome> {
  // A circle with no local registry row has no content key to encrypt under, so
  // nothing queued against it can EVER be published — the same reasoning as
  // `saveSharedContribution`'s orphan guard, applied to a queue that must drain.
  const circle = await getSharedCircle(entry.sharedCircleId);
  if (!circle) return 'unpublishable';

  const identity = await getOrCreateParticipantIdentity();
  // No identity is a device-wide condition, not a property of this entry: keep
  // it queued and try again once there is one.
  if (!identity) return 'deferred';

  if (entry.kind === 'contribution') {
    const row = await getSharedCircleContributionByRowId(entry.subjectId);
    if (!row) return 'unpublishable';
    // Defensive: the outbox only ever holds this device's OWN writes, and
    // re-publishing a peer's row under our signature is exactly what the
    // ownership invariant forbids. Drop rather than send.
    if (row.contributorId !== identity.participantId) return 'unpublishable';
    const change: LocalContributionChange = {
      localContribId: row.contributorLocalPersonId ?? localContribIdOf(row.id),
      name: row.name,
      phone: row.phone,
      email: row.email,
      note: row.note,
      photoThumb: row.photoThumb,
      updatedAt: row.updatedAt,
      deleted: row.deleted === 1,
      reAddedAt: row.reAddedAt,
    };
    const seq = await publishContributionChange(entry.sharedCircleId, change);
    // A REAL ack, not a bare 2xx: `postOps` only resolves to a number when the
    // relay returned the monotonic `seq` it assigned the appended op.
    if (seq === null) return 'deferred';
    await clearSharedCircleOutboxEntry(entry.id, change.updatedAt);
    return 'sent';
  }

  if (entry.kind === 'eviction') {
    const row = await getSharedCircleEvictionByRowId(entry.subjectId);
    if (!row) return 'unpublishable';
    if (row.contributorId !== identity.participantId) return 'unpublishable';
    const change: LocalEvictionChange = {
      localEvictionId: localContribIdOf(row.id),
      targetContributionId: row.targetContributionId,
      updatedAt: row.updatedAt,
      revoked: row.revoked === 1,
    };
    const seq = await publishEvictionChange(entry.sharedCircleId, change);
    if (seq === null) return 'deferred';
    await clearSharedCircleOutboxEntry(entry.id, change.updatedAt);
    return 'sent';
  }

  return 'unpublishable';
}

/**
 * Publish every op this device still owes the relay for one circle.
 *
 * STOPS AT THE FIRST TRANSPORT FAILURE rather than grinding through the rest: a
 * `deferred` outcome means the relay is dormant or unreachable, which is a
 * property of the connection, not of the entry — so the remaining entries would
 * fail identically, and firing them all would turn one offline circle into N
 * timed-out requests per tick. They stay queued and drain on the next pass, in
 * enqueue order. An entry that can never be published is dropped instead, so it
 * cannot wedge the queue behind it.
 *
 * Best-effort throughout: never throws, and a no-op (one indexed read) when the
 * outbox is empty, which is the steady state. Returns the number of ops actually
 * acknowledged, so a caller/test can assert progress.
 */
export async function flushPendingOps(sharedCircleId: string): Promise<number> {
  try {
    const pending = await listSharedCircleOutbox(sharedCircleId);
    if (pending.length === 0) return 0;
    let sent = 0;
    for (const entry of pending) {
      const outcome = await publishOutboxEntry(entry);
      if (outcome === 'deferred') break;
      if (outcome === 'unpublishable') {
        await dropSharedCircleOutboxEntry(entry.id);
        continue;
      }
      sent += 1;
    }
    return sent;
  } catch {
    // Best-effort background work — a failed flush is simply retried next tick.
    return 0;
  }
}
