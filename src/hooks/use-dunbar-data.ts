import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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
  listRecentActions,
  listInfoRequests,
  listInteractionsByYearData,
  listNewFriends,
  listNewPeople,
  listPeople,
  listRecentConversations,
  listRecentlyUpdatedPeople,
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
import { getVersion, subscribe, takeRunawayWriterStack } from '@/data/store';
import { reportError } from '@/lib/diagnostics';
import { useSurfaceVisible } from '@/hooks/use-surface-visible';
import type { SurfaceName } from '@/lib/surface-visibility';
import { type PairedDesktop, readPairedDesktop } from '@/lib/paired-desktop';
import type { ActionEventRow, ImportEventRow, PlaceCoordRow, RelationshipRow } from '@/data/schema';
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
// [perf] attribution: time each deferred loader's SYNCHRONOUS (thread-blocking) cost to the desktop run
// log, gated on DUNBAR_DEBUG (see lib/perf.ts). This is what localizes the Inbox-open lag across the
// FIFO loader queue — `npm run start:log:perf` then prints `[perf] load <label> <ms>` per heavy loader.
import { perfLog, perfNow } from '@/lib/perf';
import { isDebugLoggingEnabled } from '@/lib/debug-flag';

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
  const debug = isDebugLoggingEnabled();
  if (!UNDO_DEBUG && !debug) return run();
  const t0 = Date.now();
  // Time the SYNCHRONOUS portion of the loader — the part that blocks the JS thread. Our loaders return
  // `Promise.resolve(<sync scan>())`, so the sync scan (e.g. `computePeople`'s 8.3k-row rebuild) runs
  // during this `run()` call; measuring around it gives the thread-block cost. Printed to the desktop
  // run log via perfLog (DUNBAR_DEBUG) so the Inbox-open FIFO queue reads off as `[perf] load <label>`.
  const tSync = perfNow();
  const out = run();
  if (debug) {
    const syncMs = perfNow() - tSync;
    if (syncMs >= SLOW_HOOK_MS) perfLog(`load ${label}`, tSync);
  }
  if (!UNDO_DEBUG) return out;
  return out.then((value) => {
    const ms = Date.now() - t0;
    if (ms >= SLOW_HOOK_MS) notePerf(`hook ${label} ${ms}ms`);
    return value;
  });
}

/** The breadcrumb name for a loader: an explicit label, else the function's own name. */
function loadLabel(loader: () => unknown, label?: string): string {
  return label ?? (loader.name || 'anon');
}

// ── useDbValue loop-breaker (production crash guard) ─────────────────────────────────────────────
// A consumer that WRITES to the database in response to a value it READ from a hook here creates a
// write → `bumpVersion` → reload → apply → write feedback loop. Because a single bump fans out to
// EVERY mounted `useDbValue`, React's global nested-update counter climbs many times per bump and
// throws "Maximum update depth exceeded" from the `setValue` below after only a handful of bumps —
// long before the store's coarser rate detector (30 bumps/s) can notice. In a production bundle this
// surfaced as a hard crash (Sentry: `use-dunbar-data.ts` `trackLoad.then$argument_0`).
//
// This is a GLOBAL guard — mirroring React's global counter — that counts value APPLIES and resets on
// a MACROTASK. That distinction is the whole trick: a genuine reactive burst yields to the event loop
// between renders, so the reset timer fires and the count stays in the low single digits; a runaway
// loop is microtask-bound and STARVES macrotasks, so the count can only ever climb here. Above the
// limit we STOP applying — starving the loop so the offending consumer's value-dep freezes and it
// stops writing — and report ONCE (throttled) naming the loader, turning a silent crash into an
// actionable issue. It self-heals: the next macrotask clears the count and the next genuine change
// reloads normally. Strictly non-behavioral under normal load.
const RUNAWAY_APPLY_LIMIT = 40; // under React's hard limit (50), far above any legitimate synchronous burst
const RUNAWAY_REPORT_THROTTLE_MS = 10_000;
let runawayApplyCount = 0;
let runawayResetScheduled = false;
let runawayLastReportAt = 0;

