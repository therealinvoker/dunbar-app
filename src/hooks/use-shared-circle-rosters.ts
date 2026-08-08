/**
 * Loads the FULL pooled roster of one or more SHARED circles — every VISIBLE
 * contribution from every participant — so the concentric board can render a
 * shared circle's contents as cards in its column (not just the "Shared with …"
 * text indicator).
 *
 * VISIBLE means two things, and both are applied here: the author has not
 * withdrawn it, and no member has EVICTED it (see `evictions.ts` — an eviction
 * is a peer's own row that names this contribution, so it can only ever be
 * subtracted at read time, never written into the row it hides). Every surface
 * that lists pooled contributions owes the same subtraction.
 *
 * Mirrors {@link useSharedCircleIndicators}: db-guarded (no
 * database → empty map, never a throw), reactive to the store version (a
 * contribute/withdraw bumps it — see saveSharedContribution — so cards appear
 * and disappear instantly) and refreshed on screen focus (so a background pull
 * is reflected without a manual reload).
 *
 * Returns `Record<sharedCircleId, PooledContribution[]>`. Each row carries the
 * contributor's own `localContribId` (for de-duping against a local person
 * already shown in the column, and for the drag-out WITHDRAW key) plus `mine`
 * (true only for the local user's own contributions — the only ones this device
 * can withdraw).
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { hasDatabase } from '@/data/db';
import {
  listSharedCircleContributions,
  listSharedCircleEvictions,
  localContribIdOf,
} from '@/data/shared-circles';
import { getVersion, subscribe } from '@/data/store';
import { getOrCreateParticipantIdentity } from '@/lib/shared-circles/crypto';
import {
  buildEvictionIndex,
  isContributionEvicted,
  latestEvictionFor,
} from '@/lib/shared-circles/evictions';

/** One pooled contribution, flattened for the board's card render + drag-out. */
export type PooledContribution = {
  /** the circle-scoped storage id `<circle>:<participantId>:<localContribId>` */
  id: string;
  /**
   * the contributor's OWN local id for this contact — equals the local `Person`
   * id for the local user's own contributions (so it de-dupes against a personal
   * card and is the WITHDRAW key), and the peer's local id (opaque here) for
   * others' contributions.
   */
  localContribId: string;
  name: string;
  phone: string | null;
  email: string | null;
  note: string | null;
  /**
   * Inline `data:` avatar thumbnail shared with the contribution, or null (draw
   * initials). Present for peers' contributions too, so a pooled contact shows a
   * real face on its board card even when it isn't a local person.
   */
  photoThumb: string | null;
  /** true when contributed by the LOCAL user — the only contributions this device may withdraw. */
  mine: boolean;
  /**
   * The WIRE id `<contributorParticipantId>:<localContribId>` — what an EVICTION
   * targets. Distinct from {@link id}, which is circle-scoped local storage.
   */
  wireId: string;
  /** Who contributed this (the participant id behind {@link wireId}'s prefix). */
  contributorId: string;
  /**
   * Set when this contact was previously REMOVED from the pool by a member and
   * is only visible again because its contributor deliberately re-added it — the
   * lightweight record that keeps a resurrection from being a mystery to either
   * party. Absent for a contact that has never been removed.
   */
  wasRemovedBy?: string;
};

/** Map of shared-circle id → its live pooled roster (absent id = not loaded / empty). */
export type SharedCircleRosterMap = Record<string, PooledContribution[]>;

export function useSharedCircleRosters(
  sharedCircleIds: readonly string[],
): SharedCircleRosterMap {
  const [map, setMap] = useState<SharedCircleRosterMap>({});
  // Stable loader dependency: the SORTED id set as one string, so the effect only
  // re-runs when the actual set of shared circles changes (not on every render
  // that produces a fresh array identity). Order is irrelevant — the result is
  // keyed by id.
  const idsKey = [...sharedCircleIds].sort().join('\u0000');
  const activeRef = useRef(true);
  // Reload on every store-version bump — a contribute/withdraw from the board
  // drag path OR the profile "Shared circles" toggle bumps it, so pooled cards
  // appear/disappear immediately (the same mechanism the indicator uses).
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);

  const reload = useCallback(async () => {
    // Shared circles are entirely db-backed: with no local database (plain web
    // export, or the Jest no-db env) there is nothing to resolve — skip ALL async
    // work so no pending promise resolves after a test env tears down.
    if (!hasDatabase) return;
    const ids = idsKey ? idsKey.split('\u0000') : [];
    const identity = await getOrCreateParticipantIdentity().catch(() => null);
    const myId = identity?.participantId ?? '';
    const next: SharedCircleRosterMap = {};
    for (const id of ids) {
      const rows = await listSharedCircleContributions(id).catch(() => []);
      // A contribution is in the pool iff its author has not withdrawn it (the
      // query above already drops tombstones) AND no live eviction targets it.
      // The eviction is a peer's OWN row naming this one; the contribution row
      // itself is never touched, so the subtraction has to happen here, at
      // every read. Indexed once per circle rather than scanned per card.
      const evictions = await listSharedCircleEvictions(id).catch(() => []);
      const byTarget = buildEvictionIndex(evictions);
      next[id] = rows
        .map((r) => {
          const wireId = `${r.contributorId}:${localContribIdOf(r.id)}`;
          const targeting = byTarget.get(wireId);
          const facts = { wireId, reAddedAt: r.reAddedAt ?? null };
          if (isContributionEvicted(facts, targeting)) return null;
          const priorRemoval = latestEvictionFor(facts, targeting);
          return {
            id: r.id,
            localContribId: r.contributorLocalPersonId ?? localContribIdOf(r.id),
            name: r.name,
            phone: r.phone ?? null,
            email: r.email ?? null,
            note: r.note ?? null,
            photoThumb: r.photoThumb ?? null,
            mine: r.contributorId === myId,
            wireId,
            contributorId: r.contributorId,
            ...(priorRemoval ? { wasRemovedBy: priorRemoval.contributorId } : {}),
          };
        })
        .filter((row): row is PooledContribution => row !== null);
    }
    if (activeRef.current) setMap(next);
  }, [idsKey]);

  useEffect(() => {
    activeRef.current = true;
    void reload();
    return () => {
      activeRef.current = false;
    };
  }, [reload, version]);

  // Refresh on focus so a background pull (or a share made elsewhere) is reflected.
  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );

  return map;
}
