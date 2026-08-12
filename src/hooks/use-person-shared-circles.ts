/**
 * Per-person view of the SHARED (pooled) circles a friend is linked to, and the
 * toggles to link/unlink them — the data behind the person profile's "Shared
 * circles" section (Case B: a friend may belong to MANY shared circles at once,
 * independent of their single personal circle).
 *
 * For every shared circle this device belongs to (`listSharedCircles`), it
 * resolves whether the LOCAL user has a LIVE contribution of this person in that
 * circle (a non-tombstoned `shared_circle_contributions` row keyed
 * `<circle>:<myParticipantId>:<personId>`). Toggling on contributes the person
 * with ALL fields (mirrors the whole-circle FULL_CONSENT auto-share path);
 * toggling off withdraws (tombstones) just that circle's row.
 *
 * Everything is best-effort and DB-guarded: no database (plain web export / the
 * Jest no-db env) yields an empty list and inert toggles, never a throw. The
 * toggle is OPTIMISTIC — it flips the local membership immediately, then writes
 * and reconciles against the store on completion.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { hasDatabase } from '@/data/db';
import { getPerson } from '@/data/repository';
import {
  getSharedCircleContribution,
  listLiveSharedCircleMappings,
  listSharedCircleEvictions,
  listSharedCircles,
} from '@/data/shared-circles';
import { resolveShareableAvatarThumb } from '@/lib/avatar-thumbnail';
import { getVersion, subscribe } from '@/data/store';
import {
  buildConsentedContribution,
  FULL_CONSENT,
  saveSharedContribution,
  withdrawSharedContribution,
} from '@/lib/shared-circles/contributions';
import { getOrCreateParticipantIdentity } from '@/lib/shared-circles/crypto';
import { isContributionEvicted } from '@/lib/shared-circles/evictions';

/** One shared circle plus whether the given person is currently linked to it by the local user. */
export type PersonSharedCircleLink = {
  sharedCircleId: string;
  /** the shared circle's display name */
  name: string;
  /** true when the local user has a LIVE contribution of this person in that circle */
  isMember: boolean;
  /**
   * The LOCAL circle key mapped to this shared circle via `shared_circle_for:<key>`, when one
   * exists. A circle reached this way is BOTH a personal circle in the registry and a shared pool,
   * so it would otherwise appear twice in the person-detail picker — once per identity. Callers
   * use this to fold the two into the single "Shared circles" row (see `CirclePicker`) and to
   * borrow the local circle's ring color for the shared pill. Absent for a shared circle no local
   * circle points at (joined via invite without ever being mapped).
   */
  localCircleKey?: string;
  /**
   * False for a circle this device knows is SHARED (some live local circle maps to it) but has
   * never JOINED — the relay-only `shared_circles` registry row hasn't materialized here. Such a
   * link can't be contributed to or withdrawn from, so it surfaces read-only as "Not on this
   * device yet" instead of being silently dropped. True (the default when omitted) for every
   * joined circle.
   */
  onThisDevice?: boolean;
};

export type PersonSharedCircles = {
  /** Every shared circle this device belongs to, with the person's membership flag. */
  links: PersonSharedCircleLink[];
  /** Link (next=true) or unlink (next=false) the person to/from a shared circle. Optimistic. */
  toggle: (sharedCircleId: string, next: boolean) => void;
  /**
   * false until the first load resolves FOR THE CURRENT `personId` (or immediately, with no links,
   * when there is no db). Callers that render an "in no shared circles" empty state must wait for
   * this, or an unresolved load reads as a resolved "none".
   */
  ready: boolean;
};

/** Stable empty result, so a caller reading through an unresolved subject doesn't re-render on identity. */
const NO_LINKS: PersonSharedCircleLink[] = [];

/**
 * PURE: whether two resolved link lists describe the SAME shared-circle state.
 *
 * {@link usePersonSharedCircles} re-resolves on every store-version bump, and the
 * always-on background polls bump it constantly, so the overwhelmingly common
 * reload answers exactly what the last one did. Publishing a fresh array for that
 * non-answer is not free: the links are the circle picker's `sharedCircles` prop,
 * and the React Compiler memoizes the picker's whole content — and the person
 * card's Circle row — against their identity, so a new array per bump invalidated
 * both. Comparing the fields the UI actually reads (order is stable: it follows
 * `listSharedCircles`, then the unjoined mappings) lets an unchanged reload keep
 * the previous array, which makes the `setLinks` a no-op React bails out of.
 */
