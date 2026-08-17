import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { InteractionManager } from 'react-native';

import {
  countRemovedPeople,
  DEFAULT_CADENCE_DAYS,
  findDuplicateCandidates,
  getAllRelationships,
  getAllTags,
  getCadenceDays,
  getContactPoints,
  getInsights,
  getPerson,
  getRelationships,
  getSetting,
  getTags,
  getTodayData,
  listBirthdayPeople,
  listCalendarMeetups,
  listDrifting,
  listImportEvents,
  listInfoRequests,
  listInteractionsByYearData,
  listNewFriends,
  listNewPeople,
  listPeople,
  listPeopleAddedLocations,
  listPlaceCoords,
  listRemovedPeople,
  type AddedLocationPerson,
  type CadenceDays,
  type DuplicateCluster,
  type InsightsData,
  type PersonTag,
  type PersonTagAssociation,
  type RemovedPerson,
  type TodayData,
} from '@/data/repository';
import { getConnectionOverlap } from '@/data/connection-insights';
import { getVersion, subscribe } from '@/data/store';
import { type PairedDesktop, readPairedDesktop } from '@/lib/paired-desktop';
import type { ImportEventRow, PlaceCoordRow, RelationshipRow } from '@/data/schema';
import type { ContactPoint, InfoRequest, NewFriend, Person } from '@/data/types';
import {
  selectUpcomingBirthdayContacts,
  type UpcomingBirthdayContact,
} from '@/lib/birthdays';
import { type ConnectionOverlap, EMPTY_OVERLAP } from '@/lib/connection-overlap';
import { computeTopInteractionsByYear, type YearInteractions } from '@/lib/top-interactions';
import { buildMeetups, type Meetup, type MeetupTouchpoint } from '@/lib/where-timeline';
// TEMPORARY (per-bump cascade diagnostic): name what each reactive loader costs. No-op when the flag
// is off; remove with the rest of the diagnostic.
import { UNDO_DEBUG, notePerf } from '@/lib/undo-debug';

/**
 * Only breadcrumb a loader that actually cost something — below this it is noise.
 */
const SLOW_HOOK_MS = 8;

/**
 * TEMPORARY (per-bump cascade diagnostic): time one reactive loader from call to resolved value and,
 * when `UNDO_DEBUG` is on, breadcrumb it as `PERF hook <label> <ms>` if it ran long.
 *
 * The repository-side `PERF load` probes only cover the synchronous query. This wraps the WHOLE loader,
 * so post-query work in the hook (grouping, mapping) lands inside the span too — that is where
 * `buildMeetups` hid while the device log showed an unattributed ~1.4s between the last named `PERF
 * load` and the board's next `PERF bucketing`. No-op (not even a clock read) when the flag is off.
 */
function trackLoad<T>(label: string, run: () => Promise<T>): Promise<T> {
  if (!UNDO_DEBUG) return run();
  const t0 = Date.now();
  return run().then((value) => {
    const ms = Date.now() - t0;
    if (ms >= SLOW_HOOK_MS) notePerf(`hook ${label} ${ms}ms`);
    return value;
  });
}

/** The breadcrumb name for a loader: an explicit label, else the function's own name. */
function loadLabel(loader: () => unknown, label?: string): string {
  return label ?? (loader.name || 'anon');
}

/**
 * Run an async repository loader and re-run it whenever the database changes,
 * so screens reflect quick-logs and imports without manual refresh.
 */
