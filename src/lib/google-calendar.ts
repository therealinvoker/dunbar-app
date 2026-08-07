import {
  type CalendarMeeting,
  getSetting,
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

/**
 * Settings key under which the birthday-titled events seen on this device's calendars are parked, as a
 * JSON `{ v, at, events }` blob. Read by the DESKTOP Assistant's birthday miner
 * (`dunbar-desktop/lib/appdb.listCalendarBirthdayEvents`, which pins the same literal).
 *
 * WHY THESE LIVE HERE AND NOT IN THE GRAPH. The importer's contract is that a calendar event becomes a
 * MEETING — a touchpoint on the person you met — which is why {@link meetingsFromEvents} emits one row
 * per non-self ATTENDEE and produces nothing for an event with no guests. That contract is right: a
 * solo event carries no relationship signal, and admitting one into `touchpoints` would invent a
 * meeting that never happened, moving last-contact dates, cadence and the "where we met" map.
 *
 * But the canonical birthday event — all-day, yearly, solo "Sarah's birthday" — is EXACTLY that shape,
 * so the single highest-value birthday signal on a calendar was structurally invisible: dropped before
 * anything was stored, with only a drop tally to show for it. Parking those titles in a device-local
 * settings row keeps both properties at once. They are not in the graph, so they cannot pollute a
 * relationship, a cadence, or a meeting; and they are on disk, so the miner can read them.
 *
 * Per-device (see `data/device-local-settings.ts`) because it describes THIS device's calendars, and it
 * is rewritten on every background sync — the same admission bar `cal_last_import_diag` meets.
 */
export const CAL_BIRTHDAY_EVENTS_KEY = 'cal_birthday_events';

/** Wire version of the birthday-event blob — bump if the per-event shape changes incompatibly. */
const CAL_BIRTHDAY_EVENTS_VERSION = 1;

/**
 * How many birthday events the blob retains, newest first. A bound on a pathological calendar; a
 * decade of yearly birthdays for a hundred people still fits, and the miner only needs 2+ years of any
 * one title to call it recurring.
 */
const MAX_BIRTHDAY_EVENTS = 2000;

/**
 * Birthday language in an event TITLE. Deliberately narrow: this is the ONLY thing that lets an event
 * past the meeting contract, so it admits the two unambiguous words and nothing that merely suggests
 * one. Mirrored (with the same reasoning) by `TITLE_CUE_RE` in dunbar-desktop/lib/calendarBirthdays.js,
 * which does the actual parsing — this end only decides what is worth keeping.
 */
const BIRTHDAY_TITLE_RE = /(?<![a-z0-9])(birthdays?|b-?days?)(?![a-z0-9])/i;

/** One birthday-titled calendar event, as persisted for the desktop miner. */
export type CalBirthdayEvent = {
  title: string;
  /** Epoch ms of the event start (UTC midnight for an all-day event — see `allDay`). */
  occurredAt: number;
  /** True when the event came from a bare `start.date`; the miner needs this to read the right day. */
  allDay: boolean;
  /** Google's own event classification when it supplies one — `'birthday'` is structured, not parsed. */
  eventType: string | null;
  /**
   * `birthdayProperties.type` for a structured event: `'birthday'` | `'anniversary'` | `'custom'` |
   * `'other'` | `'self'`, or null when Google supplies none.
   *
   * NEEDED because `eventType: 'birthday'` is BROADER than a birthday — it covers every special
   * annual date synced from Google Contacts. The miner's structured shortcut is the only path that
   * accepts a SINGLE event instance (bypassing the same-day-across-2-years test), so admitting an
   * anniversary there would write it as a birthday off one row.
   */
  birthdayType: string | null;
};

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
): { meetings: CalendarMeeting[]; birthdays: CalBirthdayEvent[]; drops: CalImportDrops } {
  const out: CalendarMeeting[] = [];
  // The SECOND, parallel output: birthday-titled events, kept whatever the attendee filter decides
  // about them as meetings. See CAL_BIRTHDAY_EVENTS_KEY for why they need their own channel.
  const birthdays: CalBirthdayEvent[] = [];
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

    // The event title, shared by every attendee of the event.
    const rawTitle = typeof e.summary === 'string' ? decodeHtmlEntities(e.summary).trim() : '';
    const title = rawTitle || undefined;

    // Recorded BEFORE any of the meeting filters below, because every one of them is a reason this
    // event is not a MEETING — never a reason it isn't a birthday. The all-hands cap and, above all,
    // the no-non-self-attendee drop are exactly what hid the solo "Sarah's birthday" row.
    if (rawTitle && BIRTHDAY_TITLE_RE.test(rawTitle)) {
      birthdays.push({
        title: rawTitle,
        occurredAt,
        // A bare `start.date` is a whole-day event; `Date.parse` reads it as UTC midnight, so the
        // consumer has to know which timezone the instant means before it can name the day.
        allDay: !e.start?.dateTime && Boolean(e.start?.date),
        eventType: typeof e.eventType === 'string' ? e.eventType : null,
        birthdayType: typeof e.birthdayProperties?.type === 'string' ? e.birthdayProperties.type : null,
      });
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
    birthdays,
    drops: {
      noStart: droppedNoStart,
      tooMany: droppedTooMany,
      noNonSelfAttendee: droppedNoNonSelfAttendee,
    },
  };
}