export function sameSharedCircleLinks(
  a: readonly PersonSharedCircleLink[],
  b: readonly PersonSharedCircleLink[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (
      left.sharedCircleId !== right.sharedCircleId ||
      left.name !== right.name ||
      left.isMember !== right.isMember ||
      left.localCircleKey !== right.localCircleKey ||
      left.onThisDevice !== right.onThisDevice
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Contribute the person to a shared circle, or withdraw them from it. Never throws.
 *
 * Lives at module scope, OUTSIDE the hook, on purpose. The React Compiler's HIR
 * builder cannot lower a `try` with a `finally` and no `catch`, and such a bail
 * inside a hook or component SILENTLY disables memoization for the whole function
 * — the same defect that left the person screen un-memoized until `changePhoto`'s
 * `try`/`finally` was hoisted out (see `pickAndPersistContactPhoto` in
 * `app/person/[id].tsx`). This hook feeds the circle picker, so it has to compile
 * for the same reason. The caller reconciles afterwards with promise `.finally`,
 * which is an ordinary method call the compiler handles.
 */
async function applySharedCircleMembership(
  sharedCircleId: string,
  personId: string,
  next: boolean,
): Promise<void> {
  if (!next) {
    await withdrawSharedContribution(sharedCircleId, personId);
    return;
  }
  // Contribute with ALL fields — the same whole-circle FULL_CONSENT the
  // drag/auto-share path uses (name, phone, email AND the freeform note).
  const person = await getPerson(personId);
  if (!person) return;
  // Share the avatar too so the recipient sees a face — same source and
  // encode-to-inline path the board drag uses (a file ref is turned into an
  // inline `data:` thumbnail so it loads on a peer).
  const photoThumb = await resolveShareableAvatarThumb(person.photoUri, person.photoFullUri);
  const change = buildConsentedContribution(
    {
      localContribId: personId,
      name: person.name,
      phone: person.phone ?? null,
      email: person.email ?? null,
      note: person.contactNote ?? null,
      photoThumb,
    },
    FULL_CONSENT,
    Date.now(),
  );
  if (!change) return;
  // Toggling a shared circle ON in a profile is a deliberate add, so it clears any
  // eviction of this contribution — see `SaveContributionOptions.deliberateAdd`.
  await saveSharedContribution(sharedCircleId, change, { deliberateAdd: true });
}

export function usePersonSharedCircles(personId: string | undefined): PersonSharedCircles {
  const [links, setLinks] = useState<PersonSharedCircleLink[]>([]);
  const [ready, setReady] = useState(false);
  // Which subject `links`/`ready` actually describe. Callers may SWAP subjects mid-life — the
  // Today deck resolves a card's pools only while its picker is open, so the id goes
  // undefined → id — and the settled result for the previous subject must not read as a settled
  // answer for the new one. Without this, opening a picker showed "you're not in any shared
  // circles yet" for someone who is in several, until the real load landed a beat later.
  const [resolvedFor, setResolvedFor] = useState<string | undefined>(personId);
  const activeRef = useRef(true);
  // Mirrors `links` for the toggle's not-joined guard, so reading the current
  // links there doesn't make the callback identity churn on every reload.
  const linksRef = useRef<PersonSharedCircleLink[]>([]);
  // Reload on any store-version bump so a link made on the board (drag onto a
  // shared circle) is reflected in these chips too — both paths write through
  // saveSharedContribution, which bumps the version.
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);

  const reload = useCallback(async () => {
    // Shared circles are entirely db-backed: with no local database there is
    // nothing to resolve, so skip all async work (mirrors useSharedCircleIndicators).
    if (!hasDatabase || !personId) {
      if (activeRef.current) {
        linksRef.current = NO_LINKS;
        setLinks(NO_LINKS);
        setResolvedFor(personId);
        setReady(true);
      }
      return;
    }
    const identity = await getOrCreateParticipantIdentity().catch(() => null);
    const myId = identity?.participantId ?? '';
    const circles = await listSharedCircles().catch(() => []);
    // Every live `shared_circle_for:<key>` mapping, keyed by the shared-circle id it points at.
    // Read once up front so BOTH branches below can name the local circle behind a shared one.
    const mappings = await listLiveSharedCircleMappings().catch(() => []);
    const mappedBySharedId = new Map(mappings.map((m) => [m.sharedCircleId, m]));
    const next: PersonSharedCircleLink[] = [];
    for (const circle of circles) {
      const wireId = `${myId}:${personId}`;
      const row = myId
        ? await getSharedCircleContribution(circle.id, wireId).catch(() => null)
        : null;
      // A contribution a peer has EVICTED is no longer in the pool, so this
      // person is not currently shared into the circle — the picker must offer
      // "+ Add" (which, being a deliberate re-add, clears the eviction) rather
      // than "Remove" for a contact nobody can see. Same subtraction the board's
      // roster applies; see `evictions.ts`.
      const evictions = await listSharedCircleEvictions(circle.id).catch(() => []);
      const evicted = isContributionEvicted(
        { wireId, reAddedAt: row?.reAddedAt ?? null },
        evictions,
      );
      next.push({
        sharedCircleId: circle.id,
        name: circle.name,
        isMember: !!row && !row.deleted && !evicted,
        localCircleKey: mappedBySharedId.get(circle.id)?.circleKey,
        onThisDevice: true,
      });
    }
    // Genuinely-shared circles this device never JOINED: a live local circle maps to the id, but
    // the relay-only registry row is absent, so `listSharedCircles` can't see it. Surface each as a
    // read-only "Not on this device yet" row (named for its local circle) rather than dropping it —
    // the same degradation the shared-circle detail screen makes instead of "Circle not found".
    const joined = new Set(next.map((l) => l.sharedCircleId));
    for (const mapping of mappings) {
      if (joined.has(mapping.sharedCircleId)) continue;
      joined.add(mapping.sharedCircleId);
      next.push({
        sharedCircleId: mapping.sharedCircleId,
        name: mapping.label,
        isMember: false,
        localCircleKey: mapping.circleKey,
        onThisDevice: false,
      });
    }
    if (activeRef.current) {
      // Keep the PREVIOUS array when this reload resolved to the same answer, so a
      // background bump can't churn the picker's props (see
      // `sameSharedCircleLinks`). A changed answer still publishes, including the
      // snap-back that reconciles a failed optimistic toggle.
      const settledLinks = sameSharedCircleLinks(linksRef.current, next) ? linksRef.current : next;
      linksRef.current = settledLinks;
      setLinks(settledLinks);
      setResolvedFor(personId);
      setReady(true);
    }
  }, [personId]);

  useEffect(() => {
    activeRef.current = true;
    void reload();
    return () => {
      activeRef.current = false;
    };
  }, [reload, version]);

  // Refresh on focus so a share made elsewhere (or a background pull) is reflected.
  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );

  const toggle = useCallback(
    (sharedCircleId: string, next: boolean) => {
      if (!hasDatabase || !personId) return;
      // A circle this device hasn't JOINED has no registry row, so it has no content key to
      // publish under — contributing would only mint a local row that can never leave the device
      // (`saveSharedContribution`'s orphan guard refuses it anyway). Stay inert instead.
      const known = linksRef.current.find((l) => l.sharedCircleId === sharedCircleId);
      if (known && !known.onThisDevice) return;
      // Optimistic: flip the local membership immediately so the chip responds to
      // the tap without waiting for the write + reconcile round-trip.
      setLinks((prev) =>
        prev.map((l) => (l.sharedCircleId === sharedCircleId ? { ...l, isMember: next } : l)),
      );
      // The write itself lives at module scope (`applySharedCircleMembership`) so no
      // `try`/`finally` sits in this hook's body — see that helper for why that
      // matters to the React Compiler. `.finally` reconciles against the store
      // either way (it also snaps back a failed optimistic flip); the trailing
      // `.catch` just keeps a failed write from surfacing as an unhandled rejection.
      void applySharedCircleMembership(sharedCircleId, personId, next)
        .finally(() => reload())
        .catch(() => {});
    },
    [personId, reload],
  );

  const settled = resolvedFor === personId;
  return { links: settled ? links : NO_LINKS, toggle, ready: ready && settled };
}
