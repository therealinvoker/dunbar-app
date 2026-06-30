import { useEffect, useState, useSyncExternalStore } from 'react';

import {
  DEFAULT_CADENCE_DAYS,
  findDuplicateCandidates,
  getCadenceDays,
  getInsights,
  getPerson,
  getSetting,
  getTodayData,
  listNewFriends,
  listNewPeople,
  listPeople,
  type CadenceDays,
  type DuplicateCluster,
  type InsightsData,
  type TodayData,
} from '@/data/repository';
import { getVersion, subscribe } from '@/data/store';
import type { NewFriend, Person } from '@/data/types';

/**
 * Run an async repository loader and re-run it whenever the database changes,
 * so screens reflect quick-logs and imports without manual refresh.
 */
function useDbValue<T>(loader: () => Promise<T>, initial: T, deps: unknown[] = []): T {
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  const [value, setValue] = useState<T>(initial);

  useEffect(() => {
    let alive = true;
    loader().then((v) => {
      if (alive) setValue(v);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, ...deps]);

  return value;
}

export function usePeople(): Person[] {
  return useDbValue(listPeople, []);
}

export function usePerson(id: string): Person | undefined {
  return useDbValue(() => getPerson(id), undefined, [id]);
}

const EMPTY_TODAY: TodayData = { nudges: [], alsoThisWeek: [], drifting: 0 };
export function useTodayData(): TodayData {
  return useDbValue(getTodayData, EMPTY_TODAY);
}

const EMPTY_INSIGHTS: InsightsData = {
  total: 0,
  reachOutsThisWeek: 0,
  drifting: 0,
  newFriendsGoal: { current: 0, target: 5 },
  sharedTrips: 0,
  split: [],
};
export function useInsights(): InsightsData {
  return useDbValue(getInsights, EMPTY_INSIGHTS);
}

export function useNewFriends(): NewFriend[] {
  return useDbValue(listNewFriends, []);
}

/** Unsorted Network inbox, ranked by closeness — the New people triage list. */
export function useNewPeople(): Person[] {
  return useDbValue(listNewPeople, []);
}

export function useSetting(key: string): string | undefined {
  return useDbValue(() => getSetting(key), undefined, [key]);
}

/** Clusters of likely-duplicate people for the manual "Review duplicates" screen. */
export function useDuplicateCandidates(): DuplicateCluster[] {
  return useDbValue(findDuplicateCandidates, []);
}

/** Per-circle reach-out interval days, reactive to settings changes. */
export function useCadenceDays(): CadenceDays {
  return useDbValue(getCadenceDays, DEFAULT_CADENCE_DAYS);
}
