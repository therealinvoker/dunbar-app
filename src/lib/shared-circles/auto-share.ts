/**
 * Auto-contribution glue for the SHARED (pooled) circles feature: when a contact
 * is dragged INTO a circle that is already shared, it is automatically added to
 * that pool (owner-owned, withdrawable) with ALL of its info (name, phone, email
 * AND note) — no separate "+ Add your contacts" step. Dragged OUT of a shared
 * circle, the owner's contribution is withdrawn (natural symmetry — the contact
 * is no longer in the shared circle). {@link autoContributeToSharedCircle}
 * covers non-drag entry points (e.g. creating a contact into a shared circle).
 *
 * The decision ({@link decideDragShareActions}) is a PURE function of the drag's
 * source/target circle keys and the local→shared mapping, so it is trivially
 * testable. The side effects ({@link applyDragShareActions}) reuse the exact same
 * contribution/withdraw path as the Share screen and are DB-guarded — inert (no
 * throw, no write) when there is no device identity (plain web export / no db).
 */

import { getPerson, getSetting } from '@/data/repository';
import { getSharedCircleContribution, listSharedCircleEvictions } from '@/data/shared-circles';
import { resolveShareableAvatarThumb } from '@/lib/avatar-thumbnail';
import { isContributionEvicted } from '@/lib/shared-circles/evictions';
import {
  buildConsentedContribution,
  FULL_CONSENT,
  saveSharedContribution,
  withdrawSharedContribution,
} from '@/lib/shared-circles/contributions';
import { getOrCreateParticipantIdentity } from '@/lib/shared-circles/crypto';
import { sharedCircleMapKey } from '@/lib/shared-circles/invite-link';

/** What a drag should do to the shared pool(s): contribute and/or withdraw. */
export type DragShareActions = {
  /** shared-circle id the contact should be CONTRIBUTED to (dropped INTO it). */
  contribute?: string;
  /** shared-circle id the contact should be WITHDRAWN from (dragged OUT of it). */
  withdraw?: string;
};

/**
 * Outcome of {@link applyDragShareActions}, so a caller can give accurate
 * feedback (e.g. a toast). `contributed` is true only when a NEW row was written
 * this call; `alreadyLinked` is true when the contribute was a no-op because a
 * live contribution already existed (idempotent re-add). Both are false when the
 * write was inert (no db / no device identity).
 */
export type DragShareResult = {
  contributed: boolean;
  alreadyLinked: boolean;
  withdrawn: boolean;
};

/**
 * PURE: decide the shared-pool side effects of moving a contact from `fromKey`
 * to `toKey`, given a lookup of which local circle keys map to a shared circle.
 *
 * - Dropped into a shared circle (and it wasn't already in that same pool via the
 *   source) → contribute to it.
 * - Dragged out of a shared circle into somewhere that is NOT that same pool →
 *   withdraw from it.
 * - Both endpoints the same pool (or neither shared, or a no-move) → nothing.
 *
 * Moving between two DIFFERENT shared circles yields BOTH a withdraw (from the
 * source pool) and a contribute (to the target pool).
 */
export function decideDragShareActions(params: {
  fromKey: string;
  toKey: string;
  sharedCircleIdForKey: (key: string) => string | undefined;
}): DragShareActions {
  const { fromKey, toKey, sharedCircleIdForKey } = params;
  if (fromKey === toKey) return {};
  const fromShared = sharedCircleIdForKey(fromKey);
  const toShared = sharedCircleIdForKey(toKey);
  const actions: DragShareActions = {};
  if (toShared && toShared !== fromShared) actions.contribute = toShared;
  if (fromShared && fromShared !== toShared) actions.withdraw = fromShared;
  return actions;
}

/**
 * Apply the {@link DragShareActions} for a moved contact. Best-effort and
 * DB-guarded: without a device identity (no db / web export) it writes nothing
 * and never throws, so the drag itself is unaffected. The CONTRIBUTE branch is
 * idempotent — if a LIVE contribution already exists for this contact it does
 * nothing (no duplicate op, no churned `updatedAt`).
 */
