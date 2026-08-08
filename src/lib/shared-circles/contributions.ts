/**
 * Local-write half of the SHARED (pooled) circles contribution flow: turn an
 * explicit per-field CONSENT selection into a minimal contribution payload
 * (data minimization — only consented fields ever leave the device), write it
 * to the local `shared_circle_contributions` store, and publish it as a signed
 * + encrypted op via the Phase 0 sync layer.
 *
 * Privacy is the whole point of the pure {@link buildConsentedContribution}
 * step: a field the user did NOT explicitly select is emitted as `null` and
 * therefore never encrypted into the op — the relay and other members can never
 * receive PII the contributor didn't consent to share. Name is the one
 * mandatory field (a contribution has to identify someone); with no name the
 * contact is simply not contributed.
 *
 * This is a SEPARATE data path — it never touches `db-merge.ts` /
 * `sync-devices.ts`.
 */

import {
  enqueueSharedCircleOp,
  getSharedCircle,
  getSharedCircleContribution,
  listLiveSharedCircleMappingTargets,
  listLiveSharedContributions,
  listSharedCircleRegistryIds,
  sharedContributionRowId,
  upsertSharedCircleContribution,
} from '@/data/shared-circles';
import { bumpVersion } from '@/data/store';
import { getOrCreateParticipantIdentity } from '@/lib/shared-circles/crypto';
import { flushPendingOps } from '@/lib/shared-circles/outbox';
import type { LocalContributionChange } from '@/lib/shared-circles/sync';

/** Which fields of a contact the contributor has explicitly agreed to share. */
export type ContributionConsent = {
  /** Name is the minimum a contribution needs; unchecking it means "don't share this contact". */
  name: boolean;
  phone: boolean;
  email: boolean;
  note: boolean;
};

/** The local contact fields a consent selection draws from (a subset of `Person`). */
export type ConsentSource = {
  /** the contributor's OWN local id for this contact (namespaced on upload) */
  localContribId: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  note?: string | null;
  /**
   * Inline `data:` avatar thumbnail to share so the recipient sees a real face,
   * not just initials. Only ever an inline image (a device-independent
   * self-contained thumbnail — see `shareableAvatarThumb`); a device-local file
   * reference is resolved to `null` upstream. Carried ALONGSIDE name/phone/email/
   * note — it is part of the contact's identity — and, like every other field,
   * NEVER conversations or touchpoints (those are never part of a contribution).
   */
  photoThumb?: string | null;
};

/** A consent selection with nothing shared by default — the safe starting point. */
export const EMPTY_CONSENT: ContributionConsent = {
  name: false,
  phone: false,
  email: false,
  note: false,
};

/**
 * A consent selection that shares EVERYTHING — name, phone, email AND note. Used
 * wherever the product model is "share all information": sharing a whole circle
 * as a pool and auto-joining a contact that enters a shared circle. There is no
 * per-field opt-out on these paths — the user opted into sharing the entire
 * circle, so every field of every contributed contact is included.
 */
export const FULL_CONSENT: ContributionConsent = {
  name: true,
  phone: true,
  email: true,
  note: true,
};

/**
 * PURE: project a contact through a consent selection into a
 * {@link LocalContributionChange}, INCLUDING only the fields the user selected.
 * A non-selected (or empty) field becomes `null` so it is never encoded into
 * the op. Returns `null` when the contact can't be contributed at all — no name
 * consent, or an empty name — so the caller simply skips it.
 *
 * `updatedAt` is stamped from `now` so last-writer-wins convergence orders this
 * write against any prior/peer op for the same contribution.
 */
export function buildConsentedContribution(
  source: ConsentSource,
  consent: ContributionConsent,
  now: number,
): LocalContributionChange | null {
  const name = source.name?.trim() ?? '';
  if (!consent.name || name.length === 0) return null;
  const pick = (allowed: boolean, value: string | null | undefined): string | null => {
    if (!allowed) return null;
    const trimmed = (value ?? '').trim();
    return trimmed.length > 0 ? trimmed : null;
  };
  return {
    localContribId: source.localContribId,
    name,
    phone: pick(consent.phone, source.phone),
    email: pick(consent.email, source.email),
    note: pick(consent.note, source.note),
    // The avatar rides with the contact's identity (like the name), not behind a
    // per-field consent flag — the whole-circle share model shares ALL info. It
    // is always an inline `data:` image or null (resolved upstream); an empty
    // string collapses to null so a "no photo" row never emits one.
    photoThumb: source.photoThumb?.trim() || null,
    updatedAt: now,
    deleted: false,
  };
}