/**
 * Build the runaway error, re-homed onto the WRITER's stack when the store captured one.
 *
 * The loader `label` is NOT the culprit — a single bump re-applies EVERY mounted loader, so it's just
 * whichever one crossed the limit, not the code that wrote. The store captures the writer's stack at
 * the bump site ({@link takeRunawayWriterStack}); folding it in here makes Sentry symbolicate and GROUP
 * the report by the actual writer (the repository call + the effect that triggered it) rather than this
 * reporting shim. Falls back to the natural stack when none was captured (a loop too slow to trip the
 * store's tight-gap capture). Pure + exported so the re-homing is unit-tested without the Sentry SDK.
 */
export function __buildDbValueRunawayError(
  label: string,
  applies: number,
  writerStack: string | null,
): Error {
  const err = new Error(
    `useDbValue runaway: loader "${label}" applied ${applies}x in one synchronous burst — a ` +
      `write → bumpVersion → reload → write feedback loop was pegging the renderer`,
  );
  if (writerStack) {
    const frames = writerStack.split('\n').slice(1).join('\n');
    if (frames) err.stack = `Error: ${err.message}\n${frames}`;
  }
  return err;
}

/** Swappable so tests can assert the contract without importing the diagnostics SDK. */
let reportDbValueRunaway: (label: string, applies: number) => void = (label, applies) => {
  reportError(__buildDbValueRunawayError(label, applies, takeRunawayWriterStack()), {
    origin: 'db-value-runaway',
  });
};

/**
 * Record one value apply and decide whether it may proceed. Returns `false` when the loop-breaker has
 * tripped for this synchronous burst — the caller must then SKIP `setValue` (and skip advancing
 * `answeredKey`, so a genuine later change still reloads).
 */
function noteApplyAllowed(label: string): boolean {
  runawayApplyCount += 1;
  if (!runawayResetScheduled) {
    runawayResetScheduled = true;
    // Macrotask reset: fires only when the event loop gets to breathe. A microtask feedback loop
    // never yields to it, which is exactly why the count can climb to the limit during a runaway.
    setTimeout(() => {
      runawayApplyCount = 0;
      runawayResetScheduled = false;
    }, 0);
  }
  if (runawayApplyCount > RUNAWAY_APPLY_LIMIT) {
    const now = Date.now();
    if (now - runawayLastReportAt >= RUNAWAY_REPORT_THROTTLE_MS) {
      runawayLastReportAt = now;
      reportDbValueRunaway(label, runawayApplyCount);
    }
    return false;
  }
  return true;
}

/** Test seam: replace the runaway reporter (default files a handled Sentry error). */
export function __setDbValueRunawayReporter(fn: (label: string, applies: number) => void): void {
  reportDbValueRunaway = fn;
}

/** Test seam: clear the loop-breaker's counters between cases. */
export function __resetDbValueRunawayBreaker(): void {
  runawayApplyCount = 0;
  runawayResetScheduled = false;
  runawayLastReportAt = 0;
}

/** Per-loader options for {@link useDbValue} / {@link useDbValueWithStatus}. */
type DbValueOptions = {
  /** Breadcrumb name for the diagnostic; defaults to the loader function's own name. */
  label?: string;
  /**
   * Defer the loader until after interactions/animations settle, so a tab press or navigation paints
   * (and the touch that triggered it is handled) BEFORE a potentially heavy synchronous scan runs on the
   * JS thread. On for the landing-surface hogs (`usePeople`/`useTodayData`): at 8.3k contacts the first
   * `listPeople`/`getTodayData` scan is ~600ms+, and running it inline in the mount effect blocked the
   * Today tab's own transition. Mirrors {@link useDbValueWithStatus}, which always defers; kept opt in so
   * the many cheap single-row loaders (`getSetting`, `getPerson`) still populate on the next tick.
   */
  defer?: boolean;
  /**
   * The tab this loader's result is rendered on. When set, the loader does NOT run while another tab is
   * the visible surface, or while the app is backgrounded — it reloads when the surface comes back (see
   * {@link useSurfaceVisible} and `lib/surface-visibility`). Leave unset for anything read by more than
   * one surface, or by a non-tab route: an ungated loader behaves exactly as it did before the gate.
   */
  surface?: SurfaceName;
};

