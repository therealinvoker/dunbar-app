/**
 * Data behind the desktop Circles board's GROUP-CIRCLE columns — the local-only,
 * multi-membership groupings created by the Where "Group all as <place>" action
 * (e.g. "Vancouver"). Reads `listGroupCircles` + `listGroupCircleMembers` and
 * re-runs on every store-version bump, so creating a group (or dragging a member
 * out of one) refreshes the board immediately.
 *
 * Members are resolved against the SAME `people` array the board already renders
 * (passed in), so a group card shows the identical avatar/name/meta as the
 * person's closeness card and a member who is hidden/removed simply drops out.
 * Members are returned in the board's people order (already sorted) and deduped.
 * Empty groups (no resolvable members) are omitted so the board never shows a
 * blank group column. Gated by `enabled`: group columns are a desktop-only
 * surface, so on native/standalone web this stays an inert empty result.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import type { CircleKey } from '@/constants/theme';
import { listGroupCircleMembers, listGroupCircles } from '@/data/repository';
import type { GroupCircleMemberRow, GroupCircleRow } from '@/data/schema';
import { getVersion, subscribe } from '@/data/store';
import type { Person } from '@/data/types';

/** One group-circle column for the board: the group id, its name, and its members. */
export type GroupColumn = {
  /** the group circle id — the column key (never a closeness circle key) */
  key: CircleKey;
  /** the group's display name (e.g. "Vancouver") */
  label: string;
  /** resolved member people, in board order, deduped */
  members: Person[];
};

const NO_GROUPS: GroupCircleRow[] = [];
const NO_MEMBERS: GroupCircleMemberRow[] = [];
const EMPTY: GroupColumn[] = [];

export function useGroupCircles(people: readonly Person[], enabled: boolean): GroupColumn[] {
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  const [groups, setGroups] = useState<GroupCircleRow[]>(NO_GROUPS);
  const [members, setMembers] = useState<GroupCircleMemberRow[]>(NO_MEMBERS);

  useEffect(() => {
    if (!enabled) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale data when the surface is disabled (native/web)
      setGroups(NO_GROUPS);
      setMembers(NO_MEMBERS);
      return;
    }
    let alive = true;
    void Promise.all([listGroupCircles(), listGroupCircleMembers()]).then(([g, m]) => {
      if (!alive) return;
      setGroups(g);
      setMembers(m);
    });
    return () => {
      alive = false;
    };
  }, [enabled, version]);

  return useMemo(() => {
    if (!enabled || groups.length === 0) return EMPTY;
    const idsByGroup = new Map<string, Set<string>>();
    for (const m of members) {
      let ids = idsByGroup.get(m.groupId);
      if (!ids) {
        ids = new Set();
        idsByGroup.set(m.groupId, ids);
      }
      ids.add(m.personId);
    }
    const columns: GroupColumn[] = [];
    for (const g of groups) {
      const ids = idsByGroup.get(g.id);
      if (!ids || ids.size === 0) continue;
      // Filter the board's ordered people so members render in the same order the
      // closeness columns use, resolving each to its live Person (dedupe for free).
      const mem = people.filter((p) => ids.has(p.id));
      if (mem.length === 0) continue;
      columns.push({ key: g.id, label: g.name, members: mem });
    }
    return columns;
  }, [enabled, groups, members, people]);
}
