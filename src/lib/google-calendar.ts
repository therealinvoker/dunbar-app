import {
  type CalendarMeeting,
  recomputeCalendarPeople,
  recordCalendarMeetings,
  setSetting,
} from '@/data/repository';
import { isDebugLoggingEnabled } from '@/lib/debug-flag';
import { fetchWithTimeout } from '@/lib/fetch-timeout';
import { decodeHtmlEntities } from '@/lib/html-entities';

/**
 * Settings key under which the LAST calendar import's summary is persisted (as a JSON
 * `CalImportDiag`). Surfaced read-only in Settings ▸ Connections so a user on a production
 * device — where `console.log` is invisible — can READ the real import numbers (newest stored
 * event, fetched/created totals, drop tallies) and copy them to us. Exported so the UI reads
 * the same key it is written under (no duplicated string literal).
 */
export const CAL_IMPORT_DIAG_KEY = 'cal_last_import_diag';

/** Drop-reason tallies for one batch of fetched events (see `meetingsFromEvents`). */
export type CalImportDrops = {
  /** No parseable start date/time. */
  noStart: number;
  /** More attendees than `MAX_ATTENDEES` (all-hands / mailing lists). */
  tooMany: number;
  /** Parsed & within the size cap but no attendee other than the user. */
  noNonSelfAttendee: number;
};

/** Compact, human-readable summary of one `importGoogleCalendar` run, persisted for diagnostics. */
export type CalImportDiag = {
  /** ISO timestamp of when this summary was built (end of the run). */
  at: string;
  mode: 'full-backfill' | 'incremental';
  /** ISO fetch-window bounds actually queried. */
  timeMin: string;
  timeMax: string;
  /** One entry per calendar on the account; `firstStart`/`lastStart` are ISO or `'none'`. */
  calendars: { id: string; fetched: number; firstStart: string; lastStart: string }[];
  totals: { builtMeetings: number; newMeetings: number; affectedPeople: number };
  drops: CalImportDrops;
};

/** ISO of the earliest/latest parseable event start in a batch (for `[cal-import]` diagnostics). */
function startBounds(events: Json[]): { first: string; last: string; count: number } {
  const starts = events
    .map((e) => (e.start?.dateTime ?? e.start?.date) as string | undefined)
    .map((s) => (s ? Date.parse(s) : NaN))
    .filter((n) => !Number.isNaN(n))
    .sort((a, b) => a - b);
  return {
    count: starts.length,
    first: starts.length ? new Date(starts[0]).toISOString() : 'none',
    last: starts.length ? new Date(starts[starts.length - 1]).toISOString() : 'none',
  };
}

const CAL_API = 'https://www.googleapis.com/calendar/v3';
// Ten years of history to match the on-device calendar scan; the circle
// derivation itself only looks at the last 12 months, but the deeper pull
// captures long-running recurring relationships.
const LOOKBACK_MS = 10 * 365 * 24 * 60 * 60 * 1000;
// Also pull one year of UPCOMING events. A calendar is mostly about meetings yet
// to happen; a `timeMax` pinned to "now" (the old behavior) never captured a
// single future meeting, and dropped events created for later today. `Where`
// plots past and future meet-ups alike, so the window has to straddle now.
const LOOKAHEAD_MS = 365 * 24 * 60 * 60 * 1000;
// Per-calendar memory bound. With `orderBy=startTime` the API returns events
// oldest→newest, so when a very dense calendar exceeds this we trim from the
// FRONT (oldest) and keep the most-recent slice — we NEVER discard the newest.
// (The previous code broke the pagination loop the moment it reached this count
// which, combined with the API's unspecified DEFAULT order, silently dropped
// every event past an arbitrary ~10k prefix — walling `Where` off at whatever
// date that prefix happened to end on.)
const MAX_EVENTS_PER_CAL = 10000;
// Skip large invites (all-hands, mailing lists) — they aren't a 1:1 signal.
const MAX_ATTENDEES = 8;

type Json = Record<string, any>;