function useDbValue<T>(
  loader: () => Promise<T>,
  initial: T,
  deps: unknown[] = [],
  label?: string,
  // Defer the loader until after interactions/animations settle, so a tab press or navigation paints
  // (and the touch that triggered it is handled) BEFORE a potentially heavy synchronous scan runs on
  // the JS thread. On for the landing-surface hogs (`usePeople`/`useTodayData`): at 8.3k contacts the
  // first `listPeople`/`getTodayData` scan is ~600ms+, and running it inline in the mount effect blocked
  // the Today tab's own transition. Mirrors {@link useDbValueWithStatus}, which already defers; kept opt
  // in so the many cheap single-row loaders (`getSetting`, `getPerson`) still populate on the next tick.
  defer = false,
): T {
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  const [value, setValue] = useState<T>(initial);

  useEffect(() => {
    let alive = true;
    const start = (): void => {
      trackLoad(loadLabel(loader, label), loader).then((v) => {
        if (alive) setValue(v);
      });
    };
    if (!defer) {
      start();
      return () => {
        alive = false;
      };
    }
    const task = InteractionManager.runAfterInteractions(start);
    return () => {
      alive = false;
      task.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, ...deps]);

  return value;
}

/** A reactive DB value alongside whether its FIRST computation is still in flight. */
export type DbValueStatus<T> = {
  value: T;
  /** true until the loader has resolved at least once for the current subject (see `deps`) */
  loading: boolean;
};

/**
 * Like `useDbValue`, but also reports a `loading` flag and defers the loader off
 * the first paint. Distinguishes "not computed yet" from "computed → empty" so a
 * screen can show a loading affordance instead of flashing an empty state, and
 * keeps the prior value while a post-change recompute is in flight (so a bump
 * from `bumpVersion` never blanks the screen mid-recompute).
 *
 * "Not computed yet" is scoped to the SUBJECT (`deps`), not to the store version — a bump refreshes
 * what is already on screen and is never reported as loading.
 */
function useDbValueWithStatus<T>(
  loader: () => Promise<T>,
  initial: T,
  deps: unknown[] = [],
  label?: string,
): DbValueStatus<T> {
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  const [value, setValue] = useState<T>(initial);
  const [loading, setLoading] = useState(true);

  // Re-arm the loading state for a new SUBJECT only. A version bump is a refresh of the subject we are
  // already showing — the prior value stays on screen throughout — so flipping `loading` for one just
  // published two extra renders of the whole surface per bump (and, with the Where spinner, risked
  // flashing it over a map that already had its data). A dep change is a genuinely different question,
  // where "not computed yet" must be distinguishable from "computed → empty" again.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a new subject genuinely has no answer yet
    setLoading(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    let alive = true;
    // Defer the (potentially heavy, synchronous) loader until after interactions
    // so the loading state paints first, then the compute runs and populates.
    const task = InteractionManager.runAfterInteractions(() => {
      trackLoad(loadLabel(loader, label), loader).then((v) => {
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
  // Deferred: the whole-list load is the single biggest synchronous scan in the app (~600ms+ at 8.3k
  // contacts on a cold mount), so let the screen paint before it runs. Steady-state bumps fold in O(1)
  // (see `tryFoldCirclePatches`); this only moves the FIRST scan off the interaction frame.
  return useDbValue(listPeople, [], [], undefined, true);
}

/**
 * The paired-desktop record (or null when unpaired), reactive to pair/unpair/connect writes (each
 * bumps the store). Drives the Settings "Paired devices" status + Unpair row. Read is synchronous
 * (a tiny singleton), so this reads straight through rather than via the async {@link useDbValue}.
 */
export function usePairedDesktop(): PairedDesktop | null {
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-read on every store bump
  return useMemo(() => readPairedDesktop(), [version]);
}

export function usePerson(id: string): Person | undefined {
  return useDbValue(() => getPerson(id), undefined, [id]);
}

/**
 * Like `usePerson`, but also reports whether the first lookup has resolved yet so
 * a screen can tell "still loading" apart from "genuinely missing". The person
 * detail screen uses this to show a neutral placeholder while the async lookup is
 * in flight instead of flashing "Person not found." before the person loads.
 */
export function usePersonStatus(id: string): DbValueStatus<Person | undefined> {
  return useDbValueWithStatus(() => getPerson(id), undefined, [id]);
}

const NO_CONTACT_POINTS: ContactPoint[] = [];
/**
 * A person's contact points (canonical primary phone/email + any extra
 * numbers/emails from `contact_points`), reactive to imports/edits. Read-only in
 * v1 — surfaced on the person detail screen beneath the primary rows.
 */
export function useContactPoints(personId: string): ContactPoint[] {
  return useDbValue(() => getContactPoints(personId), NO_CONTACT_POINTS, [personId]);
}

const NO_RELATIONSHIPS: RelationshipRow[] = [];
/**
 * A person's family/relationship rows, reactive to Assistant writes/edits/syncs.
 * Surfaced in the "Family" section on the person detail screen (show + delete in v1).
 */
export function useRelationships(personId: string): RelationshipRow[] {
  return useDbValue(() => getRelationships(personId), NO_RELATIONSHIPS, [personId]);
}

const NO_TAGS: PersonTag[] = [];
/**
 * A person's free-form tags (skills/experience/job title/company/interests), reactive to
 * manual adds/removes on the profile and to LinkedIn-import writes/syncs. Surfaced in the
 * "Tags" section on the person detail screen (add + remove).
 */
export function useTags(personId: string): PersonTag[] {
  return useDbValue(() => getTags(personId), NO_TAGS, [personId]);
}

const NO_ALL_RELATIONSHIPS: RelationshipRow[] = [];
/**
 * EVERY family/relationship row across all people, reactive to Assistant
 * writes/edits/syncs. Powers folding family names + relationship labels into
 * friend-search — loaded ONCE here (not per keystroke, not per person).
 */
export function useAllRelationships(): RelationshipRow[] {
  return useDbValue(getAllRelationships, NO_ALL_RELATIONSHIPS);
}

const NO_ALL_TAGS: PersonTagAssociation[] = [];
/**
 * EVERY person tag across all people, reactive to manual adds/removes,
 * LinkedIn-import writes, location grouping, and syncs. Powers folding a
 * person's tags into friend-search — loaded ONCE here (not per keystroke, not
 * per person), mirroring {@link useAllRelationships}.
 */
export function useAllTags(): PersonTagAssociation[] {
  return useDbValue(getAllTags, NO_ALL_TAGS);
}

const EMPTY_TODAY: TodayData = { nudges: [], alsoThisWeek: [], drifting: 0 };
export function useTodayData(): TodayData {
  // Deferred alongside `usePeople`: `getTodayData` scans the whole people set to build the day's nudges,
  // so it must not run inline on the Today tab's mount/transition. Paint first, then compute.
  return useDbValue(getTodayData, EMPTY_TODAY, [], undefined, true);
}

const EMPTY_INSIGHTS: InsightsData = {
  total: 0,
  reachOutsThisWeek: 0,
  drifting: 0,
  newFriendsGoal: { current: 0, target: 5 },
  inPersonMeetings: 0,
  split: [],
};
export function useInsights(): InsightsData {
  return useDbValue(getInsights, EMPTY_INSIGHTS);
}

/** The connection-type breakdown (Contacts/Calendar/Messages + overlaps) for Insights. */
export function useConnectionOverlap(): ConnectionOverlap {
  return useDbValue(getConnectionOverlap, EMPTY_OVERLAP);
}

const NO_TOP_INTERACTIONS: YearInteractions[] = [];
/**
 * The Insights "Top 10 friend interactions by year" data: for each calendar
 * year with interaction data, the top-ranked friends by interaction count
 * (most recent year first). Reactive to imports/quick-logs so a new touchpoint
 * updates the ranking without a manual refresh.
 *
 * Backed by `useDbValueWithStatus`, so the heavy aggregation is deferred off the
 * first paint (via `InteractionManager`) and a `loading` flag lets the Insights
 * card show a lightweight skeleton until the compute lands — the rest of the
 * screen paints immediately instead of blocking on this ranking.
 */
export function useTopInteractionsByYear(): DbValueStatus<YearInteractions[]> {
  return useDbValueWithStatus(
    async () => {
      const { rows, people } = await listInteractionsByYearData();
      return computeTopInteractionsByYear(rows, people);
    },
    NO_TOP_INTERACTIONS,
  );
}

const NO_DRIFTING: Person[] = [];
/** The people behind the Insights "drifting" count, most-urgent first. */
export function useDrifting(): Person[] {
  return useDbValue(listDrifting, NO_DRIFTING);
}

export function useNewFriends(): NewFriend[] {
  return useDbValue(listNewFriends, []);
}

/** Intake ("New") circle, ranked by closeness — the New people triage list. */
export function useNewPeople(): Person[] {
  return useDbValue(listNewPeople, []);
}

const NO_REMOVED_PEOPLE: RemovedPerson[] = [];
/**
 * Soft-deleted people for Settings ▸ Recently removed, most-recently-removed
 * first, plus a `loading` flag so the screen shows a spinner rather than
 * flashing "Nothing removed" while the scan runs. Reactive, so a restore drops
 * the person off this list (and back into their circle) immediately.
 */
export function useRemovedPeople(): DbValueStatus<RemovedPerson[]> {
  return useDbValueWithStatus(listRemovedPeople, NO_REMOVED_PEOPLE);
}

/**
 * How many people are currently removed — the Settings ▸ Recently removed badge.
 * A plain count, so the Settings screen never runs the full removed-people scan
 * just to render a number.
 */
export function useRemovedPeopleCount(): number {
  return useDbValue(countRemovedPeople, 0);
}

export function useSetting(key: string): string | undefined {
  return useDbValue(() => getSetting(key), undefined, [key]);
}

const NO_INFO_REQUESTS: InfoRequest[] = [];
/**
 * Pending "information assistant" requests, optionally scoped to one person.
 * Reactive to the foreground pull applying answers so a request drops off the
 * pending list once the friend responds. Newest first.
 */
export function usePendingInfoRequests(personId?: string): InfoRequest[] {
  return useDbValue(
    () => listInfoRequests({ personId, status: 'pending' }),
    NO_INFO_REQUESTS,
    [personId],
  );
}

/**
 * Every info request (pending + received) for one person, newest first — drives
 * the small pending-request status line on the person detail screen.
 */
export function useInfoRequestsForPerson(personId: string): InfoRequest[] {
  return useDbValue(() => listInfoRequests({ personId }), NO_INFO_REQUESTS, [personId]);
}

/**
 * Memoize the heavy duplicate-candidate scan by store `version` so every
 * consumer of `useDuplicateCandidates` in the same version shares ONE
 * computation. The Duplicates screen and the Settings badge both subscribe;
 * without this each would run its own full union-find scan on every bump (twice
 * per change). Cached by `version` — the single source of DB-change truth — so
 * the scan recomputes only when the data actually changes and both consumers
 * await the same promise.
 */
let dedupeCache: { version: number; promise: Promise<DuplicateCluster[]> } | null = null;

function findDuplicateCandidatesShared(): Promise<DuplicateCluster[]> {
  const version = getVersion();
  if (dedupeCache?.version === version) return dedupeCache.promise;
  const promise = findDuplicateCandidates();
  dedupeCache = { version, promise };
  return promise;
}

/**
 * Clusters of likely-duplicate people for the manual "Review duplicates" screen,
 * plus a `loading` flag. The candidate computation is heavy on large lists, so
 * the screen must show a loading state until the first result resolves rather
 * than flashing the "No duplicates" empty state while it computes. Backed by a
 * per-version shared computation so multiple consumers (screen + Settings badge)
 * don't each rescan on every change.
 */
export function useDuplicateCandidates(): { clusters: DuplicateCluster[]; loading: boolean } {
  const { value, loading } = useDbValueWithStatus(findDuplicateCandidatesShared, []);
  return { clusters: value, loading };
}

/** Per-circle reach-out interval days, reactive to settings changes. */
export function useCadenceDays(): CadenceDays {
  return useDbValue(getCadenceDays, DEFAULT_CADENCE_DAYS);
}

const NO_UPCOMING_BIRTHDAYS: UpcomingBirthdayContact[] = [];
/**
 * Contacts with a birthday in the next `withinDays` calendar days, soonest
 * first, for the Insights "Birthdays coming up" card. Reactive to imports /
 * backfills so a fresh contact sync surfaces birthdays without a manual refresh.
 * Only contacts with a stored birthday are considered (populated once the
 * birthday backfill/import has run).
 */
export function useUpcomingBirthdays(withinDays = 30, limit = 8): UpcomingBirthdayContact[] {
  return useDbValue(
    async () =>
      selectUpcomingBirthdayContacts(await listBirthdayPeople(), Date.now(), withinDays, limit),
    NO_UPCOMING_BIRTHDAYS,
    [withinDays, limit],
  );
}

const NO_IMPORT_EVENTS: ImportEventRow[] = [];
/**
 * Past import events (most-recent-first) for the Settings ▸ Import history
 * section, reactive so a fresh import surfaces in the log without a manual
 * refresh. Empty on web / no-database.
 */
export function useImportEvents(): ImportEventRow[] {
  return useDbValue(listImportEvents, NO_IMPORT_EVENTS);
}

const NO_MEETUPS: Meetup[] = [];

/**
 * The last grouping and the touchpoint array it was built from.
 *
 * `listCalendarMeetups` is read-set gated, so an unchanged reload hands back the SAME array — but the
 * grouping still ran on it, and `buildMeetups` locale-collates the titles, descriptions and attendees of
 * every meet-up. Keying off input IDENTITY (not contents) makes that a pointer compare, and hands the
 * SAME `Meetup[]` back out so the map's `useMemo`s downstream skip as well. A genuinely changed reload
 * arrives as a different array and regroups, so nothing goes stale.
 */
let lastMeetupSource: readonly MeetupTouchpoint[] | null = null;
let lastMeetupGrouping: Meetup[] = NO_MEETUPS;

function groupMeetupsMemoized(rows: MeetupTouchpoint[]): Meetup[] {
  if (rows === lastMeetupSource) return lastMeetupGrouping;
  lastMeetupSource = rows;
  lastMeetupGrouping = buildMeetups(rows);
  return lastMeetupGrouping;
}

/** Test seam: forget the memoized grouping so a suite starts from a cold cache. */
export function __resetMeetupGroupingForTest(): void {
  lastMeetupSource = null;
  lastMeetupGrouping = NO_MEETUPS;
}

/**
 * Calendar meet-ups grouped by day + place for the Where timeline, most-recent
 * ordering handled downstream. Reactive to imports so a fresh calendar re-scan
 * surfaces new places without a manual refresh.
 */
export function useCalendarMeetups(): Meetup[] {
  return useDbValue(
    async () => groupMeetupsMemoized(await listCalendarMeetups()),
    NO_MEETUPS,
    [],
    'calendarMeetups',
  );
}

/**
 * Like {@link useCalendarMeetups}, but also reports a `loading` flag (true until
 * the first load resolves). The Where tab uses this to show a spinner during the
 * first-data window instead of briefly flashing the "Connect Google Calendar"
 * empty state — the meet-ups aren't known yet, so "not connected" can't be
 * inferred. Backed by `useDbValueWithStatus`, so the load is deferred off the
 * first paint and the prior value is kept across a version-bump recompute.
 */
export function useCalendarMeetupsWithStatus(): DbValueStatus<Meetup[]> {
  return useDbValueWithStatus(
    async () => groupMeetupsMemoized(await listCalendarMeetups()),
    NO_MEETUPS,
    [],
    'calendarMeetups',
  );
}

const NO_PLACE_COORDS: PlaceCoordRow[] = [];
/**
 * Cached on-device geocode results for meet-up places, reactive to imports and
 * to the background geocoder writing new coordinates. Feeds the Where map's
 * markers; the pure `buildPlaceMarkers` helper turns these into pins.
 */
export function usePlaceCoords(): PlaceCoordRow[] {
  return useDbValue(listPlaceCoords, NO_PLACE_COORDS);
}

const NO_ADDED_LOCATIONS: AddedLocationPerson[] = [];
/**
 * Manually-added people carrying an add-location coordinate stamp, reactive to
 * the background capture patching a new contact's row after add. Feeds the Where
 * location search so a contact added "while in Cannes" appears under a Cannes
 * search even when there's no calendar meet-up there.
 */
export function usePeopleAddedLocations(): AddedLocationPerson[] {
  return useDbValue(listPeopleAddedLocations, NO_ADDED_LOCATIONS);
}