/** How a caller of {@link saveSharedContribution} wants the write treated. */
export type SaveContributionOptions = {
  /**
   * TRUE when the user DELIBERATELY put this contact into the pool — dragging
   * them onto a shared column, toggling the circle on in their profile, or
   * picking them on the Share screen. It is what stamps `reAddedAt`, which is in
   * turn what lets the add out-rank a peer's earlier EVICTION of the same
   * contribution (see `evictions.ts`).
   *
   * Defaults to FALSE, so a write that merely propagates changed FIELDS is not
   * mistaken for a re-add and cannot silently undo somebody's removal. That
   * default is deliberately the conservative one: a missed stamp leaves a
   * contact out of the pool until its author re-adds them, whereas a spurious
   * one cancels a removal nobody asked to cancel.
   */
  deliberateAdd?: boolean;
};

/**
 * PURE: the `reAddedAt` stamp a contribution write should carry — the field that
 * lets an author's DELIBERATE re-add out-rank a peer's earlier eviction.
 *
 * "A re-add clears a removal, a plain edit does not" is a statement about
 * INTENT, and intent is not recoverable from the row: an edit of an evicted
 * contact and a re-add of one produce the identical diff. So it comes from the
 * caller, and everything else preserves whatever stamp was already there.
 *
 * An explicit `change.reAddedAt` always wins — the sync/replay paths carry the
 * author's ORIGINAL stamp, and recomputing it would re-date their decision.
 */
export function resolveReAddStamp(
  existing: { reAddedAt?: number | null } | null,
  change: LocalContributionChange,
  deliberateAdd: boolean,
): number | null {
  if (change.reAddedAt !== undefined) return change.reAddedAt;
  const previous = existing?.reAddedAt ?? null;
  // A withdraw is the opposite of a re-add and must never stamp one, whatever
  // the caller claims — otherwise the author's own tombstone would out-rank a
  // peer's eviction and un-hide the contact on the way out.
  if (change.deleted) return previous;
  return deliberateAdd ? change.updatedAt : previous;
}

/**
 * Persist a contribution locally (circle-scoped
 * `<sharedCircleId>:<participantId>:<localContribId>`) and publish it as a
 * signed + encrypted op. Best-effort: returns `false` (no write) when there is
 * no device identity (no database / web export). The local row is written FIRST
 * so the pooled display reflects the contribution immediately even if the relay
 * push is dormant/offline.
 *
 * DELIVERY IS DURABLE, not fire-and-forget. The write is ENQUEUED into the
 * relay outbox before the publish is attempted, so a push that fails (dormant
 * relay, offline, crashed mid-flight) is retried on the existing 60s scheduler
 * tick and on every app foreground until the relay actually ACKs it — see
 * `flushPendingOps` in `outbox.ts`. This comment used to claim "the sync loop
 * will (re)publish convergence-safely" when no such loop existed; the flush is
 * what finally makes that true. Re-publishing is convergence-safe because the
 * flush sends the CURRENT row and peers resolve by last-writer-wins on
 * `updatedAt`, so a late send can never undo something newer.
 *
 * The circle-scoped id lets the SAME person be contributed to many shared
 * circles as distinct rows (Case B); the WIRE op identity is unchanged
 * (`<participantId>:<localContribId>`, resolved per-circle by route).
 */
