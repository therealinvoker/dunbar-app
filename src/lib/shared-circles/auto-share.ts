/**
 * Auto-contribution glue for the SHARED (pooled) circles feature: when a contact
 * is dragged INTO a circle that is already shared, it is automatically added to
 * that pool (owner-owned, withdrawable) — no separate "+ Add your contacts"
 * step. Dragged OUT of a shared circle, the owner's contribution is withdrawn
 * (natural symmetry — the contact is no longer in the shared circle).
 *
 * The decision ({@link decideDragShareActions}) is a PURE function of the drag's
 * source/target circle keys and the local→shared mapping, so it is trivially
 * testable. The side effects ({@link applyDragShareActions}) reuse the exact same
 * contribution/withdraw path as the Share screen and are DB-guarded — inert (no
 * throw, no write) when there is no device identity (plain web export / no db).
 */

import { getPerson } from '@/data/repository';
import { getSharedCircleContribution } from '@/data/shared-circles';
import {
  buildConsentedContribution,
  type ContributionConsent,
  saveSharedContribution,
  withdrawSharedContribution,
} from '@/lib/shared-circles/contributions';
import { getOrCreateParticipantIdentity } from '@/lib/shared-circles/crypto';

/**
 * The fields auto-shared when a contact is dragged into a shared circle. Name +
 * the two reach channels (phone/email) make the contact usable to the other
 * member; the private `note` is deliberately NOT auto-shared — the user can add
 * it explicitly from the Share screen if they want to.
 */
export const DRAG_AUTO_CONSENT: ContributionConsent = {
  name: true,
  phone: true,
  email: true,
  note: false,
};

/** What a drag should do to the shared pool(s): contribute and/or withdraw. */
export type DragShareActions = {
  /** shared-circle id the contact should be CONTRIBUTED to (dropped INTO it). */
  contribute?: string;
  /** shared-circle id the contact should be WITHDRAWN from (dragged OUT of it). */
  withdraw?: string;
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
): Promise<void> {
  try {
    if (actions.withdraw) {
      await withdrawSharedContribution(actions.withdraw, personId, now);
    }
    if (actions.contribute) {
      const identity = await getOrCreateParticipantIdentity();
      if (!identity) return;
      const id = `${identity.participantId}:${personId}`;
      const existing = await getSharedCircleContribution(id);
      // Idempotent: a live (non-tombstoned) contribution means it's already in
      // the pool. A withdrawn one is fine to re-contribute (the drag re-added it).
      if (existing && !existing.deleted) return;
      const person = await getPerson(personId);
      if (!person) return;
      const change = buildConsentedContribution(
        {
          localContribId: personId,
          name: person.name,
          phone: person.phone ?? null,
          email: person.email ?? null,
          note: person.note ?? null,
        },
        DRAG_AUTO_CONSENT,
        now,
      );
      if (change) await saveSharedContribution(actions.contribute, change);
    }
  } catch {
    // Best-effort: a drag must never fail because the pool write did.
  }
}
