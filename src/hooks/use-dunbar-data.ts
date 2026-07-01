import { useEffect, useState, useSyncExternalStore } from 'react';
import { InteractionManager } from 'react-native';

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
  listSkippedTodayIds,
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

/** A reactive DB value alongside whether a (re)computation is currently in flight. */
export type DbValueStatus<T> = {
  value: T;
  /** true until the loader has resolved at least once for the current version */
  loading: boolean;
};

/**
 * Like `useDbValue`, but also reports a `loading` flag and defers the loader off
 * the first paint. Distinguishes "not computed yet" from "computed → empty" so a
 * screen can show a loading affordance instead of flashing an empty state, and
 * keeps the prior value while a post-change recompute is in flight (so a bump
 * from `bumpVersion` never blanks the screen mid-recompute).
 */
function useDbValueWithStatus<T>(
  loader: () => Promise<T>,
  initial: T,
  deps: unknown[] = [],
): DbValueStatus<T> {
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  const [value, setValue] = useState<T>(initial);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    // Defer the (potentially heavy, synchronous) loader until after interactions
    // so the loading state paints first, then the compute runs and populates.
    const task = InteractionManager.runAfterInteractions(() => {
      loader().then((v) => {
        if (!alive) return;
        setValue(v);
        setLoading(false);
      });
    });
    return () => {
      alive = false;
      task.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, ...deps]);

  return { value, loading };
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

const NO_SKIPPED_IDS: string[] = [];
/** Ids skipped on the Today deck earlier this local day, reactive to new skips. */
export function useSkippedTodayIds(): string[] {
  return useDbValue(listSkippedTodayIds, NO_SKIPPED_IDS);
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

/**
 * Clusters of likely-duplicate people for the manual "Review duplicates" screen,
 * plus a `loading` flag. The candidate computation is heavy on large lists, so
 * the screen must show a loading state until the first result resolves rather
 * than flashing the "No duplicates" empty state while it computes.
 */
export function useDuplicateCandidates(): { clusters: DuplicateCluster[]; loading: boolean } {
  const { value, loading } = useDbValueWithStatus(findDuplicateCandidates, []);
  return { clusters: value, loading };
}

/** Per-circle reach-out interval days, reactive to settings changes. */
export function useCadenceDays(): CadenceDays {
  return useDbValue(getCadenceDays, DEFAULT_CADENCE_DAYS);
}
