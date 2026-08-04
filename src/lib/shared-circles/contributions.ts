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
  getSharedCircle,
  getSharedCircleContribution,
  sharedContributionRowId,
  upsertSharedCircleContribution,
} from '@/data/shared-circles';
import { bumpVersion } from '@/data/store';
import { getOrCreateParticipantIdentity } from '@/lib/shared-circles/crypto';
import { type LocalContributionChange, publishContributionChange } from '@/lib/shared-circles/sync';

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

/**
 * Persist a contribution locally (circle-scoped
 * `<sharedCircleId>:<participantId>:<localContribId>`) and publish it as a
 * signed + encrypted op. Best-effort: returns `false` (no write) when there is
 * no device identity (no database / web export). The local row is written FIRST
 * so the pooled display reflects the contribution immediately even if the relay
 * push is dormant/offline; the sync loop will (re)publish convergence-safely via
 * last-writer-wins. The circle-scoped id lets the SAME person be contributed to
 * many shared circles as distinct rows (Case B); the WIRE op identity is
 * unchanged (`<participantId>:<localContribId>`, resolved per-circle by route).
 */
export async function saveSharedContribution(
  sharedCircleId: string,
  change: LocalContributionChange,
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
  const id = sharedContributionRowId(
    sharedCircleId,
    `${identity.participantId}:${change.localContribId}`,
  );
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
  await publishContributionChange(sharedCircleId, change);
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
