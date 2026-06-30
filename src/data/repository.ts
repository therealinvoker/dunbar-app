import { and, count, desc, eq, gte, max, sql } from 'drizzle-orm';

import { CIRCLE_KEYS, CircleColors, type CircleKey } from '@/constants/theme';
import { db } from '@/data/db';
import * as schema from '@/data/schema';
import { PEOPLE, NEW_FRIENDS } from '@/data/mock';
import type { Cadence, Channel, NewFriend, Person, Touchpoint } from '@/data/types';
import { formatRelative, initialsFromName } from '@/lib/format';
import {
  DAY_MS,
  daysSince,
  deriveNote,
  displayProgress,
  driftingCount as driftingOf,
  selectAlsoThisWeek,
  selectNudges,
} from '@/lib/rhythm';
import type { PersonRow, TouchpointRow } from '@/data/schema';

const CADENCE_FOR_CIRCLE: Record<CircleKey, Cadence> = {
  inner: 'Weekly',
  close: 'Monthly',
  friends: 'Quarterly',
  acquaintances: 'Yearly',
  network: 'Yearly',
};

type ChannelMeta = {
  kind: Touchpoint['kind'];
  detail: string;
  /** which rep counter to bump, if any (email logs a touchpoint but no rep) */
  rep?: 'texts' | 'calls' | 'inPerson';
};

const CHANNEL_MAP: Record<Channel, ChannelMeta> = {
  text: { kind: 'Texted', detail: 'quick text', rep: 'texts' },
  call: { kind: 'Phone call', detail: 'quick call', rep: 'calls' },
  email: { kind: 'Email', detail: 'sent an email' },
  plan: { kind: 'Met up', detail: 'made a plan', rep: 'inPerson' },
  voice: { kind: 'Voice note', detail: 'voice note', rep: 'texts' },
};

/** Map a stored row to the UI `Person` shape, computing live rhythm fields. */
export function rowToPerson(row: PersonRow, now: number = Date.now()): Person {
  const lastContactDays = daysSince(row.lastContactAt, now);
  const rhythmInput = { circle: row.circle, cadence: row.cadence, lastContactDays };
  const derived = deriveNote(rhythmInput);
  return {
    id: row.id,
    name: row.name,
    initials: row.initials,
    circle: row.circle,
    cadence: row.cadence,
    channelLabel: row.channelLabel,
    phone: row.phone ?? undefined,
    email: row.email ?? undefined,
    photoUri: row.photoUri ?? undefined,
    lastContactDays,
    rhythmProgress: displayProgress(rhythmInput),
    note: row.note ?? derived?.note,
    noteTone: row.noteTone ?? derived?.tone,
    touchpoints: [],
    reps: { texts: row.repsTexts, calls: row.repsCalls, inPerson: row.repsInPerson },
  };
}

function rowToTouchpoint(row: TouchpointRow, now: number = Date.now()): Touchpoint {
  return {
    id: row.id,
    kind: row.kind,
    detail: row.detail,
    daysAgo: daysSince(row.occurredAt, now),
    whenLabel: formatRelative(row.occurredAt, now),
  };
}

/** Fallback dataset for web / no-database environments. */
function mockPeople(): Person[] {
  return PEOPLE.map((p) => ({ ...p, touchpoints: [] }));
}

export async function listPeople(): Promise<Person[]> {
  if (!db) return mockPeople();
  const now = Date.now();
  const rows = db.select().from(schema.people).all();
  return rows.map((r) => rowToPerson(r, now));
}

export async function getPerson(id: string): Promise<Person | undefined> {
  if (!db) {
    const p = PEOPLE.find((x) => x.id === id);
    return p ? { ...p } : undefined;
  }
  const now = Date.now();
  const row = db.select().from(schema.people).where(eq(schema.people.id, id)).get();
  if (!row) return undefined;
  const tps = db
    .select()
    .from(schema.touchpoints)
    .where(eq(schema.touchpoints.personId, id))
    .orderBy(desc(schema.touchpoints.occurredAt))
    .all();
  return { ...rowToPerson(row, now), touchpoints: tps.map((t) => rowToTouchpoint(t, now)) };
}

export type TodayData = {
  nudges: Person[];
  alsoThisWeek: Person[];
  drifting: number;
};