export async function saveSharedContribution(
  sharedCircleId: string,
  change: LocalContributionChange,
  options: SaveContributionOptions = {},
): Promise<boolean> {
  const identity = await getOrCreateParticipantIdentity();
  if (!identity) return false;
  // ORPHAN GUARD: a LIVE contribution is only ever syncable when a local
  // `shared_circles` registry row exists for this circle — that row holds the
  // circle key + membership that `publishContributionChange` (and `pullAndApply`)
  // need. The `shared_circle_for:<localKey>` mapping that makes the board treat a
  // column as "shared" rides the device-sync snapshot, but the relay-only
  // `shared_circles`/`shared_circle_members` registry is DELIBERATELY excluded
  // from it, and a full-DB phone→desktop hydrate recreates those tables EMPTY. So
  // the mapping can outlive the registry, and every drag / auto-contribute /
  // profile-toggle into that column would otherwise mint a local row that can
  // never leave the device (`getSharedCircle` → null inside publish), showing in
  // the pool yet never reaching a peer. Refuse to create such an orphan. A
  // tombstone (withdraw) is still allowed through so an EXISTING orphan card can
  // be cleared even after the registry is gone.
  if (!change.deleted) {
    const circle = await getSharedCircle(sharedCircleId);
    if (!circle) return false;
  }
  const wireId = `${identity.participantId}:${change.localContribId}`;
  const id = sharedContributionRowId(sharedCircleId, wireId);
  const existing = await getSharedCircleContribution(sharedCircleId, wireId);
  const reAddedAt = resolveReAddStamp(existing, change, options.deliberateAdd === true);
  await upsertSharedCircleContribution({
    id,
    sharedCircleId,
    contributorId: identity.participantId,
    name: change.name,
    phone: change.phone ?? null,
    email: change.email ?? null,
    note: change.note ?? null,
    // Persist the shared avatar locally too so the contributor's own pooled card
    // shows the face immediately and a re-publish carries it (peers store it via
    // `applyDecodedOp`). Only ever the inline `data:` thumbnail (or null).
    photoThumb: change.photoThumb ?? null,
    updatedAt: change.updatedAt,
    deleted: change.deleted ? 1 : 0,
    contributorLocalPersonId: change.localContribId,
    reAddedAt,
  });
  // Bump the store version the instant the LOCAL row lands (before the async
  // relay push) so every version-reactive subscriber — the board, the per-column
  // "Shared with …" indicator, the per-person profile chips and the pooled
  // shared-circle view — re-renders immediately. On native an `expo-sqlite`
  // change listener would bump too, but the web/desktop (sql.js) build has no
  // such listener, so this explicit bump is what makes a shared add/withdraw
  // reflect without a manual refresh. It is the single shared refresh trigger for
  // BOTH the board drag path and the profile "Shared circles" toggle.
  bumpVersion();
  // DURABILITY BEFORE DELIVERY: record that this row owes the relay a publish
  // BEFORE trying to send it, so a push that never happens (dormant relay,
  // offline, killed mid-flight) is still owed and still retried. The flush then
  // attempts the send immediately, so the online path is as prompt as the old
  // direct `publishContributionChange` call — it just no longer forgets.
  await enqueueSharedCircleOp({
    sharedCircleId,
    kind: 'contribution',
    subjectId: id,
    updatedAt: change.updatedAt,
  });
  await flushPendingOps(sharedCircleId);
  return true;
}

/**
 * WITHDRAW a contribution: tombstone the contributor's own local row
 * (`deleted = 1`) and publish the tombstone op so it is removed from every
 * other member (a delete converges like any other write under LWW). No-op
 * (returns `false`) when there is no identity or the contribution is unknown.
 * The stamped `updatedAt = now` guarantees the tombstone wins over the prior
 * live write.
 */
export async function withdrawSharedContribution(
  sharedCircleId: string,
  localContribId: string,
  now: number = Date.now(),
): Promise<boolean> {
  const identity = await getOrCreateParticipantIdentity();
  if (!identity) return false;
  const existing = await getSharedCircleContribution(
    sharedCircleId,
    `${identity.participantId}:${localContribId}`,
  );
  const change: LocalContributionChange = {
    localContribId,
    // Keep the last-known name on the tombstone (the op payload requires one);
    // its content no longer matters once `deleted` hides the row everywhere.
    name: existing?.name ?? '',
    phone: null,
    email: null,
    note: null,
    updatedAt: now,
    deleted: true,
  };
  await saveSharedContribution(sharedCircleId, change);
  return true;
}

