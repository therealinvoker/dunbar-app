/**
 * Pure birthday logic — no I/O, so every rule here is unit-tested in isolation.
 *
 * Given people (with a stored birthday + circle) plus the user's notification
 * settings, this module decides who is IN SCOPE, when their next birthday falls
 * (local time), which upcoming ones to actually schedule, and which stored rows
 * a one-time device backfill should update. The runtime wrappers
 * (`@/lib/birthday-notifications`, `@/lib/birthday-backfill`) wire these to
 * expo-notifications, expo-contacts, and the repository.
 */

import {
  type CircleScope,
  defaultCircleIncluded,
  isCircleIncluded,
  parseScope,
  serializeScope,
} from '@/lib/circle-scope';
import { DAY_MS } from '@/lib/rhythm';

// The per-circle inclusion model lives in the shared `@/lib/circle-scope` helper.
// Re-exported here so existing birthday callers/tests keep importing it from this
// module.
export { defaultCircleIncluded, isCircleIncluded, parseScope, serializeScope };

/** A birthday stored human-indexed: month 1-12, day 1-31, optional year. */
export type Birthday = { month: number; day: number; year?: number };

/** The minimal person shape the scheduler reasons about. */
export type BirthdayPerson = {
  id: string;
  name: string;
  circle: string;
  /** 1-12 */
  month: number;
  /** 1-31 */
  day: number;
};

/** Per-circle inclusion overrides, keyed by circle key. Absent ⇒ use the default. */
export type BirthdayScope = CircleScope;

export type BirthdaySettings = {
  enabled: boolean;
  /** local hour (0-23) the reminder fires on the birthday morning */
  hour: number;
  scope: BirthdayScope;
};

/**
 * Settings keys backing the Birthday reminder preferences (Settings ▸
 * Notifications ▸ Birthdays). Defined here in the pure module so non-notification
 * surfaces (e.g. the Today rhythm deck) can read the same enable + per-circle
 * scope gate without importing the native `expo-notifications` runtime. The
 * `@/lib/birthday-notifications` module re-exports these for its own callers.
 */
export const BIRTHDAY_ENABLED_SETTING = 'birthday_reminders_enabled';
export const BIRTHDAY_HOUR_SETTING = 'birthday_reminder_hour';
export const BIRTHDAY_SCOPE_SETTING = 'birthday_scope';

/** Default reminder time: 9:00am local. */
export const BIRTHDAY_DEFAULT_HOUR = 9;

/**
 * Birthday reminders are ON by default for fresh/reset installs (opt-out): the
 * enable flag is absent until the user touches it, so absence resolves to
 * enabled. An existing user who explicitly turned it off has a stored `'0'` and
 * keeps that — only a never-set / reset install falls through to this default.
 */
export const BIRTHDAY_ENABLED_DEFAULT = true;

/** Resolve the master birthday-enable flag from its stored value, applying the default. */
export function isBirthdayEnabled(stored: string | undefined): boolean {
  return stored === undefined ? BIRTHDAY_ENABLED_DEFAULT : stored === '1';
}

/** How many days ahead we schedule reminders for (rescheduled on foreground). */
export const BIRTHDAY_WINDOW_DAYS = 60;

/**
 * Cap on standing birthday notifications. iOS only keeps ~64 pending local
 * notifications total, shared with the daily nudge + weekly summary, so we
 * schedule the soonest in-scope birthdays and let the foreground/background
 * reschedule advance the window over time.
 */
export const BIRTHDAY_SCHEDULE_CAP = 48;

