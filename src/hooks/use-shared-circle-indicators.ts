/**
 * Resolves, for a set of LOCAL circle keys, which of them have been shared into
 * a pooled SHARED circle and WITH WHOM — the data behind the circles board's
 * "Shared with …" column indicator (item 5 of the shared-circles UX work).
 *
 * For each local circle key it reads the `shared_circle_for:<key>` settings
 * mapping (written by the Share flow) → the shared-circle id, then loads that
 * shared circle's member roster and drops the local user (by participant id) so
 * only the OTHER members' display names remain. Everything is best-effort and
 * DB-guarded: no database (web export) or a dormant relay simply yields an empty
 * map, never a throw.
 *
 * Reactive to focus: the map reloads when the hosting screen regains focus (via
 * `useFocusEffect`), so returning from the Share flow — or a background pull that
 * adds a member — refreshes the indicator without a manual reload.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { hasDatabase } from '@/data/db';
import { getSetting } from '@/data/repository';
import { listSharedCircleMembers } from '@/data/shared-circles';
import { getVersion, subscribe } from '@/data/store';
import { getOrCreateParticipantIdentity } from '@/lib/shared-circles/crypto';
import { sharedCircleMapKey } from '@/lib/shared-circles/invite-link';

/** A single circle's shared status: the pool id + the OTHER members' names. */
export type SharedCircleIndicator = {
  sharedCircleId: string;
  /** Display names of every member EXCEPT the local user (blank names dropped). */
  withNames: string[];
};

/** Map of local circle key → its shared indicator (absent key = not shared). */
export type SharedCircleIndicatorMap = Record<string, SharedCircleIndicator>;

export function useSharedCircleIndicators(
  circleKeys: readonly string[],
): SharedCircleIndicatorMap {
  const [map, setMap] = useState<SharedCircleIndicatorMap>({});
  // Stable dependency for the loader: the ordered key list as one string, so the
  // effect/callback only re-run when the actual set of circles changes (not on
  // every render that produces a fresh array identity).
  const keysKey = circleKeys.join('\u0000');
  const activeRef = useRef(true);
  // Reload whenever the store version bumps — a shared contribution written by
  // the board drag path or the profile "Shared circles" toggle bumps it (see
  // saveSharedContribution), so the indicator refreshes instantly instead of
  // waiting for the next screen focus.
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);

  const reload = useCallback(async () => {
    // Shared circles are entirely db-backed: with no local database (plain web
    // export in a browser, or the Jest no-db env) there is nothing to resolve, so
    // skip ALL async work — this also keeps the hook from leaving a pending
    // promise that could resolve after a test env tears down. The desktop webview
    // installs a real (sql.js) client, so the indicator still works there.
    if (!hasDatabase) return;
    const keys = keysKey ? keysKey.split('\u0000') : [];
    const identity = await getOrCreateParticipantIdentity().catch(() => null);
    const myId = identity?.participantId ?? '';
    const next: SharedCircleIndicatorMap = {};
    for (const key of keys) {
      const sharedId = await getSetting(sharedCircleMapKey(key)).catch(() => undefined);
      if (!sharedId) continue;
      const members = await listSharedCircleMembers(sharedId).catch(() => []);
      const withNames = members
        .filter((m) => m.participantId !== myId)
        .map((m) => (m.displayName ?? '').trim())
        .filter((n) => n.length > 0);
      next[key] = { sharedCircleId: sharedId, withNames };
    }
    if (activeRef.current) setMap(next);
  }, [keysKey]);

  useEffect(() => {
    activeRef.current = true;
    void reload();
    return () => {
      activeRef.current = false;
    };
  }, [reload, version]);

  // Refresh whenever the hosting screen regains focus (e.g. returning from the
  // Share flow), so a just-shared circle lights up its indicator immediately.
  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );

  return map;
}