async function authedGet(url: string, token: string): Promise<Json> {
  const res = await fetchWithTimeout(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Calendar API ${res.status}`);
  return (await res.json()) as Json;
}

/**
 * Calendar ids the user can read, plus the set of the user's OWN calendar
 * addresses. A Google account commonly owns MORE than one calendar/email
 * (e.g. a primary `mrholmes@gmail.com` plus `ryanh@loi.vc`); every entry whose
 * `accessRole === 'owner'` (and any `primary`) is the user, so all of them go
 * into `self`. This lets attendee-matching recognise an event whose only other
 * guest is just ANOTHER of the user's own addresses as self-only.
 */
async function getCalendars(token: string): Promise<{ ids: string[]; self: Set<string> }> {
  const data = await authedGet(`${CAL_API}/users/me/calendarList`, token);
  const items = (data.items as Json[]) ?? [];
  const self = new Set<string>();
  const ids: string[] = [];
  for (const it of items) {
    ids.push(String(it.id));
    if (it.primary || it.accessRole === 'owner') self.add(String(it.id).toLowerCase());
  }
  return { ids, self };
}

async function listEvents(
  token: string,
  calId: string,
  timeMin: string,
  timeMax: string,
): Promise<Json[]> {
  const events: Json[] = [];
  let pageToken: string | undefined;
  do {
    const url =
      `${CAL_API}/calendars/${encodeURIComponent(calId)}/events` +
      // `orderBy=startTime` (valid because `singleEvents=true`) makes the result
      // order deterministic (ascending by start) instead of the API's
      // "unspecified, stable" default — so the tail-trim below reliably keeps the
      // NEWEST events rather than an arbitrary prefix.
      `?singleEvents=true&orderBy=startTime&maxResults=2500&timeMin=${timeMin}&timeMax=${timeMax}` +
      (pageToken ? `&pageToken=${pageToken}` : '');
    const data = await authedGet(url, token).catch(() => null);
    if (!data) break;
    for (const e of (data.items as Json[]) ?? []) events.push(e);
    // Bound memory WITHOUT dropping recent events: pages are ascending by start,
    // so trim the oldest overflow and keep the most-recent `MAX_EVENTS_PER_CAL`.
    // Crucially we do NOT break out of the loop while `nextPageToken` remains —
    // that early break is exactly what walled off events past the cap.
    if (events.length > MAX_EVENTS_PER_CAL) events.splice(0, events.length - MAX_EVENTS_PER_CAL);
    pageToken = data.nextPageToken as string | undefined;
  } while (pageToken);
  return events;
}

/**
 * Turn calendar events into one meeting per (attendee, event start). Returns the built meetings
 * plus the per-batch drop tallies so `importGoogleCalendar` can aggregate them into the persisted
 * diagnostic; the `[cal-import]` console logging is unchanged (still gated by `DUNBAR_DEBUG`).
 */
function meetingsFromEvents(
  events: Json[],
  self: Set<string>,
): { meetings: CalendarMeeting[]; drops: CalImportDrops } {
  const out: CalendarMeeting[] = [];
  // Drop-reason tallies — surfaced under DUNBAR_DEBUG so we can tell, for a batch
  // of fetched events, exactly WHY recent ones produced no meeting (the Oct-2022
  // wall). `noNonSelfAttendee` counts events that parsed & fit the size cap but
  // had zero attendees other than the user — the classic "solo calendar" cause.
  let droppedNoStart = 0;
  let droppedTooMany = 0;
  let droppedNoNonSelfAttendee = 0;
  for (const e of events) {
    const startStr = (e.start?.dateTime ?? e.start?.date) as string | undefined;
    if (!startStr) {
      droppedNoStart += 1;
      continue;
    }
    const occurredAt = Date.parse(startStr);
    if (Number.isNaN(occurredAt)) {
      droppedNoStart += 1;
      continue;
    }

    const attendees = (e.attendees as Json[]) ?? [];
    if (attendees.length > MAX_ATTENDEES) {
      droppedTooMany += 1;
      continue;
    }

    // `location` is a free-text place string already returned under
    // `calendar.readonly` (the events list isn't field-filtered), shared by
    // every attendee of the event. Decode HTML entities so stored text is clean.
    const rawLocation = typeof e.location === 'string' ? decodeHtmlEntities(e.location).trim() : '';
    const location = rawLocation || undefined;

    // The event title, shared by every attendee of the event.
    const rawTitle = typeof e.summary === 'string' ? decodeHtmlEntities(e.summary).trim() : '';
    const title = rawTitle || undefined;

    // The event description/notes, shared by every attendee of the event. Also
    // returned under `calendar.readonly` since the events list isn't field-filtered.
    // Calendar descriptions commonly carry HTML entities (e.g. `&#39;`) — decode them.
    const rawDescription =
      typeof e.description === 'string' ? decodeHtmlEntities(e.description).trim() : '';
    const description = rawDescription || undefined;

    const participants: Json[] = [...attendees];
    if (e.organizer?.email) participants.push(e.organizer);

    const before = out.length;
    const seen = new Set<string>();
    for (const a of participants) {
      if (!a?.email || a.self || a.resource) continue;
      const email = String(a.email).toLowerCase();
      if (!email || self.has(email) || seen.has(email)) continue;
      seen.add(email);
      out.push({
        email,
        name: a.displayName || email.split('@')[0],
        occurredAt,
        location,
        title,
        description,
      });
    }
    if (out.length === before) droppedNoNonSelfAttendee += 1;
  }
  if (isDebugLoggingEnabled()) {
    // eslint-disable-next-line no-console
    console.log(
      `[cal-import] filter: events=${events.length} → meetings=${out.length} | ` +
        `dropped noStart=${droppedNoStart} tooMany(>${MAX_ATTENDEES})=${droppedTooMany} ` +
        `noNonSelfAttendee=${droppedNoNonSelfAttendee} | self=${[...self].join(',') || '(empty)'}`,
    );
  }
  return {
    meetings: out,
    drops: {
      noStart: droppedNoStart,
      tooMany: droppedTooMany,
      noNonSelfAttendee: droppedNoNonSelfAttendee,
    },
  };
}