/** Derive the day's nudges + weekly list from a set of people (pure given input). */
export function deriveToday(people: Person[]): TodayData {
  const nudges = selectNudges(people, 3);
  const alsoThisWeek = selectAlsoThisWeek(
    people,
    nudges.map((n) => n.id),
    4,
  );
  return { nudges, alsoThisWeek, drifting: driftingOf(people) };
}

export async function getTodayData(): Promise<TodayData> {
  return deriveToday(await listPeople());
}

export async function setCircle(id: string, circle: CircleKey): Promise<void> {
  if (!db) return;
  db.update(schema.people)
    .set({ circle, cadence: CADENCE_FOR_CIRCLE[circle] })
    .where(eq(schema.people.id, id))
    .run();
}

/** Save (or overwrite) a person's phone number or email address. */
export async function setContactDetail(
  id: string,
  field: 'phone' | 'email',
  value: string,
): Promise<void> {
  if (!db) return;
  const trimmed = value.trim();
  if (!trimmed) return;
  db.update(schema.people)
    .set(field === 'phone' ? { phone: trimmed } : { email: trimmed })
    .where(eq(schema.people.id, id))
    .run();
}

export async function addTouchpoint(personId: string, channel: Channel): Promise<void> {
  if (!db) return;
  const now = Date.now();
  const meta = CHANNEL_MAP[channel];
  db.insert(schema.touchpoints)
    .values({
      id: `tp_${now}_${Math.random().toString(36).slice(2, 8)}`,
      personId,
      kind: meta.kind,
      channel,
      detail: meta.detail,
      occurredAt: now,
      source: 'manual',
    })
    .run();

  db.update(schema.people)
    .set({
      lastContactAt: now,
      note: null,
      noteTone: null,
      repsTexts:
        meta.rep === 'texts' ? sql`${schema.people.repsTexts} + 1` : sql`${schema.people.repsTexts}`,
      repsCalls:
        meta.rep === 'calls' ? sql`${schema.people.repsCalls} + 1` : sql`${schema.people.repsCalls}`,
      repsInPerson:
        meta.rep === 'inPerson'
          ? sql`${schema.people.repsInPerson} + 1`
          : sql`${schema.people.repsInPerson}`,
    })
    .where(eq(schema.people.id, personId))
    .run();
}

export type InsightsData = {
  total: number;
  reachOutsThisWeek: number;
  drifting: number;
  newFriendsGoal: { current: number; target: number };
  sharedTrips: number;
  split: { key: CircleKey; label: string; count: number }[];
};

const CIRCLE_ORDER: readonly CircleKey[] = CIRCLE_KEYS;

export async function getInsights(): Promise<InsightsData> {
  if (!db) {
    return {
      total: PEOPLE.length,
      reachOutsThisWeek: 0,
      drifting: driftingOf(PEOPLE),
      newFriendsGoal: { current: NEW_FRIENDS.length, target: 5 },
      sharedTrips: 0,
      split: CIRCLE_ORDER.map((key) => ({
        key,
        label: CircleColors[key].label,
        count: PEOPLE.filter((p) => p.circle === key).length,
      })),
    };
  }

  const now = Date.now();
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
  const yearAgo = now - 365 * 24 * 60 * 60 * 1000;
  const people = (await listPeople()) ?? [];

  const reachOuts = db
    .select({ c: count() })
    .from(schema.touchpoints)
    .where(gte(schema.touchpoints.occurredAt, weekAgo))
    .get();

  const trips = db
    .select({ c: count() })
    .from(schema.touchpoints)
    .where(and(eq(schema.touchpoints.kind, 'Met up'), gte(schema.touchpoints.occurredAt, yearAgo)))
    .get();

  const newFriendsCount = db.select({ c: count() }).from(schema.newFriends).get();
  const target = Number((await getSetting('new_friends_target')) ?? '5');

  const split = CIRCLE_ORDER.map((key) => ({
    key,
    label: CircleColors[key].label,
    count: people.filter((p) => p.circle === key).length,
  }));

  return {
    total: people.length,
    reachOutsThisWeek: reachOuts?.c ?? 0,
    drifting: driftingOf(people),
    newFriendsGoal: { current: newFriendsCount?.c ?? 0, target },
    sharedTrips: trips?.c ?? 0,
    split,
  };
}

