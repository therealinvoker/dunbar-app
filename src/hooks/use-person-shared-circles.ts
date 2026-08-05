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
  /** false until the first load resolves (or immediately, with no links, when there is no db). */
  ready: boolean;
};

export function usePersonSharedCircles(personId: string | undefined): PersonSharedCircles {
  const [links, setLinks] = useState<PersonSharedCircleLink[]>([]);
  const [ready, setReady] = useState(false);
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
        linksRef.current = [];
        setLinks([]);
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
      const row = myId
        ? await getSharedCircleContribution(circle.id, `${myId}:${personId}`).catch(() => null)
        : null;
      next.push({
        sharedCircleId: circle.id,
        name: circle.name,
        isMember: !!row && !row.deleted,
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
      linksRef.current = next;
      setLinks(next);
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
      void (async () => {
        try {
          if (next) {
            // Contribute with ALL fields — the same whole-circle FULL_CONSENT the
            // drag/auto-share path uses (name, phone, email AND the freeform note).
            const person = await getPerson(personId);
            if (person) {
              // Share the avatar too so the recipient sees a face — same source
              // and encode-to-inline path the board drag uses (a file ref is
              // turned into an inline `data:` thumbnail so it loads on a peer).
              const photoThumb = await resolveShareableAvatarThumb(
                person.photoUri,
                person.photoFullUri,
              );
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
              if (change) await saveSharedContribution(sharedCircleId, change);
            }
          } else {
            await withdrawSharedContribution(sharedCircleId, personId);
          }
        } finally {
          // Reconcile against the store (also snaps back a failed optimistic flip).
          await reload();
        }
      })();
    },
    [personId, reload],
  );

  return { links, toggle, ready };
}