export async function applyDragShareActions(
  actions: DragShareActions,
  personId: string,
  now: number = Date.now(),
): Promise<DragShareResult> {
  const result: DragShareResult = { contributed: false, alreadyLinked: false, withdrawn: false };
  try {
    if (actions.withdraw) {
      await withdrawSharedContribution(actions.withdraw, personId, now);
      result.withdrawn = true;
    }
    if (actions.contribute) {
      const identity = await getOrCreateParticipantIdentity();
      if (!identity) return result;
      // Idempotency is scoped to THIS shared circle (Case B): the same person can
      // live in several shared circles, so a live row in one must not suppress a
      // contribute to another.
      const wireId = `${identity.participantId}:${personId}`;
      const existing = await getSharedCircleContribution(actions.contribute, wireId);
      // Idempotent: a live (non-tombstoned) contribution means it's already in
      // the pool. A withdrawn one is fine to re-contribute (the drag re-added it).
      //
      // …and so is an EVICTED one, which is why the check subtracts evictions
      // rather than reading `deleted` alone. Contribution ids are deterministic,
      // so treating an evicted row as "already linked" would let one member's
      // removal permanently bar its author from ever re-sharing that person. This
      // drag IS the deliberate re-add that clears it (see `resolveReAddStamp`).
      const evictions = await listSharedCircleEvictions(actions.contribute);
      const evicted = isContributionEvicted(
        { wireId, reAddedAt: existing?.reAddedAt ?? null },
        evictions,
      );
      if (existing && !existing.deleted && !evicted) {
        result.alreadyLinked = true;
        return result;
      }
      const person = await getPerson(personId);
      if (!person) return result;
      // Share the avatar so the recipient sees a real face. A peer only ever
      // receives inline bytes (the DB sync copies no photo FILES), so a
      // `contact-avatars/…` file ref is encoded to an inline `data:` thumbnail
      // here; an already-inline thumbnail is shared as-is; web/no-file yields null.
      const photoThumb = await resolveShareableAvatarThumb(person.photoUri, person.photoFullUri);
      const change = buildConsentedContribution(
        {
          localContribId: personId,
          name: person.name,
          phone: person.phone ?? null,
          email: person.email ?? null,
          // `contactNote` is the user-authored freeform note (Person.note is the
          // transient Today status pill); sharing the WHOLE circle shares ALL
          // info, so the note is included.
          note: person.contactNote ?? null,
          photoThumb,
        },
        FULL_CONSENT,
        now,
      );
      // A drag onto a shared column (or the profile toggle routed here) is the
      // user DELIBERATELY putting this contact in the pool, so it stamps the
      // re-add that clears any earlier eviction of the same contribution.
      if (change) {
        result.contributed = await saveSharedContribution(actions.contribute, change, {
          deliberateAdd: true,
        });
      }
    }
  } catch {
    // Best-effort: a drag must never fail because the pool write did.
  }
  return result;
}

/**
 * NON-drag auto-join: contribute a contact to the shared pool for `circleKey`
 * when (and only when) that local circle is currently shared. Used by entry
 * points that add or assign a contact to a circle WITHOUT going through the
 * board drag/swipe — e.g. creating a new contact directly into a shared circle.
 * Resolves the local→shared mapping from settings so callers don't need the
 * in-memory indicator map. Idempotent (delegates to {@link applyDragShareActions})
 * and best-effort / inert without a db (no mapped shared circle, no identity →
 * writes nothing, never throws).
 */
export async function autoContributeToSharedCircle(
  personId: string,
  circleKey: string,
  now: number = Date.now(),
): Promise<void> {
  try {
    const sharedCircleId = await getSetting(sharedCircleMapKey(circleKey));
    if (!sharedCircleId) return;
    await applyDragShareActions({ contribute: sharedCircleId }, personId, now);
  } catch {
    // Best-effort: adding/assigning a contact must never fail on a pool write.
  }
}