export async function listNewFriends(): Promise<NewFriend[]> {
  if (!db) return NEW_FRIENDS.map((n) => ({ ...n }));
  return db.select().from(schema.newFriends).all().map((r) => ({
    id: r.id,
    name: r.name,
    initials: r.initials,
    meta: r.meta,
  }));
}

export async function addNewFriendToCircle(id: string, circle: CircleKey): Promise<void> {
  if (!db) return;
  const now = Date.now();
  const nf = db.select().from(schema.newFriends).where(eq(schema.newFriends.id, id)).get();
  if (!nf) return;
  db.insert(schema.people)
    .values({
      id: `nf_${nf.id}`,
      name: nf.name,
      initials: nf.initials,
      circle,
      cadence: CADENCE_FOR_CIRCLE[circle],
      channelLabel: nf.meta,
      lastContactAt: now,
      source: 'seed',
      createdAt: now,
    })
    .onConflictDoNothing()
    .run();
  db.delete(schema.newFriends).where(eq(schema.newFriends.id, id)).run();
}

/** Reverse `addNewFriendToCircle`: drop the created person and restore the new-friend row. */
export async function undoAddNewFriendToCircle(friend: NewFriend): Promise<void> {
  if (!db) return;
  db.delete(schema.people).where(eq(schema.people.id, `nf_${friend.id}`)).run();
  db.insert(schema.newFriends)
    .values({
      id: friend.id,
      name: friend.name,
      initials: friend.initials,
      meta: friend.meta,
      createdAt: Date.now(),
    })
    .onConflictDoNothing()
    .run();
}

/** Bulk add imported contacts as Network people (skips ids that already exist). */
export async function bulkAddPeople(
  entries: {
    id: string;
    name: string;
    phone?: string;
    email?: string;
    photoUri?: string;
    lastContactAt?: number;
  }[],
): Promise<number> {
  if (!db || entries.length === 0) return 0;
  const now = Date.now();
  let added = 0;
  for (const e of entries) {
    const result = db
      .insert(schema.people)
      .values({
        id: e.id,
        name: e.name,
        initials: initialsFromName(e.name),
        circle: 'network',
        cadence: CADENCE_FOR_CIRCLE.network,
        channelLabel: 'from Contacts',
        phone: e.phone ?? null,
        email: e.email ?? null,
        photoUri: e.photoUri ?? null,
        lastContactAt: e.lastContactAt ?? now,
        source: 'contacts',
        createdAt: now,
      })
      .onConflictDoNothing()
      .run();
    if (result.changes > 0) added += 1;
  }
  return added;
}

export type SpreadsheetPerson = { name: string; email?: string; phone?: string };

/**
 * Import people from an uploaded spreadsheet (CSV / XLS / Google Sheets export).
 * Keyed by email → phone → name so re-uploading the same list is idempotent and
 * doesn't create duplicates. Returns the number of new people created.
 */
export async function importSpreadsheetPeople(rows: SpreadsheetPerson[]): Promise<number> {
  if (!db || rows.length === 0) return 0;
  const database = db;
  const now = Date.now();
  let added = 0;

  for (const r of rows) {
    const name = r.name.trim();
    const email = r.email?.trim().toLowerCase() || undefined;
    const phone = r.phone?.trim() || undefined;
    if (!name && !email && !phone) continue;

    const basis =
      email ?? phone?.replace(/[^0-9+]/g, '') ?? name.toLowerCase().replace(/\s+/g, '_');
    const id = `imp_${basis}`;
    const display = name || email?.split('@')[0] || phone || 'Contact';

    const result = database
      .insert(schema.people)
      .values({
        id,
        name: display,
        initials: initialsFromName(display),
        circle: 'network',
        cadence: CADENCE_FOR_CIRCLE.network,
        channelLabel: 'from Spreadsheet',
        email,
        phone,
        lastContactAt: now,
        source: 'import',
        createdAt: now,
      })
      .onConflictDoNothing()
      .run();
    if (result.changes > 0) added += 1;
  }

  return added;
}

export type EmailCorrespondent = { email: string; name?: string; count: number };