/** Whether a stored month/day pair is a usable calendar date. */
export function isValidBirthday(month: number, day: number): boolean {
  return (
    Number.isInteger(month) &&
    Number.isInteger(day) &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= 31
  );
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * The day-of-month a birthday occupies in a given year. Feb 29 birthdays fall
 * back to Feb 28 in non-leap years (documented choice: celebrate on the last
 * day of February rather than slipping into March).
 */
function dayInYear(year: number, month: number, day: number): number {
  if (month === 2 && day === 29 && !isLeapYear(year)) return 28;
  return day;
}

/**
 * The local-time epoch ms of the NEXT occurrence of `month`/`day` at `hour`:00,
 * at or after `now`. Uses the local `Date` constructor so "the birthday morning"
 * is correct in the device's timezone regardless of UTC offset.
 */
export function nextBirthdayOccurrence(
  month: number,
  day: number,
  now: number,
  hour: number,
): number {
  const year = new Date(now).getFullYear();
  const thisYear = new Date(year, month - 1, dayInYear(year, month, day), hour, 0, 0, 0).getTime();
  if (thisYear >= now) return thisYear;
  return new Date(year + 1, month - 1, dayInYear(year + 1, month, day), hour, 0, 0, 0).getTime();
}

/** One selected upcoming birthday to schedule. */
export type UpcomingBirthday = {
  id: string;
  name: string;
  month: number;
  day: number;
  /** local epoch ms the reminder should fire */
  occurrenceMs: number;
};

/**
 * The in-scope birthdays worth scheduling now: valid, in an included circle,
 * with their next occurrence within `windowDays`, de-duplicated by person id,
 * soonest first, capped at `cap`. Returns [] when the feature is disabled.
 */
export function selectUpcomingBirthdays(
  people: BirthdayPerson[],
  settings: BirthdaySettings,
  now: number,
  opts: { windowDays?: number; cap?: number } = {},
): UpcomingBirthday[] {
  if (!settings.enabled) return [];
  const windowMs = (opts.windowDays ?? BIRTHDAY_WINDOW_DAYS) * DAY_MS;
  const cap = opts.cap ?? BIRTHDAY_SCHEDULE_CAP;

  const seen = new Set<string>();
  const out: UpcomingBirthday[] = [];
  for (const p of people) {
    if (seen.has(p.id)) continue;
    if (!isValidBirthday(p.month, p.day)) continue;
    if (!isCircleIncluded(p.circle, settings.scope)) continue;
    const occurrenceMs = nextBirthdayOccurrence(p.month, p.day, now, settings.hour);
    if (occurrenceMs - now > windowMs) continue;
    seen.add(p.id);
    out.push({ id: p.id, name: p.name, month: p.month, day: p.day, occurrenceMs });
  }
  out.sort((a, b) => a.occurrenceMs - b.occurrenceMs || a.id.localeCompare(b.id));
  return out.slice(0, cap);
}

// ── Coalesced (one-per-day) birthday notifications ──────────────────────────

/** One birthday DAY worth of reminders, coalesced into a single notification. */
export type BirthdayDayGroup = {
  /** local 'YYYY-MM-DD' key of the occurrence day (stable notification id source) */
  dateKey: string;
  /** local epoch ms the day's reminder should fire (the shared reminder hour) */
  occurrenceMs: number;
  /** every in-scope person celebrating that day, soonest-selection order */
  names: string[];
  ids: string[];
};

/** The local 'YYYY-MM-DD' calendar key for an epoch ms (device timezone). */
export function localDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * The in-scope upcoming birthdays (same enable/scope/window/hour rules as
 * `selectUpcomingBirthdays`) collapsed to ONE entry per local occurrence DAY:
 * every person sharing a date is coalesced into a single group so the scheduler
 * fires a single notification for that morning instead of one-per-person.
 * Soonest day first; the number of DAYS is capped (reusing
 * `BIRTHDAY_SCHEDULE_CAP` — now a cap on standing notifications, which are
 * one-per-day). Pure. Returns [] when the feature is disabled.
 */
export function groupUpcomingBirthdaysByDay(
  people: BirthdayPerson[],
  settings: BirthdaySettings,
  now: number,
  opts: { windowDays?: number; cap?: number } = {},
): BirthdayDayGroup[] {
  const cap = opts.cap ?? BIRTHDAY_SCHEDULE_CAP;
  // Pull every in-scope, in-window birthday ungrouped (high per-person cap so a
  // busy day isn't truncated mid-group); the DAY cap is applied after grouping.
  const upcoming = selectUpcomingBirthdays(people, settings, now, {
    windowDays: opts.windowDays,
    cap: Number.POSITIVE_INFINITY,
  });
  const byDay = new Map<string, BirthdayDayGroup>();
  for (const b of upcoming) {
    const dateKey = localDateKey(b.occurrenceMs);
    const group = byDay.get(dateKey);
    if (group) {
      group.names.push(b.name);
      group.ids.push(b.id);
    } else {
      byDay.set(dateKey, { dateKey, occurrenceMs: b.occurrenceMs, names: [b.name], ids: [b.id] });
    }
  }
  // `upcoming` is already soonest-first, so Map insertion order is day order.
  return [...byDay.values()].slice(0, cap);
}

// ── Upcoming-birthday list (Insights card) ──────────────────────────────────

/** One upcoming birthday for the Insights "Birthdays coming up" card. */
export type UpcomingBirthdayContact = {
  id: string;
  name: string;
  /** circle key the person currently sits in — drives the row's swipe-to-move. */
  circle: string;
  /** 1-12 */
  month: number;
  /** 1-31 */
  day: number;
  /** local epoch ms of the next occurrence (device-local midnight) */
  occurrenceMs: number;
  /** whole LOCAL calendar days from `now` until the birthday; 0 = today */
  daysUntil: number;
};

/** Local-midnight epoch ms for the day containing `ms`. */
function startOfLocalDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * The next occurrence of `month`/`day` as a LOCAL calendar date (midnight), at or
 * after `now`'s calendar day — plus the whole-calendar-day countdown. Unlike
 * `nextBirthdayOccurrence` (which anchors on a reminder HOUR and so rolls a
 * same-day birthday to next year once that hour passes), a birthday landing on
 * today's date reads as `daysUntil = 0` ("Today") regardless of the time of day.
 * Feb 29 falls back to Feb 28 in non-leap years (see `dayInYear`).
 */
function nextBirthdayCalendarDay(
  month: number,
  day: number,
  now: number,
): { occurrenceMs: number; daysUntil: number } {
  const today = startOfLocalDay(now);
  const year = new Date(now).getFullYear();
  let occurrenceMs = startOfLocalDay(
    new Date(year, month - 1, dayInYear(year, month, day)).getTime(),
  );
  if (occurrenceMs < today) {
    const y2 = year + 1;
    occurrenceMs = startOfLocalDay(new Date(y2, month - 1, dayInYear(y2, month, day)).getTime());
  }
  const daysUntil = Math.round((occurrenceMs - today) / DAY_MS);
  return { occurrenceMs, daysUntil };
}

/**
 * The contacts whose birthday falls within the next `withinDays` LOCAL calendar
 * days (inclusive; today = 0), soonest first, de-duplicated by id, optionally
 * capped at `limit`. Unlike `selectUpcomingBirthdays` (the notification
 * scheduler) this ignores enable/scope settings — the Insights card lists every
 * contact with a stored birthday. Ties (same date) break by id for stable order.
 * Invalid/missing birthdays are skipped.
 */
export function selectUpcomingBirthdayContacts(
  people: BirthdayPerson[],
  now: number,
  withinDays = 30,
  limit?: number,
): UpcomingBirthdayContact[] {
  const seen = new Set<string>();
  const out: UpcomingBirthdayContact[] = [];
  for (const p of people) {
    if (seen.has(p.id)) continue;
    if (!isValidBirthday(p.month, p.day)) continue;
    const { occurrenceMs, daysUntil } = nextBirthdayCalendarDay(p.month, p.day, now);
    if (daysUntil > withinDays) continue;
    seen.add(p.id);
    out.push({
      id: p.id,
      name: p.name,
      circle: p.circle,
      month: p.month,
      day: p.day,
      occurrenceMs,
      daysUntil,
    });
  }
  out.sort((a, b) => a.occurrenceMs - b.occurrenceMs || a.id.localeCompare(b.id));
  return limit != null ? out.slice(0, limit) : out;
}

/**
 * The people whose birthday is TODAY (local calendar day), for the Today rhythm
 * deck's leading birthday cards.
 *
 * Gated by BOTH the `birthday_reminders_enabled` master toggle (`enabled`) AND
 * the per-circle `birthday_scope` (`scope`): master off ⇒ no birthdays at all;
 * master on ⇒ only birthdays from circles whose scope is enabled. Scope is
 * resolved with the shared `isCircleIncluded` helper — the SAME rule the
 * notification scheduler (`selectUpcomingBirthdays`) and the Insights birthdays
 * filter apply — so a friend whose home circle has birthdays turned off does not
 * surface here. An unset/default circle keeps its default inclusion (on for
 * every circle except the terminal Network group and the intake "New" inbox),
 * so a never-configured install still shows real-circle birthdays and only hides
 * the default-excluded Network / New holding areas. Disabled ⇒ [].
 *
 * Deduplicated by id, preserving input order (the caller decides final
 * ordering/cap). Uses the calendar-day match (Feb 29 falls back to Feb 28 in
 * non-leap years, matching the Insights "Today" row) rather than the reminder-
 * HOUR occurrence, so a birthday reads as "today" all day regardless of the time.
 * Pure.
 */
export function selectBirthdaysToday(
  people: BirthdayPerson[],
  enabled: boolean,
  scope: BirthdayScope,
  now: number,
): BirthdayPerson[] {
  if (!enabled) return [];
  const seen = new Set<string>();
  const out: BirthdayPerson[] = [];
  for (const p of people) {
    if (seen.has(p.id)) continue;
    if (!isValidBirthday(p.month, p.day)) continue;
    if (!isCircleIncluded(p.circle, scope)) continue;
    if (nextBirthdayCalendarDay(p.month, p.day, now).daysUntil !== 0) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out;
}

// ── One-time device backfill helpers ────────────────────────────────────────

/** Existing stored birthday state for a person (nulls = not stored). */
export type StoredBirthdayState = {
  month: number | null;
  day: number | null;
  year: number | null;
};

/** A device birthday keyed to an already-imported person id. */
export type BirthdayBackfillTarget = { id: string; birthday: Birthday };

/**
 * Whether the one-time backfill should run: at most once per install (guarded by
 * `done`), but re-runnable while birthday storage is still empty — so an install
 * whose first run found nothing (or ran before contacts were connected) still
 * populates on a later launch once contacts exist.
 */
export function shouldRunBirthdayBackfill(done: boolean, storedBirthdayCount: number): boolean {
  return !done || storedBirthdayCount === 0;
}

/**
 * The subset of device birthdays that should be written: only ids that already
 * exist as people (never creates new contacts), whose stored birthday is missing
 * or differs. De-duplicated by id, preserving first-seen order.
 */
export function selectBirthdayBackfillUpdates(
  existing: Map<string, StoredBirthdayState>,
  incoming: BirthdayBackfillTarget[],
): BirthdayBackfillTarget[] {
  const out: BirthdayBackfillTarget[] = [];
  const seen = new Set<string>();
  for (const e of incoming) {
    if (seen.has(e.id)) continue;
    const ex = existing.get(e.id);
    if (!ex) continue;
    const b = e.birthday;
    if (b.month === ex.month && b.day === ex.day && (b.year ?? null) === (ex.year ?? null)) {
      continue;
    }
    seen.add(e.id);
    out.push({ id: e.id, birthday: b });
  }
  return out;
}