/**
 * Fold this run's birthday events into whatever is already stored, newest first.
 *
 * A MERGE, not a write: the background sync runs INCREMENTALLY (`sinceMs` → only the tail of the
 * window is re-fetched) and once per connected ACCOUNT, so replacing the blob would throw away every
 * event outside the current window and every event belonging to the other account — leaving the miner
 * with one year of one calendar and no way to see that a title recurs. Deduped by (title, start) so a
 * re-scanned overlap doesn't grow the list, and capped by dropping the OLDEST.
 */
export function mergeBirthdayEvents(
  stored: CalBirthdayEvent[],
  incoming: CalBirthdayEvent[],
): CalBirthdayEvent[] {
  const byKey = new Map<string, CalBirthdayEvent>();
  for (const e of [...incoming, ...stored]) {
    if (!e || !e.title || !Number.isFinite(e.occurredAt)) continue;
    const key = `${e.title.toLowerCase()}\u0000${e.occurredAt}`;
    if (!byKey.has(key)) byKey.set(key, e);
  }
  return [...byKey.values()].sort((a, b) => b.occurredAt - a.occurredAt).slice(0, MAX_BIRTHDAY_EVENTS);
}

/** The birthday events already stored on this device ([] when absent or unparseable). */
async function readStoredBirthdayEvents(): Promise<CalBirthdayEvent[]> {
  try {
    const raw = await getSetting(CAL_BIRTHDAY_EVENTS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && Array.isArray(parsed.events) ? (parsed.events as CalBirthdayEvent[]) : [];
  } catch {
    return [];
  }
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
  const birthdayEvents: CalBirthdayEvent[] = [];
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
    const { meetings: calMeetings, birthdays: calBirthdays, drops: calDrops } = meetingsFromEvents(events, self);
    meetings.push(...calMeetings);
    birthdayEvents.push(...calBirthdays);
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

  // The birthday-event channel. Best-effort for the same reason the diagnostic is: this is a side
  // signal for the desktop Assistant, and failing to park it must never fail an import that already
  // recorded every meeting it found.
  try {
    const merged = mergeBirthdayEvents(await readStoredBirthdayEvents(), birthdayEvents);
    if (merged.length) {
      await setSetting(
        CAL_BIRTHDAY_EVENTS_KEY,
        JSON.stringify({ v: CAL_BIRTHDAY_EVENTS_VERSION, at: new Date().toISOString(), events: merged }),
      );
    }
  } catch {
    // Never break the import over a side channel.
  }

  // `self` is now the SET of the user's own addresses; the result surfaces a
  // single representative "me" email (the first owned address) for the caller.
  return { newMeetings, people: affectedEmails.length, email: [...self][0] ?? '' };
}