/** Map email correspondence volume (over the scanned window) to a circle. */
function circleFromEmailCount(count: number): CircleKey {
  if (count >= 20) return 'close';
  if (count >= 8) return 'friends';
  if (count >= 3) return 'acquaintances';
  return 'network';
}

/**
 * Fold Gmail correspondence frequency into the graph. We only act on people you
 * email enough to clear the acquaintance bar (≥3) — Gmail's job is to surface
 * who you actually talk to, not to dump every address you've ever cc'd.
 *
 * - Unknown frequent emailers → created as new people in the suggested circle.
 * - Existing people still in the unsorted Network inbox → promoted inward.
 * We never demote or override a circle the user already curated.
 */
export async function importEmailFrequency(
  rows: EmailCorrespondent[],
): Promise<{ created: number; promoted: number }> {
  if (!db || rows.length === 0) return { created: 0, promoted: 0 };
  const database = db;
  const now = Date.now();

  const existing = database.select().from(schema.people).all();
  const byEmail = new Map<string, (typeof existing)[number]>();
  for (const p of existing) {
    if (p.email) byEmail.set(p.email.toLowerCase(), p);
  }

  let created = 0;
  let promoted = 0;
  for (const r of rows) {
    const email = r.email.trim().toLowerCase();
    if (!email) continue;
    const circle = circleFromEmailCount(r.count);
    if (circle === 'network') continue; // not frequent enough to matter

    const found = byEmail.get(email);
    if (found) {
      if (found.circle === 'network') {
        database
          .update(schema.people)
          .set({ circle, cadence: CADENCE_FOR_CIRCLE[circle] })
          .where(eq(schema.people.id, found.id))
          .run();
        promoted += 1;
      }
      continue;
    }

    const display = (r.name && r.name.trim()) || email.split('@')[0];
    const result = database
      .insert(schema.people)
      .values({
        id: `gmail_${email}`,
        name: display,
        initials: initialsFromName(display),
        circle,
        cadence: CADENCE_FOR_CIRCLE[circle],
        channelLabel: 'from Gmail',
        email,
        lastContactAt: now,
        source: 'gmail',
        createdAt: now,
      })
      .onConflictDoNothing()
      .run();
    if (result.changes > 0) created += 1;
  }

  return { created, promoted };
}

const YEAR_MS = 365 * DAY_MS;

/**
 * Map recent (last 12 months) meeting cadence to a circle. Weekly+ is a strong
 * closeness signal; monthly+ reads as a real friend; anything rarer is network.
 */
function circleFromRecentMeetings(recent: number): CircleKey {
  const perWeek = recent / 52;
  if (perWeek >= 1) return 'close';
  if (perWeek >= 0.25) return 'friends';
  return 'network';
}

/** A single calendar meet-up with one attendee, keyed by their email. */
export type CalendarMeeting = {
  /** lowercased email — the stable identity for a calendar-derived person */
  email: string;
  name: string;
  occurredAt: number;
};

/**
 * Record calendar meet-ups idempotently. Each (email, occurredAt) becomes one
 * touchpoint with a deterministic id, so re-scanning overlapping windows never
 * double-counts. Creates the backing person on first sight. Returns the emails
 * that gained a new meeting so the caller can recompute just those people.
 *
 * Aggregate stats (reps, circle, last-contact) are NOT set here — they're
 * derived from the touchpoint ground truth by `recomputeCalendarPeople`.
 */