/**
 * A stable key for "which question is this hook currently answering" — the store version plus the
 * subject (`deps`).
 *
 * It exists so re-opening a gated surface that missed NOTHING does not re-run its loaders. Tab flipping
 * is the common case that makes this load-bearing: the capture caught 38 tab presses in 93 seconds, and
 * without this every one of them would have re-run the destination tab's whole loader set.
 *
 * Every `deps` in this file is a primitive (an id, a key, a count), so joining them is exact. A
 * non-primitive dep would stringify to a constant and could hide a real subject change, so this
 * deliberately handles only what the file actually passes — `use-dunbar-data.gate.test.ts` pins that.
 */
function subjectKey(version: number, deps: readonly unknown[]): string {
  return `${version}\u0000${deps.map((d) => String(d)).join('\u0000')}`;
}

/**
 * Run an async repository loader and re-run it whenever the database changes,
 * so screens reflect quick-logs and imports without manual refresh.
 */
function useDbValue<T>(
  loader: () => Promise<T>,
  initial: T,
  deps: unknown[] = [],
  options: DbValueOptions = {},
): T {
  const { label, defer = false, surface } = options;
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  const visible = useSurfaceVisible(surface);
  const [value, setValue] = useState<T>(initial);
  // The question `value` currently answers. Set only once a load has actually been APPLIED, so a load
  // cancelled mid-flight (the surface hid, the subject changed, the screen unmounted) leaves this at the
  // previous key and is retried — a gate must never be able to strand a stale value on screen.
  const answeredKey = useRef<string | null>(null);
  const wantKey = subjectKey(version, deps);

  useEffect(() => {
    // Not on screen: hold the last value and skip the work entirely. The effect re-runs the moment
    // `visible` flips back, and `wantKey` will then differ from `answeredKey` for anything that changed
    // while we were hidden, so the reload is automatic rather than bookkept.
    if (!visible) return;
    if (answeredKey.current === wantKey) return;
    let alive = true;
    const lbl = loadLabel(loader, label);
    const start = (): void => {
      trackLoad(lbl, loader).then((v) => {
        if (!alive) return;
        // Loop-breaker: skip (and don't advance `answeredKey`) when a write→bump→reload feedback loop
        // is detected, so it can't peg React's nested-update limit into a crash. See `noteApplyAllowed`.
        if (!noteApplyAllowed(lbl)) return;
        answeredKey.current = wantKey;
        setValue(v);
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
  }, [wantKey, visible]);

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
  options: DbValueOptions = {},
): DbValueStatus<T> {
  // Defaults to deferring (the original behaviour), but a CHEAP first-paint loader can opt OUT with
  // `defer: false` so it runs inline in the mount effect instead of queueing behind
  // `InteractionManager` — which matters because the interaction queue is FIFO on one JS thread, so a
  // deferred fast query otherwise waits out the heavy `listPeople` scan (~600ms) registered before it.
  const { label, surface, defer = true } = options;
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  const visible = useSurfaceVisible(surface);
  const [value, setValue] = useState<T>(initial);
  const [loading, setLoading] = useState(true);
  // See {@link useDbValue}: applied-only, so a cancelled load is retried rather than stranding a value.
  const answeredKey = useRef<string | null>(null);
  const wantKey = subjectKey(version, deps);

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
    // Not on screen: keep the last value (and the last `loading`) and skip the work. Re-runs on the flip
    // back, where an unchanged `wantKey` means nothing was missed and there is nothing to recompute.
    if (!visible) return;
    if (answeredKey.current === wantKey) return;
    let alive = true;
    const lbl = loadLabel(loader, label);
    // Run the loader (which may be heavy + synchronous), then publish value + clear loading.
    const start = (): void => {
      trackLoad(lbl, loader).then((v) => {
        if (!alive) return;
        // Loop-breaker: skip when a write→bump→reload feedback loop is detected (see `noteApplyAllowed`).
        if (!noteApplyAllowed(lbl)) return;
        answeredKey.current = wantKey;
        setValue(v);
        setLoading(false);
      });
    };
    // Eager: run inline so a cheap first-paint query isn't stuck behind the interaction queue.
    if (!defer) {
      start();
      return () => {
        alive = false;
      };
    }
    // Deferred (default): wait for interactions/animations to settle so the loading state paints
    // first, then the compute runs and populates.
    const task = InteractionManager.runAfterInteractions(start);
    return () => {
      alive = false;
      task.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantKey, visible]);

  return { value, loading };
}

export function usePeople(): Person[] {
  // Deferred: the whole-list load is the single biggest synchronous scan in the app (~600ms+ at 8.3k
  // contacts on a cold mount), so let the screen paint before it runs. Steady-state bumps fold in O(1)
  // (see `tryFoldCirclePatches`); this only moves the FIRST scan off the interaction frame.
  //
  // NOT surface-gated on purpose. The people list is read by Circles, Today, the global search and the
  // person screen, so no single tab owns it — and it is the one loader the fold already reduced to O(1),
  // so it is not what a gate would be buying. It IS still held back while the app is backgrounded, which
  // the gate does for every caller.
  return useDbValue(listPeople, [], [], { defer: true });
}

const EMPTY_PEOPLE: Person[] = [];

/**
 * Like {@link usePeople}, but also reports whether the first whole-list scan is
 * still in flight — so a screen can hold its body blank until people resolve
 * rather than flashing an empty ("all caught up") state on the DEFERRED first
 * paint, and can still tell that apart from a genuinely-empty account.
 *
 * Uses the SAME `listPeople` loader, so a caller reading this MUST NOT also call
 * `usePeople` (that would run the heavy scan twice) — read `.value` from here.
 */
export function usePeopleWithStatus(): DbValueStatus<Person[]> {
  return useDbValueWithStatus(listPeople, EMPTY_PEOPLE, []);
}

/** How far back the fast inbox first-paint query looks — kept in step with the stream's own
 * `CONVERSATION_WINDOW_MS` so it can't surface a row the stream would then window out. */
const RECENT_CONVERSATION_WINDOW_MS = 180 * 24 * 60 * 60 * 1000;
/** Cap on the fast first-paint query. Comfortably more than a screenful; the full list fills the rest. */
const RECENT_CONVERSATION_LIMIT = 200;

/**
 * The recent-contact subset the Today inbox paints FIRST, so it isn't held blank behind the full
 * {@link usePeopleWithStatus} scan (all rows + two touchpoint scans, ~600ms+ at ~8k contacts). Backed
 * by the cheap {@link listRecentConversations} query (windowed + capped, no touchpoint scans), so it
 * resolves fast; the full people list loads right behind it and takes over. Read ONLY by the inbox.
 */
export function useRecentConversationsWithStatus(): DbValueStatus<Person[]> {
  return useDbValueWithStatus(
    () => listRecentConversations(Date.now() - RECENT_CONVERSATION_WINDOW_MS, RECENT_CONVERSATION_LIMIT),
    EMPTY_PEOPLE,
    [],
    // Eager on purpose: this is the inbox's fast first-paint query and is cheap (windowed + capped, no
    // touchpoint scans). Deferring it would queue it behind the heavy `listPeople` scan on the JS
    // thread — the exact ~600ms wait this subset exists to skip — so it runs inline instead.
    { defer: false, label: 'listRecentConversations' },
  );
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
  //
  // Gated to Today, its only reader. Measured at 2393ms in the `getTodayData`/`calendarMeetups` pair on a
  // resume bump the user took while sitting on CIRCLES — the tab was mounted from an earlier visit and
  // kept re-deriving the day's nudges over 8.3k people for a screen nobody was looking at.
  return useDbValue(getTodayData, EMPTY_TODAY, [], { defer: true, surface: 'today' });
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
  // Gated to Insights, and deferred, because this was the single worst offender in the 2026-08-17
  // capture: 2465ms on a bump taken while the user was on Circles, and 3215ms on the resume bump. It
  // counts touchpoints twice and re-derives drifting + the circle split over every person, so it is
  // roughly a whole extra people pass — for a screen that was not on screen.
  return useDbValue(getInsights, EMPTY_INSIGHTS, [], { defer: true, surface: 'insights' });
}

/** The connection-type breakdown (Contacts/Calendar/Messages + overlaps) for Insights. */
export function useConnectionOverlap(): ConnectionOverlap {
  return useDbValue(getConnectionOverlap, EMPTY_OVERLAP, [], {
    defer: true,
    surface: 'insights',
  });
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
    [],
    { surface: 'insights' },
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

const NO_RECENTLY_UPDATED: Person[] = [];
/**
 * Friends updated within the last 7 days (kept in their home ring) — the source
 * for the Today/Inbox "Recently updated" reminder tier. Most-recently-updated
 * first. Reuses the shared stable-empty constant so an empty result never churns
 * the inbox memo.
 */
export function useRecentlyUpdatedPeople(): Person[] {
  return useDbValue(listRecentlyUpdatedPeople, NO_RECENTLY_UPDATED);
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
 *
 * Gated to Settings, its only reader: the count is a `hidden = 1` scan of every person row and the
 * capture clocked it at 2126ms on a bump the user took on Circles. It is also read-set gated in the
 * repository now, so even while Settings IS open a bump that wrote no person row costs nothing.
 */
export function useRemovedPeopleCount(): number {
  return useDbValue(countRemovedPeople, 0, [], { defer: true, surface: 'settings' });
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
  // Gated to Settings — where the BADGE reads it — because the union-find scan cost 1821ms on a bump the
  // user took on Circles. The `/duplicates` screen is a non-tab route, so the active surface there is
  // "unknown" and the gate opens for it; the per-version cache above then means the still-mounted Settings
  // badge and the screen share that one computation rather than each running their own.
  const { value, loading } = useDbValueWithStatus(findDuplicateCandidatesShared, [], [], {
    surface: 'settings',
  });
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
    { surface: 'insights' },
  );
}

const NO_IMPORT_EVENTS: ImportEventRow[] = [];
/**
 * Past import events (most-recent-first) for the Settings ▸ Import history
 * section, reactive so a fresh import surfaces in the log without a manual
 * refresh. Empty on web / no-database.
 */
export function useImportEvents(): ImportEventRow[] {
  return useDbValue(listImportEvents, NO_IMPORT_EVENTS, [], { surface: 'settings' });
}

const NO_ACTION_EVENTS: ActionEventRow[] = [];
/**
 * The reversible actions (merges / deletes / circle moves) the user has taken
 * recently, most-recent-first, for the Settings ▸ History "recent actions" list.
 * Reactive so a fresh action — and its later Undo — surfaces without a manual
 * refresh. Empty on web / no-database.
 */
export function useRecentActions(): ActionEventRow[] {
  return useDbValue(listRecentActions, NO_ACTION_EVENTS, [], { surface: 'settings' });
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
  return useDbValue(async () => groupMeetupsMemoized(await listCalendarMeetups()), NO_MEETUPS, [], {
    label: 'calendarMeetups',
    surface: 'where',
  });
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
    { label: 'calendarMeetups', surface: 'where' },
  );
}

const NO_PLACE_COORDS: PlaceCoordRow[] = [];
/**
 * Cached on-device geocode results for meet-up places, reactive to imports and
 * to the background geocoder writing new coordinates. Feeds the Where map's
 * markers; the pure `buildPlaceMarkers` helper turns these into pins.
 *
 * Deferred: this ran INLINE in the mount effect, i.e. on the Where tab's own
 * transition frame — the frame the shell-first gate (`app/(tabs)/where.tsx`) and
 * `DeferredWhereMap` exist to keep clear. The 2026-08-19 capture measured
 * the scan at 115–123ms there. Nothing paints sooner for it: the markers it feeds
 * also need `useCalendarMeetupsWithStatus`, which already defers, so the map
 * cannot draw a pin before that lands either way.
 */
export function usePlaceCoords(): PlaceCoordRow[] {
  return useDbValue(listPlaceCoords, NO_PLACE_COORDS, [], { defer: true, surface: 'where' });
}

const NO_ADDED_LOCATIONS: AddedLocationPerson[] = [];
/**
 * Manually-added people carrying an add-location coordinate stamp, reactive to
 * the background capture patching a new contact's row after add. Feeds the Where
 * location search so a contact added "while in Cannes" appears under a Cannes
 * search even when there's no calendar meet-up there.
 *
 * Deferred: read ONLY by the Where place-search path (`runPlaceSearch`), so it
 * contributes nothing to the tab's first paint — no pin, no camera, no timeline
 * row — yet it was the first thing to run on the transition frame, at 79–172ms in
 * the 2026-08-19 capture. After interactions is still far ahead of the earliest
 * possible search submit.
 */
export function usePeopleAddedLocations(): AddedLocationPerson[] {
  return useDbValue(listPeopleAddedLocations, NO_ADDED_LOCATIONS, [], {
    defer: true,
    surface: 'where',
  });
}