export type GoogleCalendarProgress = (fraction: number) => void;

export type GoogleCalendarResult = { newMeetings: number; people: number; email: string };

export type GoogleCalendarImportOptions = {
  /**
   * Lower bound (epoch ms) for the fetch window. Omitted → the full 10-year
   * backfill (first connect). The background auto-sync passes a RECENT point so
   * a periodic refresh only re-scans the tail of the window (cheap), relying on
   * the idempotent dedupe in `recordCalendarMeetings` for the overlap.
   */
  sinceMs?: number;
};

/** Pull Google Calendar meetings and fold attendees into the graph. */
export async function importGoogleCalendar(
  token: string,
  onProgress?: GoogleCalendarProgress,
  options?: GoogleCalendarImportOptions,
): Promise<GoogleCalendarResult> {
  const { ids, self } = await getCalendars(token);
  const now = Date.now();
  const lowerBound = options?.sinceMs != null ? Math.min(options.sinceMs, now) : now - LOOKBACK_MS;
  const timeMin = new Date(lowerBound).toISOString();
  const timeMax = new Date(now + LOOKAHEAD_MS).toISOString();

  const debug = isDebugLoggingEnabled();
  if (debug) {
    // eslint-disable-next-line no-console
    console.log(
      `[cal-import] window: ${timeMin} → ${timeMax} | calendars=${ids.length} | ` +
        `mode=${options?.sinceMs != null ? 'incremental' : 'full-backfill'}`,
    );
  }

  const meetings: CalendarMeeting[] = [];
  // Per-calendar rows + aggregated drop tallies for the persisted diagnostic (Part of the
  // in-app "Last sync details" panel — see `CAL_IMPORT_DIAG_KEY`).
  const calendars: CalImportDiag['calendars'] = [];
  const drops: CalImportDrops = { noStart: 0, tooMany: 0, noNonSelfAttendee: 0 };
  let scanned = 0;
  for (const calId of ids) {
    const events = await listEvents(token, calId, timeMin, timeMax);
    const b = startBounds(events);
    if (debug) {
      // eslint-disable-next-line no-console
      console.log(
        `[cal-import] cal="${calId}" fetched=${events.length} ` +
          `(datedStarts=${b.count}) firstStart=${b.first} lastStart=${b.last}`,
      );
    }
    const { meetings: calMeetings, drops: calDrops } = meetingsFromEvents(events, self);
    meetings.push(...calMeetings);
    drops.noStart += calDrops.noStart;
    drops.tooMany += calDrops.tooMany;
    drops.noNonSelfAttendee += calDrops.noNonSelfAttendee;
    calendars.push({ id: calId, fetched: events.length, firstStart: b.first, lastStart: b.last });
    scanned += 1;
    onProgress?.(ids.length ? scanned / ids.length : 1);
  }

  const { newMeetings, affectedEmails } = await recordCalendarMeetings(meetings);
  await recomputeCalendarPeople(affectedEmails);
  if (debug) {
    // eslint-disable-next-line no-console
    console.log(
      `[cal-import] store: builtMeetings=${meetings.length} newMeetings=${newMeetings} ` +
        `affectedPeople=${affectedEmails.length}`,
    );
  }

  // Persist a compact summary of THIS run (not gated by debug) so the "Last sync details" panel
  // can surface the real numbers on a production device. A persistence failure must never break
  // the import itself, so the write is best-effort.
  const diag: CalImportDiag = {
    at: new Date().toISOString(),
    mode: options?.sinceMs != null ? 'incremental' : 'full-backfill',
    timeMin,
    timeMax,
    calendars,
    totals: {
      builtMeetings: meetings.length,
      newMeetings,
      affectedPeople: affectedEmails.length,
    },
    drops,
  };
  try {
    await setSetting(CAL_IMPORT_DIAG_KEY, JSON.stringify(diag));
  } catch {
    // Diagnostics are non-essential — swallow any persistence error.
  }

  // `self` is now the SET of the user's own addresses; the result surfaces a
  // single representative "me" email (the first owned address) for the caller.
  return { newMeetings, people: affectedEmails.length, email: [...self][0] ?? '' };
}