/**
 * HEAL: tombstone ORPHANED pooled contributions — `shared_circle_contributions` rows whose
 * `shared_circle_id`:
 *   (a) has NO local `shared_circles` registry row (raw registry, incl. tombstoned rows), AND
 *   (b) is NOT the current `shared_circle_for:<k>` mapping target of any NON-deleted local circle, AND
 *   (c) is not already tombstoned (`deleted = 1`).
 * Such a row can never render and can never be adopted (no registry, not a live mapping target), yet it
 * lingers in the pool forever — e.g. contributions left under a DEAD original circle id after the local
 * circle's `shared_circle_for` mapping was repointed to a re-created circle's new id, so the old id has
 * no registry anywhere (not on this device, a peer, the relay, or any backup).
 *
 * ORDERING GUARANTEE: run this AFTER auto-join registry adoption (see `applyMergedSnapshot`, which calls
 * it once `mergeSharedCircles`/`mergeSharedCircleMembers` have upserted the peer's registry). A circle
 * that WILL be adopted from a peer already holds a `shared_circles` row by the time this runs, so it
 * fails gate (a) and is NEVER pruned. The gate is deliberately conservative: it prunes ONLY an id with
 * no local registry AND no live mapping target, so even a mis-ordered call errs toward NOT pruning.
 *
 * TOMBSTONE, NOT DELETE (why this converges): a raw `DELETE` would let a peer's still-live copy re-add
 * the row on the next full-DB sync (the exact "contributions reappear" the row-level preservation in
 * `4eda813`/`0e46d6c` guards against). Instead we UPSERT `deleted = 1` + a FRESH `updated_at = now` via
 * the SAME writer `saveSharedContribution` uses ({@link upsertSharedCircleContribution}), so the
 * tombstone WINS by last-writer-wins in the contribution-preservation union and propagates to the peer
 * (and never revives on a later hydrate). Preserves each row's own `id` + `contributorId` — this is not
 * a new contribution, just a withdrawal of an existing orphan — and clears PII the tombstone no longer
 * needs (mirroring {@link withdrawSharedContribution}). Publishes NO relay op: an orphan has no registry
 * → no key, so there is nothing to publish; the device-sync full-DB LWW path is what carries it.
 *
 * All DB reads go through the `@/data/shared-circles` repository accessors (NOT a direct `@/data/db`
 * import) so this stays on the same layering as the rest of the module and tests can mock the data
 * layer cleanly. Idempotent + DB-guarded: already-tombstoned rows are skipped (gate c), so a re-run
 * tombstones nothing and returns 0; a no-op with no database. Returns the number of rows tombstoned.
 * Integrates with the `92edcca` ghost-mapping heal (that one tears down a DELETED circle's whole
 * registry; this one clears contributions whose id has NO registry at all) and the `34ec337`/`4878f3b`
 * auto-join adoption.
 */
export async function pruneOrphanedSharedContributions(now: number = Date.now()): Promise<number> {
  // (a) ids with a registry row (incl. tombstoned) — never orphaned. This is also every circle just
  // adopted via auto-join, which is why running after registry adoption is safe.
  // (b) ids that are the current mapping target of a NON-deleted local circle — a genuinely shared
  // column whose registry simply hasn't materialized here yet ("Not on this device yet"), NOT an orphan.
  const [registryIds, liveMappingTargets, liveContributions] = await Promise.all([
    listSharedCircleRegistryIds(),
    listLiveSharedCircleMappingTargets(),
    listLiveSharedContributions(),
  ]);
  const protectedIds = new Set<string>([...registryIds, ...liveMappingTargets]);

  // (c) LIVE contribution rows under an id in neither set → orphaned. Already-tombstoned rows are
  // excluded by the accessor, so a re-run finds nothing.
  const orphans = liveContributions.filter((row) => !protectedIds.has(row.sharedCircleId));
  if (orphans.length === 0) return 0;

  for (const row of orphans) {
    // Withdraw the orphan through the SAME local writer saveSharedContribution uses: deleted = 1 +
    // updated_at = now, keyed by the row's OWN id/contributorId. Rides the row-level LWW preservation.
    await upsertSharedCircleContribution({
      id: row.id,
      sharedCircleId: row.sharedCircleId,
      contributorId: row.contributorId,
      // A tombstone still carries a name (as withdrawSharedContribution keeps one); its content no
      // longer matters once `deleted` hides the row everywhere. Every other field is cleared.
      name: row.name,
      phone: null,
      email: null,
      note: null,
      photoThumb: null,
      updatedAt: now,
      deleted: 1,
      contributorLocalPersonId: row.contributorLocalPersonId ?? null,
      // Preserve the author's re-add stamp: this heal is bookkeeping, not a
      // statement about whether they ever deliberately re-added the contact.
      reAddedAt: row.reAddedAt ?? null,
    });
  }
  // Refresh version-reactive subscribers (the pool/board) now the orphans are gone.
  bumpVersion();
  return orphans.length;
}