export async function recordCalendarMeetings(
  meetings: CalendarMeeting[],
): Promise<{ newMeetings: number; affectedEmails: string[] }> {
  if (!db || meetings.length === 0) return { newMeetings: 0, affectedEmails: [] };
  const database = db;
  const now = Date.now();

  // Pick the best display name we've seen for each email this batch (prefer a
  // full name with a space over a bare email local-part).
  const bestName = new Map<string, string>();
  for (const m of meetings) {
    const cur = bestName.get(m.email);
    if (!cur || (!cur.includes(' ') && m.name.includes(' '))) bestName.set(m.email, m.name);
  }

  for (const [email, name] of bestName) {
    const id = `cal_${email}`;
    database
      .insert(schema.people)
      .values({
        id,
        name,
        initials: initialsFromName(name),
        circle: 'network',
        cadence: CADENCE_FOR_CIRCLE.network,
        channelLabel: 'from Calendar',
        lastContactAt: now,
        source: 'calendar',
        createdAt: now,
      })
      .onConflictDoNothing()
      .run();

    if (name.includes(' ')) {
      database
        .update(schema.people)
        .set({ name, initials: initialsFromName(name) })
        .where(and(eq(schema.people.id, id), eq(schema.people.source, 'calendar')))
        .run();
    }
  }

  let newMeetings = 0;
  const affected = new Set<string>();
  for (const m of meetings) {
    const result = database
      .insert(schema.touchpoints)
      .values({
        id: `cal_${m.email}_${m.occurredAt}`,
        personId: `cal_${m.email}`,
        kind: 'Met up',
        detail: 'met up',
        occurredAt: m.occurredAt,
        source: 'calendar',
      })
      .onConflictDoNothing()
      .run();
    if (result.changes > 0) {
      newMeetings += 1;
      affected.add(m.email);
    }
  }

  return { newMeetings, affectedEmails: [...affected] };
}

/**
 * Recompute aggregate fields for calendar people straight from their stored
 * meeting touchpoints: total meetings -> in-person reps, max occurrence ->
 * last contact, and last-12-months frequency -> circle. Pure derivation, so
 * it's safe to run repeatedly and naturally ages the "recent" window over time.
 */
export async function recomputeCalendarPeople(emails: string[]): Promise<void> {
  if (!db || emails.length === 0) return;
  const database = db;
  const recentCutoff = Date.now() - YEAR_MS;

  for (const email of emails) {
    const id = `cal_${email}`;
    const agg = database
      .select({ total: count(), last: max(schema.touchpoints.occurredAt) })
      .from(schema.touchpoints)
      .where(and(eq(schema.touchpoints.personId, id), eq(schema.touchpoints.source, 'calendar')))
      .get();

    const total = agg?.total ?? 0;
    if (total === 0) continue;

    const recentRow = database
      .select({ c: count() })
      .from(schema.touchpoints)
      .where(
        and(
          eq(schema.touchpoints.personId, id),
          eq(schema.touchpoints.source, 'calendar'),
          gte(schema.touchpoints.occurredAt, recentCutoff),
        ),
      )
      .get();

    const circle = circleFromRecentMeetings(recentRow?.c ?? 0);
    database
      .update(schema.people)
      .set({
        circle,
        cadence: CADENCE_FOR_CIRCLE[circle],
        repsInPerson: total,
        lastContactAt: Number(agg?.last ?? Date.now()),
      })
      .where(and(eq(schema.people.id, id), eq(schema.people.source, 'calendar')))
      .run();
  }
}

/** How many people currently originate from the calendar import. */
export async function countCalendarPeople(): Promise<number> {
  if (!db) return 0;
  const row = db
    .select({ c: count() })
    .from(schema.people)
    .where(eq(schema.people.source, 'calendar'))
    .get();
  return row?.c ?? 0;
}

/** Serialize all on-device data to a JSON string (for the export/share stub). */
export async function exportData(): Promise<string> {
  const payload = {
    exportedAt: new Date().toISOString(),
    app: 'Dunbar',
    version: 1,
    people: db ? db.select().from(schema.people).all() : PEOPLE,
    touchpoints: db ? db.select().from(schema.touchpoints).all() : [],
    newFriends: db ? db.select().from(schema.newFriends).all() : NEW_FRIENDS,
    settings: db ? db.select().from(schema.settings).all() : [],
  };
  return JSON.stringify(payload, null, 2);
}

export async function getSetting(key: string): Promise<string | undefined> {
  if (!db) return undefined;
  const row = db.select().from(schema.settings).where(eq(schema.settings.key, key)).get();
  return row?.value;
}

/** Synchronous settings read for startup paths that can't await (e.g. theme). */
export function getSettingSync(key: string): string | undefined {
  if (!db) return undefined;
  const row = db.select().from(schema.settings).where(eq(schema.settings.key, key)).get();
  return row?.value;
}

export async function setSetting(key: string, value: string): Promise<void> {
  if (!db) return;
  db.insert(schema.settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } })
    .run();
}
