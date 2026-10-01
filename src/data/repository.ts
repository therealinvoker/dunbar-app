import { and, asc, count, desc, eq, getTableName, gt, gte, inArray, isNotNull, isNull, like, lt, max, ne, notInArray, notLike, or, sql } from 'drizzle-orm';

import type { CircleKey } from '@/constants/theme';
import { getCirclesSync, setCircleCadenceDays } from '@/data/circles';
import { db, expoDb } from '@/data/db';
import { addDatabaseChangeListener } from '@/data/native-sqlite';
import * as schema from '@/data/schema';
import { PEOPLE, NEW_FRIENDS } from '@/data/mock';
import {
  bumpVersion,
  bumpVersionSoon,
  getVersion,
  isDeviceLocalSettingKey,
  runBatched,
  runWhileStampingInfoRequestPollCursor,
  runWhileWritingDeviceLocalSetting,
} from '@/data/store';
import type {
  BirthdayValue,
  Cadence,
  Channel,
  ContactPoint,
  InfoAnswers,
  InfoField,
  InfoRequest,
  NewFriend,
  Person,
  Touchpoint,
} from '@/data/types';
import { getSelfPersonId } from '@/hooks/use-self-person';
import { mapWithConcurrency } from '@/lib/async-pool';
// TEMPORARY (Circles undo diagnostic): data-layer capture of EVERY circle
// mutation into the shared HUD buffer, regardless of which UI path triggered it.
// No-op when `UNDO_DEBUG` is off. Remove with the rest of the diagnostic.
import { UNDO_DEBUG, noteRepoWrite, notePerf } from '@/lib/undo-debug';
// TEMPORARY (computePeople cold-start attribution): DUNBAR_DEBUG-gated breakdown of the full people
// scan (DB reads vs the rowToPerson map). Remove once the chunking fix is validated.
import { perfLog, perfNow } from '@/lib/perf';
import { isDebugLoggingEnabled } from '@/lib/debug-flag';
import {
  type BirthdayBackfillTarget,
  selectBirthdayBackfillUpdates,
  type StoredBirthdayState,
} from '@/lib/birthdays';
import {
  type AddressBackfillTarget,
  mergeMissingAddressComponents,
  selectAddressBackfillUpdates,
  type StoredAddressState,
} from '@/lib/contact-address';
import {
  displayableAvatarUri,
  displayPhotoUri,
  resolveStoredPhotoUri,
  toStoredPhotoUri,
} from '@/lib/avatar-path';
import { encodeAvatarThumbnail } from '@/lib/avatar-thumbnail';
import {
  isEphemeralContactPhotoUri,
  isRemoteContactPhotoUri,
  parseDataImageUri,
  persistContactPhoto,
} from '@/lib/avatar-storage';
import { scoreRecomputeFraction } from '@/lib/contacts-import-progress';
import { reverseRelationship } from '@/lib/relationships';
import {
  extractEmbeddedEmail,
  formatRelative,
  initialsFromName,
  isNumericOnlyName,
  nameTokens,
  normalizeEmail,
  normalizePersonName,
  phoneKey,
  prettifyLocalPartName,
  toE164,
  withinOneEdit,
} from '@/lib/format';
import {
  DAY_MS,
  daysSince,
  deriveNote,
  displayProgress,
  driftingCount as driftingOf,
  selectAlsoThisWeek,
  selectDailyNudgeTargets,
  selectDrifting,
} from '@/lib/rhythm';
import { BUILTIN_CIRCLES, INTAKE_CIRCLE_KEY, orderedKeys, TERMINAL_CIRCLE_KEY } from '@/lib/circles';
import { LOCATION_SOURCE, LOCATION_TAG_SOURCES } from '@/lib/location-provenance';
import type { MeetingGuess } from '@/lib/meeting-guess';
import {
  assignCirclesByQuota,
  QUOTA_RESERVED_CIRCLES,
  shouldRunCircleRescue,
} from '@/lib/circle-sort';
import { DEVICE_SYNC_SOURCE } from '@/lib/import-history';
import { normalizeLinkedinUrl } from '@/lib/linkedin';
import {
  hasHumanName,
  isRecentlyUpdatedForBadge,
  selectNewAndUpdatedMembers,
  selectRecentlyUpdatedMembers,
} from '@/lib/new-and-updated';
import { selectAgedOutNewPeople } from '@/lib/new-circle-ageout';
import type { InteractionPerson, InteractionRow } from '@/lib/top-interactions';
import type { MeetupTouchpoint } from '@/lib/where-timeline';
import type {
  ActionEventRow,
  ContactPointRow,
  GroupCircleMemberRow,
  GroupCircleRow,
  ImportEventRow,
  PersonRow,
  PersonTagRow,
  PlaceCoordRow,
  RelationshipInsert,
  RelationshipRow,
  TouchpointRow,
} from '@/data/schema';

/**
 * The categorical Cadence WORD for a number of days between reach-outs. Stored
 * on `people.cadence` — a display/fallback field; the EFFECTIVE interval is the
 * registry's per-circle `cadenceDays`, applied in `rowToPerson`. Bucketed so
 * the built-in defaults map back to their historical words (7→Weekly … 365→
 * Yearly), and any user circle gets a sensible nearest word.
 */
function cadenceWordForDays(days: number): Cadence {
  if (days <= 0) return 'Yearly';
  if (days <= 10) return 'Weekly';
  if (days <= 45) return 'Monthly';
  if (days <= 135) return 'Quarterly';
  return 'Yearly';
}

/** The Cadence word for a circle, resolved from the live registry cadence. */
function cadenceWordFor(circle: CircleKey): Cadence {
  const def = getCirclesSync().find((d) => d.key === circle);
  return cadenceWordForDays(def ? def.cadenceDays : 0);
}

/** Per-circle days between reach-outs, keyed by circle key. */
export type CadenceDays = Record<CircleKey, number>;

/** Legacy settings key that held the per-circle cadence blob (pre-registry). */
export const CADENCE_DAYS_SETTING = 'cadence_days';

/**
 * Built-in default cadence per circle (Inner 7 … Acquaintances 365, Network 0).
 * Only used as the reactive hook's initial value before the registry loads.
 */
export const DEFAULT_CADENCE_DAYS: CadenceDays = Object.fromEntries(
  BUILTIN_CIRCLES.map((d) => [d.key, d.cadenceDays]),
) as CadenceDays;

/** Snapshot the live per-circle cadence from the registry, keyed by circle key. */
function cadenceDaysFromRegistry(): CadenceDays {
  return Object.fromEntries(getCirclesSync().map((d) => [d.key, d.cadenceDays])) as CadenceDays;
}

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

/**
 * The neutral touchpoint a Today-deck Skip records. It resets the rhythm anchor
 * (so the person de-stales and resurfaces on their own cadence) but is NOT a
 * reach-out: every engagement/stat query filters it out by `source` so it never
 * counts toward reach-outs, in-person meetings, reps, or closeness score. It IS
 * shown in the person's own timeline (a muted "Skipped · rhythm reset" row) so
 * the reset is visible. `kind: 'Skipped'` (never `'Met up'`) also keeps it out
 * of the in-person meeting count on its own.
 */
export const SKIP_TOUCHPOINT_KIND = 'Skipped' as const;
export const SKIP_TOUCHPOINT_SOURCE = 'skip' as const;

/**
 * The neutral touchpoint that records a person's imported last-contact date.
 * Written ONLY when an import (`importSpreadsheetPeople`) resolved a REAL
 * last-message/last-contact timestamp — never fabricated for a date-less
 * placeholder — and dated at THAT timestamp, not the import moment. It exists so
 * the person's timeline always explains why the card reads "Last connected Nd
 * ago"; like a Skip it is a marker, not a logged reach-out, so it bumps NO rep
 * counter (reps are stored columns only `addTouchpoint` touches) and is excluded
 * from the engagement stats (reach-outs this week, top interactions) by its
 * `import` source. `kind: 'Imported'` (never `'Met up'`) keeps it out of the
 * in-person meeting count too. One row per person (`import_<id>`) so re-imports
 * and the one-time backfill upsert the same row instead of duplicating.
 */
export const IMPORT_TOUCHPOINT_KIND = 'Imported' as const;
export const IMPORT_TOUCHPOINT_SOURCE = 'import' as const;
/** Human blurb for the imported touchpoint's `detail` (channel unknown for old rows). */
export const IMPORT_TOUCHPOINT_DETAIL = 'from your history';

/** Deterministic id for a person's single imported last-contact touchpoint. */
export function importedTouchpointId(personId: string): string {
  return `import_${personId}`;
}

/**
 * How many distinct ids `importedTouchpointCandidateIds` offers before giving up.
 * One collision is the observed case (a single dedupe merge); the extra slots only
 * exist so a person absorbed and re-created more than once still gets a row.
 */
const IMPORTED_TOUCHPOINT_ID_ATTEMPTS = 4;

/**
 * The ids an imported touchpoint for `personId` may occupy, best first.
 *
 * Ownership of an import touchpoint lives in `touchpoints.person_id`, NOT in its
 * `import_<personId>` primary key — a dedupe merge repoints the row onto the
 * surviving person while KEEPING its original id. So by the time a later import
 * re-creates a person under the id that key was minted from, `import_<personId>`
 * can already belong to a stranger, and writing through the id alone re-dates
 * that stranger's timeline while leaving this person's timeline still empty.
 * Suffixed fallbacks give the person their own row instead. Deterministic, so two
 * synced devices holding the same rows mint the same id rather than two duplicates.
 */
function importedTouchpointCandidateIds(personId: string): string[] {
  const base = importedTouchpointId(personId);
  const ids = [base];
  for (let n = 2; n <= IMPORTED_TOUCHPOINT_ID_ATTEMPTS; n += 1) ids.push(`${base}__${n}`);
  return ids;
}

/**
 * Pure id choice for {@link writeImportedTouchpoint}: the first candidate id that is
 * either free or ALREADY owned by this person, given who currently holds each. Null
 * when every candidate belongs to someone else — the caller must then write nothing
 * rather than hijack a stranger's row (a write that would never satisfy the caller's
 * own "does this person have a touchpoint?" guard and so would repeat forever).
 */
export function selectImportedTouchpointId(
  personId: string,
  ownerByTouchpointId: ReadonlyMap<string, string>,
): string | null {
  for (const id of importedTouchpointCandidateIds(personId)) {
    const owner = ownerByTouchpointId.get(id);
    if (owner === undefined || owner === personId) return id;
  }
  return null;
}

/**
 * Upsert the single neutral "Imported" touchpoint that records a person's real
 * last-contact date. A re-import (or a re-run of the backfill) advances
 * `occurredAt` in place on the row THIS PERSON owns; it never inserts a second row
 * and never writes to a row a merge handed to somebody else (see
 * {@link importedTouchpointCandidateIds}). Callers must only invoke this when a
 * REAL date was resolved — never for a date-less placeholder.
 *
 * Writing a freshly-resolved real date also LIFTS any tombstone on the row: the
 * caller has just asserted this date is real, which is precisely the claim the
 * earlier demote denied.
 *
 * Returns whether a row was written, so a caller that counts repairs reports only
 * the ones that actually landed.
 */
function writeImportedTouchpoint(
  database: NonNullable<typeof db>,
  personId: string,
  occurredAt: number,
): boolean {
  const ownerByTouchpointId = new Map(
    database
      .select({ id: schema.touchpoints.id, personId: schema.touchpoints.personId })
      .from(schema.touchpoints)
      .where(inArray(schema.touchpoints.id, importedTouchpointCandidateIds(personId)))
      .all()
      .map((r) => [r.id, r.personId] as const),
  );
  const id = selectImportedTouchpointId(personId, ownerByTouchpointId);
  if (id === null) return false;

  database
    .insert(schema.touchpoints)
    .values({
      id,
      personId,
      kind: IMPORT_TOUCHPOINT_KIND,
      detail: IMPORT_TOUCHPOINT_DETAIL,
      occurredAt,
      source: IMPORT_TOUCHPOINT_SOURCE,
    })
    .onConflictDoUpdate({
      target: schema.touchpoints.id,
      set: { occurredAt, demotedAt: null },
      // Belt-and-braces against a row changing hands between the read above and
      // this write: the upsert may only ever touch a row this person owns.
      setWhere: eq(schema.touchpoints.personId, personId),
    })
    .run();
  return true;
}

/**
 * Neutral touchpoint sources that are NOT logged reach-outs, so every engagement
 * stat (reach-outs this week, top-10 interactions) filters them out by `source`:
 * a `skip` (rhythm reset only) and an `import` (a persisted last-contact date
 * shown for context, not a fresh interaction the user just made). Excluding
 * `import` keeps the one-time backfill from retroactively spiking those stats.
 */
const ENGAGEMENT_EXCLUDED_SOURCES = [SKIP_TOUCHPOINT_SOURCE, IMPORT_TOUCHPOINT_SOURCE] as const;

/** True for the neutral Skip touchpoint — the one excluded from all engagement stats. */
export function isSkipTouchpoint(source: string): boolean {
  return source === SKIP_TOUCHPOINT_SOURCE;
}

/**
 * The `people.source` labels that mark a person as connected via a social
 * network (Meta "Download Your Information" imports — Instagram DMs, Messenger
 * DMs, or the Facebook friends list). Mirrors `MetaSource` in `@/lib/meta-import`
 * (kept in sync here to avoid a repository → meta-import import cycle). Drives the
 * Network "Social" filter chip via `Person.hasSocial`.
 */
export const SOCIAL_SOURCES: ReadonlySet<string> = new Set([
  'instagram',
  'messenger',
  'facebook',
  'whatsapp',
]);

/** True when a `people.source` label indicates a social-network origin. */
export function isSocialSource(source: string | null | undefined): boolean {
  return !!source && SOCIAL_SOURCES.has(source);
}

/** Stable string hash → [0,1). Deterministic per id; used to spread rhythms. */
function hashUnit(id: string): number {
  let h = 2166136261; // FNV-1a
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

/**
 * Map a stored row to the UI `Person` shape, computing live rhythm fields.
 * `hasMeetings` (the calendar connector flag) can't be read from the person row
 * alone — it lives in `touchpoints` — so callers that filter on it (the Circles
 * list) pass it in from a single grouped scan; everyone else leaves it false.
 */
export function rowToPerson(
  row: PersonRow,
  now: number = Date.now(),
  cadenceDays: CadenceDays = getCadenceDaysSync(),
  hasMeetings = false,
  latestSkipAt: number | null = null,
): Person {
  // The rhythm clock is anchored on the most recent of the stored contact anchor
  // (`row.lastContactAt`) and any neutral Skip touchpoint (`latestSkipAt`). Skips
  // live ONLY as touchpoints — `recordSkip` never promotes them onto the people
  // row — so reading them here is what makes a Skip's rhythm reset DURABLE:
  // unlike the row anchor, a skip touchpoint is never clobbered by the
  // contacts-import / identity-dedupe / device-sync anchor merge
  // (`mergeContactAnchor`), which correctly keeps a real contact date over the
  // Skip's placeholder-looking stamp. This moves ONLY the clock — `lastContactAt`,
  // `hasRealContact`, reps and every engagement/stat query still ignore skips, so
  // a Skip never becomes a false "Last connected …" nor counts as a reach-out.
  const rhythmAnchorAt =
    latestSkipAt !== null && latestSkipAt > row.lastContactAt ? latestSkipAt : row.lastContactAt;
  const skipIsAnchor = rhythmAnchorAt !== row.lastContactAt;
  const lastContactDays = daysSince(rhythmAnchorAt, now);
  const intervalDays = cadenceDays[row.circle];
  // Placeholder anchors (importer stamped `now` with no real contact date) get a
  // deterministic phase so same-day batches fan out across the interval instead
  // of clustering. A clean-reset anchor (real contact, a bumped `anchorPhaseZero`,
  // OR a Skip touchpoint that now wins the anchor) keeps phase 0 so a reset lands
  // squarely at progress 0. Keyed off `anchorPhaseZero`/the skip — NOT
  // `contactAnchorReal` — so a Skip resets the rhythm cleanly without counting as
  // a real contact. Computed at read time so it re-spreads automatically when the
  // circle/interval changes.
  const phase = row.anchorPhaseZero || skipIsAnchor ? 0 : hashUnit(row.id);
  const rhythmInput = {
    circle: row.circle,
    cadence: row.cadence,
    lastContactDays,
    intervalDays,
    phase,
  };
  const derived = deriveNote(rhythmInput);
  const person: Person = {
    id: row.id,
    name: row.name,
    initials: row.initials,
    circle: row.circle,
    cadence: row.cadence,
    intervalDays,
    channelLabel: row.channelLabel,
    phone: row.phone ?? undefined,
    email: row.email ?? undefined,
    // The DISPLAY source the friend cards + the "Has photo" sort both read: the
    // first of the two columns actually loadable on this surface (so a phone-only
    // file ref that a desktop-web card can't load never counts as "Has photo"
    // there). `photoFullUri` stays the RAW full uri for the enlarged viewer.
    photoUri: displayableAvatarUri(row.photoThumb, row.photoUri),
    photoFullUri: row.photoUri ?? undefined,
    lastContactDays,
    lastContactAt: row.lastContactAt,
    // The true add date — drives the "Added Nd ago" label so a Skip bumping
    // `lastContactAt` forward can never masquerade as a recent add.
    createdAt: row.createdAt,
    // Time-in-intake basis for the intake card's "Added" label: a contact re-filed
    // into 'new' reads THIS (recent) stamp, not its old `createdAt`. See
    // `addedLabelTimestamp`.
    enteredNewAt: row.enteredNewAt ?? undefined,
    // Placeholder import stamps (contactAnchorReal = 0) drive the "Added Nd ago"
    // display; a real logged/calendar contact keeps the literal "Last contact".
    hasRealContact: !!row.contactAnchorReal,
    rhythmProgress: displayProgress(rhythmInput),
    note: row.note ?? derived?.note,
    noteTone: row.noteTone ?? derived?.tone,
    contactNote: row.contactNote ?? undefined,
    // Normalize the stored channel to the known union, treating anything else
    // (including NULL / a legacy stray value) as "not chosen yet".
    preferredTextChannel:
      row.preferredTextChannel === 'messages' || row.preferredTextChannel === 'whatsapp'
        ? row.preferredTextChannel
        : undefined,
    mailingAddress: row.mailingAddress ?? undefined,
    linkedinUrl: row.linkedinUrl ?? undefined,
    birthday:
      row.birthdayMonth != null && row.birthdayDay != null
        ? { month: row.birthdayMonth, day: row.birthdayDay, year: row.birthdayYear ?? null }
        : undefined,
    touchpoints: [],
    reps: { texts: row.repsTexts, calls: row.repsCalls, inPerson: row.repsInPerson },
    score: row.score,
    inContacts: row.inContacts === 1,
    hasMessages: row.messageCount > 0,
    hasMeetings,
    // Social connector: derived straight from the stored origin label (no
    // touchpoint scan needed, unlike `hasMeetings`), so every `rowToPerson`
    // caller gets it for free.
    hasSocial: isSocialSource(row.source),
    hidden: row.hidden === 1,
    // Card "Updated" badge: derived at query time (like lastContactDays) so the
    // render never does an impure time read. Uses the SHORT ~1-hour badge window
    // (not the multi-day New & Updated intake window) so the badge means "just
    // updated" and clears within the hour.
    //
    // Reads `infoFieldsUpdatedAt`, NOT `infoUpdatedAt`. The latter also means "surface
    // in New and Updated", which a photo-only avatar refresh sets deliberately — so
    // deriving the badge from it made the pill say someone's details had changed when
    // only their picture had.
    recentlyUpdated: isRecentlyUpdatedForBadge(row.infoFieldsUpdatedAt, now),
  };
  // Attach the stagger phase for the nudge selectors without widening the public
  // Person type (display fields stay the real "days ago").
  return Object.assign(person, { phase });
}

function rowToTouchpoint(row: TouchpointRow, now: number = Date.now()): Touchpoint {
  return {
    id: row.id,
    kind: row.kind,
    detail: row.detail,
    daysAgo: daysSince(row.occurredAt, now),
    whenLabel: formatRelative(row.occurredAt, now),
    source: row.source,
    channel: row.channel ?? undefined,
    location: row.location ?? undefined,
    title: row.title ?? undefined,
    description: row.description ?? undefined,
  };
}

/** Fallback dataset for web / no-database environments. */
function mockPeople(): Person[] {
  return PEOPLE.map((p) => ({ ...p, touchpoints: [] }));
}

function queryPeople(now: number = Date.now()): Person[] {
  if (!db) return mockPeople();
  const dbg = isDebugLoggingEnabled();
  const tStart = dbg ? perfNow() : 0;
  const cadenceDays = getCadenceDaysSync();
  // Permanently-removed people are excluded from every list this feeds
  // (Today, Circles, cross-circle search, Insights).
  const rows = db.select().from(schema.people).where(eq(schema.people.hidden, 0)).all();
  // One grouped scan of calendar-sourced touchpoints → the set of people who
  // have ≥1 calendar meeting, folded into `hasMeetings` below. A single query
  // (not per-person) keeps this O(touchpoints) and safe for thousands of people.
  const meetingRows = db
    .select({ personId: schema.touchpoints.personId })
    .from(schema.touchpoints)
    .where(eq(schema.touchpoints.source, 'calendar'))
    .all();
  const meetingIds = new Set(meetingRows.map((r) => r.personId));
  // Parallel grouped scan: the newest neutral Skip touchpoint per person. Feeds
  // the DURABLE rhythm reset in `rowToPerson` (a skip moves the clock but is
  // never promoted onto the people row, so the row anchor alone can't see it, and
  // the anchor merge keeps clobbering the write). One grouped query (not
  // per-person) keeps this O(touchpoints). Demoted rows are excluded so a
  // tombstoned skip never anchors the rhythm.
  const skipRows = db
    .select({ personId: schema.touchpoints.personId, last: max(schema.touchpoints.occurredAt) })
    .from(schema.touchpoints)
    .where(
      and(
        eq(schema.touchpoints.source, SKIP_TOUCHPOINT_SOURCE),
        isNull(schema.touchpoints.demotedAt),
      ),
    )
    .groupBy(schema.touchpoints.personId)
    .all();
  const latestSkipById = new Map(
    skipRows.filter((r) => r.last !== null).map((r) => [r.personId, Number(r.last)]),
  );
  const tScans = dbg ? perfNow() : 0;
  const out = rows.map((r) =>
    rowToPerson(r, now, cadenceDays, meetingIds.has(r.id), latestSkipById.get(r.id) ?? null),
  );
  if (dbg) {
    const tMap = perfNow();
    perfLog('queryPeople breakdown', tStart, {
      rows: rows.length,
      dbScansMs: Math.round(tScans - tStart),
      mapMs: Math.round(tMap - tScans),
    });
  }
  return out;
}

/**
 * Share ONE full-table scan per store version across every consumer. All four
 * tabs stay mounted under js-tabs, so a single version bump used to trigger
 * 4-5 independent scans + `rowToPerson` maps (usePeople on Circles, Today's
 * hook pair, getInsights, listDrifting) — 150-400ms of redundant JS per write
 * at a few thousand contacts. Same per-version-promise pattern as
 * `findDuplicateCandidatesShared`. Consumers must not mutate the shared array
 * in place (every current consumer filters/spreads before sorting).
 */
let peopleCache: { version: number; promise: Promise<Person[]> } | null = null;

/**
 * The last FULLY-computed people array, the store version and wall-clock `now`
 * it reflects, and SQLite's cumulative `total_changes()` at that moment. Backs
 * the incremental circle-move fold below: instead of re-scanning ~4,700 rows +
 * re-running `rowToPerson` on every single-row circle change (a move, the
 * profile picker, an undo — each bumps the store), we can patch just the moved
 * person(s) into a copy of this snapshot. `now` is reused for the folded person
 * so its rhythm fields stay consistent with the rest of its (older) cohort.
 */
let peopleSnapshot: {
  version: number;
  value: Person[];
  totalChanges: number | null;
  now: number;
  // Per-table change classification clocks (see {@link noteTableChange}) captured
  // alongside `totalChanges`, so the fold can tell whether the DB churn since this
  // snapshot was confined to people-IRRELEVANT tables (poll/maintenance scratch,
  // shared-circle caches, info-request rows, …) or actually touched an input the
  // people list derives from.
  changeSeqAll: number;
  changeSeqInput: number;
  changeSeqUnknown: number;
  // Rows we wrote ourselves to people-irrelevant tables, counted at write time (see
  // {@link peopleIrrelevantWriteRows}), so the fold can account for churn whose change event iOS has
  // not delivered yet.
  irrelevantWriteRows: number;
} | null = null;

/**
 * The ONLY tables whose rows {@link computePeople} derives from: the people rows
 * themselves, the touchpoints it groups (calendar meetings + the durable Skip
 * anchor), and the circle registry (per-circle cadence → every row's
 * `intervalDays`/rhythm). A change to any of these can alter the people list, so
 * a fold must fall back to a full scan unless the ONLY input-table writes since
 * the snapshot were the circle moves it recorded.
 */
const PEOPLE_INPUT_TABLES = new Set<string>(['people', 'touchpoints', 'circles']);

/**
 * Tables written by the always-on background polls + periodic maintenance that
 * do NOT feed {@link computePeople} (verified against {@link queryPeople} /
 * {@link rowToPerson}: only `people` + `touchpoints` are read, with cadence from
 * the `circles` registry). Their writes bump SQLite's global `total_changes()`
 * between a user's circle move and the next `listPeople`, which used to force a
 * full re-scan — the bottleneck this fixes. Anything NOT in this set and NOT in
 * {@link PEOPLE_INPUT_TABLES} is treated as UNKNOWN and conservatively forces a
 * full scan, so an unforeseen people-affecting write can never be folded past.
 */
const PEOPLE_IRRELEVANT_TABLES = new Set<string>([
  // Per-device sync/import bookkeeping (mirrors store's BOOKKEEPING_TABLES).
  'paired_desktop',
  'import_events',
  'shared_circle_op_cursors',
  'shared_circle_outbox',
  // Shared-/group-circle relay caches (rosters, contributions, evictions).
  'shared_circles',
  'shared_circle_members',
  'shared_circle_contributions',
  'shared_circle_evictions',
  'group_circles',
  'group_circle_members',
  // Assistant info-request rows (the answer's people-side write, when any, lands
  // on `people` and is caught as an input change on its own).
  'info_requests',
  // Geocode cache + the legacy per-day skip store (no longer written).
  'place_coords',
  'daily_skips',
  // Key/value app settings. `queryPeople`/`rowToPerson` derive NOTHING from
  // settings — per-circle cadence comes from the `circles` registry, not the
  // legacy `settings['cadence_days']` — so a settings write can never change the
  // people list. It IS written heavily during cold-start maintenance, each write
  // otherwise forcing a ~600ms full scan: `syncDailyNudgeFromSettings`,
  // `primeBirthdayNotifications` (the birthday last-prime cursor — the ~1s outlier
  // scan ~20s in), the info-request/shared-circle pull cursors, and the iMessage
  // snapshot stamps. Settings-driven UI still refreshes via its OWN reactive reads
  // (`useSetting`, `useCadenceDays`); this only skips the people rescan.
  'settings',
  // Per-person side tables the people list never reads. `rowToPerson` reads phone/
  // email straight off the `people` row (the canonical primary), and the family/
  // tags/secondary-contact detail lives on the person screen via its own hooks
  // (`useContactPoints`/`useRelationships`/`useTags`) — none feed `queryPeople`.
  // Contact sync / LinkedIn / the assistant write these during cold start; any
  // edit that also needs to move the list writes the `people` row too (caught as
  // an input change on its own), so folding past a side-table-only write is exact.
  'contact_points',
  'relationships',
  'person_tags',
  // New-friend goal ledger (Insights "new friends this week") + identity-dedupe
  // suppression set. Neither is read by `queryPeople`/`rowToPerson`; written by the
  // age-out/goal tracking and contact-dedupe passes that run at cold start.
  'new_friends',
  'suppressed_identities',
]);

/**
 * Monotonic clocks fed by the native SQLite change listener: total row-change
 * events observed, the subset touching a {@link PEOPLE_INPUT_TABLES}, and the
 * subset touching an UNKNOWN table (neither input nor known-irrelevant). The
 * fold reconciles these against the synchronous `total_changes()` delta to prove
 * every row-change has been observed AND that the extra churn missed the people
 * inputs. On platforms with no native listener (web/desktop sql.js) these stay
 * flat, so the fold there relies solely on the exact `total_changes()` match and
 * degrades safely to a full scan whenever anything else wrote.
 */
let changeSeqAll = 0;
let changeSeqInput = 0;
let changeSeqUnknown = 0;

/**
 * Rows THIS PROCESS wrote to a {@link PEOPLE_IRRELEVANT_TABLES} table, counted SYNCHRONOUSLY as each
 * write runs (see {@link countPeopleIrrelevantWrite}) rather than when its change event is delivered.
 *
 * WHY A SECOND LEDGER, when the change listener already classifies by table: the listener is the only
 * thing that can classify a write, and on iOS it runs 640–840ms LATE. Every repository mutator, by
 * contrast, calls `bumpVersion()` in the same tick as its write — so the reload it triggers reaches the
 * fold while `total_changes()` has already moved and NOT ONE event has arrived. That is the
 * `SCAN cause=events-in-flight tables=[none] delta=1 seenAll=0` line in the device log: the app racing
 * its own change stream and losing, then rescanning 8.3k people to reconcile a write it made itself.
 * Relaxing the in-flight gate cannot fix it — with `seenAll=0` there is genuinely nothing to classify.
 *
 * Counting at WRITE time sidesteps delivery entirely, which is the same move
 * {@link readSetUnchanged}'s first proof already makes with {@link circleOnlyWriteRows}: a count we
 * take ourselves, synchronously, is immune to both directions of the stream's skew. The two ledgers
 * never mix — this one is only ever used to explain the part of a `total_changes()` delta that the
 * event stream has NOT accounted for, so a row can never be credited twice.
 */
let peopleIrrelevantWriteRows = 0;

/**
 * Attribution for a FORCED full scan: the tables observed changing since the last
 * snapshot (→ their change count) and the gate check that rejected the fold. Fed
 * by {@link noteTableChange} and reset in {@link computePeople} after each
 * (re)compute, so at scan time it names EXACTLY what wrote — the tool for pinning
 * a recurring writer that keeps tripping the input-change gate (a poll rewriting
 * identical rows, a per-nav reload, …). O(1) per change + per scan, like the
 * reload counters, so the bookkeeping stays on; only the human-readable
 * `SCAN cause=…` breadcrumb it feeds is `UNDO_DEBUG`-gated.
 */
const tablesChangedSinceSnapshot = new Map<string, number>();
let lastScanCause: { cause: string; tables: string } | null = null;

/** Test seam: why the most recent forced full scan could not fold, and what wrote. */
export function __getLastScanCause(): { cause: string; tables: string } | null {
  return lastScanCause;
}

/**
 * Record (and, when `UNDO_DEBUG`, log) why the fold fell back to a full scan: the
 * gate check that rejected it plus every table seen changing since the snapshot.
 * Returns null so callers can `return noteScanCause(...)` inline at each bail-out.
 */
function noteScanCause(cause: string, detail: string): null {
  const tables =
    tablesChangedSinceSnapshot.size > 0
      ? Array.from(tablesChangedSinceSnapshot, ([t, n]) => `${t}:${n}`).join(',')
      : 'none';
  lastScanCause = { cause, tables };
  if (UNDO_DEBUG) notePerf(`SCAN cause=${cause} tables=[${tables}] ${detail}`);
  return null;
}

/** Classify one observed row-change by its table for the fold's change gate. */
function noteTableChange(tableName: string): void {
  changeSeqAll += 1;
  if (PEOPLE_INPUT_TABLES.has(tableName)) changeSeqInput += 1;
  else if (!PEOPLE_IRRELEVANT_TABLES.has(tableName)) changeSeqUnknown += 1;
  tablesChangedSinceSnapshot.set(tableName, (tablesChangedSinceSnapshot.get(tableName) ?? 0) + 1);
  tableChangeSeq.set(tableName, (tableChangeSeq.get(tableName) ?? 0) + 1);
}

let peopleChangeListenerSub: { remove: () => void } | null = null;

/**
 * Subscribe (once) to the native per-row change stream so {@link noteTableChange}
 * can classify DB churn by table. Guarded + best-effort: a no-op on web/desktop
 * (the listener there is a stub) and if the platform throws, leaving the fold to
 * fall back to the exact `total_changes()` gate.
 */
function ensurePeopleChangeListener(): void {
  if (peopleChangeListenerSub || !expoDb) return;
  try {
    peopleChangeListenerSub = addDatabaseChangeListener((event) => {
      const name = (event as { tableName?: string } | null)?.tableName;
      if (name) noteTableChange(name);
    });
  } catch {
    peopleChangeListenerSub = null;
  }
}

ensurePeopleChangeListener();

/**
 * Test seam: simulate a native change event for `tableName`. Native platforms
 * fire this via the SQLite update hook; the web/sql.js test host does not, so
 * suites that exercise the fold's cross-table change gate feed the events they
 * just wrote through here.
 */
export function __notePeopleTableChangeForTest(tableName: string): void {
  noteTableChange(tableName);
}

/**
 * Ids whose circle a single-row write (`setCircle` / `setCircleQuiet` /
 * `removeFromCircle`) changed since {@link peopleSnapshot}, awaiting a cheap
 * fold-in on the next {@link listPeople}. {@link pendingCirclePatchRowCount} is
 * the number of such WRITES (a person moved twice counts twice), which must
 * match the DB's `total_changes()` delta exactly for the fold to be safe — see
 * {@link tryFoldCirclePatches}.
 */
const pendingCirclePatchIds = new Set<string>();
let pendingCirclePatchRowCount = 0;

// Diagnostic counters proving the fast path is taken — asserted by the
// incremental-reload test; harmless in production.
let peopleFullReloadCount = 0;
let peopleIncrementalFoldCount = 0;

/** Test seam: how many full re-scans vs. cheap circle folds `listPeople` did. */
export function __getPeopleReloadStats(): { fullReloads: number; incrementalFolds: number } {
  return { fullReloads: peopleFullReloadCount, incrementalFolds: peopleIncrementalFoldCount };
}

/** Test seam: reset the reload counters + snapshot/pending state. */
export function __resetPeopleReloadStats(): void {
  peopleFullReloadCount = 0;
  peopleIncrementalFoldCount = 0;
  peopleSnapshot = null;
  peopleCache = null;
  pendingCirclePatchIds.clear();
  pendingCirclePatchRowCount = 0;
  tablesChangedSinceSnapshot.clear();
  lastScanCause = null;
}

/**
 * SQLite's cumulative row-change counter, or null when unavailable (web host
 * client / no db). Every INSERT/UPDATE/DELETE advances it by the rows it
 * touched, so the DELTA since a snapshot is exactly "how many rows changed" —
 * the signal the fold uses to prove NOTHING but the circle writes it recorded
 * happened. Mirrors the store's own reader; guarded because the shape varies
 * by platform.
 */
function readTotalRowChanges(): number | null {
  const handle = expoDb as { getFirstSync?: (sql: string) => unknown } | null;
  if (!handle || typeof handle.getFirstSync !== 'function') return null;
  try {
    const row = handle.getFirstSync('SELECT total_changes() AS n') as { n?: unknown } | null;
    return typeof row?.n === 'number' ? row.n : null;
  } catch {
    return null;
  }
}

/**
 * Run a write that touches ONLY {@link PEOPLE_IRRELEVANT_TABLES}, adding the rows it actually changed
 * to {@link peopleIrrelevantWriteRows}.
 *
 * The count is READ OFF `total_changes()` either side of the write rather than assumed from the
 * statement, because the ledger is only sound while it is EXACT. A wrapper that credited "1 row" per
 * call would over-count the moment a write turned out to be a no-op — `setSetting`'s identical-value
 * guard skips the write entirely, and a `DELETE` of an absent key changes nothing — and an over-credit
 * is the one error that matters here: it would let the fold explain away a row somebody ELSE wrote, and
 * that row could be a people edit. Bracketing the real counter can only ever credit rows that genuinely
 * changed. The bracket is airtight because the write is synchronous and JS is single-threaded, so no
 * other write (and no listener callback) can land between the two reads.
 *
 * CALLER'S OBLIGATION: `run` must not write anything outside {@link PEOPLE_IRRELEVANT_TABLES}. There
 * are no SQLite triggers in this schema, so a single-table statement touches exactly that table.
 */
function countPeopleIrrelevantWrite<T>(run: () => T): T {
  const before = readTotalRowChanges();
  const out = run();
  const after = readTotalRowChanges();
  // No counter on this platform (web host) → credit nothing. The fold's own `total_changes()` gate is
  // unavailable there too, so it degrades to exactly today's behaviour rather than guessing.
  if (before != null && after != null && after > before) peopleIrrelevantWriteRows += after - before;
  return out;
}

/**
 * Record that a single-row circle write changed `id`, so the next
 * {@link listPeople} can fold it into {@link peopleSnapshot} instead of
 * re-scanning the whole table. Called by every circle writer AFTER its `.run()`.
 * Cheap and side-effect-free beyond the two counters; the fold's own
 * `total_changes()` gate is what keeps it SAFE if anything else also wrote.
 */
function recordCirclePatch(id: string): void {
  pendingCirclePatchIds.add(id);
  pendingCirclePatchRowCount += 1;
  circleOnlyWriteRows += 1;
}

// ── Read-set gating for the reactive loaders ─────────────────────────────────
//
// EVERY store bump re-runs EVERY `useDbValue` loader in the mounted tree, and most of them cannot
// possibly have a new answer: a circle move rewrote one person's ring, and the Where tab's calendar
// meet-ups re-scanned every touchpoint, every person row and every contact point to rebuild the exact
// same list — 378–706ms of it, on every pick (`PERF load calendarMeetups` in the device log). What
// `listPeople` already does with its snapshot + `total_changes()` fold, these loaders can do with a
// coarser question: "did any table I read change at all?".

/**
 * Monotonic per-table row-change counts fed by {@link noteTableChange}.
 *
 * Distinct from {@link tablesChangedSinceSnapshot}, which is re-baselined inside every
 * {@link computePeople} and therefore usable by exactly one reader. These are never reset, so any
 * number of independent caches can each hold their own baseline and compare against it.
 */
const tableChangeSeq = new Map<string, number>();

function tableChangeCount(table: string): number {
  return tableChangeSeq.get(table) ?? 0;
}

/**
 * Monotonic count of rows written by the CIRCLE-ONLY writers (`setCircle`, `setCircleQuiet`,
 * `removeFromCircle`) — every one of which writes exactly {@link manualCircleMovePatch}: `circle`,
 * `cadence`, `circleLocked`, `circleUpdatedAt` and sometimes `enteredNewAt`.
 *
 * That column set is DISJOINT from what the gated loaders read off a person row, which is why a circle
 * move is allowed to leave their caches intact. `repository.read-set-gate.test.ts` pins the disjointness
 * so a future column added to the move patch fails a test instead of silently serving stale meet-ups.
 */
let circleOnlyWriteRows = 0;

/** What the tables a loader reads looked like when its cached answer was computed. */
export type ReadSetBaseline = {
  totalChanges: number;
  changeSeqAll: number;
  circleOnlyRows: number;
  /** Per-table change counts, index-aligned with the table list the baseline was captured for. */
  perTable: readonly number[];
};

/** Snapshot the change clocks for `tables`, or null where `total_changes()` is unavailable (web host). */
export function captureReadSet(tables: readonly string[]): ReadSetBaseline | null {
  const totalChanges = readTotalRowChanges();
  if (totalChanges == null) return null;
  return {
    totalChanges,
    changeSeqAll,
    circleOnlyRows: circleOnlyWriteRows,
    perTable: tables.map(tableChangeCount),
  };
}

/**
 * Can a loader over `tables` reuse the answer it computed at `baseline`?
 *
 * Two independent proofs, cheapest first:
 *
 *  1. EXACT, and delivery-independent: `total_changes()` advanced by exactly the number of circle-only
 *     rows we recorded ourselves, synchronously, as we wrote them. Nothing else wrote, and what we did
 *     write touches no column any of these loaders read. This is the path a circle pick takes, and it
 *     has to be — iOS delivers the change EVENT for that write 640–840ms later, long after the reload
 *     it triggered, so a proof that waited for the event stream would never fire in time.
 *  2. Otherwise, fall back to the observed per-table stream: every row-change since the baseline must
 *     have been seen and classified (`changeSeqAll` moved exactly as much as `total_changes()`, so
 *     nothing is still in flight), and none of them may have landed on a table in the read set — except
 *     `people`, which may absorb exactly the circle-only writes for the reason above.
 *
 * Anything unproven answers false and the loader recomputes, so a platform with no counter, no listener,
 * or events still in flight degrades to exactly today's behaviour.
 */
export function readSetUnchanged(
  baseline: ReadSetBaseline | null,
  tables: readonly string[],
): boolean {
  if (!baseline) return false;
  const total = readTotalRowChanges();
  if (total == null) return false;
  const delta = total - baseline.totalChanges;
  const circleOnly = circleOnlyWriteRows - baseline.circleOnlyRows;
  // Either counter going backwards means something reset under us; re-read rather than guess.
  if (delta < 0 || circleOnly < 0) return false;
  if (delta === circleOnly) return true;
  if (changeSeqAll - baseline.changeSeqAll !== delta) return false;
  for (let i = 0; i < tables.length; i++) {
    const allowed = tables[i] === getTableName(schema.people) ? circleOnly : 0;
    if (tableChangeCount(tables[i]) - baseline.perTable[i] !== allowed) return false;
  }
  return true;
}

/** A loader's memoized answer plus the change clocks it was computed against. */
type ReadSetCache<T> = { baseline: ReadSetBaseline | null; value: T | null };

/**
 * Options for one gated loader.
 */
type ReadSetOptions = {
  /**
   * Treat a CIRCLE MOVE as invalidating, instead of taking {@link readSetUnchanged}'s allowance for it.
   *
   * That allowance exists because the circle writers touch exactly {@link manualCircleMovePatch} —
   * `circle`, `cadence`, `circleLocked`, `circleUpdatedAt`, `enteredNewAt` — and the original gated
   * loaders read NONE of those off a person row (`repository.read-set-gate.test.ts` pins that
   * disjointness). A loader that DOES read one of them cannot use the allowance: it would serve an
   * answer computed from the pre-move value of a column the move just rewrote.
   *
   * {@link findDuplicateCandidates} is the first such loader. It selects whole person rows (no
   * projection) and ranks merge survivors with {@link mergeRank}, which weights `circleLocked` at +100
   * precisely so a user-curated record is never the row a merge discards. Serving a stale cluster past a
   * move that just set `circleLocked = 1` would invert that decision, so this opts out.
   */
  circleMovesInvalidate?: boolean;
};

/** Serve `compute`'s previous answer while none of `tables` has changed; otherwise recompute + rebaseline. */
function serveFromReadSet<T>(
  cache: ReadSetCache<T>,
  tables: readonly string[],
  compute: () => T,
  options: ReadSetOptions = {},
): T {
  // Checked BEFORE delegating, because `readSetUnchanged` forgives circle-only writes two different
  // ways (its exact `delta === circleOnly` proof, and the per-table allowance for `people`). Requiring
  // the circle-write counter to be unmoved collapses both to "nothing wrote at all", which is the
  // stricter question this flag is asking.
  const circleMoved =
    options.circleMovesInvalidate === true && cache.baseline?.circleOnlyRows !== circleOnlyWriteRows;
  if (cache.value !== null && !circleMoved && readSetUnchanged(cache.baseline, tables)) return cache.value;
  const value = compute();
  // Captured AFTER the read: `compute` only reads, so the clocks still describe the state `value`
  // reflects, and anything that writes later correctly lands above this baseline.
  cache.baseline = captureReadSet(tables);
  cache.value = value;
  return value;
}

/** Test seam: forget every gated loader's cached answer and the change clocks behind it. */
export function __resetReadSetCachesForTest(): void {
  tableChangeSeq.clear();
  circleOnlyWriteRows = 0;
  calendarMeetupCache.baseline = null;
  calendarMeetupCache.value = null;
  addedLocationCache.baseline = null;
  addedLocationCache.value = null;
  addedLocationsSnapshot = [];
  removedCountCache.baseline = null;
  removedCountCache.value = null;
  duplicateCandidateCache.baseline = null;
  duplicateCandidateCache.value = null;
}

/** Test seam: how many rows the circle-only writers have written this session. */
export function __getCircleOnlyWriteRows(): number {
  return circleOnlyWriteRows;
}

/**
 * Recompute ONE person's UI shape (with the moved circle now stored) exactly as
 * {@link queryPeople} would, but with O(1) single-row reads instead of the full
 * grouped scans. A circle move never touches a person's calendar/skip
 * touchpoints, so `hasMeetings` and the durable skip anchor are re-read cheaply
 * for just this id. `now` is the snapshot's clock so the folded person's rhythm
 * matches its cohort. Returns null (→ caller falls back to a full reload) if the
 * row vanished or was hidden out from under us.
 */
function reloadOnePerson(id: string, now: number): Person | null {
  if (!db) return null;
  const row = db
    .select()
    .from(schema.people)
    .where(and(eq(schema.people.id, id), eq(schema.people.hidden, 0)))
    .get();
  if (!row) return null;
  const cadenceDays = getCadenceDaysSync();
  const hasMeeting = !!db
    .select({ personId: schema.touchpoints.personId })
    .from(schema.touchpoints)
    .where(and(eq(schema.touchpoints.personId, id), eq(schema.touchpoints.source, 'calendar')))
    .get();
  const skipRow = db
    .select({ last: max(schema.touchpoints.occurredAt) })
    .from(schema.touchpoints)
    .where(
      and(
        eq(schema.touchpoints.personId, id),
        eq(schema.touchpoints.source, SKIP_TOUCHPOINT_SOURCE),
        isNull(schema.touchpoints.demotedAt),
      ),
    )
    .get();
  const latestSkipAt = skipRow?.last != null ? Number(skipRow.last) : null;
  return rowToPerson(row, now, cadenceDays, hasMeeting, latestSkipAt);
}

/**
 * Try to serve the next people array by patching just the circle-changed rows
 * into {@link peopleSnapshot}, avoiding the full ~4,700-row scan + `rowToPerson`
 * map. Returns the patched array, or null to signal "do a full reload instead".
 *
 * The fold is taken ONLY when it is provably equivalent to a full reload. The
 * cheap, portable proof is the exact case: the DB's `total_changes()` advanced by
 * EXACTLY the number of circle writes we recorded ({@link
 * pendingCirclePatchRowCount}) and nothing else wrote at all.
 *
 * The common failure that used to force a full scan is that two always-on
 * background polls + periodic maintenance bump `total_changes()` between the
 * user's move and this reload, so the exact match never held even for a single
 * move. So when the delta is LARGER than our recorded writes we do NOT give up:
 * using the native change listener's per-table classification ({@link
 * noteTableChange}) we fold anyway IF we can prove the extra churn was confined
 * to people-IRRELEVANT tables. That proof requires (1) every row-change since the
 * snapshot to have been observed as an event (`changeSeqAll` delta ==
 * `total_changes()` delta — so nothing is still in flight/unclassified), (2) no
 * UNKNOWN-table change, and (3) the input-table changes to equal EXACTLY our
 * recorded circle writes. Any genuine people/touchpoint/circle-registry change
 * beyond our moves fails (3); anything the listener hasn't caught (or a platform
 * without one) fails (1) — either way we correctly fall back to the full scan, so
 * correctness never depends on trusting the classification alone.
 *
 * The moved rows themselves are re-read per-person (their circle-derived fields
 * recomputed); everyone else keeps their existing object reference, so the
 * per-card memo skips them.
 *
 * With NO circle move pending this ALSO serves the snapshot unchanged whenever
 * the same proof holds (no people-input write since the snapshot). That covers
 * the SPURIOUS re-compute that otherwise dominated the residual jank: every
 * circle write bumps the store TWICE — once via `setCircle`'s synchronous
 * `bumpVersion()` (absorbed by the fold above) and again ~1–2s later when iOS
 * delivers the SQLite change-event ECHO of that same write, whose `emitSoon()`
 * re-runs `computePeople`. The echo is a notification, not a new row change, so
 * `total_changes()` has not moved and the snapshot is still exact — reuse it in
 * O(1) instead of a full ~600ms re-scan of an unchanged table.
 */
function tryFoldCirclePatches(): Person[] | null {
  if (!db) return null;
  const snap = peopleSnapshot;
  if (!snap || snap.totalChanges == null) return noteScanCause('cold', 'no prior snapshot');
  const recorded = pendingCirclePatchRowCount;
  const total = readTotalRowChanges();
  if (total == null) return noteScanCause('no-total-changes', `recorded=${recorded}`);
  const delta = total - snap.totalChanges;
  // Fewer changes than we recorded should be impossible; treat as unsafe.
  if (delta < recorded) return noteScanCause('delta<recorded', `delta=${delta} recorded=${recorded}`);
  // Rows WE wrote to a people-irrelevant table since the snapshot, counted synchronously at write time
  // (see {@link peopleIrrelevantWriteRows}) — so unlike the per-table stream below this needs no change
  // event to have been delivered.
  const selfIrrelevant = Math.max(0, peopleIrrelevantWriteRows - snap.irrelevantWriteRows);
  // CLOSED PROOF, delivery-independent: every row that changed since the snapshot is either one of our
  // recorded circle moves or one of our own writes to a people-irrelevant table. The two counts are
  // exact (`total_changes()` is SQLite's own tally; `selfIrrelevant` is read off that same counter
  // around each write), so their sum matching the delta leaves NO room for a third writer — the same
  // inference the `delta === recorded` fast path already makes, with a term subtracted for churn we can
  // attribute to ourselves. This is what the event-stream gates below cannot do: they need the write's
  // event, and a mutator's own synchronous `bumpVersion()` always beats it here by ~700ms.
  //
  // It is strictly an ACCOUNTING relaxation, never a classification one. If anything else wrote — a
  // people edit, a touchpoint, an unrecognised table — its rows are in `delta` but in neither term, the
  // sum misses, and we fall through to the conservative gates exactly as before.
  if (delta !== recorded && delta !== recorded + selfIrrelevant) {
    // Writes landed since the snapshot beyond our recorded circle moves. Fold /
    // reuse only if we can PROVE (via the observed per-table change stream) that
    // every one of them missed the people inputs — else fall back to a full scan.
    const seenAll = changeSeqAll - snap.changeSeqAll;
    const seenInput = changeSeqInput - snap.changeSeqInput;
    const seenUnknown = changeSeqUnknown - snap.changeSeqUnknown;
    // (1) We must have observed AT LEAST as many row-changes as `total_changes()` reports before the
    // per-table classification is trustworthy: while `seenAll < delta` some row-change is still
    // un-delivered and could be ANYTHING (a people edit we would wrongly fold past), so scan.
    //
    // We do NOT require exact equality. On iOS the native change stream is skewed against
    // `total_changes()`: an event routinely arrives for a row the counter had ALREADY tallied at
    // snapshot time, so the observed count runs a hair AHEAD of the delta. The device log is full of
    // `delta=19 seenAll=20` (a settings + 19 info_request poll writes — every one a people-IRRELEVANT
    // table), and the old exact `seenAll !== delta` gate turned each of those into a ~600ms full scan on
    // an 8.3k-person list even though NOTHING touched a people input. Once `seenAll >= delta` nothing is
    // in flight, so the stream is COMPLETE and gates (2)/(3) below decide on the fully-classified set —
    // a genuine people/touchpoint/circle write since the snapshot still shows up as `seenInput`/
    // `seenUnknown` and correctly forces the scan, so this never folds past a real change.
    if (seenAll < delta)
      return noteScanCause('events-in-flight', `delta=${delta} seenAll=${seenAll} recorded=${recorded}`);
    // (2) A table we don't recognise changed — assume it could affect the list.
    if (seenUnknown !== 0)
      return noteScanCause('unknown-table', `delta=${delta} seenUnknown=${seenUnknown} recorded=${recorded}`);
    // (3) The only input-table writes were our recorded circle moves.
    if (seenInput !== recorded)
      return noteScanCause('input>recorded', `delta=${delta} seenInput=${seenInput} recorded=${recorded}`);
  }
  // Nothing but people-irrelevant churn (and no recorded move) touched the DB
  // since the snapshot — most often the change-event echo of the user's own
  // just-folded write re-emitting. The snapshot is authoritative as-is.
  if (recorded === 0) return snap.value;
  const next = snap.value.slice();
  const indexById = new Map<string, number>();
  for (let i = 0; i < next.length; i++) indexById.set(next[i].id, i);
  for (const id of pendingCirclePatchIds) {
    const at = indexById.get(id);
    // The id wasn't in the snapshot (e.g. a just-added person) — the full reload
    // is the only thing that can place them correctly.
    if (at === undefined) return noteScanCause('patched-id-missing', `id=${id}`);
    const updated = reloadOnePerson(id, snap.now);
    if (!updated) return noteScanCause('patched-row-vanished', `id=${id}`);
    next[at] = updated;
  }
  return next;
}

/**
 * Only breadcrumb a loader that actually cost something — below this it is noise in a log whose whole
 * value is that a reader can see the expensive span at a glance.
 */
const SLOW_LOAD_MS = 8;

/**
 * TEMPORARY (per-bump cascade diagnostic): time one reactive loader and, when `UNDO_DEBUG` is on,
 * breadcrumb it as `PERF load <name> <ms>` if it ran long.
 *
 * EVERY store bump re-runs EVERY `useDbValue` loader in the mounted tree, and only `computePeople` was
 * timed — so a pick's cascade showed up in the device log as an unexplained ~600ms hole between
 * `PERF computePeople … fold` and the board's next `PERF bucketing`. These name what is in that hole.
 * No-op (not even a clock read) when the flag is off; remove with the rest of the diagnostic.
 */
function timedLoad<T>(name: string, run: () => T): T {
  if (!UNDO_DEBUG) return run();
  const t0 = Date.now();
  const out = run();
  const ms = Date.now() - t0;
  if (ms >= SLOW_LOAD_MS) notePerf(`load ${name} ${ms}ms`);
  return out;
}

/** Fold or full-scan, then refresh the snapshot/cache and clear pending patches. */
function computePeople(version: number): Person[] {
  // Diagnostic-only: time the synchronous people rebuild (fold or full scan) —
  // the suspected cold-start / Circles-mount JS-thread hog. Gated + no-op when
  // the flag is off. See `PERF computePeople` in the laptop log.
  const perfT0 = UNDO_DEBUG ? Date.now() : 0;
  const folded = tryFoldCirclePatches();
  const now = Date.now();
  const value = folded ?? queryPeople(now);
  if (folded) peopleIncrementalFoldCount += 1;
  else peopleFullReloadCount += 1;
  // `queryPeople`/`reloadOnePerson` only READ, so `total_changes()` here still
  // equals the DB state `value` reflects (nothing wrote since the fold's gate).
  peopleSnapshot = {
    version,
    value,
    totalChanges: readTotalRowChanges(),
    // A fold reuses the snapshot's clock (already applied inside the fold); a
    // full scan used `now`.
    now: folded ? (peopleSnapshot?.now ?? now) : now,
    // Baseline the per-table change clocks against this snapshot's `total_changes()`
    // so the next fold can reconcile the two (see {@link tryFoldCirclePatches}).
    changeSeqAll,
    changeSeqInput,
    changeSeqUnknown,
    irrelevantWriteRows: peopleIrrelevantWriteRows,
  };
  pendingCirclePatchIds.clear();
  pendingCirclePatchRowCount = 0;
  // Re-baseline the scan-attribution tally against this snapshot: any change
  // observed AFTER this point is "since the snapshot" for the next fold's cause.
  tablesChangedSinceSnapshot.clear();
  if (UNDO_DEBUG) {
    notePerf(`computePeople ${Date.now() - perfT0}ms n=${value.length} ${folded ? 'fold' : 'fullscan'}`);
  }
  return value;
}

export async function listPeople(): Promise<Person[]> {
  const version = getVersion();
  if (peopleCache?.version === version) return peopleCache.promise;
  const promise = Promise.resolve(computePeople(version));
  peopleCache = { version, promise };
  return promise;
}

/**
 * FAST first-paint path for the Today inbox: only the people with a contact anchor
 * at/after `sinceMs`, newest first, capped at `limit`. This lets the inbox render
 * its live conversation rows WITHOUT waiting on the full {@link listPeople} scan —
 * that one reads every non-hidden row AND runs two grouped `touchpoints` scans AND
 * `rowToPerson` on all of them (~600ms+ at ~8k contacts), which is why the inbox
 * used to sit blank on cold start. The heavy list still loads right behind this and
 * takes over (birthdays / reconnect / complete ordering); this only fills the gap.
 *
 * Deliberately skips the calendar-meeting + skip-touchpoint grouped scans and passes
 * their `rowToPerson` defaults: none of the fields the conversation rows read
 * (name / initials / photo / circle / anchor / channel / phone) depend on them, and
 * these rows are replaced by `listPeople`'s within a beat anyway. Empty on web/no-db.
 */
export async function listRecentConversations(
  sinceMs: number,
  limit = 200,
): Promise<Person[]> {
  if (!db) return [];
  const now = Date.now();
  const cadenceDays = getCadenceDaysSync();
  const rows = db
    .select()
    .from(schema.people)
    .where(and(eq(schema.people.hidden, 0), gte(schema.people.lastContactAt, sinceMs)))
    .orderBy(desc(schema.people.lastContactAt))
    .limit(limit)
    .all();
  return rows.map((r) => rowToPerson(r, now, cadenceDays));
}

/**
 * The intake ("New and Updated") triage list — brand-new device contacts the
 * user hasn't filed into a ring yet, UNIONed with already-sorted contacts who
 * completed an Assistant info request within the last 7 days (those stay in
 * their home ring; only their `infoUpdatedAt` stamp surfaces them here). Ranked
 * by closeness score (best candidates first), then most recently added. Intake
 * ('new') members age out into "Network" after 7 days (see `ageOutNewPeople`);
 * updated-in-place members silently drop out of this list after 7 days while
 * keeping their real circle. The pure union + dedupe lives in
 * `selectNewAndUpdatedMembers`.
 */
export async function listNewPeople(): Promise<Person[]> {
  if (!db) return [];
  const now = Date.now();
  const cadenceDays = getCadenceDaysSync();
  const rows = db
    .select()
    .from(schema.people)
    .where(eq(schema.people.hidden, 0))
    .orderBy(desc(schema.people.score), desc(schema.people.createdAt))
    .all();
  const members = selectNewAndUpdatedMembers(rows, now);
  return members.map((r) => rowToPerson(r, now, cadenceDays));
}

/**
 * The "Recently updated" contacts for the Today/Inbox reminder tier: people whose
 * info was updated within the 7-day window (`info_updated_at`) but who are NOT
 * intake ('new') members — i.e. already-sorted friends who just completed an
 * Assistant friend-update (or had their details refreshed), kept in their home
 * ring. Most-recently-updated first. This is the Inbox counterpart to the desktop
 * Assistant "Recently updated" surface and reuses the SAME pure selector + window
 * as "New and Updated" (`selectRecentlyUpdatedMembers`), so the two never drift.
 * Hidden people are excluded by the selector.
 */
export async function listRecentlyUpdatedPeople(): Promise<Person[]> {
  if (!db) return [];
  const now = Date.now();
  const cadenceDays = getCadenceDaysSync();
  const rows = db
    .select()
    .from(schema.people)
    .where(eq(schema.people.hidden, 0))
    .all();
  const members = selectRecentlyUpdatedMembers(rows, now);
  // Most-recently-updated first (the selector preserves input order, so sort here).
  members.sort((a, b) => (Number(b.infoUpdatedAt) || 0) - (Number(a.infoUpdatedAt) || 0));
  return members.map((r) => rowToPerson(r, now, cadenceDays));
}

/**
 * Move everyone who has sat in the intake ("New") circle for more than 7 days
 * into the unsorted "Network" group, so a neglected intake list drains itself
 * instead of piling up forever. Best-effort and idempotent: safe to call every
 * foreground — it no-ops when nothing is old enough and swallows any error so it
 * never surfaces to the UI. The age basis is `enteredNewAt` (when the person
 * entered 'new'), falling back to `createdAt` for rows imported before that
 * column existed. Returns the number of people moved. The pure "who's too old"
 * decision lives in `selectAgedOutNewPeople`.
 */
export async function ageOutNewPeople(now: number = Date.now()): Promise<number> {
  const database = db;
  if (!database) return 0;
  try {
    const rows = database
      .select({
        id: schema.people.id,
        enteredNewAt: schema.people.enteredNewAt,
        createdAt: schema.people.createdAt,
      })
      .from(schema.people)
      .where(and(eq(schema.people.circle, INTAKE_CIRCLE_KEY), eq(schema.people.hidden, 0)))
      .all();
    if (rows.length === 0) return 0;

    const agedIds = selectAgedOutNewPeople(
      rows.map((r) => ({ id: r.id, enteredAt: r.enteredNewAt ?? r.createdAt })),
      now,
    );
    if (agedIds.length === 0) return 0;

    // INSERT-only-safe: this only ever touches rows currently in 'new', so no
    // existing ring/network placement is disturbed. Left unlocked so the normal
    // score pipeline can sort them from Network like any other contact.
    for (let i = 0; i < agedIds.length; i += SQL_IN_CHUNK) {
      const ids = agedIds.slice(i, i + SQL_IN_CHUNK);
      database
        .update(schema.people)
        .set({ circle: TERMINAL_CIRCLE_KEY, cadence: cadenceWordFor(TERMINAL_CIRCLE_KEY) })
        .where(inArray(schema.people.id, ids))
        .run();
    }
    bumpVersion();
    return agedIds.length;
  } catch {
    // Best-effort background maintenance — never surface an error here.
    return 0;
  }
}

/** Count the non-hidden people currently filed in `circle` (synchronous). */
export function countPeopleInCircle(circle: CircleKey): number {
  if (!db) return 0;
  return db
    .select({ id: schema.people.id })
    .from(schema.people)
    .where(and(eq(schema.people.circle, circle), eq(schema.people.hidden, 0)))
    .all().length;
}

/** A non-hidden person with a stored birthday, for the reminder scheduler. */
export type BirthdayPersonRow = {
  id: string;
  name: string;
  circle: CircleKey;
  /** 1-12 */
  month: number;
  /** 1-31 */
  day: number;
};

/**
 * Every non-hidden person that has a stored birthday (month + day), for the
 * birthday-reminder scheduler. Empty on web / no-db.
 */
export async function listBirthdayPeople(): Promise<BirthdayPersonRow[]> {
  if (!db) return [];
  const rows = db
    .select({
      id: schema.people.id,
      name: schema.people.name,
      circle: schema.people.circle,
      month: schema.people.birthdayMonth,
      day: schema.people.birthdayDay,
    })
    .from(schema.people)
    .where(
      and(
        eq(schema.people.hidden, 0),
        isNotNull(schema.people.birthdayMonth),
        isNotNull(schema.people.birthdayDay),
      ),
    )
    .all();
  return rows.flatMap((r) =>
    r.month != null && r.day != null
      ? [{ id: r.id, name: r.name, circle: r.circle, month: r.month, day: r.day }]
      : [],
  );
}

/** How many non-hidden people currently have a stored birthday (sync). */
export function countPeopleWithBirthday(): number {
  if (!db) return 0;
  return db
    .select({ id: schema.people.id })
    .from(schema.people)
    .where(
      and(
        eq(schema.people.hidden, 0),
        isNotNull(schema.people.birthdayMonth),
        isNotNull(schema.people.birthdayDay),
      ),
    )
    .all().length;
}

/**
 * One-time device birthday backfill: write `incoming` birthdays onto the people
 * that ALREADY exist (matched by id) and whose stored birthday is missing or
 * differs. Never creates a person and never touches circle/score/photo/etc — it
 * only fills the birthday columns — so it's safe to run against the whole
 * address book. Hardened like the bulk import: preloads existing state in a few
 * IN(...) queries, writes in bounded transactions with a per-row try/catch, and
 * bumps the reactive store once when anything changed. Returns rows updated.
 */
export function applyBirthdayBackfill(incoming: BirthdayBackfillTarget[]): number {
  const database = db;
  const rawDb = expoDb;
  if (!database || !rawDb || incoming.length === 0) return 0;

  const existing = new Map<string, StoredBirthdayState>();
  for (let i = 0; i < incoming.length; i += SQL_IN_CHUNK) {
    const ids = incoming.slice(i, i + SQL_IN_CHUNK).map((e) => e.id);
    const rows = database
      .select({
        id: schema.people.id,
        month: schema.people.birthdayMonth,
        day: schema.people.birthdayDay,
        year: schema.people.birthdayYear,
      })
      .from(schema.people)
      .where(inArray(schema.people.id, ids))
      .all();
    for (const row of rows) {
      existing.set(row.id, { month: row.month, day: row.day, year: row.year });
    }
  }

  const updates = selectBirthdayBackfillUpdates(existing, incoming);
  if (updates.length === 0) return 0;

  let updated = 0;
  for (let start = 0; start < updates.length; start += IMPORT_TX_CHUNK) {
    const chunk = updates.slice(start, start + IMPORT_TX_CHUNK);
    rawDb.withTransactionSync(() => {
      for (const u of chunk) {
        try {
          database
            .update(schema.people)
            .set({
              birthdayMonth: u.birthday.month,
              birthdayDay: u.birthday.day,
              birthdayYear: u.birthday.year ?? null,
            })
            .where(eq(schema.people.id, u.id))
            .run();
          updated += 1;
        } catch {
          // Skip the offending row; continue the batch.
        }
      }
    });
  }
  if (updated > 0) bumpVersion();
  return updated;
}

/** How many non-hidden people currently have a stored mailing address (sync). */
export function countPeopleWithAddress(): number {
  if (!db) return 0;
  return db
    .select({ id: schema.people.id })
    .from(schema.people)
    .where(
      and(
        eq(schema.people.hidden, 0),
        isNotNull(schema.people.mailingAddress),
        ne(schema.people.mailingAddress, ''),
      ),
    )
    .all().length;
}

/**
 * One-time device mailing-address backfill: write `incoming` addresses onto the
 * people that ALREADY exist (matched by id) and whose stored address is empty —
 * a device address never clobbers a user-entered one (see
 * `selectAddressBackfillUpdates`). Never creates a person and touches nothing
 * but the `mailingAddress` column, so it's safe to run against the whole address
 * book. Hardened like the birthday backfill: preloads existing state in a few
 * IN(...) queries, writes in bounded transactions with a per-row try/catch, and
 * bumps the reactive store once when anything changed. Returns rows updated.
 */
export function applyAddressBackfill(incoming: AddressBackfillTarget[]): number {
  const database = db;
  const rawDb = expoDb;
  if (!database || !rawDb || incoming.length === 0) return 0;

  const existing = new Map<string, StoredAddressState>();
  for (let i = 0; i < incoming.length; i += SQL_IN_CHUNK) {
    const ids = incoming.slice(i, i + SQL_IN_CHUNK).map((e) => e.id);
    const rows = database
      .select({
        id: schema.people.id,
        mailingAddress: schema.people.mailingAddress,
      })
      .from(schema.people)
      .where(inArray(schema.people.id, ids))
      .all();
    for (const row of rows) {
      existing.set(row.id, { mailingAddress: row.mailingAddress });
    }
  }

  const updates = selectAddressBackfillUpdates(existing, incoming);
  if (updates.length === 0) return 0;

  let updated = 0;
  for (let start = 0; start < updates.length; start += IMPORT_TX_CHUNK) {
    const chunk = updates.slice(start, start + IMPORT_TX_CHUNK);
    rawDb.withTransactionSync(() => {
      for (const u of chunk) {
        try {
          database
            .update(schema.people)
            .set({ mailingAddress: u.mailingAddress })
            .where(eq(schema.people.id, u.id))
            .run();
          // An addressbook address outranks a meeting-guess / LinkedIn city:
          // drop those so the friend isn't also placed in a superseded city.
          clearGuessAndLinkedinTags(u.id);
          updated += 1;
        } catch {
          // Skip the offending row; continue the batch.
        }
      }
    });
  }
  if (updated > 0) bumpVersion();
  return updated;
}

export async function getPerson(id: string): Promise<Person | undefined> {
  if (!db) {
    const p = PEOPLE.find((x) => x.id === id);
    return p ? { ...p } : undefined;
  }
  const now = Date.now();
  const row = db.select().from(schema.people).where(eq(schema.people.id, id)).get();
  if (!row) return undefined;
  // The person's OWN timeline shows everything, including neutral Skip
  // touchpoints — surfacing the "Skipped · rhythm reset" makes the reset visible
  // instead of a silent, invisible clock bump. Skips remain excluded from every
  // stat/rep/scoring query (see `recordSkip`); only this per-person view shows them.
  // Tombstoned touchpoints are the one exception: they are retained evidence for a
  // demote, not timeline entries, and the destructive version had deleted them
  // outright — so the timeline reads exactly as it did before.
  const tps = db
    .select()
    .from(schema.touchpoints)
    .where(and(eq(schema.touchpoints.personId, id), isNull(schema.touchpoints.demotedAt)))
    .orderBy(desc(schema.touchpoints.occurredAt))
    .all();
  // `tps` is newest-first and already excludes demoted rows, so the first `skip`
  // is this person's latest neutral Skip — the same durable rhythm anchor the
  // list view derives from its grouped scan (see `queryPeople`), so the detail
  // card's rhythm agrees with Today.
  const latestSkipAt = tps.find((t) => t.source === SKIP_TOUCHPOINT_SOURCE)?.occurredAt ?? null;
  return {
    ...rowToPerson(row, now, getCadenceDaysSync(), false, latestSkipAt),
    touchpoints: tps.map((t) => rowToTouchpoint(t, now)),
  };
}

export type TodayData = {
  nudges: Person[];
  alsoThisWeek: Person[];
  drifting: number;
};

/**
 * Drop the person the user designated as THEMSELVES (the "You" card) from a
 * candidate set, so Today never recommends the user reach out to themselves.
 * The self person is a real board row (it still shows on Circles), so the filter
 * belongs at the recommendation layer, not in `listPeople`. Returns the SAME
 * array reference when nothing is dropped (no self designated, or self absent),
 * so `getTodayData`'s identity cache keeps hitting. `getSelfPersonId` reads the
 * synchronously-loaded module store — no DB hit on the hot Today path.
 */
export function excludeSelfPerson(people: Person[]): Person[] {
  const selfId = getSelfPersonId();
  if (!selfId) return people;
  const filtered = people.filter((p) => p.id !== selfId);
  return filtered.length === people.length ? people : filtered;
}

/** Derive the day's nudges + weekly list from a set of people (pure given input). */
export function deriveToday(people: Person[]): TodayData {
  // The rhythm section's nudge set comes from the SHARED `selectDailyNudgeTargets`
  // (same helper the daily notification uses) so Today and the notification count
  // can never diverge.
  const { due: nudges } = selectDailyNudgeTargets(people, {
    circleOrder: orderedKeys(getCirclesSync()),
  });
  const alsoThisWeek = selectAlsoThisWeek(
    people,
    nudges.map((n) => n.id),
    4,
  );
  return { nudges, alsoThisWeek, drifting: driftingOf(people) };
}

/**
 * The daily-notification target set, computed from the SAME
 * `selectDailyNudgeTargets` that feeds Today's rhythm section (see
 * `deriveToday`) so the notification counts ONLY the rhythm-due people (the
 * small "due today" number, e.g. 3), never the larger drifting/reconnect
 * backlog. When nobody is due, `fallbackPerson` is the single top high-signal
 * reconnect candidate to name + deep-link to. Names are full names; the
 * scheduler shortens them to first names.
 */
export type DailyNudgeNotificationData = {
  /** Full names of the rhythm-section (due-today) people — the notification's N. */
  dueNames: string[];
  /** The one high-signal person to name + deep-link when nobody is due; else null. */
  fallbackPerson: { id: string; name: string } | null;
};

export async function getDailyNudgeNotificationData(): Promise<DailyNudgeNotificationData> {
  const people = excludeSelfPerson(await listPeople());
  const { due, fallback } = selectDailyNudgeTargets(people, {
    circleOrder: orderedKeys(getCirclesSync()),
  });
  return {
    dueNames: due.map((p) => p.name),
    fallbackPerson: fallback ? { id: fallback.id, name: fallback.name } : null,
  };
}

/**
 * The last {@link deriveToday} result and the people array it was derived from.
 *
 * {@link deriveToday} is PURE given its input, and its time dependence is already baked into the rows —
 * `rowToPerson(row, now, …)` computes rhythm progress/overdue inside {@link computePeople}, and the
 * selectors here only read those derived fields. So the same array can only ever produce the same answer,
 * and identity is a sound cache key.
 *
 * That matters because the fold hands back the SAME array: `tryFoldCirclePatches` returns `snap.value`
 * unchanged when nothing but people-irrelevant churn happened (`recorded === 0`), which is now the common
 * case for a background bump. Before this, such a bump folded the people list in 0ms and then re-ran
 * three whole-list selector passes (nudges, also-this-week, drifting) over 8.3k people anyway — measured
 * inside the 2393ms `getTodayData` span on the 2026-08-17 resume bump. A genuine write returns a
 * different array (a full scan, or the sliced copy the patch path builds) and re-derives, so nothing goes
 * stale.
 */
let lastTodaySource: readonly Person[] | null = null;
let lastTodayValue: TodayData = { nudges: [], alsoThisWeek: [], drifting: 0 };

/** Test seam: forget the memoized Today derivation so a suite starts from a cold cache. */
export function __resetTodayDerivationForTest(): void {
  lastTodaySource = null;
  lastTodayValue = { nudges: [], alsoThisWeek: [], drifting: 0 };
}

export async function getTodayData(): Promise<TodayData> {
  const people = await listPeople();
  if (people === lastTodaySource) return lastTodayValue;
  lastTodaySource = people;
  // Cache on the ORIGINAL `listPeople` identity above; only the derivation input
  // drops the self card, so the identity cache still hits on a stable list.
  lastTodayValue = deriveToday(excludeSelfPerson(people));
  return lastTodayValue;
}

/**
 * Everyone who has drifted (due or overdue), most-urgent first — the people
 * behind the Insights "drifting" count. Reuses `selectDrifting`, the same shared
 * predicate `getInsights` counts with (`driftingCount`), so the list the stat
 * opens and the number on the stat always agree.
 */
export async function listDrifting(): Promise<Person[]> {
  return selectDrifting(await listPeople(), orderedKeys(getCirclesSync()));
}

/**
 * Record a Today-deck "Skip" as a NEUTRAL touchpoint that resets the person's
 * rhythm clock without counting as engagement. It writes a `Skipped` touchpoint
 * (source `skip`) dated now and pins `anchorPhaseZero = 1` so the rhythm phase
 * stays 0 and progress resets cleanly to 0. The reset is carried by the skip
 * TOUCHPOINT, which `rowToPerson` reads as the durable rhythm anchor (the newest
 * of the row anchor and any skip) — NOT by mutating the people row's
 * `lastContactAt` / `contactAnchorReal`. Those are left untouched on purpose: a
 * skip is not a real contact (so it must never fake a "Last connected …" date or
 * demote a genuine one), and the row anchor is unreliable anyway — the
 * contacts-import / device-sync anchor merge restores the prior real date, which
 * is exactly what USED to make a skipped person keep resurfacing. The stale
 * status note is cleared. Result: the person de-stales (progress 0), drops out of
 * the Today nudges / drifting / daily notification, and resurfaces naturally once
 * their OWN per-circle cadence interval elapses — NOT a flat 14 days, and never
 * permanently hidden.
 *
 * A Skip is explicitly NOT a reach-out: it bumps no rep counter, and every
 * engagement/stat query filters the `skip` source out (reach-out count,
 * in-person meetings, closeness score, top-interaction ranking), so it changes
 * nothing but the clock. It IS surfaced in the person's own timeline (as a muted
 * "Skipped · rhythm reset" row) so the reset is visible. It also does NOT drive
 * the Today "Reached out ✓" celebrate — the deck retires a skipped card via its
 * `actioned`/baseline path, never the success state (only for real reach-outs).
 */
export async function recordSkip(personId: string): Promise<void> {
  if (!db) return;
  const now = Date.now();
  db.insert(schema.touchpoints)
    .values({
      id: `skip_${now}_${Math.random().toString(36).slice(2, 8)}`,
      personId,
      kind: SKIP_TOUCHPOINT_KIND,
      detail: 'skipped',
      occurredAt: now,
      source: SKIP_TOUCHPOINT_SOURCE,
    })
    .run();

  db.update(schema.people)
    .set({
      // A Skip is a deliberate rhythm reset, so pin the phase to 0
      // (`anchorPhaseZero = 1`, OR'd through every merge). The reset ITSELF is
      // carried by the skip touchpoint above, which `rowToPerson` reads as the
      // durable rhythm anchor — so we deliberately DON'T touch `lastContactAt` or
      // `contactAnchorReal` here. Bumping `lastContactAt = now` was both
      // pointless (the anchor merge restores the prior real date on the next
      // contacts re-import / device-sync converge, which is what kept a skipped
      // person surfacing) and harmful (setting `contactAnchorReal = 0` demoted a
      // genuinely-real contact, erasing their true "Last connected …" date on any
      // device without a peer to restore it). Leaving both fields alone keeps a
      // real contact's history intact while the skip still resets the clock.
      anchorPhaseZero: 1,
      note: null,
      noteTone: null,
    })
    .where(eq(schema.people.id, personId))
    .run();
  bumpVersion();
}

/** The people-row patch for a MANUAL circle move, keyed by the injectable `now`. */
export type ManualCircleMovePatch = {
  circle: CircleKey;
  cadence: Cadence;
  circleLocked: 1;
  circleUpdatedAt: number;
  enteredNewAt?: number;
};

/**
 * PURE: the people-row patch every MANUAL circle move writes. A manual choice
 * LOCKS the circle (so auto-scoring never overrides it) and stamps
 * `circleUpdatedAt` with `now` — the signal the device-sync merge uses to resolve
 * a cross-device circle disagreement by LAST-WRITE-WINS (the more recent manual
 * move wins, silently — see `resolveCircle` in `db-merge.ts`). Moving INTO the
 * intake ('new') circle also stamps `enteredNewAt` so the 7-day age-out clock
 * measures time-in-'new', not the original import date. Injectable `now` keeps it
 * deterministically testable.
 */
export function manualCircleMovePatch(circle: CircleKey, now: number = Date.now()): ManualCircleMovePatch {
  return {
    circle,
    cadence: cadenceWordFor(circle),
    circleLocked: 1,
    circleUpdatedAt: now,
    ...(circle === INTAKE_CIRCLE_KEY ? { enteredNewAt: now } : {}),
  };
}

/**
 * PURE: the people-row patch an AUTO-SCORING re-sort (`resortCirclesByQuota`)
 * writes. DELIBERATELY carries NEITHER `circleLocked` NOR `circleUpdatedAt`: an
 * auto move is not a user choice, so it must never pin the row and must never
 * count as a manual "move" for the last-write-wins merge. This is the
 * counterpart to {@link manualCircleMovePatch} and exists so the "auto resort
 * does not stamp" invariant is unit-testable.
 */
export function resortCirclePatch(circle: CircleKey): { circle: CircleKey; cadence: Cadence } {
  return { circle, cadence: cadenceWordFor(circle) };
}

export async function setCircle(id: string, circle: CircleKey): Promise<void> {
  noteRepoWrite('setCircle', id, circle);
  if (!db) return;
  // A manual choice locks the circle so auto-scoring never overrides it, and
  // stamps `circleUpdatedAt` so the device-sync merge can pick the most recent
  // move (last-write-wins). Moving into 'new' also stamps the intake-entry time
  // so the 7-day age-out measures time-in-'new'.
  db.update(schema.people)
    .set(manualCircleMovePatch(circle))
    .where(eq(schema.people.id, id))
    .run();
  // Let the next `listPeople` fold just this row in instead of re-scanning the
  // whole table (see `tryFoldCirclePatches`).
  recordCirclePatch(id);
  // Match recordSkip / addTouchpoint: don't rely solely on the native SQLite
  // listener — move + move-undo need an immediate store bump so lists refresh.
  bumpVersion();
}

/**
 * Like `setCircle` but WITHOUT an immediate store bump. Used by the Circles
 * swipe-to-move flow, which shows an optimistic confirm strip and coalesces the
 * reactive reload via `bumpVersionSoon` — so a rapid burst of moves triggers a
 * single reload instead of one full (thousands-of-rows) reload per swipe.
 */
export async function setCircleQuiet(id: string, circle: CircleKey): Promise<void> {
  noteRepoWrite('setCircleQuiet', id, circle);
  if (!db) return;
  db.update(schema.people)
    .set(manualCircleMovePatch(circle))
    .where(eq(schema.people.id, id))
    .run();
  // The caller coalesces the reload via `bumpVersionSoon`; record the row so
  // that reload folds instead of re-scanning (see `tryFoldCirclePatches`).
  recordCirclePatch(id);
}

/**
 * Remove someone from their curated circle, returning them to the unsorted
 * Network inbox. Kept locked so the de-circle sticks and auto-scoring won't
 * immediately re-file them — the user can re-sort from the triage view.
 */
export async function removeFromCircle(id: string): Promise<void> {
  noteRepoWrite('removeFromCircle', id, 'network');
  if (!db) return;
  // De-circling back to Network is itself a manual move: stamp it so a peer that
  // still has the person in a curated circle loses to this more-recent choice.
  db.update(schema.people)
    .set(manualCircleMovePatch('network'))
    .where(eq(schema.people.id, id))
    .run();
  recordCirclePatch(id);
  bumpVersion();
}

/**
 * The canonical field keys that carry FIELD-LEVEL manual-edit protection (see
 * `people.manual_edited_at`). Editing one of these in-app stamps its key so a
 * later re-import/enrichment never overwrites it and the device-sync merge lets
 * the manual edit win a per-field conflict.
 */
export type ManualEditField =
  | 'phone'
  | 'email'
  | 'name'
  | 'birthday'
  | 'contactNote'
  | 'mailingAddress';

/**
 * PURE: parse the `people.manual_edited_at` JSON blob into a `field → epoch-ms`
 * map, tolerating NULL / malformed JSON / non-numeric values (all → `{}`), so a
 * legacy row or an older peer's snapshot reads as "no manual edit on record".
 */
export function parseManualEdits(raw: string | null | undefined): Record<string, number> {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw) as unknown;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** PURE: stamp `fields` at `now` onto a parsed-then-reserialized manual-edit blob. */
export function withManualEdits(
  raw: string | null | undefined,
  fields: readonly ManualEditField[],
  now: number,
): string {
  const map = parseManualEdits(raw);
  for (const f of fields) map[f] = now;
  return JSON.stringify(map);
}

/**
 * Build the `{ manual_edited_at }` patch that records a manual edit of `fields`
 * on person `id` — reads the current blob so the stamp MERGES with any existing
 * per-field stamps rather than clobbering them. Returns `{}` (a no-op patch) when
 * there's no db or the person is gone, so callers can always spread it.
 */
function manualEditPatch(
  id: string,
  fields: readonly ManualEditField[],
): { manualEditedAt: string } | Record<string, never> {
  if (!db) return {};
  const row = db
    .select({ manualEditedAt: schema.people.manualEditedAt })
    .from(schema.people)
    .where(eq(schema.people.id, id))
    .get();
  if (!row) return {};
  return { manualEditedAt: withManualEdits(row.manualEditedAt, fields, Date.now()) };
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
  // Store phones canonically (E.164) so display and matching stay consistent;
  // strip any `Display Name <addr>` / bracket wrapper from a pasted email but
  // keep the user's literal input when it isn't a parseable address.
  const stored = field === 'phone' ? toE164(trimmed) : (normalizeEmail(trimmed) ?? trimmed);
  // Stamp the manual edit so a re-import of the (now-stale) source value can't
  // overwrite it, and a device sync lets this edit win the per-field conflict.
  db.update(schema.people)
    .set({
      ...(field === 'phone' ? { phone: stored } : { email: stored }),
      ...manualEditPatch(id, [field]),
    })
    .where(eq(schema.people.id, id))
    .run();
  // Nudge reactive stores so the detail view + search reflect the edit at once.
  bumpVersion();
}

/**
 * Promote one of a person's KNOWN emails to be their canonical PRIMARY — the value
 * the Mail action launches and every reader treats as "the" email (`people.email`).
 * Used by the person-detail email dropdown when a friend owns several addresses.
 *
 * Swapping never loses an address: the OUTGOING primary is preserved as a
 * `contact_points` row (deduped by {@link contactPointKey}) before the incoming one
 * takes its place, and the `is_primary` flags across the person's email points are
 * mirrored to match the new primary — so the additive `contact_points` snapshot a
 * device sync unions stays consistent with the person row. The edit is stamped via
 * {@link manualEditPatch} so a re-import / sync conflict resolves in its favour,
 * exactly like {@link setContactDetail}. No-op on a null DB, a blank/invalid value,
 * an unknown person, or when the value is already the primary.
 */
export async function setPrimaryEmail(personId: string, value: string): Promise<void> {
  if (!db) return;
  const database = db;
  const normalized = normalizeEmail(value);
  if (!normalized) return;
  const chosenKey = contactPointKey('email', normalized);
  if (!chosenKey) return;

  const person = database
    .select({ email: schema.people.email })
    .from(schema.people)
    .where(eq(schema.people.id, personId))
    .get();
  if (!person) return;

  const currentPrimary = person.email?.trim() ? (normalizeEmail(person.email) ?? person.email.trim()) : '';
  const currentKey = currentPrimary ? contactPointKey('email', currentPrimary) : null;
  // Already the primary — nothing to do (also guards the no-value-change path).
  if (currentKey && currentKey === chosenKey) return;

  runBatched(() => {
    const now = Date.now();
    const emailRows = database
      .select()
      .from(schema.contactPoints)
      .where(and(eq(schema.contactPoints.personId, personId), eq(schema.contactPoints.kind, 'email')))
      .all();

    // Preserve the OUTGOING primary as a contact point so the swap can't drop it,
    // unless it's already represented in `contact_points`.
    if (currentPrimary && currentKey) {
      const already = emailRows.some((r) => contactPointKey('email', r.value) === currentKey);
      if (!already) {
        const normalizedKey = currentKey.slice(currentKey.indexOf(':') + 1);
        database
          .insert(schema.contactPoints)
          .values({
            id: `cp_${personId}_email_${normalizedKey}`,
            personId,
            kind: 'email',
            value: currentPrimary,
            normalizedKey,
            isPrimary: 0,
            label: null,
            createdAt: now,
          })
          .onConflictDoNothing()
          .run();
      }
    }

    // Promote the chosen email on the person row — the authoritative primary.
    database
      .update(schema.people)
      .set({ email: normalized, ...manualEditPatch(personId, ['email']) })
      .where(eq(schema.people.id, personId))
      .run();

    // Mirror `is_primary` on the email points: the row matching the new primary is
    // flagged 1, every other email point 0 (only writing rows whose flag changes).
    for (const r of emailRows) {
      const isChosen = contactPointKey('email', r.value) === chosenKey;
      if ((r.isPrimary === 1) !== isChosen) {
        database
          .update(schema.contactPoints)
          .set({ isPrimary: isChosen ? 1 : 0 })
          .where(eq(schema.contactPoints.id, r.id))
          .run();
      }
    }

    bumpVersion();
  });
}

/**
 * Add ANOTHER email to a person. When they have no canonical primary yet the new
 * address becomes it (`people.email`, stamped like {@link setContactDetail}); once
 * a primary exists the address is stored as an additional `contact_points` email
 * row (isPrimary 0), deduped by {@link contactPointKey} so re-adding an address the
 * friend already owns is a no-op. The additive `contact_points` snapshot stays the
 * one a device sync unions, exactly like {@link setPrimaryEmail}. No-op on a null
 * DB, a blank/invalid value, an unknown person, or a duplicate.
 */
export async function addEmail(personId: string, value: string): Promise<void> {
  if (!db) return;
  const database = db;
  const normalized = normalizeEmail(value);
  if (!normalized) return;
  const key = contactPointKey('email', normalized);
  if (!key) return;

  const person = database
    .select({ email: schema.people.email })
    .from(schema.people)
    .where(eq(schema.people.id, personId))
    .get();
  if (!person) return;

  const primary = person.email?.trim() ? (normalizeEmail(person.email) ?? person.email.trim()) : '';
  const primaryKey = primary ? contactPointKey('email', primary) : null;

  // No primary yet → this becomes the canonical primary on the person row.
  if (!primaryKey) {
    database
      .update(schema.people)
      .set({ email: normalized, ...manualEditPatch(personId, ['email']) })
      .where(eq(schema.people.id, personId))
      .run();
    bumpVersion();
    return;
  }
  // Already the primary — nothing to add.
  if (primaryKey === key) return;

  const emailRows = database
    .select()
    .from(schema.contactPoints)
    .where(and(eq(schema.contactPoints.personId, personId), eq(schema.contactPoints.kind, 'email')))
    .all();
  // Already an extra the friend owns — dedupe by normalized key.
  if (emailRows.some((r) => contactPointKey('email', r.value) === key)) return;

  const normalizedKey = key.slice(key.indexOf(':') + 1);
  database
    .insert(schema.contactPoints)
    .values({
      id: `cp_${personId}_email_${normalizedKey}`,
      personId,
      kind: 'email',
      value: normalized,
      normalizedKey,
      isPrimary: 0,
      label: null,
      createdAt: Date.now(),
    })
    .onConflictDoNothing()
    .run();
  bumpVersion();
}

/**
 * Edit one of a person's EXTRA (non-primary) emails in place — the `contact_points`
 * row whose normalized key matches `currentValue`. A blank/unparseable next value
 * REMOVES the row (so an inline edit-to-empty deletes, mirroring the address
 * clear). If the next value collides with an address the friend already owns (the
 * primary or another point) the edited row is dropped instead of duplicating it.
 * Promoting an extra to primary goes through {@link setPrimaryEmail}, not here.
 * No-op on a null DB, an unknown person/value, or when the value is unchanged.
 */
export async function editEmail(
  personId: string,
  currentValue: string,
  nextValue: string,
): Promise<void> {
  if (!db) return;
  const database = db;
  const currentKey = contactPointKey('email', currentValue);
  if (!currentKey) return;

  const emailRows = database
    .select()
    .from(schema.contactPoints)
    .where(and(eq(schema.contactPoints.personId, personId), eq(schema.contactPoints.kind, 'email')))
    .all();
  const row = emailRows.find((r) => contactPointKey('email', r.value) === currentKey);
  if (!row) return;

  const next = normalizeEmail(nextValue);
  // Blank / unparseable → treat as a removal of the extra.
  if (!next) {
    database.delete(schema.contactPoints).where(eq(schema.contactPoints.id, row.id)).run();
    bumpVersion();
    return;
  }
  const nextKey = contactPointKey('email', next);
  if (!nextKey || nextKey === currentKey) return; // unchanged (or unparseable, guarded above)

  const person = database
    .select({ email: schema.people.email })
    .from(schema.people)
    .where(eq(schema.people.id, personId))
    .get();
  const primaryKey = person?.email ? contactPointKey('email', person.email) : null;
  const collides =
    primaryKey === nextKey ||
    emailRows.some((r) => r.id !== row.id && contactPointKey('email', r.value) === nextKey);
  // Collision with an address the friend already owns → drop this row (merge).
  if (collides) {
    database.delete(schema.contactPoints).where(eq(schema.contactPoints.id, row.id)).run();
    bumpVersion();
    return;
  }

  const normalizedKey = nextKey.slice(nextKey.indexOf(':') + 1);
  database
    .update(schema.contactPoints)
    .set({ value: next, normalizedKey })
    .where(eq(schema.contactPoints.id, row.id))
    .run();
  bumpVersion();
}

/**
 * Remove one of a person's EXTRA (non-primary) emails — deletes the matching
 * `contact_points` email row. The canonical primary (`people.email`) is left
 * untouched (demote it first via {@link setPrimaryEmail} to remove it). No-op on a
 * null DB or when the person owns no matching extra.
 */
export async function removeEmail(personId: string, value: string): Promise<void> {
  if (!db) return;
  const database = db;
  const key = contactPointKey('email', value);
  if (!key) return;
  const emailRows = database
    .select()
    .from(schema.contactPoints)
    .where(and(eq(schema.contactPoints.personId, personId), eq(schema.contactPoints.kind, 'email')))
    .all();
  const row = emailRows.find((r) => contactPointKey('email', r.value) === key);
  if (!row) return;
  database.delete(schema.contactPoints).where(eq(schema.contactPoints.id, row.id)).run();
  bumpVersion();
}

/**
 * Edit one of a person's EXTRA (non-primary) phone numbers in place — the
 * `contact_points` phone row whose normalized key matches `currentValue`. A
 * blank/unparseable next value REMOVES the row (an inline edit-to-empty deletes,
 * mirroring {@link editEmail}). If the next number collides with one the friend
 * already owns (their canonical `people.phone` or another point) the edited row is
 * dropped instead of duplicating it. Promoting an extra to the primary isn't this
 * function's job. No-op on a null DB, an unknown person/value, or an unchanged number.
 */
export async function editPhone(
  personId: string,
  currentValue: string,
  nextValue: string,
): Promise<void> {
  if (!db) return;
  const database = db;
  const currentKey = contactPointKey('phone', currentValue);
  if (!currentKey) return;

  const phoneRows = database
    .select()
    .from(schema.contactPoints)
    .where(and(eq(schema.contactPoints.personId, personId), eq(schema.contactPoints.kind, 'phone')))
    .all();
  const row = phoneRows.find((r) => contactPointKey('phone', r.value) === currentKey);
  if (!row) return;

  const next = toE164(nextValue.trim());
  const nextKey = next ? contactPointKey('phone', next) : null;
  // Blank / unparseable → treat as a removal of the extra.
  if (!nextKey) {
    database.delete(schema.contactPoints).where(eq(schema.contactPoints.id, row.id)).run();
    bumpVersion();
    return;
  }
  if (nextKey === currentKey) return; // unchanged

  const person = database
    .select({ phone: schema.people.phone })
    .from(schema.people)
    .where(eq(schema.people.id, personId))
    .get();
  const primaryKey = person?.phone ? contactPointKey('phone', person.phone) : null;
  const collides =
    primaryKey === nextKey ||
    phoneRows.some((r) => r.id !== row.id && contactPointKey('phone', r.value) === nextKey);
  // Collision with a number the friend already owns → drop this row (merge).
  if (collides) {
    database.delete(schema.contactPoints).where(eq(schema.contactPoints.id, row.id)).run();
    bumpVersion();
    return;
  }

  const normalizedKey = nextKey.slice(nextKey.indexOf(':') + 1);
  database
    .update(schema.contactPoints)
    .set({ value: next, normalizedKey })
    .where(eq(schema.contactPoints.id, row.id))
    .run();
  bumpVersion();
}

/**
 * Remove one of a person's EXTRA (non-primary) phone numbers — deletes the
 * matching `contact_points` phone row. The canonical primary (`people.phone`) is
 * left untouched. No-op on a null DB or when the person owns no matching extra.
 */
export async function removePhone(personId: string, value: string): Promise<void> {
  if (!db) return;
  const database = db;
  const key = contactPointKey('phone', value);
  if (!key) return;
  const phoneRows = database
    .select()
    .from(schema.contactPoints)
    .where(and(eq(schema.contactPoints.personId, personId), eq(schema.contactPoints.kind, 'phone')))
    .all();
  const row = phoneRows.find((r) => contactPointKey('phone', r.value) === key);
  if (!row) return;
  database.delete(schema.contactPoints).where(eq(schema.contactPoints.id, row.id)).run();
  bumpVersion();
}

/**
 * Save (or clear) a person's postal/mailing address. An empty/whitespace value
 * clears it (stored as NULL). Mailing address doesn't affect scoring, so this
 * only writes the column and bumps the reactive store.
 */
export async function setMailingAddress(id: string, value: string): Promise<void> {
  if (!db) return;
  const trimmed = value.trim();
  runBatched(() => {
    db!
      .update(schema.people)
      .set({ mailingAddress: trimmed || null, ...manualEditPatch(id, ['mailingAddress']) })
      .where(eq(schema.people.id, id))
      .run();
    // A manual address is authoritative: drop any stale meeting-guess / LinkedIn
    // city so the friend isn't also placed in a superseded city on the Where rail.
    if (trimmed) clearGuessAndLinkedinTags(id);
    bumpVersion();
  });
}

/**
 * Save (or clear) a person's normalized LinkedIn profile URL. The value is normalized through
 * `normalizeLinkedinUrl` so the stored key is canonical regardless of caller; an empty/whitespace
 * value clears it (stored as NULL). The fill-empty-only gate lives in the desktop write bridge
 * (`updateFriend`), so this is a plain setter (like `setMailingAddress`) that also honours an
 * `overwrite` write. LinkedIn URL doesn't affect scoring, so it only writes the column + bumps.
 */
export async function setLinkedinUrl(id: string, value: string): Promise<void> {
  if (!db) return;
  const normalized = normalizeLinkedinUrl(value);
  db.update(schema.people)
    .set({ linkedinUrl: normalized || null })
    .where(eq(schema.people.id, id))
    .run();
  bumpVersion();
}

/**
 * Persist the per-friend "Text via …" channel ('messages' | 'whatsapp'). Pass
 * `null` to clear the choice (back to the one-time chooser). Only writes the
 * column and nudges reactive readers — the channel doesn't affect scoring.
 */
export async function setPreferredTextChannel(
  id: string,
  channel: 'messages' | 'whatsapp' | null,
): Promise<void> {
  if (!db) return;
  db.update(schema.people)
    .set({ preferredTextChannel: channel })
    .where(eq(schema.people.id, id))
    .run();
  bumpVersion();
}

/**
 * Set (or clear) a person's birthday. Pass `null` to clear it. A birthday
 * change must (re)schedule the local birthday reminders — so, like every other
 * birthday-applying path, this calls `syncBirthdayNotifications()` (NOT
 * `recomputeAllScores()`; birthdays don't affect the closeness score). The
 * reschedule is best-effort and never throws.
 */
export async function setBirthday(id: string, value: BirthdayValue | null): Promise<void> {
  if (!db) return;
  db.update(schema.people)
    .set({
      birthdayMonth: value?.month ?? null,
      birthdayDay: value?.day ?? null,
      birthdayYear: value?.year ?? null,
      ...manualEditPatch(id, ['birthday']),
    })
    .where(eq(schema.people.id, id))
    .run();
  bumpVersion();
  await rescheduleBirthdayNotifications();
}

/**
 * Best-effort (re)schedule of the local birthday reminders after a birthday
 * write. Loaded dynamically to avoid a static import cycle between the
 * repository and the notification scheduler (which reads people/settings back
 * through the repository). Any failure is swallowed — the reminders are a
 * convenience, never a correctness requirement.
 */
async function rescheduleBirthdayNotifications(): Promise<void> {
  try {
    const { syncBirthdayNotifications } = await import('@/lib/birthday-notifications');
    await syncBirthdayNotifications();
  } catch {
    // Best-effort: a scheduling failure must never break the write.
  }
}

/**
 * PURE: turn a friend's submitted answers (keyed by canonical field key) into a
 * non-destructive people-row patch, plus a flag for whether a birthday was
 * applied (so the caller can reschedule reminders). Only present, non-empty,
 * well-formed values produce updates — a missing/blank/malformed answer leaves
 * the corresponding column untouched, so an incomplete submission can never
 * wipe data the user already has. Phones are stored canonically (E.164) and
 * emails normalised, matching `setContactDetail`.
 *
 * FRIEND-PROVIDED PROVENANCE (the approved ladder: manual > website/text-back >
 * addressbook > linkedin > meeting-guess): pass `opts` so a friend answer
 * (website OR desktop text-back) OVERWRITES a lower-tier value (an imported
 * addressbook field, a LinkedIn/guess city) but NEVER clobbers a value the user
 * manually edited / protected (a `*Protected` flag derived from
 * `people.manual_edited_at`). The mailing field additionally reads
 * `existingMailingAddress` (belt-and-suspenders: only a protected, NON-EMPTY
 * address wins over the answer). When `opts` is omitted every present answer is
 * applied — the pure back-compat behavior for callers/tests that don't gate.
 *
 * Applied identically for the website poll (`applyInfoRequestAnswer`) and the
 * desktop text-back path (`applyInfoRequestAnswerByToken` → same function), so
 * the two land byte-for-byte the same. See the D7 seam note in
 * `applyInfoRequestAnswer`.
 */
export function infoAnswerUpdates(
  answers: InfoAnswers,
  opts?: {
    existingMailingAddress?: string | null;
    mailingAddressProtected?: boolean;
    emailProtected?: boolean;
    phoneProtected?: boolean;
    birthdayProtected?: boolean;
  },
): {
  updates: Partial<
    Pick<
      PersonRow,
      'email' | 'phone' | 'mailingAddress' | 'birthdayMonth' | 'birthdayDay' | 'birthdayYear'
    >
  >;
  birthdayApplied: boolean;
} {
  const updates: Partial<
    Pick<
      PersonRow,
      'email' | 'phone' | 'mailingAddress' | 'birthdayMonth' | 'birthdayDay' | 'birthdayYear'
    >
  > = {};
  let birthdayApplied = false;

  // Each contact field is applied unless the user has MANUALLY protected it
  // (ladder: friend-provided yields to manual, overwrites every lower tier). With
  // no `opts` (pure back-compat) nothing is protected, so present answers apply.
  const email = answers.email;
  if (typeof email === 'string' && email.trim() && !(opts?.emailProtected ?? false)) {
    updates.email = normalizeEmail(email.trim()) ?? email.trim();
  }

  const phone = answers.phone;
  if (typeof phone === 'string' && phone.trim() && !(opts?.phoneProtected ?? false)) {
    updates.phone = toE164(phone.trim());
  }

  const mailing = answers.mailing_address;
  if (typeof mailing === 'string' && mailing.trim()) {
    // Gate only when the caller supplied provenance context. A manually
    // protected, non-empty address wins over the website answer; an empty or
    // imported-only (unprotected) address is filled/overwritten.
    const existing = (opts?.existingMailingAddress ?? '').trim();
    const manuallyProtected = opts?.mailingAddressProtected ?? false;
    if (opts === undefined || !existing || !manuallyProtected) {
      updates.mailingAddress = mailing.trim();
    }
  }

  const birthday = answers.birthday;
  if (birthday && typeof birthday === 'object' && !(opts?.birthdayProtected ?? false)) {
    const { month, day, year } = birthday as { month?: unknown; day?: unknown; year?: unknown };
    if (
      Number.isInteger(month) &&
      (month as number) >= 1 &&
      (month as number) <= 12 &&
      Number.isInteger(day) &&
      (day as number) >= 1 &&
      (day as number) <= 31
    ) {
      updates.birthdayMonth = month as number;
      updates.birthdayDay = day as number;
      updates.birthdayYear = Number.isInteger(year) ? (year as number) : null;
      birthdayApplied = true;
    }
  }

  return { updates, birthdayApplied };
}

/**
 * PURE: decide whether a friend's submitted `name` should rename the person.
 * The friend's own display name rides back as an always-allowed `name` extra
 * (never an `InfoField`). Returns the people-row patch (trimmed `name` +
 * refreshed avatar `initials`) only when the submitted name is a non-empty
 * string that DIFFERS from the current name; otherwise `null`. Trimming +
 * the differs-check make re-applying the same answer idempotent, and an
 * empty/whitespace-only submission is ignored so it never wipes the name.
 */
export function infoAnswerNameUpdate(
  answers: InfoAnswers,
  currentName: string,
): { name: string; initials: string } | null {
  const raw = answers.name;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === currentName.trim()) return null;
  return { name: trimmed, initials: initialsFromName(trimmed) };
}

/**
 * PURE: the people-row patch that moves a contact who just submitted an update
 * into the intake ("New and Updated") circle. Mirrors a brand-new import: land
 * in `'new'`, stamp `enteredNewAt` so the 7-day age-out measures time-in-'new',
 * and leave the row UNLOCKED (`circleLocked: 0`) so — once it ages out to
 * Network — the normal score pipeline can file it like any other contact. Kept
 * separate from `infoAnswerUpdates` so the answer fields and the resurfacing
 * placement are applied together without one clobbering the other.
 */
export function infoAnswerIntakePatch(now: number = Date.now()): {
  circle: CircleKey;
  cadence: Cadence;
  circleLocked: number;
  enteredNewAt: number;
} {
  const circle = INTAKE_CIRCLE_KEY as CircleKey;
  return { circle, cadence: cadenceWordFor(circle), circleLocked: 0, enteredNewAt: now };
}

/**
 * PURE: the people-row patch for a contact who submitted an info update but is
 * kept IN PLACE (they already live in a real ring). Only stamps `infoUpdatedAt`
 * so they surface in the "New and Updated" view for the recency window WITHOUT
 * touching their home `circle`, `cadence`, `circleLocked`, or `enteredNewAt`.
 */
export function infoAnswerUpdatedPatch(now: number = Date.now()): { infoUpdatedAt: number } {
  return { infoUpdatedAt: now };
}

/**
 * PURE: the people-row patch recording that one of the contact's INFORMATION FIELDS actually changed
 * — the strict signal behind the Circles "Updated" pill (see `schema.people.infoFieldsUpdatedAt`).
 *
 * Kept SEPARATE from {@link infoAnswerUpdatedPatch} because the two answer different questions.
 * `infoUpdatedAt` asks "should this person surface in New and Updated?", which the desktop avatar poll
 * legitimately wants for a refreshed photo. This one asks "did their details change?", which a photo
 * refresh does not — so the pill reads from this and never from that. Apply it only alongside a write
 * that really did set a field (address, birthday, name, email, phone); an answer where every field was
 * protected or empty must leave it alone, or the badge is claiming a change that didn't happen.
 */
export function infoFieldsChangedPatch(now: number = Date.now()): { infoFieldsUpdatedAt: number } {
  return { infoFieldsUpdatedAt: now };
}

/**
 * PURE: choose the people-row placement patch for an applied info answer from
 * the contact's CURRENT circle. Intake ('new') contacts keep the resurface
 * behavior (re-stamp 'new' + `enteredNewAt`, unlocked) so the 7-day age-out
 * keeps working — plus an `infoUpdatedAt` stamp. Contacts already sorted into
 * ANY other circle keep their home ring untouched and only get `infoUpdatedAt`,
 * so they surface in "New and Updated" without losing their placement. An
 * unknown/missing circle is treated as "sorted" (in-place) — the update path
 * never resurfaces someone we can't confirm is in intake.
 */
export function infoAnswerPlacementPatch(
  currentCircle: string | undefined | null,
  now: number = Date.now(),
): { infoUpdatedAt: number } | (ReturnType<typeof infoAnswerIntakePatch> & { infoUpdatedAt: number }) {
  if (currentCircle === INTAKE_CIRCLE_KEY) {
    return { ...infoAnswerIntakePatch(now), ...infoAnswerUpdatedPatch(now) };
  }
  return infoAnswerUpdatedPatch(now);
}

/**
 * Record that something OTHER than the user just changed this person's information — surfacing them in
 * "New and Updated" and lighting the Circles "Updated" pill — WITHOUT writing a field itself.
 *
 * Exists because not every informational change lives in the `people` row. A discovered family
 * relationship is a row in `relationships`, so the paths that write one have no people-row patch to
 * hang these stamps on; this is that patch, on its own. Same pair of stamps
 * ({@link infoAnswerPlacementPatch} + {@link infoFieldsChangedPatch}) and therefore the same placement
 * rules as an applied info answer: an intake contact resurfaces, an already-sorted contact keeps their
 * ring.
 *
 * The CALLER owns truthfulness. This says "their information changed" unconditionally, so it must only
 * be called once a write has actually happened — never speculatively, and never for a no-op. It is also
 * only for AUTOMATED discovery: a manual in-app add must not call it, because the user does not need a
 * badge announcing a change they just made themselves.
 *
 * No-ops on a null DB or an unknown person, so a stale id can never create a phantom row.
 */
export async function markInfoFieldsUpdated(id: string, now: number = Date.now()): Promise<boolean> {
  const database = db;
  if (!database) return false;
  const trimmed = typeof id === 'string' ? id.trim() : '';
  if (!trimmed) return false;

  const person = database
    .select({ circle: schema.people.circle })
    .from(schema.people)
    .where(eq(schema.people.id, trimmed))
    .get();
  if (!person) return false;

  runBatched(() => {
    database
      .update(schema.people)
      .set({ ...infoAnswerPlacementPatch(person.circle, now), ...infoFieldsChangedPatch(now) })
      .where(eq(schema.people.id, trimmed))
      .run();
    bumpVersion();
  });
  return true;
}

/** Decode a stored info-request row into the app-facing {@link InfoRequest}. */
function rowToInfoRequest(row: schema.InfoRequestRow): InfoRequest {
  let fields: InfoField[] = [];
  try {
    const parsed: unknown = JSON.parse(row.fieldsJson);
    if (Array.isArray(parsed)) fields = parsed.filter((f): f is InfoField => typeof f === 'string');
  } catch {
    fields = [];
  }
  let answers: InfoAnswers | undefined;
  if (row.answerJson) {
    try {
      const parsed: unknown = JSON.parse(row.answerJson);
      if (parsed && typeof parsed === 'object') {
        answers = parsed as InfoAnswers;
      }
    } catch {
      answers = undefined;
    }
  }
  return {
    id: row.id,
    personId: row.personId,
    token: row.token,
    fields,
    medium: row.medium,
    status: row.status,
    sent: !!row.sent,
    sentAt: row.sentAt,
    expiresAt: row.expiresAt,
    receivedAt: row.receivedAt ?? undefined,
    answers,
  };
}

/** Input for {@link createInfoRequest}. */
export type CreateInfoRequestInput = {
  personId: string;
  token: string;
  fields: InfoField[];
  medium: 'text' | 'email';
  expiresAt: number;
  /**
   * Whether the row is being tracked for a CONFIRMED send (`true`) or only
   * because the link was previewed (`false`, the default). A preview-minted row
   * is polled for answers just the same, but stays out of the "Waiting on…"
   * pending badge until {@link markInfoRequestSent} flips it on a real send.
   */
  sent?: boolean;
};

/**
 * Register a newly-minted info request locally (tracked whether or not the web
 * round-trip is active). Bumps the reactive store so any pending-request status
 * lines refresh immediately.
 */
export async function createInfoRequest(input: CreateInfoRequestInput): Promise<void> {
  if (!db) return;
  const now = Date.now();
  db.insert(schema.infoRequests)
    .values({
      id: `ir_${now}_${Math.random().toString(36).slice(2, 8)}`,
      personId: input.personId,
      token: input.token,
      fieldsJson: JSON.stringify(input.fields),
      medium: input.medium,
      status: 'pending',
      sent: input.sent ? 1 : 0,
      sentAt: now,
      expiresAt: input.expiresAt,
    })
    .run();
  bumpVersion();
}

/**
 * Flip a preview-minted request to CONFIRMED-sent once the user actually sends
 * it, so the "Waiting on…" pending badge appears. Keyed by token so it pairs
 * with the same token reused across preview → send (no new row, no re-mint).
 * Idempotent: re-marking an already-sent row is a harmless no-op write.
 */
export async function markInfoRequestSent(token: string): Promise<void> {
  if (!db) return;
  db.update(schema.infoRequests)
    .set({ sent: 1 })
    .where(eq(schema.infoRequests.token, token))
    .run();
  bumpVersion();
}

/**
 * Mark an info request `dead`: the backend returned 404 for its token (never
 * minted — a legacy link created while the desktop build was dormant) and a
 * re-mint could not register it. Flipping it out of `pending` stops the answer
 * poll from re-hitting it every cycle (the endless-404 spam) and drops it from
 * the "Waiting on…" badge, which reads `status === 'pending'`. Keyed by token so
 * it pairs with the token the poll saw 404. Idempotent.
 */
export async function markInfoRequestDead(token: string): Promise<void> {
  if (!db) return;
  db.update(schema.infoRequests)
    .set({ status: 'dead' })
    .where(eq(schema.infoRequests.token, token))
    .run();
  bumpVersion();
}

/**
 * Retire an info request as `expired`: its `expiresAt` has passed or the backend
 * reported it expired (410). Distinct from `dead` (never-registered) so the two
 * failure modes stay legible. Flipping it out of `pending` stops the poll + drops
 * the "Waiting on…" badge. Keyed by token. Idempotent.
 */
export async function markInfoRequestExpired(token: string): Promise<void> {
  if (!db) return;
  db.update(schema.infoRequests)
    .set({ status: 'expired' })
    .where(eq(schema.infoRequests.token, token))
    .run();
  bumpVersion();
}

/**
 * Age-out sweep: retire every `pending` request whose `expiresAt` is already in
 * the past as `expired`, so the poll never even fetches a timed-out link and the
 * "Waiting on…" badge drops it. Cheap + guarded — it probes for stale rows first
 * and only writes (and bumps the reactive store) when there is something to
 * retire, so it's a true no-op on the common "nothing expired" path. Returns the
 * number of rows retired. `now` is injectable for tests.
 */
export async function expireStalePendingInfoRequests(now: number = Date.now()): Promise<number> {
  if (!db) return 0;
  const staleCondition = and(
    eq(schema.infoRequests.status, 'pending'),
    lt(schema.infoRequests.expiresAt, now),
  );
  const stale = db
    .select({ id: schema.infoRequests.id })
    .from(schema.infoRequests)
    .where(staleCondition)
    .all();
  if (stale.length === 0) return 0;
  db.update(schema.infoRequests).set({ status: 'expired' }).where(staleCondition).run();
  bumpVersion();
  return stale.length;
}

/**
 * The next batch of live `pending` requests to poll this cycle, capped at `limit`
 * and ordered for round-robin FAIRNESS: oldest-checked first (SQLite sorts the
 * nullable `checked_at` NULL-first, so never-checked rows lead), then oldest
 * created. Already-expired rows are excluded defensively (`expiresAt > now`) even
 * before {@link expireStalePendingInfoRequests} has flipped their status. Pair
 * each returned token with {@link markInfoRequestsChecked} after polling so the
 * next cycle advances to the following batch — a large backlog drains over
 * successive cycles without starving any row. `now` is injectable for tests.
 */
export async function listInfoRequestsToPoll(
  limit: number,
  now: number = Date.now(),
): Promise<InfoRequest[]> {
  if (!db || limit <= 0) return [];
  const rows = db
    .select()
    .from(schema.infoRequests)
    .where(and(eq(schema.infoRequests.status, 'pending'), gt(schema.infoRequests.expiresAt, now)))
    .orderBy(asc(schema.infoRequests.checkedAt), asc(schema.infoRequests.sentAt))
    .limit(limit)
    .all();
  return rows.map(rowToInfoRequest);
}

/**
 * Stamp `checked_at = now` on the given tokens so the round-robin poll ordering
 * advances (they sort to the BACK next cycle). Deliberately does NOT bump the
 * reactive store — this is an internal poll cursor, not a user-visible change, so
 * stamping every cycle must not churn the UI. No-op on an empty list.
 *
 * Declining the explicit `bumpVersion()` was never enough on its own. The native SQLite change listener
 * fires once PER ROW whatever this function does, and `info_requests` is not a bookkeeping table, so a
 * cycle stamping up to 200 tokens (21 observed in real captures) advanced the sync change counter 21
 * times — and a foreground pass on which this was the ONLY writer would push the whole ~20.6MB database
 * to deliver nothing but a poll cursor the Mac never reads. `runWhileStampingInfoRequestPollCursor`
 * closes that implicit path the same way the per-key `settings` carve-out does, crediting the rows at
 * write time so their late-delivered events spend a credit instead of moving the counter.
 *
 * The scope is column-scoped, not table-scoped, and must stay that way: `answer_json`, `status` and
 * `received_at` on this same table ARE read by the Mac, and a real change to any of them must keep
 * dirtying the counter so the push that carries it still happens. Keep this a single-column
 * `SET checkedAt` write — see the scope's caller obligation.
 */
export async function markInfoRequestsChecked(
  tokens: string[],
  now: number = Date.now(),
): Promise<void> {
  if (!db || tokens.length === 0) return;
  const database = db;
  runWhileStampingInfoRequestPollCursor(() =>
    database
      .update(schema.infoRequests)
      .set({ checkedAt: now })
      .where(inArray(schema.infoRequests.token, tokens))
      .run(),
  );
}

/** List info requests, optionally filtered by person and/or status, newest first. */
export async function listInfoRequests(
  filter: { personId?: string; status?: 'pending' | 'received' | 'dead' | 'expired' } = {},
): Promise<InfoRequest[]> {
  if (!db) return [];
  const conditions = [];
  if (filter.personId) conditions.push(eq(schema.infoRequests.personId, filter.personId));
  if (filter.status) conditions.push(eq(schema.infoRequests.status, filter.status));
  const rows = db
    .select()
    .from(schema.infoRequests)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(schema.infoRequests.sentAt))
    .all();
  return rows.map(rowToInfoRequest);
}

/**
 * Mark an info request as received, stamping the answer payload and time — a
 * light primitive that records the server outcome WITHOUT touching the person
 * (use {@link applyInfoRequestAnswer} to actually fill the person's fields).
 */
export async function markInfoRequestReceived(
  requestId: string,
  answers: InfoAnswers,
  submittedAt: number = Date.now(),
): Promise<void> {
  if (!db) return;
  db.update(schema.infoRequests)
    .set({ status: 'received', receivedAt: submittedAt, answerJson: JSON.stringify(answers) })
    .where(eq(schema.infoRequests.id, requestId))
    .run();
  bumpVersion();
}

/**
 * Apply a friend's submitted answers: flip the request to `received` (stamping
 * the raw payload) AND fill the person's fields non-destructively in one batch,
 * then — only if a birthday was applied — reschedule the birthday reminders.
 * The request + person writes are coalesced into a single reactive bump via
 * `runBatched`; the reminder reschedule runs after so it sees the committed row.
 *
 * Resolves whether a FIELD was actually written (the same `infoFieldsApplied` signal that gates the
 * "Updated" pill), so a caller can distinguish "the friend answered and their contact changed" from
 * "the request closed but every field was manually protected or arrived empty". Callers that only
 * care that the request was processed can keep ignoring the result.
 */
export async function applyInfoRequestAnswer(
  requestId: string,
  answers: InfoAnswers,
): Promise<boolean> {
  const database = db;
  if (!database) return false;
  const req = database
    .select()
    .from(schema.infoRequests)
    .where(eq(schema.infoRequests.id, requestId))
    .get();
  if (!req) return false;

  const now = Date.now();
  // The friend may have corrected their own name on the form: if the returned
  // `name` is non-empty and differs from what we have on file, rename the
  // person (bumping the reactive version via the shared batch below) alongside
  // the field updates. Non-destructive + idempotent (see `infoAnswerNameUpdate`).
  const person = database
    .select({
      name: schema.people.name,
      circle: schema.people.circle,
      mailingAddress: schema.people.mailingAddress,
      manualEditedAt: schema.people.manualEditedAt,
    })
    .from(schema.people)
    .where(eq(schema.people.id, req.personId))
    .get();
  // D7 SEAM — friend-provided provenance for BOTH the website poll and the desktop
  // text-back path (they both funnel through here). Per the approved ladder
  // (manual > website/text-back > addressbook > linkedin > meeting-guess) a friend
  // answer overwrites every lower tier but must never clobber a manually-protected
  // field (`people.manual_edited_at`). Derive per-field protection once and gate
  // the pure `infoAnswerUpdates` with it.
  const manualEdits = parseManualEdits(person?.manualEditedAt);
  const { updates, birthdayApplied } = infoAnswerUpdates(answers, {
    existingMailingAddress: person?.mailingAddress ?? null,
    mailingAddressProtected: manualEdits.mailingAddress != null,
    emailProtected: manualEdits.email != null,
    phoneProtected: manualEdits.phone != null,
    birthdayProtected: manualEdits.birthday != null,
  });
  const nameUpdate = person ? infoAnswerNameUpdate(answers, person.name) : null;
  // Every applied friend-provided field is user-authoritative: stamp
  // `manual_edited_at` for it so a later device re-import can't overwrite it
  // (website/text-back > addressbook), mirroring a manual in-app edit. Known
  // limitation (accepted, no new columns): reusing the manual stamp means a LATER
  // friend answer sees the field as protected and won't overwrite an earlier
  // friend answer — same-tier "latest wins" is deferred; re-asking for info we
  // already received is rare.
  const addressApplied = typeof updates.mailingAddress === 'string' && updates.mailingAddress.trim() !== '';
  const appliedProvenanceFields: ManualEditField[] = [];
  if (typeof updates.email === 'string' && updates.email.trim() !== '') appliedProvenanceFields.push('email');
  if (typeof updates.phone === 'string' && updates.phone.trim() !== '') appliedProvenanceFields.push('phone');
  if (addressApplied) appliedProvenanceFields.push('mailingAddress');
  if (birthdayApplied) appliedProvenanceFields.push('birthday');
  const addressProvenancePatch = appliedProvenanceFields.length
    ? manualEditPatch(req.personId, appliedProvenanceFields)
    : {};
  // Surface the updated contact in "New and Updated" without losing their home
  // ring. Placement depends on where they currently live (see
  // `infoAnswerPlacementPatch`): an intake ('new') contact keeps the resurface
  // behavior (re-stamp 'new' + `enteredNewAt`) so the 7-day age-out keeps
  // working, while an already-sorted contact keeps their circle and only gets a
  // fresh `infoUpdatedAt` stamp. Idempotent — re-applying just re-stamps.
  // Dedicated friend-update REQUEST-completion stamp. Independent of the
  // `infoUpdatedAt` stamp inside `infoAnswerPlacementPatch` (which the tokenless
  // shared-vCard + desktop avatar-poll paths also set): ONLY the request paths
  // (this function + its token wrapper) set this, so the desktop "Recently
  // updated" section can source membership from it and exclude imports/shares.
  // The "Updated" pill signal, stamped only when a real field was written. An answer whose every field
  // was manually protected (or arrived empty) still closes the request and still surfaces the person in
  // New and Updated, but nothing about them changed — so it must not claim otherwise on their card.
  const infoFieldsApplied = Object.keys(updates).length > 0 || nameUpdate != null;
  const peopleUpdate = {
    ...updates,
    ...(nameUpdate ?? {}),
    ...addressProvenancePatch,
    ...infoAnswerPlacementPatch(person?.circle, now),
    ...(infoFieldsApplied ? infoFieldsChangedPatch(now) : {}),
    infoRequestAnsweredAt: now,
  };

  runBatched(() => {
    database
      .update(schema.infoRequests)
      .set({ status: 'received', receivedAt: now, answerJson: JSON.stringify(answers) })
      .where(eq(schema.infoRequests.id, requestId))
      .run();
    database.update(schema.people).set(peopleUpdate).where(eq(schema.people.id, req.personId)).run();
    if (addressApplied) clearGuessAndLinkedinTags(req.personId);
    bumpVersion();
  });

  if (birthdayApplied) await rescheduleBirthdayNotifications();
  return infoFieldsApplied;
}

/**
 * Apply a friend's answers keyed by the request TOKEN (rather than the local row
 * id). Thin lookup wrapper around {@link applyInfoRequestAnswer} so the desktop
 * text-back path — which knows a pending request only by its token — lands its
 * on-device-parsed answers through the EXACT same seam as the website poll
 * (identical provenance gating, placement, name/birthday handling). Resolves the
 * row by token and delegates; a missing/unknown token is a safe no-op. Returns
 * whether a matching request was found + applied.
 *
 * Idempotent by construction: re-applying the same answers just re-writes the
 * same values + re-stamps `manual_edited_at`; applying to an already-`received`
 * request re-stamps the payload without harm.
 */
export async function applyInfoRequestAnswerByToken(
  token: string,
  answers: InfoAnswers,
): Promise<boolean> {
  const database = db;
  if (!database) return false;
  const trimmed = typeof token === 'string' ? token.trim() : '';
  if (!trimmed) return false;
  const req = database
    .select({ id: schema.infoRequests.id })
    .from(schema.infoRequests)
    .where(eq(schema.infoRequests.token, trimmed))
    .get();
  if (!req) return false;
  await applyInfoRequestAnswer(req.id, answers);
  return true;
}

/**
 * Apply a friend's answers DIRECTLY to a person by id — the TOKEN-LESS sibling of
 * {@link applyInfoRequestAnswer}, for updates that arrive WITHOUT a pending
 * request (e.g. a friend sharing their iPhone contact card / "Share My Info"
 * vCard in Messages, which the desktop matches by sender handle → personId). It
 * fills the person's fields through the SAME non-destructive, manual-edit-
 * protected `infoAnswerUpdates` seam and the SAME provenance/placement/name/
 * birthday handling as the website + text-back paths — it just has no
 * `info_requests` row to flip. Resolves the person by id and delegates the pure
 * work; a missing/unknown personId is a safe no-op. Returns whether a matching
 * person was found + updated.
 *
 * Idempotent by construction: re-applying the same answers just re-writes the
 * same values + re-stamps `manual_edited_at`.
 */
export async function applyInfoAnswerToPerson(
  personId: string,
  answers: InfoAnswers,
): Promise<boolean> {
  const database = db;
  if (!database) return false;
  const trimmed = typeof personId === 'string' ? personId.trim() : '';
  if (!trimmed) return false;

  const person = database
    .select({
      name: schema.people.name,
      circle: schema.people.circle,
      mailingAddress: schema.people.mailingAddress,
      manualEditedAt: schema.people.manualEditedAt,
      photoUri: schema.people.photoUri,
    })
    .from(schema.people)
    .where(eq(schema.people.id, trimmed))
    .get();
  if (!person) return false;

  const now = Date.now();
  // SAME D7 friend-provided provenance gating as applyInfoRequestAnswer: a shared
  // card overwrites a lower-tier value (addressbook/linkedin/guess) but never a
  // manually-protected field, and every applied field is stamped user-authoritative.
  const manualEdits = parseManualEdits(person.manualEditedAt);
  const { updates, birthdayApplied } = infoAnswerUpdates(answers, {
    existingMailingAddress: person.mailingAddress ?? null,
    mailingAddressProtected: manualEdits.mailingAddress != null,
    emailProtected: manualEdits.email != null,
    phoneProtected: manualEdits.phone != null,
    birthdayProtected: manualEdits.birthday != null,
  });
  const nameUpdate = infoAnswerNameUpdate(answers, person.name);
  // A shared vCard can carry a PHOTO. Apply it FILL-EMPTY only — a spontaneously-shared card gives us
  // a friend's avatar when we have none, but never overwrites a photo the user already has (Apple
  // Contacts, a prior card, or a manual pick). Photos aren't a ManualEditField, so fill-empty is the
  // safe "don't clobber" policy here. When applied it rides the same placement patch below, so it
  // stamps info_updated_at and surfaces in "New and Updated" exactly like the other fields.
  const photoAnswer = typeof answers.photo === 'string' ? answers.photo.trim() : '';
  const storedPhoto = photoAnswer && !person.photoUri ? toStoredPhotoUri(photoAnswer) : undefined;
  const photoPatch = storedPhoto
    ? { photoUri: storedPhoto, photoThumb: (await buildThumbnail(storedPhoto)) ?? null }
    : {};
  const photoApplied = !!storedPhoto;
  const addressApplied = typeof updates.mailingAddress === 'string' && updates.mailingAddress.trim() !== '';
  const appliedProvenanceFields: ManualEditField[] = [];
  if (typeof updates.email === 'string' && updates.email.trim() !== '') appliedProvenanceFields.push('email');
  if (typeof updates.phone === 'string' && updates.phone.trim() !== '') appliedProvenanceFields.push('phone');
  if (addressApplied) appliedProvenanceFields.push('mailingAddress');
  if (birthdayApplied) appliedProvenanceFields.push('birthday');
  const addressProvenancePatch = appliedProvenanceFields.length
    ? manualEditPatch(trimmed, appliedProvenanceFields)
    : {};
  // As in applyInfoRequestAnswer, but note the photo is excluded: a shared card that only filled in an
  // avatar still surfaces the friend in New and Updated, yet none of their details changed, so the pill
  // stays off. Only the informational fields (address/birthday/email/phone/name) light it.
  const infoFieldsApplied = Object.keys(updates).length > 0 || nameUpdate != null;
  const peopleUpdate = {
    ...updates,
    ...(nameUpdate ?? {}),
    ...addressProvenancePatch,
    ...photoPatch,
    ...infoAnswerPlacementPatch(person.circle, now),
    ...(infoFieldsApplied ? infoFieldsChangedPatch(now) : {}),
  };

  // Nothing validated to apply (all fields protected/empty, no name, no fillable photo) → no-op, no
  // reactive churn.
  if (Object.keys(updates).length === 0 && nameUpdate == null && !photoApplied) return false;

  runBatched(() => {
    database.update(schema.people).set(peopleUpdate).where(eq(schema.people.id, trimmed)).run();
    if (addressApplied) clearGuessAndLinkedinTags(trimmed);
    bumpVersion();
  });

  if (birthdayApplied) await rescheduleBirthdayNotifications();
  return true;
}

/**
 * Rename a person, editing the raw stored `name` (display order is applied
 * non-destructively elsewhere via `formatDisplayName`). Keeps the avatar
 * initials in sync and ignores an empty/whitespace-only value. Bumps the
 * reactive store so the detail view + search reflect the edit at once.
 */
export async function setPersonName(id: string, name: string): Promise<void> {
  if (!db) return;
  const trimmed = name.trim();
  if (!trimmed) return;
  db.update(schema.people)
    .set({
      name: trimmed,
      initials: initialsFromName(trimmed),
      ...manualEditPatch(id, ['name']),
    })
    .where(eq(schema.people.id, id))
    .run();
  bumpVersion();
}

export type ManualPersonInput = {
  name: string;
  phone?: string;
  email?: string;
  circle?: CircleKey;
};

/**
 * Outcome of a manual add: the person's `id` (undefined when there was nothing to
 * create), plus `restoredName` when the add brought a previously-DELETED person
 * back rather than creating someone new — so the form can confirm the restore
 * instead of a plain "Added".
 */
export type ManualPersonResult = { id?: string; restoredName?: string };

/**
 * Create a person from an in-app form (not from any device import), OR restore the
 * one the user is naming if they'd previously deleted them.
 *
 * New rows mirror the required-field defaults other creators use so they
 * participate in scoring/rhythm like an imported person: a placeholder contact
 * anchor (so the rhythm phase fans out), Network by default, and a locked circle
 * when the user explicitly picks a ring so auto-scoring won't move them. Phone is
 * normalized; blank phone/email are stored as NULL.
 *
 * Typing someone in by hand is an EXPLICIT add, so it beats a deletion tombstone
 * (see {@link clearSuppressionForExplicitAdd}): when the named person was only
 * soft-deleted, this restores THEIR row — history intact — instead of inserting an
 * empty duplicate beside them. {@link createManualPerson} is the id-only wrapper
 * for callers that don't surface the restore.
 */
export async function createOrRestoreManualPerson(
  input: ManualPersonInput,
): Promise<ManualPersonResult> {
  if (!db) return {};
  const name = input.name.trim();
  if (!name) return {};

  const now = Date.now();
  const id = `manual_${now}_${Math.random().toString(36).slice(2, 8)}`;
  const circle = input.circle ?? 'network';
  const phone = toE164(input.phone ?? '') || null;
  // Prefer a real provided email (bracket-stripped); otherwise pull one out of
  // the name field if the user typed it there (the stored name stays raw —
  // display strips it).
  const email = normalizeEmail(input.email) ?? extractEmbeddedEmail(name).email ?? null;

  // Needs a strong key (phone/email) to match anyone — a name-only add never
  // resurrects a stranger who happens to share the name.
  const restored = await clearSuppressionForExplicitAdd({ name, phone, email });
  if (restored.restoredPersonId) {
    // Honour a ring the user actively chose; 'network' is the form's default, not
    // a choice, so it leaves the restored person in whatever circle they had.
    if (input.circle && input.circle !== 'network') {
      // A restore into a chosen ring is a manual move — stamp it (last-write-wins).
      db.update(schema.people)
        .set(manualCircleMovePatch(circle, now))
        .where(eq(schema.people.id, restored.restoredPersonId))
        .run();
      bumpVersion();
    }
    return { id: restored.restoredPersonId, restoredName: restored.restoredName };
  }

  db.insert(schema.people)
    .values({
      id,
      name,
      initials: initialsFromName(name),
      circle,
      cadence: cadenceWordFor(circle),
      channelLabel: 'Added by you',
      phone,
      email,
      // A user-chosen ring is a manual choice — lock it so scoring won't refile,
      // and stamp `circleUpdatedAt` so it wins last-write-wins against a peer's
      // older placement. The 'network' default is not a choice, so it's unstamped.
      circleLocked: circle !== 'network' ? 1 : 0,
      circleUpdatedAt: circle !== 'network' ? now : null,
      lastContactAt: now,
      // No real contact date yet — placeholder anchor spreads the rhythm phase.
      contactAnchorReal: 0,
      source: 'manual',
      createdAt: now,
    })
    .run();

  bumpVersion();
  return { id };
}

/**
 * {@link createOrRestoreManualPerson} for callers that only need the resulting
 * person's id — a restore returns the restored person's id, so an explicit manual
 * add always resolves to a VISIBLE person either way.
 */
export async function createManualPerson(
  input: ManualPersonInput,
): Promise<string | undefined> {
  const result = await createOrRestoreManualPerson(input);
  return result.id;
}

/**
 * Idempotently ensure a contact exists for a Messages handle (a phone or email) that surfaced as a
 * recent 1:1 thread with no saved contact — the "mirror the Messages inbox" write path (see
 * {@link ensureMessagesContact}'s caller in TodayStream). Returns the resolved person id, or null when
 * nothing should be created:
 *
 *  - an ACTIVE person already owns this number/email (primary OR a `contact_points` extra) → returns
 *    that id and creates nothing. This is the dedupe that stops a 15s poll from spawning duplicates,
 *    and also covers a saved friend whose thread the helper flagged unmatched (it only knows primaries).
 *  - a previously DELETED (soft-hidden) or suppressed identity that just messaged → RESTORED (un-hidden
 *    + tombstone cleared), returning the revived person's id. An incoming message resurrects an
 *    accidentally-removed friend so they reappear in the inbox and search with their history intact,
 *    rather than staying invisible forever (the reason "Paul" never came back before).
 *  - a short code / too-short number (2FA codes, marketing shortcodes) → null.
 *  - a handle with NO human name (a bare number the caller couldn't resolve in macOS Contacts — a
 *    business / robocall) → null, so the New circle only ever gains named people.
 *
 * Otherwise a fresh, NAMED contact is created, anchored on the REAL last-message time
 * (`contactAnchorReal: 1`) so it lands in Today with honest recency rather than a bogus "just
 * imported" stamp. It enters the intake ("New") circle ONLY when it is genuinely new — not already in
 * macOS Contacts AND with no message history older than the New window. An already-known handle (in
 * Contacts, or carrying real prior history) is filed into Network instead, so a year-old WhatsApp
 * thread that merely resurfaced is never mislabeled a brand-new friend.
 */
export async function ensureMessagesContact(input: {
  handle: string;
  name?: string | null;
  lastMessageAt?: number;
  /** ms timestamp of the relationship's EARLIEST message (any channel). Older builds omit it. */
  firstMessageAt?: number;
  /** True ⇒ the handle is already in macOS Contacts (an existing source), so it is not new. */
  inContacts?: boolean;
}): Promise<string | null> {
  if (!db) return null;
  const handle = (input.handle ?? '').trim();
  if (!handle) return null;
  const isEmailHandle = handle.includes('@');
  const phone = isEmailHandle ? null : toE164(handle) || null;
  const email = isEmailHandle ? normalizeEmail(handle) ?? null : null;
  if (!phone && !email) return null;
  // Short codes / marketing senders aren't people — a real personal number has at least 7 digits.
  if (phone && !email) {
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 7) return null;
  }

  const parts = { phone, email };
  const now = Date.now();
  const anchor = Number.isFinite(input.lastMessageAt) ? Number(input.lastMessageAt) : now;

  // 1. Active dedupe (primary + contact_points): never a second card for someone we already have.
  const existing = await findPersonIdByContact({ phone, email });
  if (existing) return existing;

  // 2. A DELETED (soft-hidden) or suppressed identity that just messaged us: bring them back.
  // A live message is treated as the user re-engaging, so we un-hide the row and clear the
  // tombstone (the same restore an explicit re-add performs), reconnecting their full history.
  // This is why an accidentally-deleted friend now reappears in the inbox and search instead of
  // being silently withheld.
  const hidden = findHiddenPersonByIdentity(parts);
  if (hidden || isSuppressed(identityKeys(parts))) {
    const outcome = await clearSuppressionForExplicitAdd(parts);
    const restoredId = outcome.restoredPersonId ?? hidden?.id ?? null;
    if (restoredId) {
      // Re-anchor on the real last-message time so they sort into Today with honest recency.
      db.update(schema.people)
        .set({ lastContactAt: anchor, contactAnchorReal: 1 })
        .where(eq(schema.people.id, restoredId))
        .run();
      bumpVersion();
      return restoredId;
    }
    // Suppression cleared but no soft-deleted row to revive → fall through and create fresh.
  }

  // 3. File a fresh intake contact — but only when we have a real (human) NAME for it. The caller
  // resolves unsaved handles against macOS Contacts and only forwards ones it could name; a nameless
  // handle here is a business / robocall we refuse to clutter the New circle with.
  const name = (input.name ?? '').trim();
  if (!hasHumanName(name)) return null;

  // "New" is reserved for people genuinely new to you — not merely newly DISCOVERED by Dunbar. A
  // handle is NOT new when either signal says the relationship predates this discovery:
  //   • it is already in macOS Contacts (an existing source could name it — its card was just never
  //     synced into Dunbar), or
  //   • its first message predates the New window, i.e. you have real history with them.
  // Those land in Network (the unsorted "everyone else" group) with their honest last-contact time and
  // NO New badge; only a truly first-time handle enters the intake ("New") circle. `firstMessageAt` is
  // best-effort — when a bridge omits it we fall back to the create time, so an unknown history reads
  // as "possibly new" rather than forcing everyone into Network.
  const NEW_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
  const firstAt = Number.isFinite(input.firstMessageAt) ? Number(input.firstMessageAt) : now;
  const hasPriorHistory = firstAt < now - NEW_WINDOW_MS;
  const alreadyKnown = input.inContacts === true || hasPriorHistory;
  const circle: CircleKey = alreadyKnown ? ('network' as CircleKey) : INTAKE_CIRCLE_KEY;
  const id = `messages_${now}_${Math.random().toString(36).slice(2, 8)}`;
  db.insert(schema.people)
    .values({
      id,
      name,
      initials: initialsFromName(name),
      circle,
      cadence: cadenceWordFor(circle),
      channelLabel: 'From Messages',
      phone,
      email,
      lastContactAt: anchor,
      contactAnchorReal: 1,
      source: 'messages',
      createdAt: now,
      // Only the intake ("New") circle carries the 7-day age-out stamp; an established relationship
      // filed into Network must not masquerade as a just-arrived New friend.
      ...(circle === INTAKE_CIRCLE_KEY ? { enteredNewAt: now } : {}),
    })
    .run();
  bumpVersion();
  return id;
}

/** A manually-added person carrying the coordinate stamped at add time. */
export type AddedLocationPerson = {
  id: string;
  name: string;
  initials: string;
  lat: number;
  lng: number;
};

/**
 * Best-effort stamp of WHERE the user was when they manually added a contact,
 * patched onto the row after the (non-blocking) location capture resolves. Both
 * coordinates must be finite; a bad/partial fix is dropped so a NULL stamp never
 * poisons the Where radius search. Bumps the store so the Where screen reflects
 * the newly-located person without a manual refresh. No-op on web / no-database.
 */
export async function saveAddedLocation(
  personId: string,
  lat: number,
  lng: number,
): Promise<void> {
  if (!db) return;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
  db.update(schema.people)
    .set({ addedLat: lat, addedLng: lng })
    .where(eq(schema.people.id, personId))
    .run();
  bumpVersion();
}

/**
 * Every non-hidden person carrying an add-location stamp, for the Where location
 * search. Only manually-added contacts are ever stamped, so this is naturally
 * scoped to them. Empty on web / no-database.
 */
/**
 * PURE: do two pinned-location lists describe the same map?
 *
 * The order is the table's, so a positional walk is exact. Every field the map draws is compared, so
 * "same" really does mean "nothing to redraw" — see {@link listPeopleAddedLocations} for why holding the
 * previous array matters more than the comparison costs.
 */
export function sameAddedLocations(
  a: readonly AddedLocationPerson[],
  b: readonly AddedLocationPerson[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (
      left.id !== right.id ||
      left.lat !== right.lat ||
      left.lng !== right.lng ||
      left.name !== right.name ||
      left.initials !== right.initials
    ) {
      return false;
    }
  }
  return true;
}

/**
 * The last list handed out, kept so an unchanged rescan can return the SAME array (see
 * {@link listPeopleAddedLocations}). Module-level for the same reason the people snapshot is.
 */
let addedLocationsSnapshot: AddedLocationPerson[] = [];

/** {@link listPeopleAddedLocations} reads person rows and nothing else. */
const ADDED_LOCATION_TABLES = [getTableName(schema.people)];
const addedLocationCache: ReadSetCache<AddedLocationPerson[]> = { baseline: null, value: null };

export async function listPeopleAddedLocations(): Promise<AddedLocationPerson[]> {
  if (!db) return [];
  // Two layers, because they catch different things: the read-set gate skips the 8,300-row scan
  // entirely when nobody wrote a person row (or only a circle move did), and `sameAddedLocations` below
  // still holds the previous array when a write that DID land — a rename, a new touchpoint — moved no
  // pin. The scan was 77–139ms per bump before the gate.
  return timedLoad('addedLocations', () =>
    serveFromReadSet(addedLocationCache, ADDED_LOCATION_TABLES, queryPeopleAddedLocations),
  );
}

/** The synchronous body of {@link listPeopleAddedLocations}, split out so the gate can skip it whole. */
function queryPeopleAddedLocations(): AddedLocationPerson[] {
  const rows = db!
    .select({
      id: schema.people.id,
      name: schema.people.name,
      initials: schema.people.initials,
      lat: schema.people.addedLat,
      lng: schema.people.addedLng,
      hidden: schema.people.hidden,
    })
    .from(schema.people)
    .all();
  const out: AddedLocationPerson[] = [];
  for (const r of rows) {
    if (r.hidden) continue;
    if (r.lat == null || r.lng == null) continue;
    if (!Number.isFinite(r.lat) || !Number.isFinite(r.lng)) continue;
    out.push({ id: r.id, name: r.name, initials: r.initials, lat: r.lat, lng: r.lng });
  }
  // A write that DID land on `people` still usually moves no pin (a rename, a new touchpoint), so hold
  // the previous array whenever the answer is identical and let React bail out of the `setValue`. Same
  // trick as `sameSharedCircleLinks` in `use-person-shared-circles`.
  if (sameAddedLocations(addedLocationsSnapshot, out)) return addedLocationsSnapshot;
  addedLocationsSnapshot = out;
  return out;
}

// --- Multi-value contact points (phone/email per friend) -----------------

/**
 * Normalized identity key for a single contact-point value: `phone:<last10>` for
 * a phone (via {@link phoneKey}) or `email:<lowercased>` for an email (via
 * {@link normalizeEmail}). Returns null when the value can't form a trustworthy
 * key (too-short phone, non-email string). The SAME key namespace `identityKeys`
 * uses, so a contact point and a primary phone/email compare directly.
 */
export function contactPointKey(
  kind: 'phone' | 'email' | 'contacts-id',
  value: string,
): string | null {
  if (kind === 'phone') {
    const pk = phoneKey(value);
    return pk ? `phone:${pk}` : null;
  }
  if (kind === 'contacts-id') {
    return contactsIdKey(value);
  }
  const email = normalizeEmail(value);
  return email ? `email:${email}` : null;
}

/**
 * The STABLE source-identity match key for a macOS Contacts record identifier
 * (ZUNIQUEID), namespaced `contacts-id:<raw id>`, or null for an empty id. Stored
 * verbatim (the id is already opaque + stable) in the SAME `contact_points`
 * keyspace `identityKeys` uses, so a `contacts-id` point can never collide with a
 * `phone:`/`email:` handle. This is the anchor that makes a re-import idempotent
 * after the user edited a phone/email inside Dunbar (the duplicate-on-edit fix).
 */
export function contactsIdKey(rawId: string | null | undefined): string | null {
  const id = (rawId ?? '').trim();
  return id ? `contacts-id:${id}` : null;
}

/**
 * Every normalized identity key a person owns — the canonical PRIMARY
 * (`people.phone`/`email`) unioned with all their `contact_points` rows — as a
 * Set of `phone:<last10>` / `email:<lowercased>` strings. This is the "person →
 * set of normalized keys" union the design brief calls for: identity resolution
 * and message-search handle matching both ask "does this handle belong to this
 * friend?" against ALL of a friend's numbers/emails, not just the primary. Pure.
 */
export function personKeySet(
  primary: { phone?: string | null; email?: string | null },
  points: readonly Pick<ContactPointRow, 'kind' | 'value'>[] = [],
): Set<string> {
  const keys = new Set<string>();
  const pk = phoneKey(primary.phone ?? '');
  if (pk) keys.add(`phone:${pk}`);
  const email = normalizeEmail(primary.email ?? undefined);
  if (email) keys.add(`email:${email}`);
  for (const cp of points) {
    const k = contactPointKey(cp.kind, cp.value);
    if (k) keys.add(k);
  }
  return keys;
}

/**
 * Map personId → set of normalized keys drawn from `contact_points` (the
 * backfilled primaries plus any extras). Loaded once per call site so the
 * identity matchers can consider EVERY contact point without an N+1 query.
 * Empty on a null DB.
 */
function loadContactPointKeys(): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  if (!db) return map;
  const rows = db
    .select({
      personId: schema.contactPoints.personId,
      kind: schema.contactPoints.kind,
      value: schema.contactPoints.value,
    })
    .from(schema.contactPoints)
    .all();
  for (const r of rows) {
    const key = contactPointKey(r.kind, r.value);
    if (!key) continue;
    const set = map.get(r.personId);
    if (set) set.add(key);
    else map.set(r.personId, new Set([key]));
  }
  return map;
}

/**
 * personId that already owns the stable-source-identity key `cidKey`
 * (`contacts-id:<raw id>`), or undefined. Looks it up directly in
 * `contact_points` (kind `contacts-id`) so re-import matching is O(1)-ish per id
 * without scanning every person. Null-db safe.
 */
function personIdByContactsId(cidKey: string): string | undefined {
  if (!db) return undefined;
  const rawId = cidKey.slice('contacts-id:'.length);
  const row = db
    .select({ personId: schema.contactPoints.personId })
    .from(schema.contactPoints)
    .where(
      and(
        eq(schema.contactPoints.kind, 'contacts-id'),
        eq(schema.contactPoints.normalizedKey, rawId),
      ),
    )
    .get();
  return row?.personId;
}

/**
 * Map every stable-source-identity key (`contacts-id:<raw id>`) currently stored
 * to the personId that owns it. Loaded once per import so the matcher can resolve
 * a whole batch without an N+1 query. Empty on a null db.
 */
function loadContactsIdOwners(): Map<string, string> {
  const map = new Map<string, string>();
  if (!db) return map;
  const rows = db
    .select({
      personId: schema.contactPoints.personId,
      normalizedKey: schema.contactPoints.normalizedKey,
    })
    .from(schema.contactPoints)
    .where(eq(schema.contactPoints.kind, 'contacts-id'))
    .all();
  for (const r of rows) {
    const key = contactsIdKey(r.normalizedKey);
    if (key && !map.has(key)) map.set(key, r.personId);
  }
  return map;
}

/**
 * Attach a stable source-identity anchor (`contacts-id`) to `personId` if it
 * isn't already recorded, so subsequent re-imports of the SAME source card
 * resolve to this person idempotently (and the first-run backfill can retro-fit
 * the anchor onto a person originally matched by phone/email). Deterministic id
 * (`cp_<personId>_contacts-id_<rawId>`) + `onConflictDoNothing` make it a safe
 * no-op on repeat, and both sync peers derive the same id so the union dedupes.
 * No-op for an empty id. Runs on the given `database` handle (inside a caller tx
 * when provided).
 */
function attachContactsIdPoint(
  database: NonNullable<typeof db>,
  personId: string,
  rawId: string | null | undefined,
  now: number,
): void {
  const key = contactsIdKey(rawId);
  if (!key) return;
  const value = (rawId ?? '').trim();
  database
    .insert(schema.contactPoints)
    .values({
      id: `cp_${personId}_contacts-id_${value}`,
      personId,
      kind: 'contacts-id',
      value,
      normalizedKey: value,
      isPrimary: 0,
      label: null,
      createdAt: now,
    })
    .onConflictDoNothing()
    .run();
}

/**
 * A person's contact points for the detail screen: the canonical PRIMARY phone
 * and email (from the person row — always authoritative) followed by any EXTRA
 * numbers/emails stored in `contact_points`, deduped by normalized key so a
 * backfilled primary never shows twice. Read-only in v1. Ordered phones-first,
 * primaries before extras. Returns [] on a null DB / unknown person.
 */
export async function getContactPoints(personId: string): Promise<ContactPoint[]> {
  if (!db) return [];
  const person = db
    .select({ phone: schema.people.phone, email: schema.people.email })
    .from(schema.people)
    .where(eq(schema.people.id, personId))
    .get();
  if (!person) return [];

  const out: ContactPoint[] = [];
  const seen = new Set<string>();
  const push = (kind: 'phone' | 'email', value: string, isPrimary: boolean, id: string, label?: string) => {
    const key = contactPointKey(kind, value);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ id, kind, value, normalizedKey: key.split(':').slice(1).join(':'), isPrimary, label });
  };

  // Canonical primaries first — the person row is the source of truth for these.
  if (person.phone?.trim()) push('phone', person.phone, true, `${personId}:primary-phone`);
  if (person.email?.trim()) push('email', person.email, true, `${personId}:primary-email`);

  // Extras from contact_points (backfilled primaries dedupe against the above).
  const rows = db
    .select()
    .from(schema.contactPoints)
    .where(eq(schema.contactPoints.personId, personId))
    .all();
  // Only phone/email render as handles; the `contacts-id` anchor is a re-import key,
  // never a displayed contact point, so it's filtered out here.
  const phones = rows.filter((r): r is typeof r & { kind: 'phone' } => r.kind === 'phone');
  const emails = rows.filter((r): r is typeof r & { kind: 'email' } => r.kind === 'email');
  for (const r of [...phones, ...emails]) {
    push(r.kind, r.value, r.isPrimary === 1, r.id, r.label ?? undefined);
  }
  return out;
}

// ── relationships (family) ──────────────────────────────────────────────────────────────────────

/** A family member / relationship as accepted by the relationship writers. */
export type RelationshipInput = {
  name: string;
  relationship: string;
  /** optional — set only when the finding/entry carried a birthday */
  birthday?: BirthdayValue | null;
  /** where the row came from (assistant | assistant:imessage | manual | …); defaults to 'assistant' */
  source?: string;
};

/** Lowercased/trimmed, whitespace-collapsed name — the stable dedupe + sync-union key. */
export function normalizeRelationshipName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Deterministic `relationships.id` so the SAME (person, family member, relationship)
 * discovered on two devices computes the IDENTICAL id — the device-sync union then
 * dedupes cleanly and a re-sync is idempotent. Mirrors the contact-points backfill id
 * scheme (`migrations.ts`).
 */
export function relationshipId(personId: string, normalizedName: string, relationship: string): string {
  return `rel_${personId}_${normalizedName}_${relationship.trim().toLowerCase()}`;
}

/** Is there a real `people` row behind this id? False on a null DB or a blank/unknown id. */
function personExists(personId: string): boolean {
  if (!db || !personId) return false;
  return (
    db.select({ id: schema.people.id }).from(schema.people).where(eq(schema.people.id, personId)).get() !=
    null
  );
}

/** A person's family/relationship rows, oldest first. Returns [] on a null DB / unknown person. */
export async function getRelationships(personId: string): Promise<RelationshipRow[]> {
  if (!db) return [];
  return db
    .select()
    .from(schema.relationships)
    .where(eq(schema.relationships.personId, personId))
    .orderBy(schema.relationships.createdAt)
    .all();
}

/**
 * EVERY family/relationship row across all people, oldest first. Read in a SINGLE
 * query so the friend-search surfaces can fold family names + relationship labels
 * into the searchable haystack from one memoized load (reactive to DB changes),
 * rather than a per-person `getRelationships` call per keystroke. Returns [] on a
 * null DB.
 */
export async function getAllRelationships(): Promise<RelationshipRow[]> {
  if (!db) return [];
  return db.select().from(schema.relationships).orderBy(schema.relationships.createdAt).all();
}

/** One person's tag text keyed to its owner — the projection {@link getAllTags} returns. */
export type PersonTagAssociation = { personId: string; tag: string };

/**
 * EVERY person tag across all people — `{ personId, tag }` display text only —
 * read in a SINGLE query so the friend-search surfaces can fold a person's tags
 * (skills, job titles, interests, location groups) into the searchable haystack
 * from one memoized load (reactive to DB changes), rather than a per-person
 * {@link getTags} call per keystroke. Mirrors {@link getAllRelationships}.
 * Ordered oldest-first for a stable haystack. Returns [] on a null DB.
 */
export async function getAllTags(): Promise<PersonTagAssociation[]> {
  if (!db) return [];
  return db
    .select({ personId: schema.personTags.personId, tag: schema.personTags.tag })
    .from(schema.personTags)
    .orderBy(schema.personTags.createdAt)
    .all();
}

/**
 * Add one family/relationship row for a person, FILL-EMPTY-ONLY by default: a row whose
 * (normalizedName, relationship) is already present is NEVER duplicated. The deterministic
 * {@link relationshipId} makes that dedupe stable across devices. Returns the row when it was
 * newly added (or refreshed under `fillEmptyOnly:false`), else `null` when it was skipped as a
 * duplicate. No-op (returns null) on a null DB, a blank name/relationship, or a `personId` with
 * no `people` row.
 *
 * The person-must-exist check is the STRUCTURAL backstop against an orphan row. A relationship is
 * only ever read through its owner's card (`getRelationships(personId)`), so a row anchored to an
 * id that has no person renders nowhere — it is written, reported as a success, and invisible
 * forever. That is exactly what a synthetic/self sentinel id (dunbar-app's reserved `'you'`, which
 * is a display id with no `people` row behind it) produced through the desktop write bridge.
 * {@link linkRelationship} has always required both people to exist; this brings the free-text
 * writer in line, for every caller.
 *
 * Callers that can surface a message to the user should check first and say something specific —
 * this returns `null`, which is indistinguishable from the fill-empty duplicate skip.
 */
export async function addRelationship(
  personId: string,
  input: RelationshipInput,
  opts: { fillEmptyOnly?: boolean } = {},
): Promise<RelationshipRow | null> {
  if (!db) return null;
  const name = input.name.trim();
  const relationship = input.relationship.trim();
  if (!name || !relationship) return null;
  if (!personExists(personId)) return null;

  const fillEmptyOnly = opts.fillEmptyOnly !== false;
  const normalizedName = normalizeRelationshipName(name);
  const id = relationshipId(personId, normalizedName, relationship);

  const existing = db
    .select()
    .from(schema.relationships)
    .where(eq(schema.relationships.id, id))
    .get();
  if (existing) {
    // fill-empty-only: an identical (name, relationship) is already present — never duplicate.
    if (fillEmptyOnly) return null;
    // overwrite: refresh the birthday + source on the existing row.
    const set = {
      birthdayMonth: input.birthday?.month ?? null,
      birthdayDay: input.birthday?.day ?? null,
      birthdayYear: input.birthday?.year ?? null,
      source: input.source?.trim() || existing.source,
    };
    db.update(schema.relationships).set(set).where(eq(schema.relationships.id, id)).run();
    bumpVersion();
    return { ...existing, ...set };
  }

  const row: RelationshipInsert = {
    id,
    personId,
    name,
    normalizedName,
    relationship,
    birthdayMonth: input.birthday?.month ?? null,
    birthdayDay: input.birthday?.day ?? null,
    birthdayYear: input.birthday?.year ?? null,
    source: input.source?.trim() || 'assistant',
    createdAt: Date.now(),
  };
  db.insert(schema.relationships).values(row).onConflictDoNothing().run();
  bumpVersion();
  return row as RelationshipRow;
}

/**
 * Bulk {@link addRelationship}. Adds each item fill-empty-only (add-if-not-already-present),
 * returning ONLY the rows actually written so a caller can report applied vs skipped.
 */
export async function addRelationships(
  personId: string,
  items: readonly RelationshipInput[],
  opts: { fillEmptyOnly?: boolean } = {},
): Promise<RelationshipRow[]> {
  const added: RelationshipRow[] = [];
  for (const item of items) {
    const row = await addRelationship(personId, item, opts);
    if (row) added.push(row);
  }
  return added;
}

/**
 * Deterministic `relationships.id` for a LINKED row, keyed on the (owner, related person,
 * relationship) triple rather than the free-text name. Keeping the id off the display name means the
 * forward/reverse pair stays stable across devices and a re-sync dedupes cleanly even when the linked
 * person's stored name differs slightly between devices.
 */
export function linkedRelationshipId(
  personId: string,
  relatedPersonId: string,
  relationship: string,
): string {
  return `rel_${personId}_link_${relatedPersonId}_${relationship.trim().toLowerCase()}`;
}

/**
 * Is this exact (owner, related person, relationship) link ALREADY on file? {@link linkRelationship}
 * is idempotent and returns a row either way, so a caller that has to report "added" vs "already
 * present" — the desktop write bridge, whose per-item outcome drives the reviewer's toast — asks here
 * first. Reads the deterministic forward id, so it can never disagree with what the link would write.
 */
export function linkedRelationshipExists(
  personId: string,
  relatedPersonId: string,
  relationship: string,
): boolean {
  if (!db || !personId || !relatedPersonId) return false;
  const rel = relationship.trim();
  if (!rel) return false;
  const id = linkedRelationshipId(personId, relatedPersonId, rel);
  return (
    db
      .select({ id: schema.relationships.id })
      .from(schema.relationships)
      .where(eq(schema.relationships.id, id))
      .get() != null
  );
}

/** A person's stored display name, for writing the reverse row's `name`. Null-db / unknown → null. */
function personDisplayName(personId: string): string | null {
  if (!db) return null;
  const row = db
    .select({ name: schema.people.name })
    .from(schema.people)
    .where(eq(schema.people.id, personId))
    .get();
  return row?.name ?? null;
}

/**
 * Link an existing person as a family member and AUTO-CREATE the reverse row on their card. The
 * forward row (on `personId`'s card) names the related person and stores `relatedPersonId`; the
 * reverse row (on the related person's card) carries {@link reverseRelationship} of the label and
 * points back. Idempotent by the deterministic {@link linkedRelationshipId} — re-linking the same
 * pair+relationship never duplicates. No-op (null) on a null DB, a blank relationship, a self-link,
 * or when either person is missing. Returns the forward row.
 */
export async function linkRelationship(
  personId: string,
  relatedPersonId: string,
  relationship: string,
): Promise<RelationshipRow | null> {
  if (!db) return null;
  const rel = relationship.trim();
  if (!rel || !personId || !relatedPersonId || personId === relatedPersonId) return null;

  const ownerName = personDisplayName(personId);
  const relatedName = personDisplayName(relatedPersonId);
  if (!ownerName || !relatedName) return null;

  const forwardId = linkedRelationshipId(personId, relatedPersonId, rel);
  const existing = db
    .select()
    .from(schema.relationships)
    .where(eq(schema.relationships.id, forwardId))
    .get();

  const reverse = reverseRelationship(rel);
  const now = Date.now();
  const forward: RelationshipInsert = {
    id: forwardId,
    personId,
    name: relatedName,
    normalizedName: normalizeRelationshipName(relatedName),
    relationship: rel,
    relatedPersonId,
    birthdayMonth: null,
    birthdayDay: null,
    birthdayYear: null,
    source: 'manual',
    createdAt: now,
  };
  const reverseRow: RelationshipInsert = {
    id: linkedRelationshipId(relatedPersonId, personId, reverse),
    personId: relatedPersonId,
    name: ownerName,
    normalizedName: normalizeRelationshipName(ownerName),
    relationship: reverse,
    relatedPersonId: personId,
    birthdayMonth: null,
    birthdayDay: null,
    birthdayYear: null,
    source: 'manual',
    createdAt: now,
  };
  // onConflictDoNothing on BOTH sides makes the whole link idempotent and fill-empty-only: a
  // re-link leaves any existing row untouched, and a half-broken pair (one side deleted) is healed.
  db.insert(schema.relationships).values(forward).onConflictDoNothing().run();
  db.insert(schema.relationships).values(reverseRow).onConflictDoNothing().run();
  bumpVersion();
  return (existing ?? (forward as RelationshipRow)) as RelationshipRow;
}

/**
 * Change a relationship row's label. For a LINKED row this rewrites BOTH the forward and reverse rows
 * (their ids are keyed on the relationship, so the pair is recomputed to stay deterministic) — the
 * reverse becomes {@link reverseRelationship} of the new label. For an UNLINKED free-text row the id
 * is name+relationship-keyed, so the row is re-inserted under the new id (preserving name + birthday)
 * and the old row dropped. No-op on a null DB, a blank label, or an unknown id.
 */
export async function updateRelationshipType(id: string, newRelationship: string): Promise<void> {
  if (!db) return;
  const rel = newRelationship.trim();
  if (!rel) return;
  const row = db.select().from(schema.relationships).where(eq(schema.relationships.id, id)).get();
  if (!row || row.relationship === rel) return;

  if (row.relatedPersonId) {
    // LINKED: drop the old forward+reverse pair (delete is linked-aware) and re-link with the new
    // label, which writes a fresh, deterministic forward+reverse pair.
    await deleteRelationship(id);
    await linkRelationship(row.personId, row.relatedPersonId, rel);
    return;
  }

  const newId = relationshipId(row.personId, row.normalizedName, rel);
  const insert: RelationshipInsert = { ...row, id: newId, relationship: rel };
  db.insert(schema.relationships).values(insert).onConflictDoNothing().run();
  if (newId !== id) db.delete(schema.relationships).where(eq(schema.relationships.id, id)).run();
  bumpVersion();
}

/**
 * Set (or clear) a family member's birthday. LINKED rows write onto the linked PERSON
 * (`people.birthday*` via {@link setBirthday}) so it flows into birthday reminders; UNLINKED rows
 * store it on the relationship row itself. No-op on a null DB or an unknown id.
 */
export async function setRelationshipBirthday(
  id: string,
  birthday: BirthdayValue | null,
): Promise<void> {
  if (!db) return;
  const row = db.select().from(schema.relationships).where(eq(schema.relationships.id, id)).get();
  if (!row) return;

  if (row.relatedPersonId) {
    await setBirthday(row.relatedPersonId, birthday);
    return;
  }
  db.update(schema.relationships)
    .set({
      birthdayMonth: birthday?.month ?? null,
      birthdayDay: birthday?.day ?? null,
      birthdayYear: birthday?.year ?? null,
    })
    .where(eq(schema.relationships.id, id))
    .run();
  bumpVersion();
}

/**
 * Delete a family/relationship row by id. For a LINKED row this ALSO removes the paired reverse row
 * on the other person's card, so the two sides never drift apart — matched by the (other ↔ this)
 * link, which is robust to any relationship-label drift between the pair. Unlinked rows delete
 * exactly the one row, as before. No-op on a null DB.
 */
export async function deleteRelationship(id: string): Promise<void> {
  if (!db) return;
  const row = db.select().from(schema.relationships).where(eq(schema.relationships.id, id)).get();
  db.delete(schema.relationships).where(eq(schema.relationships.id, id)).run();
  if (row?.relatedPersonId) {
    db.delete(schema.relationships)
      .where(
        and(
          eq(schema.relationships.personId, row.relatedPersonId),
          eq(schema.relationships.relatedPersonId, row.personId),
        ),
      )
      .run();
  }
  bumpVersion();
}

// ── tags ──────────────────────────────────────────────────────────────────────────────────────

/** A person's tag as returned by {@link getTags}: the display text plus its provenance. */
export type PersonTag = {
  /** the tag text, as entered/imported (display form) */
  tag: string;
  /** 'linkedin' for the import, null for a manual add */
  source: string | null;
};

/**
 * Lowercased/trimmed, whitespace-collapsed tag — the stable dedupe + sync-union key.
 * Case-insensitive so "Product Manager" and "product manager" are the SAME tag. Mirrors
 * {@link normalizeRelationshipName}. Returns '' for a blank/nullish tag (callers skip those).
 */
export function normalizeTagKey(tag: string): string {
  return tag.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Deterministic `person_tags.id` so the SAME (person, tag) added on two devices — or
 * re-imported from LinkedIn — computes the IDENTICAL id: the device-sync union then
 * dedupes cleanly and a re-add/re-import is idempotent. Mirrors {@link relationshipId}.
 */
export function personTagId(personId: string, normalizedKey: string): string {
  return `pt_${personId}_${normalizedKey}`;
}

/**
 * A person's tags, oldest first. Returns the display `tag` plus its `source` so the
 * profile can render chips and future features can tell an imported (`linkedin`) tag
 * from a manual one. Returns [] on a null DB / unknown person.
 */
export async function getTags(personId: string): Promise<PersonTag[]> {
  if (!db) return [];
  return db
    .select({ tag: schema.personTags.tag, source: schema.personTags.source })
    .from(schema.personTags)
    .where(eq(schema.personTags.personId, personId))
    .orderBy(schema.personTags.createdAt)
    .all();
}

/**
 * Add one or more free-form tags to a person, UNION + dedupe (case-insensitive): a tag
 * whose normalized key is already present is NEVER duplicated (deterministic
 * {@link personTagId} + `onConflictDoNothing`). Blank tags are skipped, and an empty /
 * all-blank list is a no-op (no write, no version bump). Duplicates WITHIN the same call
 * collapse too. `source` records provenance ('linkedin' for the import, undefined/null for a
 * manual add). Returns the rows that were newly added (skipped duplicates are omitted).
 * No-op (returns []) on a null DB.
 */
export async function addTags(
  personId: string,
  tags: string[],
  source?: string | null,
): Promise<PersonTag[]> {
  if (!db) return [];
  const src = source?.trim() ? source.trim() : null;
  const now = Date.now();
  const added: PersonTag[] = [];
  const seen = new Set<string>();
  for (const raw of tags ?? []) {
    const tag = typeof raw === 'string' ? raw.trim() : '';
    if (!tag) continue;
    const normalizedKey = normalizeTagKey(tag);
    if (!normalizedKey || seen.has(normalizedKey)) continue;
    seen.add(normalizedKey);
    const id = personTagId(personId, normalizedKey);
    const result = db
      .insert(schema.personTags)
      .values({ id, personId, tag, normalizedKey, source: src, createdAt: now })
      .onConflictDoNothing()
      .run();
    // `changes === 0` means the deterministic id already existed → skipped as a duplicate.
    if (result.changes > 0) added.push({ tag, source: src });
  }
  if (added.length > 0) bumpVersion();
  return added;
}

/**
 * Remove a single tag from a person, matched case-insensitively by its normalized key via
 * the deterministic {@link personTagId}. No-op on a null DB, a blank tag, or a tag the
 * person doesn't have. Bumps the reactive store only when a row was actually deleted.
 */
export async function removeTag(personId: string, tag: string): Promise<void> {
  if (!db) return;
  const normalizedKey = normalizeTagKey(tag ?? '');
  if (!normalizedKey) return;
  const id = personTagId(personId, normalizedKey);
  const result = db.delete(schema.personTags).where(eq(schema.personTags.id, id)).run();
  if (result.changes > 0) bumpVersion();
}

/**
 * Provenance label for a MANUAL "lives in <place>" tag (the "Group all as
 * <place>" action). Location grouping is NON-DESTRUCTIVE: it never touches a
 * person's closeness circle — it just stamps them with a `source:'location'` tag
 * whose display value is the place, so the desktop Where "Friends here" rail can
 * gather everyone who lives somewhere without moving anyone between rings. This
 * legacy `'location'` value sits at MANUAL authority in the home-location ladder
 * (see {@link LOCATION_SOURCE}); LinkedIn scans and meeting-city guesses carry
 * their own distinct sources.
 */
export const LOCATION_TAG_SOURCE = LOCATION_SOURCE.manualGroup;

/**
 * Every home-location person tag in ONE query — `{ personId, value, source }`
 * where `value` is the display place text and `source` is its provenance (one of
 * {@link LOCATION_TAG_SOURCES}: legacy `'location'` manual group, `'linkedin'`,
 * or the low-confidence `'meeting-guess'`). The desktop "Friends here" rail
 * matches these against the focused place — and uses `source` to mark a guessed
 * city as approximate — so this deliberately avoids a per-person `getTags` loop
 * (there are thousands of people). Returns [] on a null DB.
 */
export async function listLocationTags(): Promise<
  { personId: string; value: string; source: string | null }[]
> {
  if (!db) return [];
  return db
    .select({
      personId: schema.personTags.personId,
      value: schema.personTags.tag,
      source: schema.personTags.source,
    })
    .from(schema.personTags)
    .where(inArray(schema.personTags.source, [...LOCATION_TAG_SOURCES]))
    .all();
}

/**
 * Delete a person's LOW-authority home-location tags — the meeting-city guess AND
 * a LinkedIn city scan — leaving any manual `'location'` group tag untouched.
 * Called when an AUTHORITATIVE address (manual / website / addressbook) lands on
 * the person, so a superseded guess/scan can't keep placing them in a stale city.
 * Returns the number of rows removed; NEVER bumps on its own (callers coalesce).
 */
function clearGuessAndLinkedinTags(personId: string): number {
  if (!db) return 0;
  const result = db
    .delete(schema.personTags)
    .where(
      and(
        eq(schema.personTags.personId, personId),
        inArray(schema.personTags.source, [LOCATION_SOURCE.meetingGuess, LOCATION_SOURCE.linkedin]),
      ),
    )
    .run();
  return result.changes;
}

/**
 * The personIds that hold a NON-guess home-location tag (manual `'location'`
 * group or a `'linkedin'` scan) — the "already has a city" set the meeting-guess
 * enrichment treats as ineligible. Excludes `'meeting-guess'` deliberately, so a
 * stale guess can be refreshed. Returns an empty set on a null DB.
 */
export async function listAuthoritativeLocationTagPersonIds(): Promise<Set<string>> {
  const out = new Set<string>();
  if (!db) return out;
  const rows = db
    .select({ personId: schema.personTags.personId })
    .from(schema.personTags)
    .where(
      inArray(schema.personTags.source, [LOCATION_SOURCE.manualGroup, LOCATION_SOURCE.linkedin]),
    )
    .all();
  for (const row of rows) out.add(row.personId);
  return out;
}

/**
 * Write low-confidence meeting-city GUESS tags (`source:'meeting-guess'`). For
 * each guess, re-checks eligibility under the write lock — the friend must still
 * have NO home (no mailing address, no manual/linkedin location tag) — so a race
 * with an authoritative write can never let a guess win. Idempotent + refreshing:
 * a friend's PRIOR guess for a different city is removed first, so a moved friend
 * whose most-recent meeting city changed gets the new city (deterministic
 * {@link personTagId}). All writes run in ONE {@link runBatched}. Returns the
 * personIds that newly received (or had refreshed) a guess. No-op on a null DB.
 */
export async function writeMeetingGuesses(guesses: readonly MeetingGuess[]): Promise<string[]> {
  if (!db || guesses.length === 0) return [];
  const database = db;
  const now = Date.now();
  const changed: string[] = [];
  runBatched(() => {
    for (const { personId, city } of guesses) {
      const tag = (city ?? '').trim();
      if (!personId || !tag) continue;
      const normalizedKey = normalizeTagKey(tag);
      if (!normalizedKey) continue;

      // Eligibility gate (re-checked here to close write races): skip if the
      // friend already has a mailing address or a non-guess location tag.
      const person = database
        .select({ mailingAddress: schema.people.mailingAddress })
        .from(schema.people)
        .where(eq(schema.people.id, personId))
        .get();
      if (!person || (person.mailingAddress ?? '').trim()) continue;
      const authoritative = database
        .select({ id: schema.personTags.id })
        .from(schema.personTags)
        .where(
          and(
            eq(schema.personTags.personId, personId),
            inArray(schema.personTags.source, [
              LOCATION_SOURCE.manualGroup,
              LOCATION_SOURCE.linkedin,
            ]),
          ),
        )
        .get();
      if (authoritative) continue;

      const targetId = personTagId(personId, normalizedKey);
      // Remove any prior meeting-guess for a DIFFERENT city so the guess tracks
      // the friend's most-recent meeting rather than accreting stale cities.
      const removed = database
        .delete(schema.personTags)
        .where(
          and(
            eq(schema.personTags.personId, personId),
            eq(schema.personTags.source, LOCATION_SOURCE.meetingGuess),
            ne(schema.personTags.id, targetId),
          ),
        )
        .run();
      const inserted = database
        .insert(schema.personTags)
        .values({
          id: targetId,
          personId,
          tag,
          normalizedKey,
          source: LOCATION_SOURCE.meetingGuess,
          createdAt: now,
        })
        .onConflictDoNothing()
        .run();
      if (inserted.changes > 0 || removed.changes > 0) {
        changed.push(personId);
        bumpVersion();
      }
    }
  });
  return changed;
}

/**
 * Stamp a `source:'location'` tag (value = `place`) onto MANY people at once — the
 * "Group all as <place>" action. NON-DESTRUCTIVE: it only inserts tag rows, never
 * calls `setCircle` or moves anyone between closeness rings. Idempotent and
 * sync-safe: it reuses the SAME deterministic {@link personTagId} + normalized key
 * as {@link addTags} (`onConflictDoNothing`), so re-applying the same place to
 * someone who already has it is a no-op and a device-sync union dedupes cleanly.
 * Every insert runs inside a single {@link runBatched}, so the whole group is ONE
 * reactive bump rather than one per person. Returns the personIds that NEWLY got
 * the tag (skipping duplicates) so the caller can offer a precise Undo. No-op
 * (returns []) on a null DB or a blank place.
 */
export async function addLocationTagToPeople(
  personIds: readonly string[],
  place: string,
): Promise<string[]> {
  if (!db) return [];
  const tag = place.trim();
  if (!tag) return [];
  const normalizedKey = normalizeTagKey(tag);
  if (!normalizedKey) return [];
  const now = Date.now();
  const changed: string[] = [];
  const seen = new Set<string>();
  runBatched(() => {
    for (const personId of personIds) {
      if (seen.has(personId)) continue;
      seen.add(personId);
      const id = personTagId(personId, normalizedKey);
      const result = db!
        .insert(schema.personTags)
        .values({ id, personId, tag, normalizedKey, source: LOCATION_TAG_SOURCE, createdAt: now })
        .onConflictDoNothing()
        .run();
      // `changes === 0` ⇒ the deterministic id already existed → already grouped.
      if (result.changes > 0) {
        changed.push(personId);
        bumpVersion(); // coalesced by runBatched into one emit.
      }
    }
  });
  return changed;
}

/**
 * Reverse {@link addLocationTagToPeople} for a specific set of people — the Undo
 * behind the "Group all as <place>" toast. Removes ONLY the `place` tag from the
 * given personIds (matched case-insensitively by the deterministic id), so a
 * person's pre-existing location tags are untouched. One coalesced bump; no-op on
 * a null DB or blank place.
 */
export async function removeLocationTagFromPeople(
  personIds: readonly string[],
  place: string,
): Promise<void> {
  if (!db) return;
  const normalizedKey = normalizeTagKey(place ?? '');
  if (!normalizedKey) return;
  runBatched(() => {
    for (const personId of personIds) {
      const id = personTagId(personId, normalizedKey);
      const result = db!.delete(schema.personTags).where(eq(schema.personTags.id, id)).run();
      if (result.changes > 0) bumpVersion();
    }
  });
}

// ─── Group circles (local-only, multi-membership) ──────────────────────────────
//
// A group circle is a named, durable, DEVICE-LOCAL grouping (e.g. "Vancouver")
// that friends JOIN in addition to their closeness ring — see the `groupCircles`
// / `groupCircleMembers` schema docs. Nothing here ever reads or writes
// `people.circle`, so membership coexists with the closeness rings and a removal
// only leaves the group. The `source:'location'` tag (rail matching) is written
// separately by {@link addLocationTagToPeople}; these two artifacts are
// independent.

/**
 * Deterministic {@link groupCircles} id from a normalized name so "Group all as
 * Vancouver" is create-or-find (re-running resolves the SAME group row). Mirrors
 * {@link personTagId}'s deterministic-id convention.
 */
export function groupCircleId(normalizedKey: string): string {
  return `gc_${normalizedKey}`;
}

/**
 * Deterministic {@link groupCircleMembers} id — `<groupId>:<personId>` — so a
 * re-add is idempotent (`onConflictDoNothing`) and a remove is one exact delete.
 */
export function groupMemberId(groupId: string, personId: string): string {
  return `${groupId}:${personId}`;
}

/** Every group circle, oldest first. Returns [] on a null DB. */
export async function listGroupCircles(): Promise<GroupCircleRow[]> {
  if (!db) return [];
  return db.select().from(schema.groupCircles).orderBy(schema.groupCircles.createdAt).all();
}

/** Every group-circle membership row (all groups). Returns [] on a null DB. */
export async function listGroupCircleMembers(): Promise<GroupCircleMemberRow[]> {
  if (!db) return [];
  return db.select().from(schema.groupCircleMembers).all();
}

/**
 * Create-or-find the group circle named `name` (dedupe by normalized key via the
 * deterministic {@link groupCircleId}), then add every `personId` to it as a
 * membership that does NOT touch their closeness ring. Idempotent + safe to run
 * repeatedly: people already in the group are skipped (`onConflictDoNothing`), so
 * re-running as more friends are enriched only adds the new ones. All writes run
 * in ONE {@link runBatched} (a single reactive bump). Returns the resolved group
 * plus the personIds NEWLY added (skipping those already in it). No-op (returns
 * null) on a null DB or a blank name.
 */
export async function groupPeopleAs(
  name: string,
  personIds: readonly string[],
): Promise<{ group: GroupCircleRow; added: string[] } | null> {
  if (!db) return null;
  const displayName = name.trim();
  if (!displayName) return null;
  const normalizedKey = normalizeTagKey(displayName);
  if (!normalizedKey) return null;
  const id = groupCircleId(normalizedKey);
  const now = Date.now();
  const added: string[] = [];
  const seen = new Set<string>();
  const group = runBatched<GroupCircleRow>(() => {
    db!
      .insert(schema.groupCircles)
      .values({ id, name: displayName, normalizedKey, createdAt: now, updatedAt: now })
      .onConflictDoNothing()
      .run();
    for (const personId of personIds) {
      if (!personId || seen.has(personId)) continue;
      seen.add(personId);
      const memberId = groupMemberId(id, personId);
      const result = db!
        .insert(schema.groupCircleMembers)
        .values({ id: memberId, groupId: id, personId, createdAt: now })
        .onConflictDoNothing()
        .run();
      if (result.changes > 0) {
        added.push(personId);
        bumpVersion(); // coalesced by runBatched into one emit.
      }
    }
    // Reflect the latest membership change on the group row (touch even on a
    // create-or-find so a re-group re-stamps recency); bump once for the group row.
    db!
      .update(schema.groupCircles)
      .set({ updatedAt: now })
      .where(eq(schema.groupCircles.id, id))
      .run();
    bumpVersion();
    return db!.select().from(schema.groupCircles).where(eq(schema.groupCircles.id, id)).get()!;
  });
  return { group, added };
}

/**
 * Remove ONE person from a group circle — the "drag a member out of the group
 * column" action. Deletes only the membership row (matched by the deterministic
 * {@link groupMemberId}); it NEVER touches `people.circle`, so the person keeps
 * their closeness ring and simply leaves the group. Bumps only when a row was
 * actually deleted. No-op on a null DB.
 */
export async function removePersonFromGroupCircle(
  groupId: string,
  personId: string,
): Promise<void> {
  if (!db) return;
  const memberId = groupMemberId(groupId, personId);
  const result = db
    .delete(schema.groupCircleMembers)
    .where(eq(schema.groupCircleMembers.id, memberId))
    .run();
  if (result.changes > 0) bumpVersion();
}

/**
 * Rename a group circle — the "Rename" action on the group column's header kebab.
 * Updates only the DISPLAY `name` (and the `updatedAt` recency stamp); the row id
 * and `normalizedKey` stay put so existing membership rows (keyed by `<groupId>:
 * <personId>`) are untouched. Because the deterministic dedupe id in
 * {@link groupPeopleAs} is derived from the NAME, a later "Group all as <newName>"
 * still create-or-finds by the new name — an intentional, minor edge on rename.
 * Bumps only when a row actually changed. No-op on a null DB or a blank name.
 */
export async function renameGroupCircle(groupId: string, name: string): Promise<void> {
  if (!db) return;
  const displayName = name.trim();
  if (!displayName) return;
  const result = db
    .update(schema.groupCircles)
    .set({ name: displayName, updatedAt: Date.now() })
    .where(eq(schema.groupCircles.id, groupId))
    .run();
  if (result.changes > 0) bumpVersion();
}

/**
 * Delete a group circle entirely — the "Delete" action on the group column's
 * header kebab (the only way to remove a Where-created group). Removes ALL of the
 * group's membership rows and then the group row itself in ONE {@link runBatched}
 * (a single reactive bump), so the column disappears from every subscriber at
 * once. It NEVER touches `people.circle`: members keep their closeness ring and
 * simply lose the grouping. No-op on a null DB.
 */
export async function deleteGroupCircle(groupId: string): Promise<void> {
  if (!db) return;
  runBatched(() => {
    db!
      .delete(schema.groupCircleMembers)
      .where(eq(schema.groupCircleMembers.groupId, groupId))
      .run();
    db!.delete(schema.groupCircles).where(eq(schema.groupCircles.id, groupId)).run();
    bumpVersion();
  });
}

/**
 * Resolve the visible person a shared / imported contact ended up as, so the
 * caller can open their detail after an import. Matches in strong-identity
 * order — exact id, then email, then phone key — so a contact that the identity
 * merge (`recomputeAllScores`) folded into an existing person routes to the
 * surviving row rather than a now-deleted import id. Permanently-removed
 * (`hidden`) people are never returned, so a re-shared suppressed contact
 * resolves to nothing and we don't resurface them. Read-only; null-db safe.
 */
export async function findPersonIdByContact(parts: {
  id?: string;
  phone?: string | null;
  email?: string | null;
  /** Stable source identity (macOS Contacts ZUNIQUEID) — matched FIRST, before phone/email. */
  contactsId?: string | null;
}): Promise<string | undefined> {
  if (!db) return undefined;
  const rows = db
    .select({ id: schema.people.id, phone: schema.people.phone, email: schema.people.email })
    .from(schema.people)
    .where(eq(schema.people.hidden, 0))
    .all();

  // Stable source identity wins over everything: an idempotent re-import resolves
  // to the SAME person even after the user edited a phone/email/name in Dunbar,
  // which is exactly what stops the edit-then-reimport duplicate.
  const cidKey = contactsIdKey(parts.contactsId);
  if (cidKey) {
    const visibleIds = new Set(rows.map((r) => r.id));
    const owner = personIdByContactsId(cidKey);
    if (owner && visibleIds.has(owner)) return owner;
  }
  if (parts.id) {
    const byId = rows.find((r) => r.id === parts.id);
    if (byId) return byId.id;
  }
  const email = normalizeEmail(parts.email);
  if (email) {
    const byEmail = rows.find((r) => r.email?.trim().toLowerCase() === email);
    if (byEmail) return byEmail.id;
  }
  const pk = phoneKey(parts.phone ?? '');
  if (pk) {
    const byPhone = rows.find((r) => phoneKey(r.phone ?? '') === pk);
    if (byPhone) return byPhone.id;
  }
  // Fall back to ALL contact points: a friend's SECOND number/email (stored only
  // in contact_points, not on the person row) still resolves to them. Restricted
  // to the visible rows above so a suppressed person is never resurfaced.
  const incoming = new Set(
    [email ? `email:${email}` : null, pk ? `phone:${pk}` : null].filter((k): k is string => !!k),
  );
  if (incoming.size > 0) {
    const visibleIds = new Set(rows.map((r) => r.id));
    const pointKeys = loadContactPointKeys();
    for (const [personId, keys] of pointKeys) {
      if (!visibleIds.has(personId)) continue;
      for (const k of incoming) {
        if (keys.has(k)) return personId;
      }
    }
  }
  return undefined;
}

// --- Hide / permanent removal + re-import suppression ---------------------

type IdentityParts = {
  phone?: string | null;
  email?: string | null;
  name?: string | null;
  /**
   * Origin label of the person/import row (e.g. `people.source` or the import's
   * social source). Drives the SOURCE-SCOPED composite `namesrc:` key for
   * name-keyed social sources (Instagram / Messenger / Facebook) that carry no
   * phone/email, so a deleted name-only person can still be re-hidden on
   * re-import. Ignored for phone/email-bearing sources.
   */
  source?: string | null;
};

/**
 * Name-keyed social sources: Meta archives (Instagram DMs, Messenger DMs, the
 * Facebook friends list) identify a person ONLY by display name — the archive
 * carries no phone, email, or stable username/handle (see `meta-import.ts` /
 * `dunbar-helper/src/sources/metaArchive.js`). For these, the ONLY re-import
 * key we can form is a source-scoped composite of the normalized name. WhatsApp
 * is deliberately excluded: it is phone-keyed, so its strong key already applies.
 */
const NAME_KEYED_SOURCES: ReadonlySet<string> = new Set(['instagram', 'messenger', 'facebook']);

/**
 * The source-scoped composite suppression key for a name-keyed social person, or
 * `null` when it doesn't apply (no name, or a non-name-keyed source). Format:
 * `namesrc:<normalized full name>@<source>`. This is intentionally NOT a strong
 * key — it re-hides only a person re-imported with the SAME name AND SAME source,
 * a far narrower collision surface than a bare shared name (which is never
 * auto-re-hidden). Two DIFFERENT same-name people on the same platform is the
 * residual collision — rare in a personal graph, and documented as the tradeoff
 * for name-only archives that expose no more stable identifier.
 */
export function compositeSuppressionKey(parts: IdentityParts): string | null {
  const source = parts.source?.trim().toLowerCase();
  if (!source || !NAME_KEYED_SOURCES.has(source)) return null;
  const name = normalizeFullName(parts.name ?? '');
  if (!name) return null;
  return `namesrc:${name}@${source}`;
}

/**
 * Stable identity keys for a person, used to suppress them on re-import.
 * Namespaced by kind so a phone can never collide with an email or a name:
 *  - `phone:<phoneKey>`  — last-10-digits match, robust to country codes
 *  - `email:<lowercased/trimmed>`
 *  - `name:<normalized full name>` — only for a real first+last name, since a
 *    lone first name would wrongly suppress unrelated people who share it.
 *  - `namesrc:<normalized name>@<source>` — source-scoped composite, ONLY for
 *    name-keyed social sources (Instagram / Messenger / Facebook) that carry no
 *    strong key. See {@link compositeSuppressionKey}.
 */
export function identityKeys(parts: IdentityParts): string[] {
  const keys: string[] = [];
  const pk = phoneKey(parts.phone ?? '');
  if (pk) keys.push(`phone:${pk}`);
  const email = parts.email?.trim().toLowerCase();
  if (email) keys.push(`email:${email}`);
  const name = normalizeFullName(parts.name ?? '');
  if (name.includes(' ')) keys.push(`name:${name}`);
  const composite = compositeSuppressionKey(parts);
  if (composite) keys.push(composite);
  return keys;
}

/**
 * Keys the import re-hide sites may auto-hide a newly re-created row on: STRONG
 * keys (phone / email) always, PLUS the source-scoped `namesrc:` composite for
 * name-keyed social sources (which have no strong key at all). A bare shared
 * `name:` is deliberately excluded — names are not unique, so re-hiding on a
 * plain name match would collaterally hide a DIFFERENT person the user kept.
 */
export function importSuppressionKeys(parts: IdentityParts): string[] {
  return identityKeys(parts).filter((k) => !k.startsWith('name:'));
}

/** Load every suppressed identity key into a Set for fast bulk membership checks. */
function suppressedKeySet(): Set<string> {
  if (!db) return new Set();
  return new Set(db.select().from(schema.suppressedIdentities).all().map((r) => r.key));
}

/**
 * Each suppressed identity key mapped to WHY it was suppressed — `'delete'` (a
 * user removal) or `'merge'` (absorbed into a survivor). Only `listRemovedPeople`
 * needs the reason (to keep merged-away people off the Recently deleted list), so
 * the hot re-import path keeps using the cheaper {@link suppressedKeySet}.
 */
function suppressedReasonMap(): Map<string, 'delete' | 'merge'> {
  if (!db) return new Map();
  return new Map(
    db
      .select({ key: schema.suppressedIdentities.key, reason: schema.suppressedIdentities.reason })
      .from(schema.suppressedIdentities)
      .all()
      .map((r) => [r.key, r.reason]),
  );
}

/**
 * True when a re-import-safe key (phone/email, or the name-keyed `namesrc:`
 * composite) derived from `parts` is in the suppressed `set`. Used by the import
 * re-hide sites to fold a genuinely-new re-creation of a permanently-removed /
 * merged-away identity back out of view. Ignores bare name-only matches so kept
 * same-name records with a different strong key stay visible.
 */
export function anyImportKeySuppressed(set: Set<string>, parts: IdentityParts): boolean {
  if (set.size === 0) return false;
  return importSuppressionKeys(parts).some((k) => set.has(k));
}

/** True when any of the given identity keys was permanently removed by the user. */
export function isSuppressed(keys: string[]): boolean {
  if (!db || keys.length === 0) return false;
  const set = suppressedKeySet();
  return keys.some((k) => set.has(k));
}

/**
 * The soft-deleted (`hidden`) person behind a strong identity from `parts`, or
 * undefined. Email first, then the last-10-digit phone key — the same
 * strong-identity order `findPersonIdByContact` uses, run over exactly the hidden
 * rows that function deliberately skips. Phone comparison goes through
 * `phoneKey` in JS because the stored value is E.164 while an incoming one may be
 * any local format, so a SQL equality would miss `+16045551234` vs
 * `(604) 555-1234`. NEVER matches on name alone: names aren't unique, and
 * resurrecting the wrong person is worse than leaving a duplicate.
 */
function findHiddenPersonByIdentity(
  parts: IdentityParts,
): { id: string; name: string } | undefined {
  if (!db) return undefined;
  const rows = db
    .select({
      id: schema.people.id,
      name: schema.people.name,
      phone: schema.people.phone,
      email: schema.people.email,
    })
    .from(schema.people)
    .where(eq(schema.people.hidden, 1))
    .all();

  const email = normalizeEmail(parts.email);
  if (email) {
    const byEmail = rows.find((r) => r.email?.trim().toLowerCase() === email);
    if (byEmail) return { id: byEmail.id, name: byEmail.name };
  }
  const pk = phoneKey(parts.phone ?? '');
  if (pk) {
    const byPhone = rows.find((r) => phoneKey(r.phone ?? '') === pk);
    if (byPhone) return { id: byPhone.id, name: byPhone.name };
  }
  // Also match a hidden person by ANY of their contact points — a second number
  // the user removed should still be recognised on an explicit re-add so their
  // history reconnects instead of stranding behind a fresh duplicate.
  const incoming = new Set(
    [email ? `email:${email}` : null, pk ? `phone:${pk}` : null].filter((k): k is string => !!k),
  );
  if (incoming.size > 0) {
    const byId = new Map(rows.map((r) => [r.id, r] as const));
    const pointKeys = loadContactPointKeys();
    for (const [personId, keys] of pointKeys) {
      const row = byId.get(personId);
      if (!row) continue;
      for (const k of incoming) {
        if (keys.has(k)) return { id: row.id, name: row.name };
      }
    }
  }
  return undefined;
}

/**
 * The columns every deliberate "bring them back" writes, shared by all three
 * routes — undo, Settings ▸ Recently removed ▸ Restore, and an explicit re-add
 * naming the person.
 *
 * Factored out precisely so they cannot drift. `restoredAt` is what lets the
 * device-sync merge rank a restore against the deletion it reverses; a route
 * that set `hidden = 0` and forgot the stamp would look correct on the device
 * and then be silently reverted by the peer's stale `hidden = 1` on the next
 * sync — the failure mode this column exists to close.
 */
function unhideFields(now: number): { hidden: number; hiddenAt: null; restoredAt: number } {
  return { hidden: 0, hiddenAt: null, restoredAt: now };
}

/**
 * What an explicit add had to undo to go through:
 *  - `restoredPersonId` / `restoredName` — the previously-deleted person this add
 *    brought back, when one was found. Deletion is a SOFT delete (`hidden = 1`),
 *    so their touchpoints, notes, circle, birthday and address all survive —
 *    un-hiding reconnects the whole history instead of stranding it behind a new,
 *    empty duplicate. Undefined when nothing was restored.
 *  - `clearedKeys` — the `suppressed_identities` keys actually removed.
 */
export type ExplicitAddOutcome = {
  restoredPersonId?: string;
  restoredName?: string;
  clearedKeys: string[];
};

/**
 * Make room for an add the user performed DELIBERATELY, naming one specific
 * person (the contact picker, the manual form, a card they shared in).
 *
 * An explicit user action beats a tombstone; an automated import respects it.
 * Deleting someone means "don't bring them back on your own", not "refuse me
 * when I ask for them by name" — so this
 *  1. deletes the suppression keys that would otherwise make `bulkAddPeople`
 *     re-hide the row it just inserted (and re-hide them again on every later
 *     address-book sync), and
 *  2. un-hides the soft-deleted person behind the same strong identity, restoring
 *     their surviving history.
 *
 * Which keys go is {@link selectRestorableSuppressionKeys}'s call — the same
 * policy the Recently-removed restore uses, because both are the user naming one
 * person and asking for them back. Strong keys (`phone:` / `email:` / `namesrc:`)
 * always; the bare `name:` key only when no OTHER still-hidden person claims it.
 *
 * That bare-name half is not academic. The import re-hide sites ignore bare names
 * (see {@link importSuppressionKeys}), but the device-sync merge does NOT — it
 * re-hides on the full {@link identityKeys} set. Clearing only the strong keys
 * therefore produced a restore that looked fine on the device and was silently
 * reverted by the next "Sync devices" run, on BOTH devices. Guarding on other
 * hidden claimants buys that durability without un-suppressing a genuinely
 * different same-name person the user also deleted.
 *
 * The BULK import paths must NOT call this: honouring suppressions is the entire
 * reason they exist. Null-db safe; no-ops when there is no tombstone and nobody
 * to restore.
 */
export async function clearSuppressionForExplicitAdd(
  parts: IdentityParts,
): Promise<ExplicitAddOutcome> {
  if (!db) return { clearedKeys: [] };
  const database = db;
  const keys = identityKeys(parts);
  if (keys.length === 0) return { clearedKeys: [] };

  const restored = findHiddenPersonByIdentity(parts);

  // Identity keys still claimed by someone ELSE who stays hidden — the only
  // reason to leave a bare `name:` tombstone in place. The person this add is
  // bringing back (when there is one) is excluded: their own keys must not veto
  // their own restore.
  const otherHidden = database
    .select({
      id: schema.people.id,
      name: schema.people.name,
      phone: schema.people.phone,
      email: schema.people.email,
      source: schema.people.source,
    })
    .from(schema.people)
    .where(eq(schema.people.hidden, 1))
    .all()
    .filter((other) => other.id !== restored?.id);
  const otherHiddenKeys = new Set(otherHidden.flatMap((other) => identityKeys(other)));
  const clearable = selectRestorableSuppressionKeys(keys, otherHiddenKeys);

  const clearedKeys =
    clearable.length > 0
      ? database
          .select({ key: schema.suppressedIdentities.key })
          .from(schema.suppressedIdentities)
          .where(inArray(schema.suppressedIdentities.key, clearable))
          .all()
          .map((r) => r.key)
      : [];

  if (clearedKeys.length === 0 && !restored) return { clearedKeys: [] };

  runBatched(() => {
    if (clearedKeys.length > 0) {
      database
        .delete(schema.suppressedIdentities)
        .where(inArray(schema.suppressedIdentities.key, clearedKeys))
        .run();
    }
    if (restored) {
      database
        .update(schema.people)
        .set(unhideFields(Date.now()))
        .where(eq(schema.people.id, restored.id))
        .run();
    }
    bumpVersion();
  });

  return { restoredPersonId: restored?.id, restoredName: restored?.name, clearedKeys };
}

/**
 * The suppression keys a hide/merge would NEWLY insert: the given identity keys
 * minus any already present in the suppressed set, de-duplicated in order. Pure
 * so the "only remove what this action added" undo math is unit-testable without
 * a database — mirrors the diff `mergePeopleTx` does inside its transaction.
 */
export function newSuppressionKeys(keys: string[], existing: Set<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    if (existing.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/**
 * Everything needed to reverse a single `hideContactWithUndo`, captured BEFORE it
 * mutates anything (mirrors `MergeUndo`):
 *  - `personId`            — the hidden person.
 *  - `addedSuppressionKeys` — only the `suppressed_identities` keys THIS call
 *                    inserted (keys not already present), so undo deletes exactly
 *                    those and never a pre-existing key.
 *  - `wasHidden`           — whether the row was ALREADY hidden, so undo only
 *                    un-hides someone this action actually hid.
 */
export type HideUndo = { personId: string; addedSuppressionKeys: string[]; wasHidden: boolean };

/**
 * Permanently remove a person: hide them from every list AND remember their
 * identity keys so the same person never resurfaces if re-imported from any
 * source (contacts / calendar / spreadsheet / messages). Nothing is destroyed —
 * only `hidden` flips, so a restore brings the whole history back.
 *
 * Captures a snapshot `undoHide` can use to fully reverse it: only the
 * suppression keys this call newly inserts and whether the person was already
 * hidden, so undo removes exactly those keys and only un-hides someone this
 * action hid. Returns undefined when there's no such person (or no db).
 */
export async function hideContactWithUndo(id: string): Promise<HideUndo | undefined> {
  if (!db) return undefined;
  const database = db;
  const row = database.select().from(schema.people).where(eq(schema.people.id, id)).get();
  if (!row) return undefined;
  const now = Date.now();
  const wasHidden = row.hidden === 1;

  // Figure out (in one `IN (...)` query) which identity keys already exist so we
  // record EXACTLY the keys this call adds — undo deletes only those.
  const keys = identityKeys(row);
  const existing =
    keys.length > 0
      ? new Set(
          database
            .select({ key: schema.suppressedIdentities.key })
            .from(schema.suppressedIdentities)
            .where(inArray(schema.suppressedIdentities.key, keys))
            .all()
            .map((r) => r.key),
        )
      : new Set<string>();
  const addedSuppressionKeys = newSuppressionKeys(keys, existing);

  database
    .update(schema.people)
    .set({ hidden: 1, hiddenAt: now })
    .where(eq(schema.people.id, id))
    .run();

  for (const key of addedSuppressionKeys) {
    const kind = key.slice(0, key.indexOf(':')) as 'phone' | 'email' | 'name' | 'namesrc';
    database
      .insert(schema.suppressedIdentities)
      // An explicit user DELETE: `reason: 'delete'` (also the column default) so
      // this person stays listed in Settings ▸ Recently deleted and restorable —
      // the counterpart to the `'merge'` reason `mergePeopleTx` writes.
      .values({ key, kind, createdAt: now, reason: 'delete' })
      .onConflictDoNothing()
      .run();
  }
  bumpVersion();

  const undo: HideUndo = { personId: id, addedSuppressionKeys, wasHidden };
  // Log a durable, reversible History entry (best-effort; never blocks the delete).
  void recordUndoableAction({ kind: 'delete', payload: undo }, `Removed ${(row.name || 'a contact').trim()}`);

  return undo;
}

/**
 * Reverse a hide captured by `hideContactWithUndo`, in ONE transaction:
 *  1. Un-hide the person ONLY if this action hid them (`!wasHidden`) — a contact
 *     that was already hidden stays hidden.
 *  2. Delete exactly the suppression keys this action added (never a pre-existing
 *     key), so a genuinely-new re-import wouldn't be permanently suppressed.
 * Then bump reactive stores. Guards a null db/expoDb like its siblings.
 */
export async function undoHide(undo: HideUndo): Promise<void> {
  if (!db || !expoDb) return;
  const database = db;
  const edb = expoDb;

  runBatched(() => {
    edb.withTransactionSync(() => {
      if (!undo.wasHidden) {
        database
          .update(schema.people)
          .set(unhideFields(Date.now()))
          .where(eq(schema.people.id, undo.personId))
          .run();
      }
      for (const key of undo.addedSuppressionKeys) {
        database
          .delete(schema.suppressedIdentities)
          .where(eq(schema.suppressedIdentities.key, key))
          .run();
      }
    });

    bumpVersion();
  });
}

// --- Recently removed (restore a soft-deleted person) ---------------------

/**
 * One soft-deleted person as Settings ▸ Recently removed renders them. Deletion
 * keeps everything (see `hideContactWithUndo` — it only flips `hidden`), so the counts
 * here describe what a restore would bring BACK, letting the user make an
 * informed choice instead of restoring blind.
 */
export type RemovedPerson = {
  id: string;
  name: string;
  initials: string;
  circle: CircleKey;
  photoUri: string | null;
  /** Epoch ms this person was hidden, or null for rows hidden before we stamped it. */
  hiddenAt: number | null;
  /** Epoch ms of their last REAL contact, or null when their anchor is a placeholder import stamp. */
  lastContactAt: number | null;
  /** How many touchpoints come back with them. */
  touchpointCount: number;
  /** Whether a saved note comes back with them. */
  hasNote: boolean;
  /** Whether a birthday comes back with them. */
  hasBirthday: boolean;
  /**
   * Which of their identity kinds currently carry a re-import tombstone. Shown on
   * the row so a user can SEE that e.g. their phone number is blocked — the
   * visible half of the recycled-phone-number problem, where a tombstone written
   * for one person catches a different, unrelated holder of the same number.
   */
  blockedBy: ('phone' | 'email' | 'name' | 'namesrc')[];
};

/** The tombstone kind a namespaced suppression key belongs to. */
function suppressionKind(key: string): 'phone' | 'email' | 'name' | 'namesrc' {
  return key.slice(0, key.indexOf(':')) as 'phone' | 'email' | 'name' | 'namesrc';
}

/**
 * Which of a person's tombstones an explicit "bring them back" may delete, given
 * the identity keys every OTHER still-hidden person holds. Shared by both routes
 * back from a deletion — {@link restoreRemovedPerson} and
 * {@link clearSuppressionForExplicitAdd} — so the two can't drift apart and leave
 * one of them non-durable.
 *
 * Two different rules, because the two key classes carry different risk:
 *
 *  - STRONG keys (`phone:` / `email:` / `namesrc:`) are always cleared. These are
 *    the keys the import re-hide sites consult (`anyImportKeySuppressed`), so
 *    leaving one behind would let the very next contacts sync re-hide the person
 *    the user just restored — a restore that silently evaporates is worse than no
 *    restore. Clearing them is also the fix for the recycled-phone-number case:
 *    the tombstone stops catching an unrelated holder of the same number. It
 *    un-hides nobody else — the original owner's row keeps `hidden = 1`.
 *
 *  - The bare `name:` key is cleared ONLY when no other still-hidden person
 *    shares it. Names aren't unique, which is exactly why `importSuppressionKeys`
 *    excludes them; but the device-sync merge (`mergeSnapshots` in `db-merge.ts`)
 *    DOES re-hide on a bare name match, so keeping the key would make a restore
 *    non-durable across a Sync devices run. Guarding on other hidden claimants
 *    gets durability without un-suppressing a genuinely different same-name
 *    person the user also deleted.
 *
 * Pure, so both rules are unit-testable without a database.
 */
export function selectRestorableSuppressionKeys(
  keys: string[],
  otherHiddenKeys: ReadonlySet<string>,
): string[] {
  return keys.filter((key) => !(suppressionKind(key) === 'name' && otherHiddenKeys.has(key)));
}

/**
 * How many people are soft-deleted right now. A single `COUNT(*)`, so the
 * Settings ▸ Recently removed badge never pays for the full row + touchpoint +
 * tombstone scan `listRemovedPeople` does.
 */
/**
 * What {@link countRemovedPeople} reads. Only `people` — and only its `hidden` column, which no
 * circle-only write touches, so the gate's circle-move allowance is sound here for the same reason it is
 * for the meet-up loader (see {@link readSetUnchanged} and `repository.read-set-gate.test.ts`).
 */
const REMOVED_COUNT_TABLES = [getTableName(schema.people)];

const removedCountCache: ReadSetCache<number> = { baseline: null, value: null };

export async function countRemovedPeople(): Promise<number> {
  if (!db) return 0;
  const database = db;
  // Gated because `hidden` is unindexed, so "a single COUNT(*)" is a full scan of every person row — and
  // the Settings badge re-ran it on EVERY store bump while Settings was mounted, which the 2026-08-17
  // capture clocked at 2126ms during a resume the user spent on Circles. Now a bump that wrote no person
  // row (a paired-desktop heartbeat, an info-request poll, a settings write) serves the previous count.
  return serveFromReadSet(removedCountCache, REMOVED_COUNT_TABLES, () => {
    const row = database
      .select({ n: count() })
      .from(schema.people)
      .where(eq(schema.people.hidden, 1))
      .get();
    return row?.n ?? 0;
  });
}

/**
 * Every soft-deleted person, most-recently-removed first (undated legacy rows
 * last, then alphabetical), with the history a restore would bring back.
 *
 * Three queries total, joined in JS — the hidden rows, one grouped touchpoint
 * count, and the tombstone table — so a large removed list (hundreds of people)
 * costs a constant number of round trips rather than one per person.
 */
export async function listRemovedPeople(): Promise<RemovedPerson[]> {
  if (!db) return [];
  const database = db;
  const rows = database.select().from(schema.people).where(eq(schema.people.hidden, 1)).all();
  if (rows.length === 0) return [];

  const counts = new Map<string, number>();
  for (const row of database
    .select({ personId: schema.touchpoints.personId, n: count() })
    .from(schema.touchpoints)
    .where(
      inArray(
        schema.touchpoints.personId,
        rows.map((r) => r.id),
      ),
    )
    .groupBy(schema.touchpoints.personId)
    .all()) {
    counts.set(row.personId, row.n);
  }

  const suppressedReason = suppressedReasonMap();
  const removed: RemovedPerson[] = [];
  for (const row of rows) {
    const claimed = identityKeys(row).filter((key) => suppressedReason.has(key));
    // A person whose ONLY tombstones are merge-origin was absorbed into a
    // survivor, not deleted by the user — so leave them off Recently deleted
    // (they were never "deleted" to restore). A genuine soft delete either has a
    // `'delete'` tombstone or, for a person with no re-importable identity keys,
    // none at all (`claimed` empty) — both stay listed and restorable.
    if (claimed.length > 0 && claimed.every((key) => suppressedReason.get(key) === 'merge')) {
      continue;
    }
    removed.push({
      id: row.id,
      name: row.name,
      initials: row.initials,
      circle: row.circle,
      photoUri: row.photoUri,
      hiddenAt: row.hiddenAt,
      // A placeholder import stamp is not a real contact date, so don't present
      // it as one — the row falls back to "Added …" instead of a false "Last
      // spoke …".
      lastContactAt: row.contactAnchorReal === 1 ? row.lastContactAt : null,
      touchpointCount: counts.get(row.id) ?? 0,
      hasNote: !!row.contactNote?.trim(),
      hasBirthday: row.birthdayMonth != null && row.birthdayDay != null,
      blockedBy: claimed.map(suppressionKind),
    });
  }

  return removed.sort((a, b) => {
    if (a.hiddenAt !== b.hiddenAt) {
      if (a.hiddenAt == null) return 1;
      if (b.hiddenAt == null) return -1;
      return b.hiddenAt - a.hiddenAt;
    }
    return a.name.localeCompare(b.name);
  });
}

/**
 * Bring a soft-deleted person back: un-hide them (their touchpoints, notes,
 * circle, birthday, address and photo were never deleted, so the whole history
 * reconnects) and drop the re-import tombstones that would otherwise fold them
 * straight back out of view.
 *
 * Restoring is an EXPLICIT action naming one person, so it beats a tombstone —
 * the same principle `clearSuppressionForExplicitAdd` applies to an explicit add.
 * {@link selectRestorableSuppressionKeys} decides exactly which keys go. One
 * transaction, so a half-restore (visible again but still tombstoned) can't
 * survive a crash. Returns false when there's no such hidden person.
 */
export async function restoreRemovedPerson(id: string): Promise<boolean> {
  if (!db || !expoDb) return false;
  const database = db;
  const edb = expoDb;
  const row = database
    .select()
    .from(schema.people)
    .where(and(eq(schema.people.id, id), eq(schema.people.hidden, 1)))
    .get();
  if (!row) return false;

  // Identity keys still claimed by someone ELSE who stays hidden — the only
  // reason to leave a bare `name:` tombstone in place.
  const otherHiddenKeys = new Set(
    database
      .select({
        name: schema.people.name,
        phone: schema.people.phone,
        email: schema.people.email,
        source: schema.people.source,
      })
      .from(schema.people)
      .where(and(eq(schema.people.hidden, 1), ne(schema.people.id, id)))
      .all()
      .flatMap((other) => identityKeys(other)),
  );
  const clearKeys = selectRestorableSuppressionKeys(identityKeys(row), otherHiddenKeys);

  runBatched(() => {
    edb.withTransactionSync(() => {
      database
        .update(schema.people)
        .set(unhideFields(Date.now()))
        .where(eq(schema.people.id, id))
        .run();
      if (clearKeys.length > 0) {
        database
          .delete(schema.suppressedIdentities)
          .where(inArray(schema.suppressedIdentities.key, clearKeys))
          .run();
      }
    });
    bumpVersion();
  });

  return true;
}

/**
 * Save (or clear) a person's freeform contact note. An empty/whitespace value
 * clears the note (stored as NULL). Bumps the reactive store so the detail view
 * and cross-circle search reflect the change immediately.
 */
export async function setNote(id: string, note: string): Promise<void> {
  if (!db) return;
  const trimmed = note.trim();
  db.update(schema.people)
    .set({ contactNote: trimmed || null, ...manualEditPatch(id, ['contactNote']) })
    .where(eq(schema.people.id, id))
    .run();
  bumpVersion();
}

/**
 * Save (or clear) a person's profile photo. An empty/whitespace/undefined value
 * clears it (stored as NULL). The photo doesn't affect scoring, so this only
 * writes the `photo_uri` column and bumps the reactive store — so the detail
 * header, the enlarged viewer, and the list/card avatars reflect the change at
 * once (and it survives a cold reload, since the row is read back on load).
 * Normalized through `toStoredPhotoUri` so a caller handing us an absolute
 * document-directory path can never reintroduce one into the column.
 */
export async function setPersonPhoto(id: string, photoUri: string | undefined): Promise<void> {
  if (!db) return;
  const stored = toStoredPhotoUri(photoUri);
  // Regenerate the inline thumbnail from the NEW photo before writing, so the
  // row never carries a thumbnail of the previous picture — the avatar renders
  // the thumbnail first, so a stale one would visibly win over the new photo.
  // Encoding a single image is quick and the user just picked it, so it's worth
  // awaiting here rather than leaving a gap until the backfill runs.
  const thumb = await buildThumbnail(stored);
  db.update(schema.people)
    .set({ photoUri: stored ?? null, photoThumb: thumb ?? null })
    .where(eq(schema.people.id, id))
    .run();
  bumpVersion();
}

/**
 * CAPABILITY A — apply a contact photo/poster CHANGE detected by the desktop self-update poll as an
 * Assistant "friend update". Writes the newly-encoded avatar (a small `data:` URI the poll produced
 * from the friend's changed Apple Contacts likeness) AND stamps `info_updated_at` via the SAME
 * placement patch `applyInfoAnswerToPerson` uses — so the friend surfaces in "New and Updated" without
 * disturbing their home circle (an intake contact still re-surfaces per the age-out rule).
 *
 * Idempotent: if the person's stored photo already equals the incoming one, it's a no-op (returns
 * false, no stamp, no reactive churn) — a belt-and-suspenders guard on top of the poll's own sidecar
 * dedupe so a re-sent identical photo never re-flags the friend. Returns true only when it actually
 * wrote + stamped. An empty/blank photo is rejected (the poll never CLEARS a photo through this path).
 */
export async function applyContactPhotoUpdate(id: string, photoUri: string): Promise<boolean> {
  const database = db;
  if (!database) return false;
  const trimmedId = typeof id === 'string' ? id.trim() : '';
  const stored = toStoredPhotoUri(photoUri);
  if (!trimmedId || !stored) return false;

  const person = database
    .select({ circle: schema.people.circle, photoUri: schema.people.photoUri })
    .from(schema.people)
    .where(eq(schema.people.id, trimmedId))
    .get();
  if (!person) return false;
  if (person.photoUri === stored) return false; // unchanged → no write, no stamp

  const now = Date.now();
  const thumb = await buildThumbnail(stored);
  runBatched(() => {
    database
      .update(schema.people)
      .set({
        photoUri: stored,
        photoThumb: thumb ?? null,
        ...infoAnswerPlacementPatch(person.circle, now),
      })
      .where(eq(schema.people.id, trimmedId))
      .run();
    bumpVersion();
  });
  return true;
}

/**
 * Encode the inline thumbnail for a stored photo reference, or `undefined` when
 * there's nothing to do: no photo, an already-inline `data:` photo (the column
 * itself is the small image — duplicating it would just double the row), or a
 * build whose binary can't encode. Never throws.
 */
async function buildThumbnail(stored: string | undefined): Promise<string | undefined> {
  if (!stored || stored.startsWith('data:')) return undefined;
  const absolute = resolveStoredPhotoUri(stored);
  if (!absolute) return undefined;
  return encodeAvatarThumbnail(absolute);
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
      // A logged reach-out is a real contact date, not a placeholder import
      // stamp — mark it real AND pin the phase to 0 (clean reset).
      contactAnchorReal: 1,
      anchorPhaseZero: 1,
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

  // Match recordSkip: Call/Email/Meeting paths must not rely solely on the
  // native SQLite change listener for Today celebration / live hydration.
  bumpVersion();
}

export type InsightsData = {
  total: number;
  reachOutsThisWeek: number;
  drifting: number;
  newFriendsGoal: { current: number; target: number };
  /** In-person meetings ("Met up" touchpoints) logged this calendar year. */
  inPersonMeetings: number;
  split: { key: CircleKey; label: string; count: number }[];
};

/** The circle split (key/label/count) for a set of people, in registry order. */
function circleSplit(people: readonly Person[]): InsightsData['split'] {
  return getCirclesSync().map((def) => ({
    key: def.key,
    label: def.label,
    count: people.filter((p) => p.circle === def.key).length,
  }));
}

export async function getInsights(): Promise<InsightsData> {
  if (!db) {
    return {
      total: PEOPLE.length,
      reachOutsThisWeek: 0,
      drifting: driftingOf(PEOPLE),
      newFriendsGoal: {
        current: PEOPLE.filter((p) => p.circle === INTAKE_CIRCLE_KEY).length,
        target: 5,
      },
      inPersonMeetings: 0,
      split: circleSplit(PEOPLE),
    };
  }

  const now = Date.now();
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
  // Start of the current calendar year — "this year" is the literal Jan 1 → now
  // window, not a trailing 365 days.
  const yearStart = new Date(new Date(now).getFullYear(), 0, 1).getTime();
  const people = (await listPeople()) ?? [];

  // Reach-outs this week: real touchpoints only. Neutral Skip / Imported
  // touchpoints reset or explain the anchor but are NOT reach-outs, so exclude
  // both those sources here.
  const reachOuts = db
    .select({ c: count() })
    .from(schema.touchpoints)
    .where(
      and(
        gte(schema.touchpoints.occurredAt, weekAgo),
        notInArray(schema.touchpoints.source, [...ENGAGEMENT_EXCLUDED_SOURCES]),
      ),
    )
    .get();

  // In-person meetings this year: "Met up" touchpoints (calendar meet-ups +
  // manually-logged plans) with an occurrence in the current calendar year.
  const meetings = db
    .select({ c: count() })
    .from(schema.touchpoints)
    .where(
      and(eq(schema.touchpoints.kind, 'Met up'), gte(schema.touchpoints.occurredAt, yearStart)),
    )
    .get();

  // "New friends" = people still sitting in the intake ("New") circle awaiting
  // triage (they age out to Network after 7 days). Counted straight off the
  // shared people list so it stays consistent with the /new-friends triage list.
  const newFriendsCount = people.filter((p) => p.circle === INTAKE_CIRCLE_KEY).length;
  const target = Number((await getSetting('new_friends_target')) ?? '5');

  const split = circleSplit(people);

  return {
    total: people.length,
    reachOutsThisWeek: reachOuts?.c ?? 0,
    drifting: driftingOf(people),
    newFriendsGoal: { current: newFriendsCount, target },
    inPersonMeetings: meetings?.c ?? 0,
    split,
  };
}

/**
 * The raw rows the "Top 10 friend interactions by year" helper needs: every
 * real interaction touchpoint (person + when) plus the metadata to render a
 * ranked row. The neutral `Skipped` (rhythm reset) and `Imported` (a persisted
 * last-contact date shown for context) touchpoints are NOT interactions, so the
 * `skip` and `import` sources are excluded here (matching every other
 * engagement query); all other sources (seed, manual, calendar) count.
 * Only non-hidden people are returned, so hidden/deleted contacts drop out of
 * the ranking. Aggregation (bucket by year, count, rank, top-10) lives in the
 * pure `computeTopInteractionsByYear` helper — this only fetches.
 */
export type InteractionYearData = {
  rows: InteractionRow[];
  people: InteractionPerson[];
};

export async function listInteractionsByYearData(): Promise<InteractionYearData> {
  if (!db) return { rows: [], people: [] };
  const rows = db
    .select({
      personId: schema.touchpoints.personId,
      occurredAt: schema.touchpoints.occurredAt,
    })
    .from(schema.touchpoints)
    .where(notInArray(schema.touchpoints.source, [...ENGAGEMENT_EXCLUDED_SOURCES]))
    .all();
  const peopleRows = db
    .select({
      id: schema.people.id,
      name: schema.people.name,
      initials: schema.people.initials,
      photoUri: schema.people.photoUri,
      photoThumb: schema.people.photoThumb,
      circle: schema.people.circle,
    })
    .from(schema.people)
    .where(eq(schema.people.hidden, 0))
    .all();
  const people: InteractionPerson[] = peopleRows.map((p) => ({
    id: p.id,
    name: p.name,
    initials: p.initials,
    photoUri: displayPhotoUri(p.photoThumb, p.photoUri),
    circle: p.circle,
  }));
  return { rows, people };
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
      cadence: cadenceWordFor(circle),
      channelLabel: nf.meta,
      circleLocked: 1,
      // Placing a suggested new friend into a ring is a manual move — stamp it.
      circleUpdatedAt: now,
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

/**
 * Fields to refresh on an EXISTING contact row during a re-import / background
 * auto-sync. A device contact's photo (or note) can change — or a photo can be
 * added — after the first import, but `bulkAddPeople` inserts with
 * INSERT-or-ignore, so existing rows are otherwise never updated and their
 * stored `photoUri` goes stale. Pure so it's unit-testable in isolation.
 *
 * Only a field the device actually PROVIDES (non-empty) and that DIFFERS from
 * what's stored is returned, so: (1) an empty incoming value never clobbers a
 * stored photo/note, and (2) a re-sync of an unchanged address book yields no
 * updates (no needless writes / re-renders).
 */
export function contactReimportUpdates(
  existing: Pick<PersonRow, 'photoUri' | 'contactNote'> & {
    birthdayMonth?: number | null;
    birthdayDay?: number | null;
    birthdayYear?: number | null;
    mailingAddress?: string | null;
  },
  incoming: {
    photoUri?: string;
    note?: string;
    birthday?: { month: number; day: number; year?: number };
    mailingAddress?: string;
  },
  /**
   * Fields the user has MANUALLY edited in-app (from `people.manual_edited_at`).
   * A field listed here is never overwritten by a re-import, so the user's edit of
   * a note / birthday / address wins over the (now-stale) device-card value. The
   * import is already backfill-only for address, and this makes note + birthday —
   * which otherwise update on any change — respect the edit too.
   */
  manualEdits: Record<string, number> = {},
): Partial<
  Pick<
    PersonRow,
    | 'photoUri'
    | 'photoThumb'
    | 'contactNote'
    | 'birthdayMonth'
    | 'birthdayDay'
    | 'birthdayYear'
    | 'mailingAddress'
  >
> {
  const updates: Partial<
    Pick<
      PersonRow,
      | 'photoUri'
      | 'photoThumb'
      | 'contactNote'
      | 'birthdayMonth'
      | 'birthdayDay'
      | 'birthdayYear'
      | 'mailingAddress'
    >
  > = {};
  if (incoming.photoUri && incoming.photoUri !== existing.photoUri) {
    updates.photoUri = incoming.photoUri;
    // The stored thumbnail depicts the OLD photo, and avatars render the
    // thumbnail in preference to the file — so clearing it is what actually
    // makes the new picture visible. NULL (not the empty "gave up" marker) puts
    // the row back in the backfill's queue to be regenerated.
    updates.photoThumb = null;
  }
  // Never overwrite a note the user manually edited in-app (stale device card loses to the edit).
  if (!manualEdits.contactNote && incoming.note && incoming.note !== existing.contactNote) {
    updates.contactNote = incoming.note;
  }
  // Mailing address is filled ONLY when the stored value is empty — a device
  // address never clobbers one the user (or an earlier richer source) entered.
  if (
    incoming.mailingAddress &&
    incoming.mailingAddress.trim().length > 0 &&
    (!existing.mailingAddress || existing.mailingAddress.trim().length === 0)
  ) {
    updates.mailingAddress = incoming.mailingAddress;
  }
  // Backfill the birthday from the device card when it's newly available or has
  // changed — non-destructive (an absent incoming birthday never clears a stored
  // one), so existing installs populate on the next import/sync going forward.
  // A birthday the user manually edited in-app is left untouched.
  const bday = incoming.birthday;
  if (
    !manualEdits.birthday &&
    bday &&
    (bday.month !== existing.birthdayMonth ||
      bday.day !== existing.birthdayDay ||
      (bday.year ?? null) !== (existing.birthdayYear ?? null))
  ) {
    updates.birthdayMonth = bday.month;
    updates.birthdayDay = bday.day;
    updates.birthdayYear = bday.year ?? null;
  }
  return updates;
}

/** True when any stored person photo still points at a reclaimable cache path. */
export function hasEphemeralContactPhotos(): boolean {
  if (!db) return false;
  const rows = db.select({ photoUri: schema.people.photoUri }).from(schema.people).all();
  return rows.some((r) => isEphemeralContactPhotoUri(r.photoUri));
}

/** True when any stored person photo is still a remote `http(s)://` URL. */
export function hasRemoteContactPhotos(): boolean {
  if (!db) return false;
  const rows = db.select({ photoUri: schema.people.photoUri }).from(schema.people).all();
  return rows.some((r) => isRemoteContactPhotoUri(r.photoUri));
}

/**
 * The next few people whose on-disk photo has no inline thumbnail yet.
 *
 * This query IS the backfill's cursor: a row leaves the result set the moment
 * its `photo_thumb` is written (with the encoded image, or with an empty string
 * when the source can't be decoded), so progress is durable in the data itself
 * and nothing has to be checkpointed separately. Re-running after a crash, a
 * force-quit, or a fresh launch simply picks up whatever is still NULL, which
 * makes the whole backfill resumable and idempotent for free.
 *
 * Rows whose photo is already an inline `data:` uri are excluded — the column
 * is itself a small image that syncs fine, so a thumbnail would just duplicate
 * it. So are remote `http(s)://` rows, which `localizeRemoteContactPhotos`
 * turns into on-disk photos first; they become candidates on a later pass.
 *
 * `LIMIT` is applied in SQL, so a 19k address book never materializes more than
 * one chunk of rows at a time.
 */
export function listThumbnailBackfillCandidates(
  limit: number,
): { id: string; photoUri: string }[] {
  const database = db;
  if (!database || limit <= 0) return [];
  return database
    .select({ id: schema.people.id, photoUri: schema.people.photoUri })
    .from(schema.people)
    .where(
      and(
        isNull(schema.people.photoThumb),
        isNotNull(schema.people.photoUri),
        ne(schema.people.photoUri, ''),
        notLike(schema.people.photoUri, 'data:%'),
        notLike(schema.people.photoUri, 'http%'),
      ),
    )
    .limit(limit)
    .all()
    .filter((r): r is { id: string; photoUri: string } => !!r.photoUri);
}

/**
 * Record the outcome of one thumbnail attempt.
 *
 * Storing an empty string for a failure is deliberate: it's how a row that can
 * never succeed (the file was deleted, or the image won't decode) drops out of
 * {@link listThumbnailBackfillCandidates} instead of being retried on every
 * launch forever. Readers treat empty and NULL alike, so the person just keeps
 * their initials. Does NOT bump the reactive store — the caller bumps once per
 * chunk rather than re-rendering every list for each individual photo.
 */
export function setPersonThumbnail(id: string, thumb: string | undefined): void {
  if (!db) return;
  db.update(schema.people)
    .set({ photoThumb: thumb ?? '' })
    .where(eq(schema.people.id, id))
    .run();
}

/** Publish a batch of thumbnail writes to the reactive store in one go. */
export function notifyThumbnailsChanged(): void {
  bumpVersion();
}

/**
 * Localize every person photo still stored as a remote `http(s)://` URL:
 * download it into the document `contact-avatars/` folder and rewrite the row
 * to the local `file://` uri. Idempotent (only touches remote rows), bounded
 * concurrency (reuses {@link mapWithConcurrency}), and never throws — a failed
 * download leaves the remote URL in place (the Avatar shows initials for it) so
 * a later pass retries. Bumps the reactive store once when any row changed.
 * Returns the number of rows localized.
 */
export async function localizeRemoteContactPhotos(): Promise<number> {
  const database = db;
  if (!database) return 0;

  const rows = database
    .select({ id: schema.people.id, photoUri: schema.people.photoUri })
    .from(schema.people)
    .all();
  const remote = rows.filter(
    (r): r is { id: string; photoUri: string } => isRemoteContactPhotoUri(r.photoUri),
  );
  if (remote.length === 0) return 0;

  const localized = await mapWithConcurrency(remote, PHOTO_PERSIST_CONCURRENCY, (r) =>
    persistContactPhoto(r.photoUri, r.id),
  );

  let changed = 0;
  for (let i = 0; i < remote.length; i++) {
    const uri = localized[i];
    if (!uri || uri === remote[i].photoUri) continue;
    database
      .update(schema.people)
      .set({ photoUri: uri })
      .where(eq(schema.people.id, remote[i].id))
      .run();
    changed += 1;
  }
  if (changed > 0) bumpVersion();
  return changed;
}

/** Max ids per IN(...) preload query — safely under SQLite's 999-variable cap. */
const SQL_IN_CHUNK = 400;
/**
 * Rows per bulk-import write transaction. Batching turns one journal commit +
 * fsync PER ROW into one per chunk; the chunk stays small enough that the
 * synchronous transaction never holds the JS thread long enough to drop input.
 */
const IMPORT_TX_CHUNK = 250;
/**
 * How many contact photos to persist concurrently within a chunk. Persisting is
 * async file I/O (copy a cache thumbnail / decode a data URI into the document
 * dir); doing it one `await` at a time serializes the whole address book's
 * photos into a wall — the dominant cost of a large (19k) import. A bounded pool
 * lets the native file system pipeline several copies at once while staying
 * small enough to avoid a file-handle / memory spike (never buffers more than
 * this many photos in flight, preserving the paged-fetch memory fix).
 */
const PHOTO_PERSIST_CONCURRENCY = 12;

/**
 * Bulk add imported contacts (skips ids that already exist). New rows land in
 * `circle` (default `'network'`, the unsorted inbox); the foreground new-contact
 * detector passes the intake `'new'` circle so freshly-added device contacts
 * surface there for triage. Existing rows are never re-circled — only their
 * photo/note are refreshed — so this never resurrects or moves a contact the
 * user already filed.
 */
export async function bulkAddPeople(
  entries: {
    id: string;
    name: string;
    phone?: string;
    email?: string;
    photoUri?: string;
    /** freeform note from the device contact card, when available */
    note?: string;
    /** birthday parsed from the device card (month 1-12, day 1-31, optional year) */
    birthday?: { month: number; day: number; year?: number };
    /** first postal address from the device card, formatted to one line */
    mailingAddress?: string;
    lastContactAt?: number;
    /**
     * STABLE source identity (e.g. macOS Contacts ZUNIQUEID). When present it is
     * persisted as a `contacts-id` contact point and matched FIRST, so a
     * re-import recognises the SAME person even after the user corrected a
     * phone/email/name in Dunbar. Absent for sources with no stable id.
     */
    contactsId?: string;
  }[],
  onProgress?: (fraction: number) => void,
  circle: CircleKey = 'network',
): Promise<number> {
  const database = db;
  const rawDb = expoDb;
  if (!database || !rawDb || entries.length === 0) return 0;
  const now = Date.now();
  const suppressed = suppressedKeySet();
  let added = 0;
  // Photo/note refreshes on EXISTING rows must also notify reactive hooks —
  // without a bump, `usePeople` keeps the stale `photoUri` (or initials) until
  // some unrelated write happens.
  let refreshed = 0;
  const total = entries.length;

  // Preload every already-imported row's photo/note in a few IN(...) queries so
  // the loop below never does a per-row existence SELECT. Also serves as the
  // insert-vs-refresh branch: absent from the map ⇒ new person.
  // Stable-source-identity match-first: an entry whose stable id is already
  // anchored to a person is routed onto that SAME person (rewrite the entry id),
  // so an edit-then-reimport updates instead of duplicating. Only entries that
  // carry a `contactsId` are affected; every other source is unchanged. Records
  // the anchor to (idempotently) attach per resolved id for backfill/new rows.
  const contactIdToAttach = new Map<string, string>();
  if (entries.some((e) => e.contactsId)) {
    const owners = loadContactsIdOwners();
    const visibleIds = new Set(
      database
        .select({ id: schema.people.id })
        .from(schema.people)
        .where(eq(schema.people.hidden, 0))
        .all()
        .map((r) => r.id),
    );
  for (const e of entries) {
      if (!e.contactsId) continue;
      const key = contactsIdKey(e.contactsId);
      if (!key) continue;
      const owner = owners.get(key);
      if (owner && visibleIds.has(owner)) e.id = owner;
      contactIdToAttach.set(e.id, e.contactsId);
    }
  }

  const existingById = new Map<
    string,
    {
      photoUri: string | null;
      contactNote: string | null;
      birthdayMonth: number | null;
      birthdayDay: number | null;
      birthdayYear: number | null;
      mailingAddress: string | null;
      manualEditedAt: string | null;
    }
  >();
  for (let i = 0; i < entries.length; i += SQL_IN_CHUNK) {
    const ids = entries.slice(i, i + SQL_IN_CHUNK).map((e) => e.id);
    const rows = database
      .select({
        id: schema.people.id,
        photoUri: schema.people.photoUri,
        contactNote: schema.people.contactNote,
        birthdayMonth: schema.people.birthdayMonth,
        birthdayDay: schema.people.birthdayDay,
        birthdayYear: schema.people.birthdayYear,
        mailingAddress: schema.people.mailingAddress,
        manualEditedAt: schema.people.manualEditedAt,
      })
      .from(schema.people)
      .where(inArray(schema.people.id, ids))
      .all();
    for (const row of rows) {
      existingById.set(row.id, {
        photoUri: row.photoUri,
        contactNote: row.contactNote,
        birthdayMonth: row.birthdayMonth,
        birthdayDay: row.birthdayDay,
        birthdayYear: row.birthdayYear,
        mailingAddress: row.mailingAddress,
        manualEditedAt: row.manualEditedAt,
      });
    }
  }

  // Strong-identity index for de-duping device re-imports that arrive under a
  // DIFFERENT id than the row already holding that identity. After a device sync,
  // the symmetric merge (`db-merge.ts`) can fold an identity group onto the PEER
  // device's row, deleting the local `contact_<osId>`. The daily contacts re-sync
  // then sees the local os id as "missing" (absent from `existingById`) and, keyed
  // only by primary-key id, would RE-INSERT it as a brand-new intake person —
  // driving the phantom "N new people" toast and a silent duplicate row on every
  // re-sync. Resolve those entries to the surviving row by strong identity
  // (normalized phone / email, via the SAME `identityKeys` the merge relies on;
  // bare `name:` matches are excluded because names aren't unique). Entries with
  // no phone AND no email produce no strong key and fall through to the existing
  // id-only new-insert path (they may be genuinely new).
  const strongIdentityKeys = (parts: IdentityParts): string[] =>
    identityKeys(parts).filter((k) => k.startsWith('phone:') || k.startsWith('email:'));
  // identity key → the strongest existing row carrying it (by `mergeRank`, with a
  // lowest-id tie-break), so an incoming entry that matches several existing rows
  // resolves deterministically to ONE survivor and never spawns a duplicate. This
  // never merges two existing people — it only lets an incoming device entry map
  // onto a row that already exists.
  const existingByIdentity = new Map<string, { id: string; rank: number }>();
  // ROOT-CAUSE guard (import side): when this import is routing rows into the intake
  // ("New") circle, index every EXISTING, NON-HIDDEN person who already lives in a
  // REAL circle by their normalized full name, so a device id that resolves to one of
  // them by NAME is anchored to that person and LEFT in place — never dragged back into
  // intake. Only real first+last names (a space, mirroring the `name:` identity key) are
  // indexed, since a lone first name isn't unique enough to fold on. Built ONLY for an
  // intake import, so the normal full-book import (→ network) is completely unaffected.
  const intakeImport = circle === INTAKE_CIRCLE_KEY;
  const realCircleByName = new Map<string, { id: string; rank: number }>();
  for (const row of database.select().from(schema.people).all()) {
    const rank = mergeRank(row);
    for (const key of strongIdentityKeys({
      name: row.name,
      phone: row.phone ?? undefined,
      email: row.email ?? undefined,
    })) {
      const cur = existingByIdentity.get(key);
      if (!cur || rank > cur.rank || (rank === cur.rank && row.id < cur.id)) {
        existingByIdentity.set(key, { id: row.id, rank });
      }
    }
    if (intakeImport && row.hidden !== 1 && row.circle !== INTAKE_CIRCLE_KEY) {
      const nameKey = normalizeFullName(row.name);
      if (nameKey.includes(' ')) {
        const cur = realCircleByName.get(nameKey);
        if (!cur || rank > cur.rank || (rank === cur.rank && row.id < cur.id)) {
          realCircleByName.set(nameKey, { id: row.id, rank });
        }
      }
    }
  }
  const findIdentityMatch = (parts: IdentityParts): string | undefined => {
    let best: { id: string; rank: number } | undefined;
    for (const key of strongIdentityKeys(parts)) {
      const cand = existingByIdentity.get(key);
      if (!cand) continue;
      if (!best || cand.rank > best.rank || (cand.rank === best.rank && cand.id < best.id)) {
        best = cand;
      }
    }
    return best?.id;
  };
  // The id of an existing, non-hidden, REAL-circle person whose normalized full name
  // matches `name`, or undefined. Only consulted for an intake import (see above), so a
  // brand-new intake row is only minted for a genuinely-unknown contact.
  const findRealCircleNameMatch = (name: string): string | undefined => {
    if (realCircleByName.size === 0) return undefined;
    const nameKey = normalizeFullName(name);
    if (!nameKey.includes(' ')) return undefined;
    return realCircleByName.get(nameKey)?.id;
  };

  for (let start = 0; start < entries.length; start += IMPORT_TX_CHUNK) {
    const chunk = entries.slice(start, start + IMPORT_TX_CHUNK);
    // Persist cache/data URIs into the document dir before writing SQLite so
    // avatars survive iOS cache eviction. Failures yield undefined (never store
    // a raw cache path). Async file I/O — must happen OUTSIDE the synchronous
    // transaction below. Run it as a bounded-concurrency pool (not one serial
    // await per photo) so the native file system can pipeline several copies at
    // once — the single biggest speedup for a large import — while each in-flight
    // await still yields the JS thread so Done / back stay tappable. Results stay
    // index-aligned with `chunk`, so the transaction below writes them in order.
    const photoUris: (string | undefined)[] = await mapWithConcurrency(
      chunk,
      PHOTO_PERSIST_CONCURRENCY,
      (e) => (e.photoUri ? persistContactPhoto(e.photoUri, e.id) : Promise.resolve(undefined)),
    );
    // One transaction per chunk: SQLite commits (journal + fsync) once per ~250
    // rows instead of once per row — the difference between a 30s and a 2s
    // import on a large address book.
    rawDb.withTransactionSync(() => {
      for (let j = 0; j < chunk.length; j++) {
        // Defensive: a single malformed contact (a name/phone/email that trips a
        // helper, or a per-row SQLite error) must not throw out of the chunk
        // transaction and abort the whole import — prior chunks have already
        // committed. Skip the bad row; the rest of the batch still persists.
        try {
          const e = chunk[j];
          const note = e.note?.trim() || undefined;
          // Keep the raw name as-is; sanitize the provided email (strip any
          // bracket wrapper) and only fall back to an email embedded in the name
          // when the source gave us no usable dedicated email.
          const email = normalizeEmail(e.email) ?? extractEmbeddedEmail(e.name).email ?? null;
          const photoUri = photoUris[j];
          const existing = existingById.get(e.id);
          if (!existing) {
            // The id is new, but the IDENTITY may not be: after a sync merge the
            // matching row can live under the peer device's id. Resolve to that
            // survivor by normalized phone/email so we neither re-insert a
            // duplicate nor count it as a "new" person (a pure post-sync re-sync
            // then yields res.count === 0 and the toast never fires). No strong
            // key (no phone and no email) ⇒ falls through to the insert below.
            const identityMatchId = findIdentityMatch({ name: e.name, phone: e.phone, email });
            if (identityMatchId) {
              // Backfill the stable-id anchor onto the person this entry matched by
              // phone/email, so future re-imports resolve by stable id even after
              // the user edits a handle. Inert unless the entry carried a stable id.
              const anchorId = contactIdToAttach.get(e.id);
              if (anchorId) attachContactsIdPoint(database, identityMatchId, anchorId, now);
              continue;
            }
            // ROOT-CAUSE guard: this row would otherwise be inserted straight into the
            // intake ("New") circle, but if it resolves BY NAME to an existing, non-hidden
            // person already sorted into a REAL circle, don't drag them back into intake —
            // anchor this device id to them (so future re-imports stay idempotent) and skip
            // the insert, leaving their circle untouched. Only genuinely-unknown contacts
            // fall through to the intake insert below. No-op for non-intake imports.
            if (intakeImport) {
              const nameMatchId = findRealCircleNameMatch(e.name);
              if (nameMatchId) {
                const anchorId = contactIdToAttach.get(e.id);
                if (anchorId) attachContactsIdPoint(database, nameMatchId, anchorId, now);
                continue;
              }
            }
            // onConflictDoNothing stays as a belt-and-braces guard for a repeated
            // id WITHIN this batch (the preload can't see uncommitted siblings).
            const result = database
      .insert(schema.people)
      .values({
        id: e.id,
        name: e.name,
        initials: initialsFromName(e.name),
                circle,
                cadence: cadenceWordFor(circle),
        channelLabel: 'from Contacts',
                phone: e.phone ? toE164(e.phone) : null,
                email,
                photoUri: photoUri ?? null,
                contactNote: note ?? null,
                birthdayMonth: e.birthday?.month ?? null,
                birthdayDay: e.birthday?.day ?? null,
                birthdayYear: e.birthday?.year ?? null,
                mailingAddress: e.mailingAddress?.trim() || null,
                inContacts: 1,
        lastContactAt: e.lastContactAt ?? now,
        source: 'contacts',
        createdAt: now,
                // Track when a person entered the intake ("New") circle so the
                // 7-day age-out measures time-in-'new'. Only relevant when this
                // import routes into 'new'; other circles leave it null.
                enteredNewAt: circle === INTAKE_CIRCLE_KEY ? now : null,
      })
      .onConflictDoNothing()
      .run();
            if (result.changes > 0) {
              added += 1;
              existingById.set(e.id, {
                photoUri: photoUri ?? null,
                contactNote: note ?? null,
                birthdayMonth: e.birthday?.month ?? null,
                birthdayDay: e.birthday?.day ?? null,
                birthdayYear: e.birthday?.year ?? null,
                mailingAddress: e.mailingAddress?.trim() || null,
                manualEditedAt: null,
              });
              // Anchor the new person to its stable source id (inert unless the
              // entry carried one) so a later re-import is idempotent.
              {
                const anchorId = contactIdToAttach.get(e.id);
                if (anchorId) attachContactsIdPoint(database, e.id, anchorId, now);
              }
              // Re-hide a permanently-removed person the moment they're
              // re-imported — only on a strong phone/email match, never a bare
              // shared name. (Device contacts are phone/email-keyed, so no
              // name-keyed composite applies here.)
              if (anyImportKeySuppressed(suppressed, { name: e.name, phone: e.phone, email })) {
                database
                  .update(schema.people)
                  .set({ hidden: 1 })
                  .where(eq(schema.people.id, e.id))
                  .run();
              }
            }
          } else {
            // Existing row: refresh the photo (and note) from the device when
            // they actually changed — without this a contact's photo that
            // changed/was added after the first import would stay stale forever.
            // Never clobbers a stored value with an empty import, and does
            // nothing when nothing changed (so a re-sync of an unchanged address
            // book writes nothing).
            const updates = contactReimportUpdates(
              existing,
              {
                photoUri,
                note,
                birthday: e.birthday,
                mailingAddress: e.mailingAddress,
              },
              parseManualEdits(existing.manualEditedAt),
            );
            if (Object.keys(updates).length > 0) {
              database.update(schema.people).set(updates).where(eq(schema.people.id, e.id)).run();
              // A newly-filled addressbook address outranks a meeting-guess /
              // LinkedIn city — drop those so the friend isn't double-placed.
              if (typeof updates.mailingAddress === 'string' && updates.mailingAddress.trim()) {
                clearGuessAndLinkedinTags(e.id);
              }
              existingById.set(e.id, {
                photoUri: updates.photoUri ?? existing.photoUri,
                contactNote: updates.contactNote ?? existing.contactNote,
                birthdayMonth: updates.birthdayMonth ?? existing.birthdayMonth,
                birthdayDay: updates.birthdayDay ?? existing.birthdayDay,
                birthdayYear: updates.birthdayYear ?? existing.birthdayYear,
                mailingAddress: updates.mailingAddress ?? existing.mailingAddress,
                manualEditedAt: existing.manualEditedAt,
              });
              refreshed += 1;
            }
            // Backfill the stable-id anchor onto this matched person (inert unless
            // the entry carried a stable id) so future re-imports stay idempotent.
            {
              const anchorId = contactIdToAttach.get(e.id);
              if (anchorId) attachContactsIdPoint(database, e.id, anchorId, now);
            }
          }
        } catch {
          // Skip the offending row; continue the batch.
        }
      }
    });
    onProgress?.(Math.min(start + chunk.length, total) / total);
    // Yield between chunks so the UI can paint the progress it was just given.
    await new Promise((res) => setTimeout(res, 0));
  }
  // Backfill the contact flag for rows imported before this column existed, so a re-import scores
  // long-standing contacts correctly.
  //
  // The `in_contacts <> 1` predicate is load-bearing, not an optimization. Without it this is a blanket
  // rewrite of EVERY `source='contacts'` row on every import — on a converged book that is thousands of
  // writes that change nothing (measured: 3,409 rows rewritten with 0 actually needing the flag). SQLite's
  // update hook fires per row regardless of whether the value changed, and that hook is what advances the
  // USER-DATA counter the paired call-home reads to decide whether it may offer its cheap
  // `/sync-digest.json` probe. So the redundant sweep silently withheld the probe and forced a full ~23.9MB
  // snapshot pull on the next pass — note that the `bumpVersion()` below is already carefully guarded on
  // `added || refreshed`, but guarding the REACTIVE store does nothing for the native change hook, which
  // only sees rows touched. `importContacts` runs on every foreground while any contact photo is still an
  // ephemeral cache path (see `backfillEphemeralContactPhotos`), so on such a device this was per-foreground
  // churn, and once-a-day churn everywhere else via `autoSyncContacts`.
  //
  // `IS NULL` is kept alongside it because the column was added by migration: `<> 1` alone evaluates to NULL
  // (not true) for a legacy NULL and would skip exactly the rows this backfill exists to repair.
  database
    .update(schema.people)
    .set({ inContacts: 1 })
    .where(
      and(
        eq(schema.people.source, 'contacts'),
        or(isNull(schema.people.inContacts), ne(schema.people.inContacts, 1)),
      ),
    )
    .run();
  // Only bump when something subscribers care about changed — a no-op re-import
  // (no new people, no photo/note diffs) must not force a full list re-render.
  if (added > 0 || refreshed > 0) bumpVersion();
  onProgress?.(1);
  return added;
}

export type SpreadsheetPerson = {
  name: string;
  email?: string;
  phone?: string;
  /** total messages exchanged over the lookback window (companion export) */
  messageCount?: number;
  /** epoch ms of the most recent contact reported by this source, if known */
  lastContactAt?: number;
  /** original export source label, e.g. "imessage" | "whatsapp" */
  source?: string;
  /** birthday parsed from the sheet (month 1-12, day 1-31, year optional), when present */
  birthday?: BirthdayValue;
  /** postal/mailing address from the sheet, when present */
  mailingAddress?: string;
  /** freeform notes from the sheet, when present */
  notes?: string;
  /**
   * Contact likeness as a `data:image/...;base64,…` URI, when the export carried one (the macOS
   * helper embeds an AddressBook thumbnail here). Localized via `persistContactPhoto` on import.
   */
  photoUri?: string;
  /**
   * STABLE source identity (macOS Contacts ZUNIQUEID), when the export carried one (the `contact_id`
   * column). Persisted as a `contacts-id` contact point and matched FIRST on re-import so a person
   * whose phone/email the user corrected inside Dunbar is recognised instead of duplicated. Absent
   * for every non-Contacts source.
   */
  contactId?: string;
};

/**
 * Import people from an uploaded spreadsheet (CSV / XLS / Google Sheets export,
 * or the macOS message-frequency helper).
 *
 * Keyed by email → phone → name so re-uploading the same list is idempotent.
 * Optional `messageCount` / `lastContactAt` signals fold into an existing import
 * row by max / newest, so re-imports and multi-source rows (imessage, whatsapp)
 * reinforce rather than duplicate. Cross-source identity (e.g. a contacts row
 * with the same email) is merged later by `recomputeAllScores`. Returns the
 * count of new people created plus the count of existing rows whose signals
 * changed (so callers know a rescore is worthwhile even with no new people).
 */
export async function importSpreadsheetPeople(
  rows: SpreadsheetPerson[],
): Promise<{ added: number; updated: number }> {
  const database = db;
  const rawDb = expoDb;
  if (!database || !rawDb || rows.length === 0) return { added: 0, updated: 0 };
  const now = Date.now();
  const suppressed = suppressedKeySet();
  let added = 0;
  let updated = 0;

  // Derive ids/fields for every usable row up front (pure string work), so the
  // write phase below is a straight run over prepared entries.
  type Prepared = {
    id: string;
    name: string;
    display: string;
    email?: string;
    phone?: string;
    messageCount: number;
    lastContactAt?: number;
    /** social-network origin label to persist (instagram/messenger/facebook), when the row is a Meta import */
    socialSource?: string;
    /** birthday parsed from the sheet, when present */
    birthday?: BirthdayValue;
    /** trimmed mailing address from the sheet, when present */
    mailingAddress?: string;
    /** trimmed notes from the sheet, when present */
    notes?: string;
    /** `data:` contact-photo URI from the sheet, when present (localized before insert) */
    photoUri?: string;
    /** stable source identity (macOS Contacts ZUNIQUEID), when the sheet carried a `contact_id` */
    contactId?: string;
  };
  const prepared: Prepared[] = [];
  for (const r of rows) {
    const name = r.name.trim();
    // Sanitize the email cell (strip any `Display Name <addr>` / bracket
    // wrapper) and fall back to an email embedded in the name column when the
    // row has no usable dedicated email; the raw name is still stored (display
    // strips the email).
    const email = normalizeEmail(r.email) ?? extractEmbeddedEmail(name).email ?? undefined;
    const phone = toE164(r.phone ?? '') || undefined;
    if (!name && !email && !phone) continue;

    const basis =
      email ?? phone?.replace(/[^0-9+]/g, '') ?? name.toLowerCase().replace(/\s+/g, '_');
    const display = name || email?.split('@')[0] || phone || 'Contact';
    // Drop "phone-number-as-name" rows the Messages/SMS import creates when a
    // number never resolved to a saved contact (e.g. "16042395733"). They carry
    // no name signal and only clog the Network triage inbox. Entries that DID
    // resolve to a real name (any letter present) fall through and import.
    if (isNumericOnlyName(display)) continue;
    prepared.push({
      id: `imp_${basis}`,
      name,
      display,
      email,
      phone,
      messageCount: r.messageCount && r.messageCount > 0 ? Math.round(r.messageCount) : 0,
      lastContactAt:
        typeof r.lastContactAt === 'number' && r.lastContactAt > 0 ? r.lastContactAt : undefined,
      // Persist a social origin (Meta import) so the Network "Social" chip can
      // key off it; plain spreadsheet/CSV/iMessage rows carry no social source
      // and keep the generic 'import' label below.
      socialSource: isSocialSource(r.source) ? r.source : undefined,
      birthday: r.birthday,
      mailingAddress: r.mailingAddress?.trim() || undefined,
      notes: r.notes?.trim() || undefined,
      // Only accept an embedded `data:image/...;base64,…` likeness (what the macOS helper emits).
      // A bare path / remote URL from an untrusted sheet is ignored so import never reaches out to
      // the filesystem/network for a photo it didn't decode itself.
      photoUri:
        r.photoUri && parseDataImageUri(r.photoUri) ? r.photoUri.trim() : undefined,
      contactId: r.contactId?.trim() || undefined,
    });
  }

  // STABLE-SOURCE-IDENTITY resolution (macOS Contacts re-import idempotency). Only touches entries
  // that carry a `contactId`, so every other source (iMessage/WhatsApp/generic CSV) is unchanged.
  // Precedence, mirroring the brief: (1) an existing person already anchored to this stable id wins —
  // so a re-import after the user edited a phone/email/name resolves to the SAME person; (2) else the
  // legacy phone/email match, which both catches an already-imported person that predates the anchor
  // AND is the first-run BACKFILL that retro-fits the anchor so future re-imports are idempotent.
  // Resolving rewrites the entry's id to the matched person so the write loop UPDATES (backfill-only)
  // instead of inserting a duplicate. Only visible (non-hidden) people are eligible so a suppressed
  // person is never silently resurrected. `contactIdToAttach` records the anchor to write per id.
  const contactIdToAttach = new Map<string, string>();
  const preparedHasContactId = prepared.some((p) => p.contactId);
  if (preparedHasContactId) {
    const visible = database
      .select({
        id: schema.people.id,
        phone: schema.people.phone,
        email: schema.people.email,
      })
      .from(schema.people)
      .where(eq(schema.people.hidden, 0))
      .all();
    const visibleIds = new Set(visible.map((r) => r.id));
    const identityToId = new Map<string, string>();
    for (const r of visible) {
      for (const key of [
        contactPointKey('phone', r.phone ?? ''),
        contactPointKey('email', r.email ?? ''),
      ]) {
        if (key && !identityToId.has(key)) identityToId.set(key, r.id);
      }
    }
    const contactsIdOwners = loadContactsIdOwners();
    for (const p of prepared) {
      if (!p.contactId) continue;
      const cidKey = contactsIdKey(p.contactId);
      if (!cidKey) continue;
      let targetId: string | undefined;
      const owner = contactsIdOwners.get(cidKey);
      if (owner && visibleIds.has(owner)) {
        targetId = owner;
      } else {
        for (const key of [
          contactPointKey('email', p.email ?? ''),
          contactPointKey('phone', p.phone ?? ''),
        ]) {
          if (key && identityToId.has(key)) {
            targetId = identityToId.get(key);
            break;
          }
        }
      }
      if (targetId && targetId !== p.id) p.id = targetId;
      // Record the anchor to (idempotently) attach — on the resolved existing person for backfill, or
      // on the freshly-inserted row otherwise. Keyed by the (possibly rewritten) id.
      contactIdToAttach.set(p.id, p.contactId);
    }
  }

  // Preload the signal fields of every row we might merge into, in a few
  // IN(...) queries instead of one SELECT per spreadsheet row. Kept up to date
  // as the loop inserts/merges, so repeated ids WITHIN one upload (multi-source
  // exports) fold together exactly like a re-upload would.
  type ExistingSignals = {
    messageCount: number;
    lastContactAt: number;
    contactAnchorReal: number;
    anchorPhaseZero: number;
    email: string | null;
    phone: string | null;
    source: string;
    mailingAddress: string | null;
    manualEditedAt: string | null;
    contactNote: string | null;
    birthdayMonth: number | null;
    birthdayDay: number | null;
    birthdayYear: number | null;
    photoUri: string | null;
  };
  const existingById = new Map<string, ExistingSignals>();
  const uniqueIds = [...new Set(prepared.map((p) => p.id))];
  for (let i = 0; i < uniqueIds.length; i += SQL_IN_CHUNK) {
    const ids = uniqueIds.slice(i, i + SQL_IN_CHUNK);
    const found = database
      .select({
        id: schema.people.id,
        messageCount: schema.people.messageCount,
        lastContactAt: schema.people.lastContactAt,
        contactAnchorReal: schema.people.contactAnchorReal,
        anchorPhaseZero: schema.people.anchorPhaseZero,
        email: schema.people.email,
        phone: schema.people.phone,
        source: schema.people.source,
        mailingAddress: schema.people.mailingAddress,
        manualEditedAt: schema.people.manualEditedAt,
        contactNote: schema.people.contactNote,
        birthdayMonth: schema.people.birthdayMonth,
        birthdayDay: schema.people.birthdayDay,
        birthdayYear: schema.people.birthdayYear,
        photoUri: schema.people.photoUri,
      })
      .from(schema.people)
      .where(inArray(schema.people.id, ids))
      .all();
    for (const row of found) {
      existingById.set(row.id, {
        messageCount: row.messageCount,
        lastContactAt: row.lastContactAt,
        contactAnchorReal: row.contactAnchorReal,
        anchorPhaseZero: row.anchorPhaseZero,
        email: row.email,
        phone: row.phone,
        source: row.source,
        mailingAddress: row.mailingAddress,
        manualEditedAt: row.manualEditedAt,
        contactNote: row.contactNote,
        birthdayMonth: row.birthdayMonth,
        birthdayDay: row.birthdayDay,
        birthdayYear: row.birthdayYear,
        photoUri: row.photoUri,
      });
    }
  }

  // Chunked transactions with a yield between chunks: one journal commit per
  // ~250 rows instead of per row, and the JS thread comes up for air so the
  // import screen stays responsive on multi-thousand-row uploads.
  for (let start = 0; start < prepared.length; start += IMPORT_TX_CHUNK) {
    const chunk = prepared.slice(start, start + IMPORT_TX_CHUNK);
    // Localize embedded `data:` contact photos into the persistent document dir BEFORE the
    // synchronous transaction (this is async file I/O). Only persist when this import would actually
    // set the column — a brand-new person, or an existing row that has no photo yet — so we never
    // do wasted decode/write work and never clobber a photo the person already has. Bounded
    // concurrency mirrors the contacts-import photo pipeline; results stay index-aligned with
    // `chunk` so the transaction can read them by position.
    const persistedPhotos: (string | undefined)[] = await mapWithConcurrency(
      chunk,
      PHOTO_PERSIST_CONCURRENCY,
      (p) => {
        if (!p.photoUri) return Promise.resolve(undefined);
        const existing = existingById.get(p.id);
        if (existing?.photoUri) return Promise.resolve(undefined);
        return persistContactPhoto(p.photoUri, p.id);
      },
    );
    rawDb.withTransactionSync(() => {
      for (let j = 0; j < chunk.length; j++) {
        const p = chunk[j];
        const persistedPhoto = persistedPhotos[j];
        // Anchor ONLY to a real past-message date. A supplied date at/after the
        // import run moment (`now`) is the export/run stamp — not a message — so
        // it must never promote the row to a real contact (see William Mainguy:
        // a device contact whose messages import stamped the export second).
        // `realDate` is undefined for a run-stamp / future / missing date, which
        // makes the row behave exactly like a date-less placeholder re-import.
        const realDate =
          p.lastContactAt !== undefined && isRealImportContactDate(p.lastContactAt, now)
            ? p.lastContactAt
            : undefined;
        const hasLastContact = realDate !== undefined;
        const existing = existingById.get(p.id);
        if (existing) {
          // Re-import / multi-source safe: keep the strongest message signal
          // and the most recent contact, and backfill any contact detail we
          // didn't have.
          const nextMessageCount = Math.max(existing.messageCount, p.messageCount);
          // Fold the incoming row's anchor into the stored one with the shared
          // promote-safe rule: a real date supplied now PROMOTES a placeholder
          // (replacing the import stamp), a date-less re-import never demotes an
          // existing real anchor, and a newer import stamp never overwrites — or
          // masquerades as — an older genuine contact date.
          const incomingReal = hasLastContact ? 1 : 0;
          const anchor = mergeContactAnchor(
            {
              lastContactAt: existing.lastContactAt,
              contactAnchorReal: existing.contactAnchorReal,
              anchorPhaseZero: existing.anchorPhaseZero,
            },
            {
              // A date-less re-import carries no anchor of its own — feed the
              // existing stamp back so it can only ever preserve, never inject.
              lastContactAt: hasLastContact ? (realDate as number) : existing.lastContactAt,
              contactAnchorReal: incomingReal,
              anchorPhaseZero: incomingReal,
            },
          );
          const nextLastContact = anchor.lastContactAt;
          const nextAnchorReal = anchor.contactAnchorReal;
          const nextPhaseZero = anchor.anchorPhaseZero;
          const nextEmail = existing.email ?? p.email ?? null;
          const nextPhone = existing.phone ?? p.phone ?? null;
          // Upgrade a generic 'import' row to its social label on re-import so a
          // previously-imported Meta person starts matching the Social chip.
          // Only ever upgrades from 'import' — never clobbers a 'contacts' /
          // 'calendar' / 'seed' origin (those carry scoring/labelling meaning).
          const nextSource =
            p.socialSource && existing.source === 'import' ? p.socialSource : existing.source;
          // Backfill profile fields only when the stored value is empty — never
          // clobber a note/address/birthday the user already has (mirrors the
          // email/phone backfill above; the sheet only fills the gaps).
          //
          // Mailing address is the ONE exception to plain fill-empty: when Dunbar
          // already holds a STREET-ONLY line and the import supplies the CITY (the
          // desktop Contacts postal path), plain `existing ?? incoming` would see a
          // non-empty value and skip, stranding the friend city-less (un-placeable
          // on the roster). So when the stored address is non-empty AND NOT
          // manually protected, merge in ONLY the broad-area components (city /
          // region / postal / country) it's missing — never overwriting an existing
          // component, never touching a manually-edited address.
          const mailingProtected =
            parseManualEdits(existing.manualEditedAt).mailingAddress != null;
          const incomingMailing = p.mailingAddress ?? null;
          const existingMailingBlank = (existing.mailingAddress ?? '').trim() === '';
          const incomingMailingBlank = (incomingMailing ?? '').trim() === '';
          let nextMailingAddress: string | null;
          if (existingMailingBlank) {
            nextMailingAddress = existing.mailingAddress ?? incomingMailing;
          } else if (mailingProtected || incomingMailingBlank) {
            nextMailingAddress = existing.mailingAddress;
          } else {
            nextMailingAddress = mergeMissingAddressComponents(
              existing.mailingAddress,
              incomingMailing,
            );
          }
          // A real city/region merged into a previously un-placeable street-only
          // line supersedes any low-confidence guess/linkedin location tag.
          const mailingComponentsMerged =
            !existingMailingBlank &&
            !!nextMailingAddress &&
            nextMailingAddress !== existing.mailingAddress;
          const nextContactNote = existing.contactNote ?? p.notes ?? null;
          const hasExistingBirthday =
            existing.birthdayMonth != null && existing.birthdayDay != null;
          const nextBirthdayMonth = hasExistingBirthday
            ? existing.birthdayMonth
            : (p.birthday?.month ?? null);
          const nextBirthdayDay = hasExistingBirthday
            ? existing.birthdayDay
            : (p.birthday?.day ?? null);
          const nextBirthdayYear = hasExistingBirthday
            ? existing.birthdayYear
            : (p.birthday?.year ?? null);
          // Backfill a photo only when the row has none — never clobber a real photo the user or a
          // Contacts import already set. `persistedPhoto` is undefined unless we localized one above.
          const nextPhotoUri = existing.photoUri ?? persistedPhoto ?? null;
          const changed =
            nextMessageCount !== existing.messageCount ||
            nextLastContact !== existing.lastContactAt ||
            nextAnchorReal !== existing.contactAnchorReal ||
            nextPhaseZero !== existing.anchorPhaseZero ||
            nextSource !== existing.source ||
            (!existing.email && !!p.email) ||
            (!existing.phone && !!p.phone) ||
            (!existing.mailingAddress && !!p.mailingAddress) ||
            mailingComponentsMerged ||
            (!existing.contactNote && !!p.notes) ||
            (!hasExistingBirthday && !!p.birthday) ||
            (!existing.photoUri && !!persistedPhoto);
          if (changed) {
            database
              .update(schema.people)
              .set({
                messageCount: nextMessageCount,
                lastContactAt: nextLastContact,
                contactAnchorReal: nextAnchorReal,
                // Phase 0 once a clean-reset anchor exists on either side (real
                // date or a prior Skip); a pure placeholder stays staggered.
                anchorPhaseZero: nextPhaseZero,
                email: nextEmail,
                phone: nextPhone,
                source: nextSource,
                mailingAddress: nextMailingAddress,
                contactNote: nextContactNote,
                birthdayMonth: nextBirthdayMonth,
                birthdayDay: nextBirthdayDay,
                birthdayYear: nextBirthdayYear,
                photoUri: nextPhotoUri,
              })
              .where(eq(schema.people.id, p.id))
              .run();
            existingById.set(p.id, {
              messageCount: nextMessageCount,
              lastContactAt: nextLastContact,
              contactAnchorReal: nextAnchorReal,
              anchorPhaseZero: nextPhaseZero,
              email: nextEmail,
              phone: nextPhone,
              source: nextSource,
              mailingAddress: nextMailingAddress,
              manualEditedAt: existing.manualEditedAt,
              contactNote: nextContactNote,
              birthdayMonth: nextBirthdayMonth,
              birthdayDay: nextBirthdayDay,
              birthdayYear: nextBirthdayYear,
              photoUri: nextPhotoUri,
            });
            // A now-complete address (a real city merged into a street-only line)
            // outranks and clears any stale guess/linkedin location tag.
            if (mailingComponentsMerged) clearGuessAndLinkedinTags(p.id);
            updated += 1;
          }
          // Durable invariant: when THIS import resolved a REAL last-contact date
          // (a placeholder re-import supplies none and must stay date-less), the
          // person reads "Last connected" — so persist that date as a neutral
          // Imported touchpoint dated at the resolved anchor (`nextLastContact`),
          // never the import moment. Idempotent upsert, so re-imports refresh the
          // one row instead of stacking duplicates.
          if (hasLastContact) writeImportedTouchpoint(database, p.id, nextLastContact);
          // First-run BACKFILL: retro-fit the stable-id anchor onto a person this
          // re-import matched by phone/email, so every SUBSEQUENT re-import (even
          // after the user edits a phone/email) resolves by stable id and never
          // duplicates. Idempotent (deterministic id + onConflictDoNothing).
          {
            const anchorId = contactIdToAttach.get(p.id);
            if (anchorId) attachContactsIdPoint(database, p.id, anchorId, now);
          }
          continue;
        }

        const insertLastContact = hasLastContact ? (realDate as number) : now;
        // Real when the row supplied a contact date; otherwise a placeholder.
        const insertAnchorReal = hasLastContact ? 1 : 0;
        database
          .insert(schema.people)
          .values({
            id: p.id,
            name: p.display,
            initials: initialsFromName(p.display),
            circle: 'network',
            cadence: cadenceWordFor('network'),
            channelLabel: 'from Spreadsheet',
            email: p.email,
            phone: p.phone,
            messageCount: p.messageCount,
            inContacts: 1,
            lastContactAt: insertLastContact,
            contactAnchorReal: insertAnchorReal,
            // Real-dated imports keep phase 0; placeholder stamps stay staggered.
            anchorPhaseZero: insertAnchorReal,
            // Persist the social origin (Meta import) so this person matches the
            // Network "Social" chip; plain spreadsheet/iMessage rows fall back to
            // the generic 'import' label.
            source: p.socialSource ?? 'import',
            mailingAddress: p.mailingAddress ?? null,
            contactNote: p.notes ?? null,
            birthdayMonth: p.birthday?.month ?? null,
            birthdayDay: p.birthday?.day ?? null,
            birthdayYear: p.birthday?.year ?? null,
            // The AddressBook likeness the helper embedded, localized to the document dir above
            // (undefined when the row carried no photo) so the card renders a face, not initials.
            photoUri: persistedPhoto ?? null,
            createdAt: now,
          })
          .run();
        added += 1;
        existingById.set(p.id, {
          messageCount: p.messageCount,
          lastContactAt: insertLastContact,
          contactAnchorReal: insertAnchorReal,
          anchorPhaseZero: insertAnchorReal,
          email: p.email ?? null,
          phone: p.phone ?? null,
          source: p.socialSource ?? 'import',
          mailingAddress: p.mailingAddress ?? null,
          manualEditedAt: null,
          contactNote: p.notes ?? null,
          birthdayMonth: p.birthday?.month ?? null,
          birthdayDay: p.birthday?.day ?? null,
          birthdayYear: p.birthday?.year ?? null,
          photoUri: persistedPhoto ?? null,
        });
        // Anchor the freshly-created person to its stable source id so a later
        // re-import (even after the user corrects a phone/email/name) recognises
        // this SAME row instead of inserting a duplicate.
        {
          const anchorId = contactIdToAttach.get(p.id);
          if (anchorId) attachContactsIdPoint(database, p.id, anchorId, now);
        }
        // A real-dated import (`insertAnchorReal === 1`) reads "Last connected"
        // — persist that date as a neutral Imported touchpoint so the timeline
        // is never empty for it. A placeholder ("Added") import writes nothing.
        if (hasLastContact) writeImportedTouchpoint(database, p.id, insertLastContact);
        // Re-hide a permanently-removed person the moment they're re-imported.
        // Strong phone/email match always; for a name-keyed social source
        // (Instagram / Messenger / Facebook) that carries NO strong key, the
        // source-scoped `namesrc:` composite lets a deleted name-only person be
        // re-hidden on re-import from the same source. Passing `p.socialSource`
        // is what enables the composite — plain CSV/iMessage rows carry none.
        if (
          anyImportKeySuppressed(suppressed, {
            name: p.name,
            email: p.email,
            phone: p.phone,
            source: p.socialSource,
          })
        ) {
          database.update(schema.people).set({ hidden: 1 }).where(eq(schema.people.id, p.id)).run();
        }
      }
    });
    await new Promise((res) => setTimeout(res, 0));
  }

  return { added, updated };
}

const YEAR_MS = 365 * DAY_MS;

/** A single calendar meet-up with one attendee, keyed by their email. */
export type CalendarMeeting = {
  /** lowercased email — the stable identity for a calendar-derived person */
  email: string;
  name: string;
  occurredAt: number;
  /** free-text place from the event's `location`, when set */
  location?: string;
  /** event title from the event's `summary`, when set */
  title?: string;
  /** event description/notes from the event's `description`, when set */
  description?: string;
};

/**
 * The person who ALREADY owns each of `emails`, across EVERY person — HIDDEN
 * INCLUDED — keyed by the normalized email.
 *
 * A calendar attendee is minted under a synthetic `cal_<email>` id, so an
 * `onConflictDoNothing` insert only ever recognises a row this importer created
 * itself. Someone the user already has under any other id scheme (`contact_…`,
 * `imp_…`, `manual_…`) is invisible to it and gets a duplicate row. Hidden rows
 * must be matched too: a soft-deleted person is still that person, and skipping
 * them re-mints a duplicate that the device-sync merge (which groups on
 * `email:`) collapses again on the next pass — an endless people-count churn
 * that keeps every sync "changed".
 *
 * Matching is EMAIL-ONLY (the only identity a calendar attendee carries) in the
 * same `email:<normalized>` keyspace as `identityKeys` / `contactPointKey`, so a
 * friend's SECOND address in `contact_points` resolves too. This is a lookup
 * ONLY — nothing here writes, so a hidden person stays hidden. The importer's
 * own `cal_<email>` row wins when it exists (steady state is unchanged);
 * otherwise the lowest id wins so the choice is stable across passes.
 */
function calendarAttendeeOwners(emails: Iterable<string>): Map<string, string> {
  const wanted = new Set(emails);
  const owners = new Map<string, string>();
  if (!db || wanted.size === 0) return owners;

  const claim = (email: string, personId: string) => {
    if (!wanted.has(email)) return;
    const current = owners.get(email);
    if (current === `cal_${email}`) return;
    if (current == null || personId === `cal_${email}` || personId < current) {
      owners.set(email, personId);
    }
  };

  const rows = db
    .select({ id: schema.people.id, email: schema.people.email })
    .from(schema.people)
    .all();
  for (const r of rows) {
    const email = normalizeEmail(r.email);
    if (email) claim(email, r.id);
  }
  for (const [personId, keys] of loadContactPointKeys()) {
    for (const email of wanted) {
      if (keys.has(`email:${email}`)) claim(email, personId);
    }
  }
  return owners;
}

/**
 * Record calendar meet-ups idempotently. Each (email, occurredAt) becomes one
 * touchpoint with a deterministic id, so re-scanning overlapping windows never
 * double-counts. Creates the backing person on first sight — unless that
 * identity is ALREADY somebody in the graph (see {@link calendarAttendeeOwners}),
 * in which case the meetings attach to them and no `cal_<email>` row is minted.
 * Returns the emails that gained a new meeting so the caller can recompute just
 * those people.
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
  const suppressed = suppressedKeySet();

  // Pick the best display name we've seen for each email this batch (prefer a
  // full name with a space over a bare email local-part). Clean each candidate
  // first so a calendar attendee's "Finnegan, Tara @ Vancouver" is stored and
  // shown as "Tara Finnegan" (and matches contact rows more readily).
  const bestName = new Map<string, string>();
  for (const m of meetings) {
    const email = normalizeEmail(m.email);
    if (!email) continue;
    let cleaned = normalizePersonName(m.name);
    // A calendar attendee with no real display name arrives as a bare email
    // local-part ("leah.vanidestine"); derive a spaced "Leah Vanidestine" so the
    // prefer-a-name-with-a-space logic below can pick it over the raw handle.
    if (!cleaned.includes(' ')) cleaned = prettifyLocalPartName(cleaned);
    const cur = bestName.get(email);
    if (!cur || (!cur.includes(' ') && cleaned.includes(' '))) bestName.set(email, cleaned);
  }

  // Who each attendee ALREADY is, hidden people included — read once for the
  // whole batch so the create-vs-attach decision is made against every person,
  // not just the `cal_<email>` rows this importer happens to own.
  const owners = calendarAttendeeOwners(bestName.keys());
  /** email → the person row this batch's meetings hang off. */
  const personIdFor = new Map<string, string>();

  for (const [email, name] of bestName) {
    const id = `cal_${email}`;
    const existingId = owners.get(email);
    if (existingId != null && existingId !== id) {
      // Already in the graph under another id scheme. Attach their meetings to
      // that row and mint nothing: the duplicate `cal_<email>` we used to create
      // here is exactly what the device-sync merge kept collapsing every pass.
      // Nothing about them is written — an intentionally hidden person stays
      // hidden, and their name/fields stay as the user left them.
      personIdFor.set(email, existingId);
      continue;
    }
    personIdFor.set(email, id);
    const inserted = database
      .insert(schema.people)
      .values({
        id,
        name,
        initials: initialsFromName(name),
        circle: 'network',
        cadence: cadenceWordFor('network'),
        channelLabel: 'from Calendar',
        email,
        lastContactAt: now,
        source: 'calendar',
        createdAt: now,
      })
      .onConflictDoNothing()
      .run();

    // Re-hide a permanently-removed person the moment they're re-imported —
    // only on a strong phone/email match, never a bare shared name.
    if (inserted.changes > 0 && anyImportKeySuppressed(suppressed, { name, email })) {
      database.update(schema.people).set({ hidden: 1 }).where(eq(schema.people.id, id)).run();
    }

    if (name.includes(' ')) {
      database
        .update(schema.people)
        .set({ name, initials: initialsFromName(name) })
        .where(and(eq(schema.people.id, id), eq(schema.people.source, 'calendar')))
        .run();
    }
  }

  let newMeetings = 0;
  // Whether this batch changed ANY row (a new meeting, or a backfilled
  // location/title/description on an existing one). Drives the version bump
  // below so reactive views re-read — see the bump note at the end.
  let changed = false;
  const affected = new Set<string>();
  for (const m of meetings) {
    const email = normalizeEmail(m.email);
    if (!email) continue;
    const id = `cal_${email}_${m.occurredAt}`;
    const location = m.location?.trim() || null;
    const title = m.title?.trim() || null;
    const description = m.description?.trim() || null;
    const result = database
    .insert(schema.touchpoints)
    .values({
        id,
        personId: personIdFor.get(email) ?? `cal_${email}`,
      kind: 'Met up',
        detail: 'met up',
        occurredAt: m.occurredAt,
      source: 'calendar',
        location,
        title,
        description,
    })
    .onConflictDoNothing()
    .run();
    if (result.changes > 0) {
      newMeetings += 1;
      changed = true;
      affected.add(email);
    } else {
      // Re-scan backfill: a meet-up recorded before the location/title/description
      // columns existed (or before the event carried them) gets them filled in
      // now. Only touches rows still missing the value, so it never overwrites
      // and doesn't inflate the new-meeting count.
      if (location) {
        const r = database
          .update(schema.touchpoints)
          .set({ location })
          .where(and(eq(schema.touchpoints.id, id), isNull(schema.touchpoints.location)))
          .run();
        if (r.changes > 0) changed = true;
      }
      if (title) {
        const r = database
          .update(schema.touchpoints)
          .set({ title })
          .where(and(eq(schema.touchpoints.id, id), isNull(schema.touchpoints.title)))
          .run();
        if (r.changes > 0) changed = true;
      }
      if (description) {
        const r = database
          .update(schema.touchpoints)
          .set({ description })
          .where(and(eq(schema.touchpoints.id, id), isNull(schema.touchpoints.description)))
          .run();
        if (r.changes > 0) changed = true;
      }
    }
  }

  // Invalidate reactive reads (`useCalendarMeetups` → the Where map/timeline, and
  // every other `useDbValue`) whenever this write actually changed data. On the
  // desktop/web build (sql.js) there is NO native SQLite change listener, so an
  // import that omits this bump lands rows in the DB that the Where view never
  // re-reads — the reported "connected another calendar, but its events didn't
  // show up in Where". Covers the Google-OAuth import, the on-device scan, and
  // restore; a pure no-op re-scan (no new rows, nothing backfilled) skips it.
  if (changed) bumpVersion();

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
  // Resolve the same way `recordCalendarMeetings` did, so an attendee whose
  // meetings attached to a pre-existing row is aggregated on THAT row instead of
  // a `cal_<email>` id that was never minted. The `source = 'calendar'` guard
  // below still keeps calendar data from overwriting a Contacts/manual person.
  const owners = calendarAttendeeOwners(emails);

  for (const email of emails) {
    const id = owners.get(email) ?? `cal_${email}`;
    const agg = database
      .select({ total: count(), last: max(schema.touchpoints.occurredAt) })
      .from(schema.touchpoints)
      .where(and(eq(schema.touchpoints.personId, id), eq(schema.touchpoints.source, 'calendar')))
      .get();

    const total = agg?.total ?? 0;
    if (total === 0) continue;

    // Reps + last-contact only; the unified scoring pass owns the circle. The
    // last-contact now comes from a real meeting touchpoint, so mark it real.
    database
      .update(schema.people)
      .set({
        repsInPerson: total,
        lastContactAt: Number(agg?.last ?? Date.now()),
        // A real meeting is a real contact — mark it real AND pin phase to 0.
        contactAnchorReal: 1,
        anchorPhaseZero: 1,
      })
      .where(and(eq(schema.people.id, id), eq(schema.people.source, 'calendar')))
      .run();
  }
}

/**
 * What {@link queryCalendarMeetups} reads: the calendar touchpoints, every person row (hidden included,
 * for attendee resolution) and the contact points those identities are matched through. Named off the
 * schema rather than spelled out, because the gate compares these against the table names the native
 * change stream reports — a typo here would silently stop it noticing a real write.
 */
const CALENDAR_MEETUP_TABLES = [
  getTableName(schema.touchpoints),
  getTableName(schema.people),
  getTableName(schema.contactPoints),
];

/**
 * Every calendar-sourced meeting row paired with its (non-hidden) person, for
 * the Where timeline. Returns the raw per-attendee touchpoints; grouping into
 * meet-ups by day + place is the pure `buildMeetups` helper's job. Empty on web
 * / no-database. Mirrors `queryPeople`'s two-scan + JS-join style (the repo
 * doesn't use SQL joins).
 */
const calendarMeetupCache: ReadSetCache<MeetupTouchpoint[]> = { baseline: null, value: null };

export async function listCalendarMeetups(): Promise<MeetupTouchpoint[]> {
  // Gated because this is the single most expensive reactive loader in the app — a full touchpoint
  // scan, a full 9-column scan of every person, and a locale-collated sort of every visible one, which
  // the device log clocked at 378–706ms on EVERY store bump while the Where tab is mounted. Serving the
  // previous array also keeps its identity stable, so `buildMeetups` and the map's marker memos below
  // it skip too.
  return timedLoad('calendarMeetups', () =>
    serveFromReadSet(calendarMeetupCache, CALENDAR_MEETUP_TABLES, queryCalendarMeetups),
  );
}

/** The synchronous body of {@link listCalendarMeetups}, split out only so it can be timed as one span. */
function queryCalendarMeetups(): MeetupTouchpoint[] {
  if (!db) return [];
  const rows = db
    .select({
      personId: schema.touchpoints.personId,
      occurredAt: schema.touchpoints.occurredAt,
      location: schema.touchpoints.location,
      title: schema.touchpoints.title,
      description: schema.touchpoints.description,
    })
    .from(schema.touchpoints)
    .where(eq(schema.touchpoints.source, 'calendar'))
    .all();
  if (rows.length === 0) return [];

  // Load ALL people — HIDDEN INCLUDED. An attendee's backing row is often a
  // hidden, email-only calendar/import shadow (`imp_<email>` / `cal_<email>`)
  // that the sync-merge left behind; filtering `hidden = 0` here silently
  // DROPPED those attendees from the event card (the reported bug: an event
  // with two attendees showed only one). We keep every row and instead RESOLVE
  // each attendee to the best real person by identity below.
  const peopleRows = db
    .select({
      id: schema.people.id,
      name: schema.people.name,
      initials: schema.people.initials,
      photoThumb: schema.people.photoThumb,
      photoUri: schema.people.photoUri,
      email: schema.people.email,
      phone: schema.people.phone,
      source: schema.people.source,
      hidden: schema.people.hidden,
    })
    .from(schema.people)
    .all();
  const byId = new Map(peopleRows.map((p) => [p.id, p]));

  type CalPersonRow = (typeof peopleRows)[number];

  // Every normalized identity key (`email:…` / `phone:…`) a person owns — their
  // primary handle UNIONed with all their `contact_points`, so a friend's SECOND
  // address resolves too (here Paola's `paola@vueltasur.com` lives in her
  // contact points; her primary is a different address).
  const contactPointKeys = loadContactPointKeys();
  const keysOf = (p: CalPersonRow): Set<string> => {
    const keys = new Set<string>();
    const pk = phoneKey(p.phone ?? '');
    if (pk) keys.add(`phone:${pk}`);
    const email = normalizeEmail(p.email);
    if (email) keys.add(`email:${email}`);
    const extra = contactPointKeys.get(p.id);
    if (extra) for (const k of extra) keys.add(k);
    return keys;
  };

  // Preference when several people share an identity: a real, VISIBLE address-book
  // contact (name + photo) wins over a bare calendar/import row, which wins over a
  // hidden shadow. Lower rank = better.
  const rank = (p: CalPersonRow): number =>
    p.hidden ? 2 : p.source === 'contacts' ? 0 : 1;

  // Index every identity key owned by a VISIBLE (non-hidden) person to that
  // person, best-rank-first (ties broken by id for stability). This lets an
  // email-only attendee resolve to the friend who actually owns that address.
  const ownerByKey = new Map<string, CalPersonRow>();
  const rankedVisible = peopleRows
    .filter((p) => !p.hidden)
    .sort((a, z) => rank(a) - rank(z) || a.id.localeCompare(z.id));
  for (const p of rankedVisible) {
    for (const key of keysOf(p)) {
      if (!ownerByKey.has(key)) ownerByKey.set(key, p);
    }
  }

  // Resolve a touchpoint's attendee to the best real person: prefer a visible
  // owner of any of the attendee's identities; else fall back to the attendee's
  // own row (even when hidden) so the attendee is NEVER dropped. Undefined only
  // when the attendee has no person row at all (nothing to show).
  const resolveAttendee = (personId: string): CalPersonRow | undefined => {
    const self = byId.get(personId);
    const keys = self ? keysOf(self) : (contactPointKeys.get(personId) ?? new Set<string>());
    let best: CalPersonRow | undefined;
    for (const key of keys) {
      const owner = ownerByKey.get(key);
      if (owner && (!best || rank(owner) < rank(best))) best = owner;
    }
    return best ?? self;
  };

  const out: MeetupTouchpoint[] = [];
  for (const r of rows) {
    const person = resolveAttendee(r.personId);
    if (!person) continue;
    out.push({
      occurredAt: r.occurredAt,
      location: r.location,
      title: r.title,
      description: r.description,
      person: {
        id: person.id,
        name: person.name,
        initials: person.initials,
        // Same resolver the friends-list / person-detail path uses: inline thumb
        // wins (survives device sync), else the stored full uri, else initials.
        photoUri: displayPhotoUri(person.photoThumb, person.photoUri),
      },
    });
  }
  return out;
}

// --- Unified cross-source scoring ----------------------------------------

/**
 * Weighted closeness score. Messages and meeting cadence each contribute up to
 * 60 points. Being a saved contact (with a photo) adds a small base. A
 * multi-source reinforcement multiplier rewards agreement across signals — the
 * same person found in messages AND contacts AND calendar scores far higher
 * than any single signal alone.
 */
function closenessScore(s: {
  messageCount: number;
  meetingsRecent: number;
  inContacts: boolean;
  hasPhoto: boolean;
}): number {
  const messagePts = Math.min(60, s.messageCount * 1.5);
  const meetingPts = Math.min(60, s.meetingsRecent * 4);
  const contactPts = (s.inContacts ? 10 : 0) + (s.hasPhoto ? 5 : 0);
  const base = messagePts + meetingPts + contactPts;
  const sources =
    (s.messageCount > 0 ? 1 : 0) +
    (s.meetingsRecent > 0 ? 1 : 0) +
    (s.inContacts ? 1 : 0);
  const multiplier = 1 + 0.25 * Math.max(0, sources - 1);
  return Math.round(base * multiplier);
}

/** Which duplicate becomes canonical when merging by identity (higher wins). */
export function mergeRank(p: PersonRow): number {
  let r = 0;
  if (p.circleLocked) r += 100; // never discard a user-curated record
  if (p.source === 'contacts') r += 8;
  if (p.inContacts) r += 4;
  if (p.photoUri) r += 2;
  if (p.name.includes(' ')) r += 1;
  return r;
}

/** Closeness order used to resolve conflicting locked circles (Inner is innermost). */
export const CIRCLE_MERGE_RANK: Record<CircleKey, number> = {
  inner: 0,
  close: 1,
  friends: 2,
  acquaintances: 3,
  network: 4,
};

/** Free / consumer mail providers — a shared domain here means nothing (millions share it). */
const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'ymail.com',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'gmx.com',
]);

/** Lowercase, trim, and collapse internal whitespace — the identity form of a name. */
export function normalizeFullName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Domain part of an email (after `@`), lowercased; '' when absent. */
function emailDomain(email: string | null | undefined): string {
  if (!email) return '';
  const at = email.toLowerCase().indexOf('@');
  return at > 0 ? email.toLowerCase().slice(at + 1) : '';
}

/** Local part of an email (before `@`), lowercased and stripped to letters/digits. */
function emailLocalPart(email: string | null | undefined): string {
  if (!email) return '';
  const at = email.toLowerCase().indexOf('@');
  const local = at > 0 ? email.toLowerCase().slice(0, at) : email.toLowerCase();
  return local.replace(/[^a-z0-9]/g, '');
}

/**
 * Break a display name into comparable alphabetic tokens for FUZZY matching.
 * Uses the shared `nameTokens` normalizer, so a `Last, First` comma form is
 * reordered, a trailing " @ location"/parenthetical qualifier is stripped, and
 * honorifics/edge-punctuation are dropped before tokenizing (lower-cased,
 * letters-only). `compact` is the letters-only concatenation in first→last
 * order (`janedoe`) so email-local-part spellings line up with a real
 * "Jane Doe"; `sorted` is the same letters with tokens sorted, an
 * ORDER-INDEPENDENT key so "Finnegan, Tara" and "Tara Finnegan" collide.
 */
type NameShape = {
  tokens: string[];
  compact: string;
  sorted: string;
  first: string;
  last: string;
  multiword: boolean;
};
function nameShape(name: string): NameShape {
  const tokens = nameTokens(name);
  const compact = tokens.join('');
  const sorted = [...tokens].sort().join('');
  return {
    tokens,
    compact,
    sorted,
    first: tokens[0] ?? '',
    last: tokens[tokens.length - 1] ?? '',
    multiword: tokens.length >= 2,
  };
}

/**
 * Prefer the longest / most complete name: a name with a space (a real
 * first+last) always beats a bare single token; among equals, the longer wins.
 */
export function isMoreCompleteName(candidate: string, current: string): boolean {
  const c = candidate.trim();
  const cur = current.trim();
  const cHasSpace = c.includes(' ');
  const curHasSpace = cur.includes(' ');
  if (cHasSpace !== curHasSpace) return cHasSpace;
  return c.length > cur.length;
}

/**
 * The last-contact anchor columns, isolated for the merge/promote rule. The two
 * `demoted*` stash columns are OPTIONAL — a row (or a peer snapshot) that predates
 * them simply carries `undefined`, which reads as "nothing was demoted" — so the
 * merge behaves exactly as before for any anchor that was never demoted.
 */
type ContactAnchor = {
  lastContactAt: number;
  contactAnchorReal: number;
  anchorPhaseZero: number;
  /** The real date a deliberate DEMOTE stashed aside (see `demoteContactAnchors`); `null`/absent = none. */
  demotedLastContactAt?: number | null;
  /** The pre-demote `anchorPhaseZero` a demote stashed aside; `null`/absent = none. */
  demotedAnchorPhaseZero?: number | null;
};

/**
 * Merge the last-contact anchor of two identity-duplicate rows WITHOUT ever
 * letting a placeholder import stamp masquerade as — or overwrite — a real
 * contact date, AND without letting a peer's STALE real date re-promote an anchor
 * this side deliberately demoted. This is the promote-safe, demote-aware rule:
 *
 *  - A real date that equals a date EITHER side deliberately DEMOTED
 *    (`demotedLastContactAt`) is SUPPRESSED — treated as not-real. When one
 *    device demotes an unverified import anchor (`reconcileImportedTouchpoints`
 *    sets `contactAnchorReal = 0`, `lastContactAt = createdAt`, and stashes the
 *    real date in `demotedLastContactAt`) but the peer still holds that same date
 *    as a live real anchor, the peer's copy is stale: a later demote outranks an
 *    older real anchor, mirroring `resolveHiddenState`. Both sides then converge
 *    to the placeholder instead of the phone being re-promoted every sync.
 *  - Otherwise the survivor is REAL when EITHER side has a (non-suppressed) real
 *    date; a real date is never demoted to a placeholder by a merge.
 *  - When the survivor is real, the anchor is the NEWEST *surviving real* date.
 *    Placeholder stamps (e.g. a Contacts import's `now`) are ignored, so a
 *    genuine — but older — interaction date is never overwritten by a newer
 *    import stamp.
 *  - When NEITHER side has a surviving real date, keep the newest PLACEHOLDER
 *    stamp — never a suppressed real date (which would silently re-promote the
 *    very date that was demoted), so the peer's stale real `D` can't leak back in
 *    as `lastContactAt`.
 *  - `anchorPhaseZero` is OR'd so a clean reset (a real contact OR a neutral
 *    Skip) on either side keeps phase 0; a pure placeholder stays staggered.
 *
 * Pure so both the automatic identity merge and the spreadsheet re-import merge
 * can share it and it stays unit-testable without a database. NOTE: convergence
 * requires BOTH peers to run this demote-aware merge — a peer on an older build
 * has no `demotedLastContactAt` to contribute, so it keeps re-promoting until it
 * updates.
 */
export function mergeContactAnchor(a: ContactAnchor, b: ContactAnchor): ContactAnchor {
  // Dates deliberately demoted on EITHER side. A live real anchor equal to one of
  // these is a peer's stale copy that hasn't been demoted yet → suppress it.
  const demoted = new Set<number>();
  if (a.demotedLastContactAt != null && a.demotedLastContactAt > 0) demoted.add(a.demotedLastContactAt);
  if (b.demotedLastContactAt != null && b.demotedLastContactAt > 0) demoted.add(b.demotedLastContactAt);

  const isSurvivingReal = (side: ContactAnchor): boolean =>
    side.contactAnchorReal === 1 && !demoted.has(side.lastContactAt);

  const realDates: number[] = [];
  const placeholderDates: number[] = [];
  for (const side of [a, b]) {
    if (isSurvivingReal(side)) realDates.push(side.lastContactAt);
    // A SUPPRESSED real date (real=1 but demoted) contributes NOTHING — neither a
    // real date nor a placeholder — so it can never resurface as `lastContactAt`.
    else if (side.contactAnchorReal !== 1) placeholderDates.push(side.lastContactAt);
  }

  const anyReal = realDates.length > 0;
  const lastContactAt = anyReal
    ? Math.max(...realDates)
    : placeholderDates.length > 0
      ? Math.max(...placeholderDates)
      : // Both sides were suppressed-real (e.g. two peers each demoted the same
        // date) — fall back to the max stamp so the result stays total.
        Math.max(a.lastContactAt, b.lastContactAt);

  return {
    lastContactAt,
    contactAnchorReal: anyReal ? 1 : 0,
    anchorPhaseZero: a.anchorPhaseZero || b.anchorPhaseZero ? 1 : 0,
  };
}

/**
 * UNION/FILL field precedence applied when folding duplicate `p` into the
 * canonical `canon`. Keeps ALL data: strongest signal counters (max), the
 * newest REAL contact anchor (see `mergeContactAnchor`), OR'd boolean flags,
 * the preferred photo, backfilled phone/email, and the most complete name.
 * Shared by the automatic identity merge and the manual "Review duplicates"
 * merge so both behave identically.
 */
function mergedFields(canon: PersonRow, p: PersonRow): Partial<PersonRow> {
  const takeName = isMoreCompleteName(p.name, canon.name);
  const anchor = mergeContactAnchor(canon, p);
  return {
    emailCount: Math.max(canon.emailCount, p.emailCount),
    messageCount: Math.max(canon.messageCount, p.messageCount),
    lastContactAt: anchor.lastContactAt,
    contactAnchorReal: anchor.contactAnchorReal,
    // A clean-reset anchor on either side survives the merge (phase 0 wins).
    anchorPhaseZero: anchor.anchorPhaseZero,
    inContacts: canon.inContacts || p.inContacts ? 1 : 0,
    circleLocked: canon.circleLocked || p.circleLocked ? 1 : 0,
    // Keep the most recent manual-move stamp so a duplicate-merge never drops the
    // freshest circle intent (null = "no manual move on record" on either side).
    circleUpdatedAt:
      canon.circleUpdatedAt == null
        ? p.circleUpdatedAt ?? null
        : p.circleUpdatedAt == null
          ? canon.circleUpdatedAt
          : Math.max(canon.circleUpdatedAt, p.circleUpdatedAt),
    // A merge must never resurface a permanently-removed person: if either
    // side was hidden, the survivor stays hidden.
    hidden: canon.hidden || p.hidden ? 1 : 0,
    photoUri: canon.photoUri ?? p.photoUri ?? null,
    // Keep whichever side already has an inline thumbnail so the survivor stays
    // renderable on a synced device; the backfill regenerates it otherwise.
    photoThumb: canon.photoThumb || p.photoThumb || null,
    // Backfill a contact detail the canonical lacks from the duplicate.
    email: canon.email ?? p.email ?? null,
    phone: canon.phone ?? p.phone ?? null,
    name: takeName ? p.name : canon.name,
    initials: takeName ? initialsFromName(p.name) : canon.initials,
  };
}

/**
 * The circle a merged survivor must keep to preserve a user's manual choice.
 * Returns the innermost (highest-priority) circle among any `circleLocked`
 * members, or null when nothing in the group was user-curated (callers then
 * fall back to the normal computed circle). When two locked records disagree,
 * Inner > Close > Friends > Acquaintances > Network wins — we never silently
 * demote someone the user pulled closer.
 */
function lockedSurvivorCircle(members: PersonRow[]): CircleKey | null {
  let best: CircleKey | null = null;
  for (const m of members) {
    if (m.circleLocked !== 1) continue;
    if (best === null || CIRCLE_MERGE_RANK[m.circle] < CIRCLE_MERGE_RANK[best]) best = m.circle;
  }
  return best;
}

/**
 * High-confidence corroboration for an identical-name auto-merge. Two records
 * that share an identical normalized full name are only merged automatically
 * when ALSO tied by a conservative weak signal:
 *
 *  1. A shared *non-free* email domain (a private/corporate domain ⇒ same org
 *     or family). Free providers like gmail.com are ignored — millions share
 *     them, so they corroborate nothing.
 *  2. An email whose local part literally spells one of the name's tokens
 *     (≥3 chars), e.g. `john.smith@…` or `jsmith@…` for "John Smith".
 *
 * Identical-name-only, with no corroboration, deliberately returns false so
 * those land in the manual "Review duplicates" screen instead of auto-merging.
 */
function nameMergeCorroborated(a: PersonRow, b: PersonRow, normName: string): boolean {
  const domainA = emailDomain(a.email);
  const domainB = emailDomain(b.email);
  if (domainA && domainA === domainB && !FREE_EMAIL_DOMAINS.has(domainA)) return true;

  const tokens = normName.split(' ').filter((t) => t.length >= 3);
  if (tokens.length === 0) return false;
  for (const local of [emailLocalPart(a.email), emailLocalPart(b.email)]) {
    if (!local) continue;
    for (const t of tokens) if (local.includes(t)) return true;
  }
  return false;
}

export type ScoreProgress = (fraction: number) => void;

/**
 * Identity-resolve, merge duplicates, and recompute every person's unified
 * closeness score. Idempotent and safe to re-run after any import.
 *
 * 1. Records sharing an email OR a phone key are merged into one canonical
 *    person — their touchpoints are re-pointed and the strongest signals carried
 *    over — so a phone-only contact you also message (iMessage handles are
 *    phone-based) becomes a single, reinforced person instead of separate rows.
 * 2. Each person is rescored from message frequency + recent meetings + contact
 *    presence. The score is now only a RANKING KEY: circle membership is NOT
 *    derived here. The rank/quota placement is a separate, explicit step
 *    (`resortCirclesByQuota`) run once on the first import and on demand when the
 *    user accepts the "re-sort" prompt after connecting a new source — so a plain
 *    re-sync updates scores without shuffling everyone's circle.
 *
 * Chunked with yields so a large address book never blocks the UI thread.
 */
export async function recomputeAllScores(onProgress?: ScoreProgress): Promise<void> {
  if (!db || !expoDb) return;
  const database = db;
  const rawDb = expoDb;
  // Dense yields so navigation (Done / back) stays responsive mid-sync on large
  // address books — prefer ~100–200ms tap latency over maximizing throughput.
  const yieldToUi = () => new Promise<void>((res) => setTimeout(res, 0));

  // 1) Identity-resolve duplicates by shared email OR phone key.
  //
  // We union records into groups with a disjoint-set forest, linking any two
  // rows that share a normalized email or a `phoneKey`. A row tied to one record
  // by email and to a different record by phone therefore collapses into a
  // single group — that's how the email-vs-phone canonical conflict is resolved:
  // both links join one group and exactly one canonical is chosen per group, so
  // we never double-merge or pick two winners.
  const all = database.select().from(schema.people).all();

  const parent = new Map<string, string>();
  for (const p of all) parent.set(p.id, p.id);
  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root) as string;
    let cur = x;
    while (cur !== root) {
      const next = parent.get(cur) as string;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a: string, b: string): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  const firstByEmail = new Map<string, string>();
  const firstByPhone = new Map<string, string>();
  // These bucketing passes are pure in-memory Map work (union-find + push) —
  // microseconds per row — so a full 19k pass costs only a few ms of CPU. Yield
  // rarely: a `setTimeout(0)` round-trip is itself several ms of wall time, and
  // yielding every 100 rows turned ~570 no-op iterations into a multi-second
  // timer storm. A coarse cadence keeps navigation responsive without the tax.
  const UNION_YIELD_EVERY = 2000;
  for (let ui = 0; ui < all.length; ui++) {
    const p = all[ui];
    const email = p.email?.trim().toLowerCase();
    if (email) {
      const prev = firstByEmail.get(email);
      if (prev) union(prev, p.id);
      else firstByEmail.set(email, p.id);
    }
    const pk = phoneKey(p.phone ?? '');
    if (pk) {
      const prev = firstByPhone.get(pk);
      if (prev) union(prev, p.id);
      else firstByPhone.set(pk, p.id);
    }
    if ((ui + 1) % UNION_YIELD_EVERY === 0) await yieldToUi();
  }

  // High-confidence name-based merge: bucket rows by their normalized FULL name
  // (a real first+last — single tokens are too collision-prone to trust) and,
  // within each same-name bucket, union only the pairs that also share a weak
  // corroborating signal (see `nameMergeCorroborated`). Same-name buckets are
  // usually tiny, but a large collision bucket is O(n²) and must yield or it
  // freezes the UI for minutes; identical-name records left without
  // corroboration fall through to the manual "Review duplicates" screen.
  const byNormName = new Map<string, PersonRow[]>();
  for (let bi = 0; bi < all.length; bi++) {
    const p = all[bi];
    const nn = normalizeFullName(p.name);
    if (!nn.includes(' ')) continue;
    const bucket = byNormName.get(nn);
    if (bucket) bucket.push(p);
    else byNormName.set(nn, [p]);
    if ((bi + 1) % UNION_YIELD_EVERY === 0) await yieldToUi();
  }
  let pairChecks = 0;
  // Pairwise checks are the O(n²) risk inside a large same-name collision
  // bucket, so keep yielding here (unlike the linear passes) — just not so often
  // that tiny buckets pay the timer tax.
  const PAIR_YIELD_EVERY = 200;
  for (const [nn, rows] of byNormName) {
    if (rows.length < 2) continue;
    for (let i = 0; i < rows.length; i++) {
      for (let j = i + 1; j < rows.length; j++) {
        if (nameMergeCorroborated(rows[i], rows[j], nn)) union(rows[i].id, rows[j].id);
        pairChecks += 1;
        if (pairChecks % PAIR_YIELD_EVERY === 0) await yieldToUi();
      }
    }
    // Large collision buckets are the freeze risk — yield after each of those.
    if (rows.length >= 5) await yieldToUi();
  }

  const groups = new Map<string, PersonRow[]>();
  for (let gi = 0; gi < all.length; gi++) {
    const p = all[gi];
    const root = find(p.id);
    const g = groups.get(root);
    if (g) g.push(p);
    else groups.set(root, [p]);
    if ((gi + 1) % UNION_YIELD_EVERY === 0) await yieldToUi();
  }

  const groupList = [...groups.values()];
  const mergeTotal = Math.max(groupList.length, 1);
  // The vast majority of groups are singletons (no duplicate) and do ZERO work,
  // so per-iteration yielding here was the worst timer storm — ~3.8k
  // `setTimeout(0)` round-trips for a 19k book that merges nothing. Yield after
  // real work instead: every multi-member merge still yields (see below), and a
  // coarse safety valve yields periodically through long singleton runs. Report
  // progress ~100 times total (not once per 10 groups) to avoid flooding the
  // reactive banner with re-renders.
  const MERGE_PROGRESS_EVERY = Math.max(1, Math.floor(groupList.length / 100));
  const MERGE_YIELD_EVERY = 500;
  for (let gi = 0; gi < groupList.length; gi++) {
    const group = groupList[gi];
    if (group.length >= 2) {
      // Strongest member wins (mergeRank), with a deterministic id tie-break so
      // re-runs always pick the same canonical.
      let canon = group[0];
      for (const p of group) {
        const cmp = mergeRank(p) - mergeRank(canon);
        if (cmp > 0 || (cmp === 0 && p.id < canon.id)) canon = p;
      }

      // Preserve a user's manual circle: if anyone in the group was locked, the
      // survivor must keep a locked circle (innermost on conflict). Computed up
      // front from the original rows, since folding only mutates the canonical.
      const lockedCircle = lockedSurvivorCircle(group);

      for (const p of group) {
        if (p.id === canon.id) continue;

        database
          .update(schema.touchpoints)
          .set({ personId: canon.id })
          .where(eq(schema.touchpoints.personId, p.id))
          .run();

        const merged = mergedFields(canon, p);
        database.update(schema.people).set(merged).where(eq(schema.people.id, canon.id)).run();
        database.delete(schema.people).where(eq(schema.people.id, p.id)).run();
        // Keep the in-memory canonical in sync for any further merges into it.
        Object.assign(canon, merged);
      }

      // Re-pin the survivor onto the preserved (innermost) locked circle so the
      // rescore pass below treats it as locked and never recomputes it away.
      if (lockedCircle && lockedCircle !== canon.circle) {
        database
          .update(schema.people)
          .set({ circle: lockedCircle, cadence: cadenceWordFor(lockedCircle) })
          .where(eq(schema.people.id, canon.id))
          .run();
        canon.circle = lockedCircle;
      }
      // Multi-member merges do several sync DB writes — yield after each.
      await yieldToUi();
    }

    const mergeDone = gi + 1;
    if (mergeDone === groupList.length || mergeDone % MERGE_PROGRESS_EVERY === 0) {
      onProgress?.(scoreRecomputeFraction('merge', mergeDone / mergeTotal));
    }
    if (mergeDone % MERGE_YIELD_EVERY === 0) await yieldToUi();
  }
  onProgress?.(scoreRecomputeFraction('merge', 1));

  // 2) Rescore the merged graph in chunks, yielding between batches.
  const recentCutoff = Date.now() - YEAR_MS;
  const people = database.select().from(schema.people).all();
  // ONE grouped aggregate replaces a per-person COUNT query (the old N+1): at
  // thousands of people that's thousands of index scans folded into a single
  // pass over the touchpoints index.
  const meetingRows = database
    .select({ personId: schema.touchpoints.personId, c: count() })
    .from(schema.touchpoints)
    .where(
      and(
        eq(schema.touchpoints.source, 'calendar'),
        gte(schema.touchpoints.occurredAt, recentCutoff),
      ),
    )
    .groupBy(schema.touchpoints.personId)
    .all();
  const meetingsByPerson = new Map(meetingRows.map((r) => [r.personId, r.c]));

  // One transaction per chunk (writes commit once per batch, not once per row),
  // sized so each sync block stays well under a frame's worth of JS time; yield
  // between chunks so taps land within ~100-200ms. Most rescores are no-op
  // writes (score/circle unchanged), so a larger chunk stays cheap while cutting
  // the number of between-chunk timer yields ~4x on a large book.
  const RESCORE_CHUNK = 200;
  const peopleTotal = Math.max(people.length, 1);
  for (let start = 0; start < people.length; start += RESCORE_CHUNK) {
    const chunk = people.slice(start, start + RESCORE_CHUNK);
    rawDb.withTransactionSync(() => {
      for (const p of chunk) {
        const score = closenessScore({
          messageCount: p.messageCount,
          meetingsRecent: meetingsByPerson.get(p.id) ?? 0,
          inContacts: !!p.inContacts,
          hasPhoto: !!p.photoUri,
        });

        // Only the score is persisted here — the score is a ranking key, not a
        // circle cutoff. Circle membership is decided by the rank/quota re-sort
        // (`resortCirclesByQuota`), which runs on the first import and on demand.
        // Skip no-op writes: an import that changes nothing must not rewrite
        // (and change-notify) every row in the table.
        if (score !== p.score) {
          database.update(schema.people).set({ score }).where(eq(schema.people.id, p.id)).run();
        }
      }
    });
    const done = Math.min(start + chunk.length, people.length);
    onProgress?.(scoreRecomputeFraction('rescore', done / peopleTotal));
    await yieldToUi();
  }
  onProgress?.(1);
}

/**
 * Settings flag recording that the rank/quota circle sort has run at least once
 * on this install. Set the first time {@link resortCirclesByQuota} runs (whether
 * from the first-import auto-sort, the "re-sort" prompt, or the foreground
 * safety net) so {@link ensureCirclesSorted} performs its one-time rescue exactly
 * once and never re-shuffles already-sorted circles on later foregrounds.
 */
export const QUOTA_SORTED_KEY = 'circles_quota_sorted';

/**
 * Rank-based, fixed-capacity re-sort of every UNLOCKED contact into the four real
 * layers (Close/Friends/Acquaintances/Network) using the current closeness score
 * purely as a ranking key — see {@link assignCirclesByQuota}. This is the ONLY
 * place circle membership is derived from score; it runs once automatically after
 * the first import, again whenever the user accepts the "re-sort" prompt after
 * connecting a new source, and once as a foreground rescue for anyone stranded
 * unsorted in the terminal "Network" circle ({@link ensureCirclesSorted}).
 *
 * Locked people (`circleLocked`) and reserved circles (the `inner` ring and the
 * intake `new` staging circle) are excluded from the pool and never moved; hidden
 * (permanently-removed) rows never consume a quota slot. The write re-checks
 * `circleLocked = 0` in the WHERE clause so a concurrent manual pin can't be
 * clobbered. Returns the number of people whose circle actually changed.
 */
export async function resortCirclesByQuota(): Promise<number> {
  if (!db) return 0;
  const database = db;
  const rows = database
    .select()
    .from(schema.people)
    .where(eq(schema.people.hidden, 0))
    .all();

  const assignments = assignCirclesByQuota(
    rows.map((p) => ({
      id: p.id,
      score: p.score,
      circleLocked: p.circleLocked === 1,
      circle: p.circle,
      name: p.name,
    })),
  );

  let moved = 0;
  for (const p of rows) {
    const nextCircle = assignments.get(p.id);
    if (!nextCircle || nextCircle === p.circle) continue;
    // Auto-scoring resort: write ONLY circle + cadence (no lock, no
    // `circleUpdatedAt` stamp) so an auto move never counts as a manual "move"
    // for the last-write-wins merge — see `resortCirclePatch`.
    database
      .update(schema.people)
      .set(resortCirclePatch(nextCircle))
      .where(and(eq(schema.people.id, p.id), eq(schema.people.circleLocked, 0)))
      .run();
    moved += 1;
  }
  // Record that a quota sort has happened so the one-time foreground rescue
  // (`ensureCirclesSorted`) never re-runs — even when this sort moved no one
  // (e.g. an all-locked or empty pool), so we don't retry forever.
  await setSetting(QUOTA_SORTED_KEY, '1');
  if (moved > 0) bumpVersion();
  return moved;
}

/**
 * One-time foreground/app-open rescue: if the rank/quota sort has never run on
 * this install yet but there ARE non-hidden people to place, run it once so
 * nobody is left stranded in the terminal "Network" circle (cadence "Never")
 * with no real circle — which is what empties the Today feed. This closes the
 * gap for people added through paths that don't themselves trigger a sort
 * (a Messages/Mac import before the completion seam existed, contacts aged out of
 * the intake "New" circle into Network, etc.) and migrates pre-existing installs
 * onto the quota model.
 *
 * Robust + design-safe: normally gated on the {@link QUOTA_SORTED_KEY} flag so it
 * fires at most once. BUT the flag alone is not enough — it may have been set
 * prematurely (an early first-import sort) or people may have landed in Network
 * AFTER it was set (e.g. intake contacts aged out into Network), leaving an
 * install stranded with the flag ON and the Today feed empty. So instead of a
 * pure one-time flag it also detects the actual bad state: if the quota pool
 * (unlocked, non-reserved people) is non-empty yet EVERY member sits in the
 * terminal "Network" circle, nobody was placed into a real ring and we re-run
 * the sort to repair it (see {@link shouldRunCircleRescue}). A healthy sorted
 * install (people in real rings) is never re-shuffled, and a user's explicit
 * "Not now" on the new-source prompt is still honored (their circles are sorted,
 * not stranded). Best-effort: any failure is swallowed so it never disrupts
 * launch.
 */
export async function ensureCirclesSorted(): Promise<void> {
  if (!db) return;
  try {
    const alreadySorted = !!(await getSetting(QUOTA_SORTED_KEY));
    // The quota pool: unlocked, non-hidden people, minus the reserved circles
    // (`inner` ring + `new` intake) the sort never touches — the same pool
    // `resortCirclesByQuota` / `assignCirclesByQuota` are responsible for.
    const reserved = new Set<CircleKey>(QUOTA_RESERVED_CIRCLES);
    const poolCircles = db
      .select({ circle: schema.people.circle })
      .from(schema.people)
      .where(and(eq(schema.people.hidden, 0), eq(schema.people.circleLocked, 0)))
      .all()
      .map((r) => r.circle)
      .filter((c) => !reserved.has(c));
    if (!shouldRunCircleRescue(alreadySorted, poolCircles, TERMINAL_CIRCLE_KEY)) return;
    await resortCirclesByQuota();
  } catch {
    // Best-effort background maintenance — never surface an error here.
  }
}

// --- Manual duplicate review + merge --------------------------------------

/** One member of a duplicate cluster, with the fields that distinguish them. */
export type DuplicateCandidate = {
  id: string;
  name: string;
  initials: string;
  circle: CircleKey;
  circleLocked: boolean;
  phone?: string;
  email?: string;
  photoUri?: string;
  source: string;
  messageCount: number;
  emailCount: number;
  lastContactAt: number;
  /** true for the row that would become the survivor if this cluster is merged */
  survivor: boolean;
  /**
   * Merge precedence for this row (higher wins, ties broken by ascending id) —
   * the SAME `mergeRank` the transactional merge uses to pick a survivor. Lets
   * the UI recompute which record will be kept as the user toggles a subset of a
   * suggested cluster on/off, matching `mergePeopleTx` exactly.
   */
  rank: number;
};

/**
 * Confidence that a surfaced cluster is really the same person:
 *  - `high` — records share an identical normalized full name (the original,
 *    safe-to-bulk-merge tier).
 *  - `low`  — a fuzzy / partial / email-local-part match (calendar-vs-contact
 *    style). Real enough to suggest, too loose to bulk-merge; the user decides
 *    each one individually.
 */
export type DuplicateConfidence = 'high' | 'low';

/** A set of likely-duplicate people, tiered by how sure we are they match. */
export type DuplicateCluster = {
  /** stable, deterministic cluster id (root-member-scoped: `high:`/`low:` prefix) */
  key: string;
  /** the most complete display name in the cluster */
  name: string;
  /** how confident we are these are the same person */
  confidence: DuplicateConfidence;
  people: DuplicateCandidate[];
};

/** Largest bucket we'll do pairwise fuzzy comparison inside — guards O(n²) blowup. */
const FUZZY_BUCKET_CAP = 60;


/**
 * Decide whether two multiword names are a LOW/"suggested" near-duplicate: the
 * SAME name with a single one-letter typo. Compared ORDER-INDEPENDENTLY (tokens
 * sorted), they must (a) both be first+last (multiword) with the same token
 * count, (b) differ in exactly ONE token, and (c) that lone differing token is
 * distinctive (≥ 4 letters on at least one side) and within a single edit.
 *
 * Catches "tara finnegan" ⇄ "tara finnigan" (the shared "tara", one edit on the
 * distinctive "finnegan"). Rejects "jon smith" ⇄ "jan smith" (the edit lands on
 * the short 3-letter "jon"/"jan") and anyone who merely shares a surname
 * ("mike johnson" ⇄ "sarah johnson" differ by far more than one edit).
 */
function isNearNameMatch(a: NameShape, b: NameShape): boolean {
  if (!a.multiword || !b.multiword) return false;
  if (a.tokens.length !== b.tokens.length) return false;

  const ta = [...a.tokens].sort();
  const tb = [...b.tokens].sort();
  let diffIndex = -1;
  for (let i = 0; i < ta.length; i += 1) {
    if (ta[i] !== tb[i]) {
      if (diffIndex !== -1) return false; // more than one token differs
      diffIndex = i;
    }
  }
  if (diffIndex === -1) return false; // identical → already an exact LOW match

  const x = ta[diffIndex];
  const y = tb[diffIndex];
  if (Math.max(x.length, y.length) < 4) return false; // edit must be on a distinctive token
  return withinOneEdit(x, y);
}

/** Shape a set of duplicate members into a `DuplicateCluster` (shared by both tiers). */
function buildCluster(
  key: string,
  members: PersonRow[],
  confidence: DuplicateConfidence,
): DuplicateCluster {
  let canon = members[0];
  for (const p of members) {
    const cmp = mergeRank(p) - mergeRank(canon);
    if (cmp > 0 || (cmp === 0 && p.id < canon.id)) canon = p;
  }

  let displayName = canon.name;
  for (const p of members) if (isMoreCompleteName(p.name, displayName)) displayName = p.name;

  const people: DuplicateCandidate[] = members
    .map((p) => ({
      id: p.id,
      name: p.name,
      initials: p.initials,
      circle: p.circle,
      circleLocked: p.circleLocked === 1,
      phone: p.phone ?? undefined,
      email: p.email ?? undefined,
      photoUri: displayPhotoUri(p.photoThumb, p.photoUri),
      source: p.source,
      messageCount: p.messageCount,
      emailCount: p.emailCount,
      lastContactAt: p.lastContactAt,
      survivor: p.id === canon.id,
      rank: mergeRank(p),
    }))
    // Survivor first, then most-recently-contacted, so the kept row leads.
    .sort((a, b) => Number(b.survivor) - Number(a.survivor) || b.lastContactAt - a.lastContactAt);

  return { key, name: displayName, confidence, people };
}

/**
 * Every column of `people`, because {@link queryDuplicateCandidates} selects whole rows. Nothing else:
 * the scan reads no other table, and every helper it reaches (`nameShape`/`nameTokens`,
 * `normalizeFullName`, `isNearNameMatch`, `mergeRank`, `isMoreCompleteName`, `displayPhotoUri`,
 * `buildCluster`) is pure over the row objects already in memory.
 */
const DUPLICATE_CANDIDATE_TABLES = [getTableName(schema.people)];

const duplicateCandidateCache: ReadSetCache<DuplicateCluster[]> = { baseline: null, value: null };

/**
 * Surface clusters of LIKELY duplicates that the automatic identity merge in
 * `recomputeAllScores` did NOT collapse, in two confidence tiers:
 *
 *  - HIGH — auto-mergeable, the SAME name once case, punctuation and separators
 *    are ignored. Three EXACT signals fold into one union-find: (1) an identical
 *    normalized full name ("Jane Doe" ⇄ "jane doe"); (2) an identical compact
 *    letter-sequence in first→last order ("noel.pullen" ⇄ "noel pullen" ⇄
 *    "noelpullen", including an email handle that literally spells a real
 *    first+last name); and (3) an identical ORDER-INDEPENDENT sorted-token key
 *    ("Finnegan, Tara" ⇄ "Tara Finnegan"). Signals (2)/(3) keep a distinctiveness
 *    guard (a real first+last on some side, or a shared spelling ≥ 6 letters) so
 *    short single-token collisions (two unrelated "Sam"s) never auto-merge.
 *  - LOW  — near-duplicates that still need manual review: the SAME name with a
 *    single one-letter typo ("tara finnegan" ⇄ "tara finnigan"), decided by the
 *    ≤1-edit `isNearNameMatch` predicate. Suggestions only — never bulk-merged.
 *
 * We deliberately do NOT group on a shared surname, a shared first initial,
 * shared leading letters / email prefixes, or token subsets — those lump
 * unrelated people (different "… Johnson"s, unrelated "t…@…" emails) together.
 *
 * Cost is bounded on large lists by BLOCKING: each candidate is bucketed by its
 * exact compact and sorted-token letter-sequences (and, for the fuzzy pass, by
 * each exact token), so a bucket already IS the candidate cluster. Over-large
 * buckets are skipped (`FUZZY_BUCKET_CAP`). People claimed by a HIGH cluster are
 * excluded from the LOW pass so nothing is shown twice, and the three HIGH
 * signals share one union-find so overlapping matches never double-emit.
 *
 * Anything auto-merged earlier is already a single row, so it never reappears
 * here; what's left is exactly the set a human should decide on.
 */
export async function findDuplicateCandidates(): Promise<DuplicateCluster[]> {
  if (!db) return [];
  // Gated because this is an O(N) read of every non-hidden person row plus a name shape per row and two
  // union-find passes, and the Settings duplicate badge re-ran the whole thing on EVERY store bump while
  // Settings was the visible surface — including bumps that wrote no row at all. The 2026-08-19 capture
  // clocked 633–810ms per bump that way (06:05:47.274 → 06:05:48.018: `computePeople 0ms fold` followed
  // by `findDuplicateCandidatesShared 744ms`), against 8–9ms for the same fold with Circles on screen.
  // The per-version memo in `use-dunbar-data.ts` could not help: it is keyed on the store version, which
  // a no-op bump moves anyway. This asks the only question that matters — did a person row change.
  //
  // `circleMovesInvalidate` is NOT the sibling loaders' setting; see {@link ReadSetOptions}.
  return timedLoad('duplicateCandidates', () =>
    serveFromReadSet(duplicateCandidateCache, DUPLICATE_CANDIDATE_TABLES, queryDuplicateCandidates, {
      circleMovesInvalidate: true,
    }),
  );
}

/** The synchronous body of {@link findDuplicateCandidates}, split out so the gate can skip it whole. */
function queryDuplicateCandidates(): DuplicateCluster[] {
  // Permanently-removed people never appear as merge candidates.
  const rows = db!.select().from(schema.people).where(eq(schema.people.hidden, 0)).all();

  const clusters: DuplicateCluster[] = [];
  const usedInHigh = new Set<string>();

  // Union-find factory shared by the HIGH and LOW passes. The smaller id always
  // becomes the root, so cluster keys are stable and deterministic.
  const makeUnionFind = (ids: string[]) => {
    const parent = new Map<string, string>();
    for (const id of ids) parent.set(id, id);
    const find = (x: string): string => {
      let root = x;
      while (parent.get(root) !== root) root = parent.get(root) as string;
      let cur = x;
      while (parent.get(cur) !== root) {
        const next = parent.get(cur) as string;
        parent.set(cur, root);
        cur = next;
      }
      return root;
    };
    const union = (a: string, b: string): void => {
      const ra = find(a);
      const rb = find(b);
      if (ra === rb) return;
      if (ra < rb) parent.set(rb, ra);
      else parent.set(ra, rb);
    };
    return { find, union };
  };

  // Name shapes for every candidate, computed once and reused by both tiers.
  const shapes = new Map<string, NameShape>();
  for (const p of rows) shapes.set(p.id, nameShape(p.name));

  // --- HIGH tier: the SAME name in different formatting — auto-mergeable. ---
  // Three EXACT signals fold into one union-find so overlapping matches never
  // emit the same person twice: identical normalized full name, identical
  // compact letter-sequence, and identical sorted-token key.
  const { find: findHigh, union: unionHigh } = makeUnionFind(rows.map((p) => p.id));

  // Signal 1: identical normalized full name (a real first+last, has a space).
  // No size cap — an entire team of "John Smith"s is still one confident group.
  const byName = new Map<string, PersonRow[]>();
  for (const p of rows) {
    const nn = normalizeFullName(p.name);
    if (!nn.includes(' ')) continue;
    const bucket = byName.get(nn);
    if (bucket) bucket.push(p);
    else byName.set(nn, [p]);
  }
  for (const [, members] of byName) {
    for (let i = 1; i < members.length; i += 1) unionHigh(members[0].id, members[i].id);
  }

  // Signals 2 & 3: identical compact letter-sequence in first→last order
  // ("noel.pullen" ⇄ "noel pullen" both shape to "noelpullen" — email local
  // parts line up for free), and identical ORDER-INDEPENDENT sorted-token key
  // ("Finnegan, Tara" ⇄ "Tara Finnegan"). We bucket STRICTLY by exact letters —
  // never by shared surname / first initial / leading letters / token subsets
  // (the over-grouping bug that lumped different "… Johnson"s and unrelated
  // emails together). Only surface a bucket when it's distinctive: a real
  // first+last on some side, or a shared spelling >= 6 letters, so a bare short
  // single-token collision (two unrelated "Sam"s / "Tom"s) never auto-merges.
  const unionExactBuckets = (keyOf: (s: NameShape) => string): void => {
    const buckets = new Map<string, PersonRow[]>();
    for (const p of rows) {
      const shape = shapes.get(p.id) as NameShape;
      if (!shape.compact || shape.compact.length < 3) continue; // too little to match on
      const key = keyOf(shape);
      if (!key) continue;
      const bucket = buckets.get(key);
      if (bucket) bucket.push(p);
      else buckets.set(key, [p]);
    }
    for (const [key, members] of buckets) {
      if (members.length < 2 || members.length > FUZZY_BUCKET_CAP) continue;
      const distinctive =
        key.length >= 6 || members.some((m) => (shapes.get(m.id) as NameShape).multiword);
      if (!distinctive) continue;
      for (let i = 1; i < members.length; i += 1) unionHigh(members[0].id, members[i].id);
    }
  };
  unionExactBuckets((s) => s.compact);
  unionExactBuckets((s) => s.sorted);

  // Emit each HIGH connected component (>= 2 members) as one auto-mergeable
  // cluster and claim its members so the LOW pass never re-surfaces them.
  const highGroups = new Map<string, PersonRow[]>();
  for (const p of rows) {
    const root = findHigh(p.id);
    const group = highGroups.get(root);
    if (group) group.push(p);
    else highGroups.set(root, [p]);
  }
  for (const [root, members] of highGroups) {
    if (members.length < 2) continue;
    for (const p of members) usedInHigh.add(p.id);
    clusters.push(buildCluster(`high:${root}`, members, 'high'));
  }

  // --- LOW tier: near-duplicates (one-letter typo) that need manual review. ---
  // Candidates are the rows the HIGH pass didn't already claim.
  const candidates: PersonRow[] = [];
  for (const p of rows) {
    if (usedInHigh.has(p.id)) continue;
    const shape = shapes.get(p.id) as NameShape;
    if (!shape.compact || shape.compact.length < 3) continue; // too little to match on
    candidates.push(p);
  }
  const { find: findLow, union: unionLow } = makeUnionFind(candidates.map((p) => p.id));

  // ≤1-edit near matches: a one-edit pair always shares one IDENTICAL token, so
  // block every multiword candidate under EACH of its exact tokens — the shared
  // token guarantees the pair meets in at least one bucket regardless of which
  // token carries the typo ("tara finnigan"/"tara finnegan" both block under
  // "tara"; "amy finnegan"/"amy finnigan" under "amy"). Then union any pair that
  // passes `isNearNameMatch`. Blocking on exact tokens (never a prefix, initial,
  // or surname-as-group) keeps the pairwise cost bounded; over-large buckets are
  // skipped (`FUZZY_BUCKET_CAP`). This is the only fuzzy step and it stays
  // strictly in the suggested tier — the strict predicate, not the block, is
  // what decides a match.
  const nearBlocks = new Map<string, PersonRow[]>();
  for (const p of candidates) {
    const s = shapes.get(p.id) as NameShape;
    if (!s.multiword) continue;
    for (const token of new Set(s.tokens)) {
      const block = nearBlocks.get(token);
      if (block) block.push(p);
      else nearBlocks.set(token, [p]);
    }
  }
  for (const [, members] of nearBlocks) {
    if (members.length < 2 || members.length > FUZZY_BUCKET_CAP) continue;
    for (let i = 0; i < members.length; i += 1) {
      const si = shapes.get(members[i].id) as NameShape;
      for (let j = i + 1; j < members.length; j += 1) {
        const sj = shapes.get(members[j].id) as NameShape;
        if (isNearNameMatch(si, sj)) unionLow(members[i].id, members[j].id);
      }
    }
  }

  // Emit each connected component (>= 2 members) as one LOW/suggested cluster.
  const lowGroups = new Map<string, PersonRow[]>();
  for (const p of candidates) {
    const root = findLow(p.id);
    const group = lowGroups.get(root);
    if (group) group.push(p);
    else lowGroups.set(root, [p]);
  }
  for (const [root, members] of lowGroups) {
    if (members.length < 2 || members.length > FUZZY_BUCKET_CAP) continue;
    clusters.push(buildCluster(`low:${root}`, members, 'low'));
  }

  // High confidence first, then biggest, then alphabetical — safest/messiest lead.
  clusters.sort((a, b) => {
    if (a.confidence !== b.confidence) return a.confidence === 'high' ? -1 : 1;
    return b.people.length - a.people.length || a.name.localeCompare(b.name);
  });
  return clusters;
}

/**
 * Manually merge a chosen set of people into one survivor (single cluster).
 * Delegates the transactional work to `mergePeopleTx` and then notifies reactive
 * stores. Returns the survivor id, or undefined if there was nothing to merge.
 */
export async function mergePeople(ids: string[]): Promise<string | undefined> {
  // Coalesce the transaction's per-row change events + the explicit bump into a
  // single version bump so subscribers re-render once, not once per touchpoint.
  const survivorId = runBatched(() => {
    const result = mergePeopleTx(ids);
    if (result) bumpVersion();
    return result?.survivorId;
  });
  return survivorId;
}

/**
 * Everything needed to fully reverse a single-cluster merge performed by
 * `mergePeopleWithUndo`. Captured BEFORE the merge mutates anything:
 *  - `peopleRows`  — the full `people` snapshot for every id in the cluster,
 *                    including the eventual survivor (whose fields the merge
 *                    overwrites) so undo can restore them verbatim.
 *  - `touchpoints` — each touchpoint in the cluster paired with its ORIGINAL
 *                    `personId`, so undo can re-point the ones the merge moved.
 *  - `contactPoints` — the FULL `contact_points` snapshot for every id in the
 *                    cluster. The merge unions absorbed phones/emails onto the
 *                    survivor (new rows) and deletes the absorbed rows, so undo
 *                    wipes the cluster's points and re-lays this snapshot to
 *                    restore each contact's original handles byte-for-byte.
 *  - `addedSuppressionKeys` — only the `suppressed_identities` keys THIS merge
 *                    inserted (keys present after minus keys present before), so
 *                    undo deletes exactly those and never a pre-existing key.
 */
export type MergeUndo = {
  survivorId: string;
  peopleRows: PersonRow[];
  touchpoints: { id: string; personId: string }[];
  contactPoints: ContactPointRow[];
  /**
   * The FULL `person_tags` snapshot for every id in the cluster. Exactly like
   * {@link contactPoints}: the merge unions absorbed tags onto the survivor (new rows)
   * and deletes the absorbed rows, so undo wipes the cluster's tags and re-lays this
   * snapshot to restore each contact's original tags byte-for-byte.
   */
  personTags: PersonTagRow[];
  addedSuppressionKeys: string[];
};

/**
 * Merge a chosen set of people into one survivor (single cluster), capturing a
 * snapshot that `undoMerge` can use to fully reverse it. Behaves identically to
 * `mergePeople` (reuses the same `mergePeopleTx` core and bumps reactive stores)
 * but additionally returns an undo payload. Returns undefined when there was
 * nothing to merge.
 */
export async function mergePeopleWithUndo(
  ids: string[],
): Promise<{ survivorId: string; undo: MergeUndo } | undefined> {
  if (!db || !expoDb) return undefined;
  const database = db;

  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length < 2) return undefined;

  // Snapshot the full people rows for the whole cluster BEFORE merging (one
  // `IN (...)` query, not one `.get()` per id) — the survivor's fields get
  // overwritten and the absorbed rows get deleted, so this is the undo baseline.
  const peopleRows = database
    .select()
    .from(schema.people)
    .where(inArray(schema.people.id, uniqueIds))
    .all();
  if (peopleRows.length < 2) return undefined;

  // Snapshot every touchpoint in the cluster with its ORIGINAL person (one
  // `IN (...)` query, not one per person), so undo can re-point exactly the ones
  // the merge moved to the survivor.
  const touchpoints = database
    .select({ id: schema.touchpoints.id, personId: schema.touchpoints.personId })
    .from(schema.touchpoints)
    .where(inArray(schema.touchpoints.personId, uniqueIds))
    .all()
    .map((t) => ({ id: t.id, personId: t.personId }));

  // Snapshot every contact point in the cluster BEFORE merging (one `IN (...)`
  // query) — the merge unions absorbed phones/emails onto the survivor and
  // deletes the absorbed rows, so this is the undo baseline for `contact_points`.
  const contactPoints = database
    .select()
    .from(schema.contactPoints)
    .where(inArray(schema.contactPoints.personId, uniqueIds))
    .all();

  // Snapshot every tag in the cluster BEFORE merging (one `IN (...)` query) — the
  // merge unions absorbed tags onto the survivor and deletes the absorbed rows, so
  // this is the undo baseline for `person_tags`.
  const personTags = database
    .select()
    .from(schema.personTags)
    .where(inArray(schema.personTags.personId, uniqueIds))
    .all();

  // Hand the tx a COPY of the fetched rows so it can mutate the survivor in place
  // without corrupting our pristine undo snapshot, and coalesce the merge's
  // per-row change events + explicit bump into a single version bump.
  const result = runBatched(() => {
    const r = mergePeopleTx(uniqueIds, peopleRows.map((row) => ({ ...row })));
    if (r) bumpVersion();
    return r;
  });
  if (!result) return undefined;

  const undo: MergeUndo = {
    survivorId: result.survivorId,
    peopleRows,
    touchpoints,
    contactPoints,
    personTags,
    // Exactly the suppression keys THIS merge inserted (from the tx), so undo
    // removes only those and never a pre-existing key.
    addedSuppressionKeys: result.insertedKeys,
  };

  // Log a durable, reversible History entry (best-effort; never blocks the merge).
  void recordUndoableAction({ kind: 'merge', payload: undo }, mergeActionSummary(peopleRows, result.survivorId));

  return { survivorId: result.survivorId, undo };
}

/**
 * "Merged Diana Bolo into Diana B" — the History headline for a merge. Names the
 * absorbed contact when a single one was folded in, else counts them, always
 * ending in the survivor so the row reads as "what became of them".
 */
function mergeActionSummary(peopleRows: PersonRow[], survivorId: string): string {
  const survivor = peopleRows.find((r) => r.id === survivorId);
  const survivorName = (survivor?.name || 'a contact').trim();
  const absorbed = peopleRows.filter((r) => r.id !== survivorId);
  if (absorbed.length === 1) {
    return `Merged ${(absorbed[0]!.name || 'a contact').trim()} into ${survivorName}`;
  }
  return `Merged ${absorbed.length} contacts into ${survivorName}`;
}

/**
 * Fully reverse a merge captured by `mergePeopleWithUndo`, in ONE transaction:
 *  1. Restore every cluster row to its snapshot — delete-then-insert each row so
 *     the survivor's overwritten fields AND the deleted absorbed rows come back
 *     byte-for-byte as they were before the merge.
 *  2. Re-point every snapshotted touchpoint back to its ORIGINAL person.
 *  3. Delete exactly the suppression keys this merge added (never a key that
 *     pre-existed the merge).
 * Then bump reactive stores. Safe to call once; guards against a null db like
 * every other repository function. No touchpoint FK is enforced, so the delete-
 * then-insert of a temporarily-orphaning survivor row is safe inside the tx.
 */
export async function undoMerge(undo: MergeUndo): Promise<void> {
  if (!db || !expoDb) return;
  const database = db;
  const edb = expoDb;

  // Coalesce the reversal's per-row change events + the explicit bump into one
  // version bump so the restore re-renders subscribers once, not once per row.
  runBatched(() => {
    edb.withTransactionSync(() => {
      // Restore the survivor's fields and re-create absorbed rows in one uniform
      // pass: delete removes the mutated survivor (absorbed ids are already gone),
      // then insert lays the snapshot row back down exactly as captured.
      for (const row of undo.peopleRows) {
        database.delete(schema.people).where(eq(schema.people.id, row.id)).run();
        database.insert(schema.people).values(row).run();
      }

      for (const t of undo.touchpoints) {
        database
          .update(schema.touchpoints)
          .set({ personId: t.personId })
          .where(eq(schema.touchpoints.id, t.id))
          .run();
      }

      // Restore contact_points: wipe every point currently keyed to a cluster
      // person (the survivor's originals PLUS the extras the merge unioned in;
      // the absorbed rows were already deleted by the merge), then re-lay the
      // pre-merge snapshot so every contact's handles come back exactly as they
      // were and each absorbed contact reclaims its own emails/phones.
      const clusterIds = undo.peopleRows.map((row) => row.id);
      database.delete(schema.contactPoints).where(inArray(schema.contactPoints.personId, clusterIds)).run();
      for (const cp of undo.contactPoints) {
        database.insert(schema.contactPoints).values(cp).run();
      }

      // Restore person_tags the same way: wipe every tag currently keyed to a
      // cluster person (the survivor's originals PLUS the tags the merge unioned in;
      // the absorbed rows were already deleted by the merge), then re-lay the
      // pre-merge snapshot so each contact reclaims its own tags exactly.
      database.delete(schema.personTags).where(inArray(schema.personTags.personId, clusterIds)).run();
      for (const pt of undo.personTags) {
        database.insert(schema.personTags).values(pt).run();
      }

      for (const key of undo.addedSuppressionKeys) {
        database
          .delete(schema.suppressedIdentities)
          .where(eq(schema.suppressedIdentities.key, key))
          .run();
      }
    });

    bumpVersion();
  });
}

/**
 * The tally a batched merge reports back: how many clusters (groups) actually
 * merged, how many individual records were absorbed across them, and how many
 * groups were skipped because they threw or no longer had ≥2 live rows (a
 * concurrent merge / delete). Lets a caller show an accurate summary and detect
 * partial failure without inspecting each group.
 */
export type BatchMergeResult = {
  mergedGroups: number;
  mergedRecords: number;
  failedGroups: number;
};

/** How many clusters a batched merge processes between UI-thread yields. */
const BATCH_MERGE_CHUNK = 15;

/**
 * Merge a list of already-de-duplicated id groups WITHOUT touching reactive
 * stores — the shared core of every batch path. Each group runs in its own
 * transaction (`mergePeopleTx`); a group that throws or has <2 live rows is
 * counted as failed and skipped so one bad group can't abort the rest. Callers
 * decide when (and whether) to `bumpVersion()`.
 */
function mergeGroupsSync(groups: readonly string[][]): BatchMergeResult {
  let mergedGroups = 0;
  let mergedRecords = 0;
  let failedGroups = 0;
  for (const ids of groups) {
    try {
      const result = mergePeopleTx(ids);
      if (result) {
        mergedGroups += 1;
        mergedRecords += ids.length - 1;
  } else {
        failedGroups += 1;
      }
    } catch {
      // Skip a group that failed to merge so the remaining ones still run.
      failedGroups += 1;
    }
  }
  return { mergedGroups, mergedRecords, failedGroups };
}

/**
 * Bulk-merge every candidate cluster of a single confidence tier in one go.
 *
 * We snapshot the candidate clusters up front and merge that snapshot; clusters
 * are disjoint (distinct people) so merging one never invalidates another's ids.
 * Each cluster runs in its own transaction (via `mergePeopleTx`) and a cluster
 * that throws is skipped, so a single bad merge can't abort the rest. Bumps
 * reactive stores once at the end. Returns the number of clusters merged.
 */
async function mergeAllOfConfidence(confidence: DuplicateConfidence): Promise<number> {
  if (!db || !expoDb) return 0;

  const clusters = (await findDuplicateCandidates()).filter((c) => c.confidence === confidence);
  const groups = clusters.map((c) => c.people.map((p) => p.id));
  // Coalesce every cluster's per-row change events into a single bump at the end
  // so a big bulk merge re-renders subscribers once, not once per touched row.
  let mergedGroups = 0;
  runBatched(() => {
    mergedGroups = mergeGroupsSync(groups).mergedGroups;
    if (mergedGroups > 0) bumpVersion();
  });
  return mergedGroups;
}

/**
 * Merge an arbitrary set of clusters (each an id group) in ONE batched pass.
 *
 * This is the antidote to per-merge slowness: merging clusters one-by-one runs a
 * full `findDuplicateCandidates` rescan of the WHOLE contact list after every
 * single merge (each `mergePeopleWithUndo` bumps the store, invalidating the
 * per-version dedupe memo). Batching does all the writes first and bumps the
 * store EXACTLY ONCE at the very end, so N clusters cost ONE whole-table rescan
 * instead of N.
 *
 * Work is chunked with a `setTimeout(0)` yield between chunks so a large batch
 * never freezes the UI thread; crucially we do NOT bump between chunks (each
 * merge's per-row change events coalesce into the single trailing bump), so the
 * yields buy responsiveness without paying for extra rescans. Groups are
 * de-duplicated and any with <2 ids are dropped up front. A group that throws is
 * counted in `failedGroups` and skipped (partial failure is graceful). Reports
 * progress via `onProgress(done, total)` after each chunk. No-op without a DB.
 */
export async function mergePeopleBatch(
  idGroups: readonly string[][],
  onProgress?: (done: number, total: number) => void,
): Promise<BatchMergeResult> {
  const empty: BatchMergeResult = { mergedGroups: 0, mergedRecords: 0, failedGroups: 0 };
  if (!db || !expoDb) return empty;

  const groups = idGroups.map((g) => [...new Set(g)]).filter((g) => g.length >= 2);
  if (groups.length === 0) return empty;

  let mergedGroups = 0;
  let mergedRecords = 0;
  let failedGroups = 0;

  for (let i = 0; i < groups.length; i += BATCH_MERGE_CHUNK) {
    const slice = groups.slice(i, i + BATCH_MERGE_CHUNK);
    const chunk = mergeGroupsSync(slice);
    mergedGroups += chunk.mergedGroups;
    mergedRecords += chunk.mergedRecords;
    failedGroups += chunk.failedGroups;
    onProgress?.(Math.min(i + BATCH_MERGE_CHUNK, groups.length), groups.length);
    // Yield so a long batch never freezes the UI thread. We deliberately do NOT
    // bump the store here — the single trailing bump below (plus the native
    // change listener's own debounce) collapses the whole batch into ONE rescan.
    if (i + BATCH_MERGE_CHUNK < groups.length) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  if (mergedGroups > 0) bumpVersion();
  return { mergedGroups, mergedRecords, failedGroups };
}

/**
 * Merge every HIGH-confidence duplicate cluster surfaced by
 * `findDuplicateCandidates` in one go — the safe, identical-name set. LOW-
 * confidence (fuzzy) suggestions are deliberately EXCLUDED here; they have their
 * own, more cautious bulk action (`mergeAllSuggestedCandidates`) and per-cluster
 * confirm flow. Returns the number of clusters merged.
 */
export async function mergeAllDuplicateCandidates(): Promise<number> {
  return mergeAllOfConfidence('high');
}

/**
 * Merge every LOW-confidence ('suggested') duplicate cluster in one go. These
 * are looser calendar-vs-contact style matches, so this is the risky bulk action
 * the UI guards behind an emphatic destructive confirmation — some suggestions
 * may be different people. Shares the exact same transactional merge core as the
 * confident bulk merge. Returns the number of clusters merged.
 */
export async function mergeAllSuggestedCandidates(): Promise<number> {
  return mergeAllOfConfidence('low');
}

/** Result of a transactional merge: the survivor plus the suppression keys THIS
 * merge actually inserted (excluding any that already existed), so an undo can
 * delete exactly those and never a pre-existing key. */
type MergeTxResult = { survivorId: string; insertedKeys: string[] };

/**
 * Union every absorbed contact's phones/emails into the survivor as
 * `contact_points` rows so the merged survivor keeps ALL distinct handles from
 * BOTH sides — not just the primary that `mergedFields` backfills. Deduped by
 * the SAME normalized keys `getContactPoints` reads (`contactPointKey`): emails
 * case-insensitively, phones by last-10 digits. Each merged-in handle lands as a
 * NON-primary point (`is_primary = 0`); the survivor's own primary phone/email on
 * the person row is untouched, so its display identity is preserved exactly.
 * Finally the absorbed rows' own `contact_points` are deleted so nothing orphans
 * onto a now-deleted person (which would pollute identity resolution / a sync).
 *
 * Runs inside the caller's transaction. `canon` must already hold its FINAL
 * primary phone/email (post-`mergedFields`) so a backfilled primary isn't
 * re-added as a duplicate extra point.
 */
function unionContactPointsTx(
  database: NonNullable<typeof db>,
  canon: PersonRow,
  absorbed: PersonRow[],
  now: number,
): void {
  // Keys the survivor ALREADY owns: its canonical primary phone/email plus any
  // extra points already on its row. A handle is only added when absent here.
  const survivorKeys = new Set<string>();
  const canonEmail = normalizeEmail(canon.email);
  if (canonEmail) survivorKeys.add(`email:${canonEmail}`);
  const canonPhone = phoneKey(canon.phone ?? '');
  if (canonPhone) survivorKeys.add(`phone:${canonPhone}`);
  const canonPoints = database
    .select()
    .from(schema.contactPoints)
    .where(eq(schema.contactPoints.personId, canon.id))
    .all();
  for (const cp of canonPoints) {
    const k = contactPointKey(cp.kind, cp.value);
    if (k) survivorKeys.add(k);
  }

  for (const p of absorbed) {
    // Every handle the absorbed contact owns: its own primary phone/email (from
    // the person row) plus each of its extra contact points AND its stable-id
    // anchor(s) — carrying `contacts-id` points onto the survivor is what keeps a
    // post-dedup re-import idempotent (it resolves to the survivor by stable id).
    const candidates: {
      kind: 'phone' | 'email' | 'contacts-id';
      value: string;
      label: string | null;
    }[] = [];
    if (p.email?.trim()) candidates.push({ kind: 'email', value: p.email, label: null });
    if (p.phone?.trim()) candidates.push({ kind: 'phone', value: p.phone, label: null });
    const points = database
      .select()
      .from(schema.contactPoints)
      .where(eq(schema.contactPoints.personId, p.id))
      .all();
    for (const cp of points) candidates.push({ kind: cp.kind, value: cp.value, label: cp.label ?? null });

    for (const c of candidates) {
      const key = contactPointKey(c.kind, c.value);
      if (!key || survivorKeys.has(key)) continue;
      survivorKeys.add(key);
      const normalizedKey = key.slice(key.indexOf(':') + 1);
      database
        .insert(schema.contactPoints)
        .values({
          id: `cp_${canon.id}_${c.kind}_${normalizedKey}`,
          personId: canon.id,
          kind: c.kind,
          value: c.value,
          normalizedKey,
          isPrimary: 0,
          label: c.label,
          createdAt: now,
        })
        .onConflictDoNothing()
      .run();
  }

    // Drop the absorbed contact's own points so they can't orphan onto the
    // now-deleted person row.
    database.delete(schema.contactPoints).where(eq(schema.contactPoints.personId, p.id)).run();
  }
}

/**
 * Union every absorbed contact's `person_tags` onto the survivor so the merged
 * survivor keeps ALL distinct tags from BOTH sides. Deduped case-insensitively by
 * the SAME `normalizeTagKey` the profile/import path uses, and repointed under the
 * survivor's deterministic {@link personTagId} so a re-merge/re-sync stays
 * idempotent. Each merged-in tag preserves its original display text + `source`.
 * Finally the absorbed rows' own tags are deleted so nothing orphans onto a
 * now-deleted person (mirrors {@link unionContactPointsTx}). Runs inside the
 * caller's transaction.
 */
function unionPersonTagsTx(
  database: NonNullable<typeof db>,
  canon: PersonRow,
  absorbed: PersonRow[],
  now: number,
): void {
  // Normalized keys the survivor ALREADY owns — a tag is only added when absent here.
  const survivorKeys = new Set<string>(
    database
      .select({ normalizedKey: schema.personTags.normalizedKey })
      .from(schema.personTags)
      .where(eq(schema.personTags.personId, canon.id))
      .all()
      .map((r) => r.normalizedKey),
  );

  for (const p of absorbed) {
    const tags = database
      .select()
      .from(schema.personTags)
      .where(eq(schema.personTags.personId, p.id))
      .all();
    for (const t of tags) {
      if (survivorKeys.has(t.normalizedKey)) continue;
      survivorKeys.add(t.normalizedKey);
      database
        .insert(schema.personTags)
        .values({
          id: personTagId(canon.id, t.normalizedKey),
          personId: canon.id,
          tag: t.tag,
          normalizedKey: t.normalizedKey,
          source: t.source,
          createdAt: now,
        })
        .onConflictDoNothing()
        .run();
    }
    // Drop the absorbed contact's own tags so they can't orphan onto the deleted row.
    database.delete(schema.personTags).where(eq(schema.personTags.personId, p.id)).run();
  }
}

/**
 * The transactional core shared by `mergePeople` and `mergeAllDuplicateCandidates`.
 * Merges a chosen set of people into one survivor using the SAME union/fill
 * precedence as the automatic merge (`mergedFields` + `lockedSurvivorCircle`),
 * re-points touchpoints, deletes absorbed rows, and preserves a user-locked
 * circle (innermost on conflict). Runs inside a single transaction so a partial
 * merge can never orphan touchpoints or leave two half-merged rows. Does NOT
 * bump reactive stores — callers decide when to notify.
 *
 * `preloadedRows` lets a caller that has already fetched the cluster's people
 * rows (e.g. `mergePeopleWithUndo`, for its undo snapshot) hand them in so the tx
 * doesn't re-query the same rows. It MUST NOT be a reference the caller still
 * needs pristine — the survivor object is mutated in place — so pass a copy.
 * When omitted, the tx loads the rows itself in a single `IN (...)` query.
 *
 * Returns `{ survivorId, insertedKeys }`, or undefined when there's nothing to merge.
 */
function mergePeopleTx(ids: string[], preloadedRows?: PersonRow[]): MergeTxResult | undefined {
  if (!db || !expoDb) return undefined;
  const database = db;

  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length < 2) return undefined;

  const rows =
    preloadedRows ??
    database.select().from(schema.people).where(inArray(schema.people.id, uniqueIds)).all();
  if (rows.length < 2) return undefined;

  // Strongest member survives (mergeRank), deterministic id tie-break.
  let canon = rows[0];
  for (const p of rows) {
    const cmp = mergeRank(p) - mergeRank(canon);
    if (cmp > 0 || (cmp === 0 && p.id < canon.id)) canon = p;
  }
  const lockedCircle = lockedSurvivorCircle(rows);
  const absorbed = rows.filter((p) => p.id !== canon.id);
  const now = Date.now();
  // The suppression keys this merge actually inserts (see the tx below), returned
  // so an undo can remove exactly these.
  const insertedKeys: string[] = [];

  expoDb.withTransactionSync(() => {
    for (const p of rows) {
      if (p.id === canon.id) continue;

      database
        .update(schema.touchpoints)
        .set({ personId: canon.id })
        .where(eq(schema.touchpoints.personId, p.id))
        .run();

      const merged = mergedFields(canon, p);
      database.update(schema.people).set(merged).where(eq(schema.people.id, canon.id)).run();
      database.delete(schema.people).where(eq(schema.people.id, p.id)).run();
      Object.assign(canon, merged);
    }

    // Union ALL distinct phones/emails from both sides onto the survivor (deduped
    // by normalized key) so no absorbed contact method is lost — `mergedFields`
    // only backfills the single primary column, which is what dropped the extra
    // emails/phones before this.
    unionContactPointsTx(database, canon, absorbed, now);

    // Union every distinct tag from both sides onto the survivor (deduped
    // case-insensitively) and drop the absorbed rows, so a merge never loses tags —
    // consistent with the contact_points union above.
    unionPersonTagsTx(database, canon, absorbed, now);

    // Remember the absorbed identities so a later background re-import (calendar
    // / contacts / spreadsheet / messages) folds them back out of view
    // instead of resurrecting a merged-away contact as a fresh visible row.
    // We record phone/email keys precisely, and the absorbed NAME key ONLY when
    // it differs from the survivor's final name — suppressing a name the
    // survivor also carries would let a future sync hide the survivor itself.
    const survivorNameKey = `name:${normalizeFullName(canon.name)}`;
    const candidates: { key: string; kind: 'phone' | 'email' | 'name' | 'namesrc' }[] = [];
    const recorded = new Set<string>();
    for (const p of absorbed) {
      for (const key of identityKeys(p)) {
        if (key === survivorNameKey || recorded.has(key)) continue;
        recorded.add(key);
        const kind = key.slice(0, key.indexOf(':')) as 'phone' | 'email' | 'name' | 'namesrc';
        candidates.push({ key, kind });
      }
    }

    // Find (in one targeted query) which candidate keys already exist so we can
    // report EXACTLY the keys this merge adds — undo deletes only those, never a
    // pre-existing key. This replaces two full-table `suppressedKeySet()` scans
    // the caller used to diff.
    if (candidates.length > 0) {
      const existing = new Set(
        database
          .select({ key: schema.suppressedIdentities.key })
          .from(schema.suppressedIdentities)
          .where(inArray(schema.suppressedIdentities.key, candidates.map((c) => c.key)))
          .all()
          .map((r) => r.key),
      );
      for (const { key, kind } of candidates) {
        if (existing.has(key)) continue;
        database
          .insert(schema.suppressedIdentities)
          // `reason: 'merge'` marks this tombstone as a MERGE absorption, not a
          // user delete, so Recently deleted (`listRemovedPeople`) can leave a
          // merged-away person off the list while still suppressing their
          // re-import. onConflictDoNothing means a key a real delete already
          // wrote keeps its `'delete'` reason — the conservative choice (show it).
          .values({ key, kind, createdAt: now, reason: 'merge' })
          .onConflictDoNothing()
          .run();
        insertedKeys.push(key);
      }
    }

    if (lockedCircle && lockedCircle !== canon.circle) {
      database
        .update(schema.people)
        .set({ circle: lockedCircle, cadence: cadenceWordFor(lockedCircle) })
        .where(eq(schema.people.id, canon.id))
        .run();
      canon.circle = lockedCircle;
    }
  });

  return { survivorId: canon.id, insertedKeys };
}

/**
 * One-time backfill: rewrite every stored `phone` to its canonical E.164 form
 * (`toE164`), skipping rows with no phone or whose value is already canonical.
 * `phoneKey`-based matching is unaffected (it uses the last 10 digits either
 * way), so this never changes dedupe/anchor behavior. Bumps reactive stores
 * when anything changed. Returns the number of phone numbers rewritten.
 */
export async function normalizeAllPhones(): Promise<number> {
  if (!db) return 0;
  const rows = db.select().from(schema.people).all();
  let changed = 0;
  for (const p of rows) {
    if (!p.phone) continue;
    const next = toE164(p.phone);
    if (next && next !== p.phone) {
      db.update(schema.people).set({ phone: next }).where(eq(schema.people.id, p.id)).run();
      changed += 1;
    }
  }
  if (changed > 0) bumpVersion();
  return changed;
}

/**
 * One-time (idempotent) backfill: for existing people who have no email but
 * whose name field carries an embedded one (e.g. `name = "Julie Herendeen
 * julie@waltherfamily.com"`, `email = NULL`), pull it out via
 * `extractEmbeddedEmail` and write it to `people.email`. The stored `name` is
 * left untouched — the display layer already strips the embedded email. A cheap
 * `LIKE '%@%'` prefilter bounds the scan; once backfilled those rows have a
 * non-empty email, so re-running on every launch is a safe no-op. Runs in a
 * single transaction and bumps reactive stores only when something changed.
 * Guards a null db/expoDb like its siblings. Returns the number of rows updated.
 */
export function backfillEmbeddedEmails(): number {
  if (!db || !expoDb) return 0;
  const database = db;

  const rows = database.select().from(schema.people).where(like(schema.people.name, '%@%')).all();

  let updated = 0;
  expoDb.withTransactionSync(() => {
    for (const p of rows) {
      if (p.email && p.email.trim()) continue;
      const { email } = extractEmbeddedEmail(p.name);
      if (!email) continue;
      database.update(schema.people).set({ email }).where(eq(schema.people.id, p.id)).run();
      updated += 1;
    }
  });

  if (updated > 0) bumpVersion();
  return updated;
}

/**
 * One-time (idempotent) cleanup for existing rows whose `email` still carries
 * the email-header `Display Name <addr@domain>` / bare `<addr>` form (e.g.
 * `<christiane@beachhousegrp.com>`) from older imports. A cheap `LIKE` prefilter
 * on `<`/`>` bounds the scan; each match is re-run through `normalizeEmail` and
 * written back stripped/lowercased (or set NULL when it no longer parses). Runs
 * in a single transaction and bumps reactive stores only when something changed.
 * Idempotent — cleaned values have no brackets, so the prefilter matches nothing
 * on later launches. Guards a null db/expoDb like its siblings. Returns the
 * number of rows updated.
 */
export function backfillEmailBrackets(): number {
  if (!db || !expoDb) return 0;
  const database = db;

  const rows = database
    .select()
    .from(schema.people)
    .where(or(like(schema.people.email, '%<%'), like(schema.people.email, '%>%')))
    .all();

  let updated = 0;
  expoDb.withTransactionSync(() => {
    for (const p of rows) {
      if (!p.email) continue;
      const cleaned = normalizeEmail(p.email) ?? null;
      if (cleaned === p.email) continue;
      database.update(schema.people).set({ email: cleaned }).where(eq(schema.people.id, p.id)).run();
      updated += 1;
    }
  });

  if (updated > 0) bumpVersion();
  return updated;
}

/**
 * One-time (idempotent) backfill for existing calendar-imported people whose
 * name is still a bare email local-part ("leah.vanidestine",
 * "lindsay.staniforth") because older imports fell back to the address when an
 * attendee had no display name. A `source = 'calendar'` + `NOT LIKE '% %'`
 * prefilter bounds the scan to unspaced calendar rows; each is run through
 * `prettifyLocalPartName` and rewritten (name + recomputed initials) only when
 * that yields a different, spaced name — single-word handles ("madonna") and
 * already-clean rows are skipped. Runs in a single transaction and bumps
 * reactive stores only when something changed. Once rewritten the name contains
 * a space, so the prefilter excludes it on later launches. Guards a null
 * db/expoDb like its siblings. Returns the number of rows updated.
 */
export function backfillCalendarDottedNames(): number {
  if (!db || !expoDb) return 0;
  const database = db;

  const rows = database
    .select()
    .from(schema.people)
    .where(and(eq(schema.people.source, 'calendar'), notLike(schema.people.name, '% %')))
    .all();

  let updated = 0;
  expoDb.withTransactionSync(() => {
    for (const p of rows) {
      const next = prettifyLocalPartName(p.name);
      if (next === p.name || !next.includes(' ')) continue;
      database
        .update(schema.people)
        .set({ name: next, initials: initialsFromName(next) })
        .where(eq(schema.people.id, p.id))
        .run();
      updated += 1;
    }
  });

  if (updated > 0) bumpVersion();
  return updated;
}

/**
 * One-time (idempotent) cleanup: permanently delete people whose display name is
 * "numeric-only" — a phone-number-as-name (or blank) row the Messages/SMS import
 * created when a number never resolved to a saved contact (see
 * `isNumericOnlyName`). SQLite has no regex, so a cheap `NOT GLOB '*[A-Za-z]*'`
 * prefilter narrows the scan to rows with no ASCII letter (plus blanks); each is
 * then CONFIRMED in JS with `isNumericOnlyName` so a real non-latin name (which
 * also has no A–Z) is never deleted.
 *
 * Deletes each match's dependent rows first — touchpoints and any Today-deck
 * daily-skip keyed by `personId` — so no orphans are left behind (there are no
 * enforced FKs, and `suppressed_identities` is keyed by identity string, not
 * `personId`, so it needs no cleanup here). Runs in a single transaction and
 * bumps reactive stores only when something was removed. Idempotent: once the
 * import-time filter is in place no new numeric rows appear, so re-running on a
 * later launch finds none. Guards a null db/expoDb like its siblings. Returns
 * the number of people removed.
 */
export function deleteNumericOnlyNamePeople(): number {
  if (!db || !expoDb) return 0;
  const database = db;
  const edb = expoDb;

  const candidates = database
    .select({ id: schema.people.id, name: schema.people.name })
    .from(schema.people)
    .where(sql`${schema.people.name} NOT GLOB '*[A-Za-z]*'`)
    .all();

  const ids = candidates.filter((c) => isNumericOnlyName(c.name)).map((c) => c.id);
  if (ids.length === 0) return 0;

  // Keep each `IN (...)` well under SQLite's bound-variable limit.
  const CHUNK = 500;
  edb.withTransactionSync(() => {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      database.delete(schema.touchpoints).where(inArray(schema.touchpoints.personId, chunk)).run();
      database.delete(schema.dailySkips).where(inArray(schema.dailySkips.personId, chunk)).run();
      database.delete(schema.people).where(inArray(schema.people.id, chunk)).run();
    }
  });

  console.log(`[dunbar] removed ${ids.length} numeric-only (phone-number) name rows`);
  bumpVersion();
  return ids.length;
}

/**
 * One-time correction for installs where a Skip masqueraded as a real contact.
 * Before the anchor decoupling, `recordSkip` set `contact_anchor_real = 1`, so a
 * person who was skipped but never REALLY contacted rendered a false "Last
 * connected …" while the Skip itself was hidden. Flip those rows to the new
 * model: `contact_anchor_real = 0` (a Skip is not a real contact) and
 * `anchor_phase_zero = 1` (rhythm still resets cleanly). `lastContactAt` is left
 * untouched — it IS the rhythm anchor.
 *
 * Targets ONLY people who have a `skip` touchpoint, NO non-skip touchpoint, and
 * are still flagged real — so legitimately-contacted people are never touched.
 * Idempotent: the update is guarded on `contact_anchor_real = 1`, so once a row
 * is flipped it no longer matches and re-runs on every launch are cheap no-ops.
 * Returns the number of rows corrected.
 */
/**
 * Pure decision for `correctSkipMasqueradeAnchors`: the person ids to correct —
 * those with a skip touchpoint, NO non-skip touchpoint, and STILL flagged as a
 * real contact. De-duplicated, first-seen order. Idempotent by construction:
 * pass the CURRENT still-real set, so once a row is flipped to
 * `contactAnchorReal = 0` it drops out of `stillRealIds` and is never returned
 * on a later launch.
 */
export function selectSkipMasqueradeCorrectionIds(
  skipPersonIds: readonly string[],
  nonSkipPersonIds: readonly string[],
  stillRealIds: readonly string[],
): string[] {
  const hasReal = new Set(nonSkipPersonIds);
  const stillReal = new Set(stillRealIds);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of skipPersonIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (hasReal.has(id)) continue; // has a real (non-skip) touchpoint → leave alone
    if (!stillReal.has(id)) continue; // already corrected (or never real) → no-op
    out.push(id);
  }
  return out;
}

export function correctSkipMasqueradeAnchors(): number {
  if (!db) return 0;
  const database = db;

  // People with ≥1 skip touchpoint, and the set with ≥1 real (non-skip) one.
  const skipIds = database
    .select({ personId: schema.touchpoints.personId })
    .from(schema.touchpoints)
    .where(eq(schema.touchpoints.source, SKIP_TOUCHPOINT_SOURCE))
    .all()
    .map((r) => r.personId);
  if (skipIds.length === 0) return 0;
  const nonSkipIds = database
    .select({ personId: schema.touchpoints.personId })
    .from(schema.touchpoints)
    .where(ne(schema.touchpoints.source, SKIP_TOUCHPOINT_SOURCE))
    .all()
    .map((r) => r.personId);

  // Skip-only candidates, then the subset STILL flagged real (idempotency gate).
  const hasReal = new Set(nonSkipIds);
  const skipOnlyIds = [...new Set(skipIds)].filter((id) => !hasReal.has(id));
  if (skipOnlyIds.length === 0) return 0;
  const stillRealIds: string[] = [];
  for (let i = 0; i < skipOnlyIds.length; i += SQL_IN_CHUNK) {
    const chunk = skipOnlyIds.slice(i, i + SQL_IN_CHUNK);
    const stale = database
      .select({ id: schema.people.id })
      .from(schema.people)
      .where(and(inArray(schema.people.id, chunk), eq(schema.people.contactAnchorReal, 1)))
      .all();
    for (const r of stale) stillRealIds.push(r.id);
  }

  const toFix = selectSkipMasqueradeCorrectionIds(skipIds, nonSkipIds, stillRealIds);
  if (toFix.length === 0) return 0;

  for (let i = 0; i < toFix.length; i += SQL_IN_CHUNK) {
    const chunk = toFix.slice(i, i + SQL_IN_CHUNK);
    database
      .update(schema.people)
      .set({ contactAnchorReal: 0, anchorPhaseZero: 1 })
      .where(inArray(schema.people.id, chunk))
      .run();
  }
  console.log(`[dunbar] corrected ${toFix.length} skip-masquerade anchors`);
  bumpVersion();
  return toFix.length;
}

/**
 * Touchpoint sources that DON'T count as a real reach-out for the anchor
 * repair: a neutral `skip` (rhythm reset only) and `seed` (demo/sample data).
 * A person with only these — or none at all — has never really been contacted.
 */
const NON_REAL_TOUCHPOINT_SOURCES = [SKIP_TOUCHPOINT_SOURCE, 'seed'] as const;

/**
 * How close `lastContactAt` must be to `createdAt` for a real-flagged row with
 * NO real touchpoint to be treated as a mislabeled import stamp rather than a
 * genuine (if undated-elsewhere) contact. The corruption stamps `lastContactAt`
 * to the import moment, which equals `createdAt` for the merged survivor, so a
 * tight 2-day window catches it while never touching a row whose anchor sits a
 * meaningful distance from its add date (a genuine dated interaction).
 */
export const IMPORT_STAMP_ANCHOR_WINDOW_MS = 2 * DAY_MS;

/**
 * How close to the import RUN moment (`now`) a supplied "last contacted" date
 * may sit before we treat it as the export/run stamp rather than a real message.
 * A genuine most-recent-message timestamp is always comfortably in the past; the
 * macOS Messages helper (and any export) can instead write the export instant,
 * which arrives at/just-before `now`. William Mainguy's row is the tell: a device
 * contact whose messages import stamped `lastContactAt` = the export second, not
 * a real text. 5 minutes absorbs Mac↔phone clock skew + fetch/parse latency while
 * only ever rejecting a message sent in the literal last few minutes (which the
 * next real interaction re-anchors anyway).
 */
export const IMPORT_RUN_STAMP_EPSILON_MS = 5 * 60 * 1000;

/**
 * True when an imported `lastContactAt` is a plausible REAL past-interaction date
 * — strictly in the past by at least `IMPORT_RUN_STAMP_EPSILON_MS` and never in
 * the future. A date at/after ~`now` is the import/export run stamp, not a
 * message, so it must NOT promote a row to `contactAnchorReal = 1`. Pure, so the
 * import path and tests share it. See `importSpreadsheetPeople`.
 */
export function isRealImportContactDate(lastContactAt: number, now: number): boolean {
  return lastContactAt > 0 && lastContactAt <= now - IMPORT_RUN_STAMP_EPSILON_MS;
}

/**
 * Pure decision for `repairImportStampAnchors`: which real-flagged people are
 * actually stranded on a placeholder import stamp and must be flipped back to a
 * placeholder anchor. A row qualifies when ALL hold:
 *   1. it is currently flagged real (`contactAnchorReal = 1` — the candidate set);
 *   2. it has NO real touchpoint (`realTouchpointIds` excludes it — skip/seed
 *      touchpoints and message/social signals don't count as a logged contact);
 *   3. its `lastContactAt` sits within `windowMs` of its `createdAt` — i.e. the
 *      anchor is essentially the import stamp, not a genuine contact date.
 * De-duplicated, first-seen order. Idempotent by construction: once a row is
 * flipped to `contactAnchorReal = 0` it leaves the candidate set and is never
 * returned again.
 */
export function selectImportStampAnchorRepairIds(
  candidates: readonly { id: string; lastContactAt: number; createdAt: number }[],
  realTouchpointIds: readonly string[],
  windowMs: number,
): string[] {
  const hasRealTouchpoint = new Set(realTouchpointIds);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    if (hasRealTouchpoint.has(c.id)) continue; // a real reach-out → genuinely connected
    if (Math.abs(c.lastContactAt - c.createdAt) > windowMs) continue; // anchor ≠ import stamp
    out.push(c.id);
  }
  return out;
}

/**
 * Mark touchpoints as tombstoned instead of deleting them — the non-destructive
 * replacement for the reconciliation's `DELETE`. The rows stay in the table (and
 * therefore in exports and device syncs) as the evidence for a demote, but every
 * query that would have missed a deleted row filters them out on `demotedAt IS
 * NULL`, so nothing the user can see changes.
 *
 * Guarded on `demotedAt IS NULL` so an already-tombstoned row keeps its ORIGINAL
 * stamp: re-running the pass can neither re-date a tombstone nor report churn.
 */
function tombstoneTouchpoints(
  database: NonNullable<typeof db>,
  touchpointIds: readonly string[],
  at: number,
): void {
  for (let i = 0; i < touchpointIds.length; i += SQL_IN_CHUNK) {
    const chunk = touchpointIds.slice(i, i + SQL_IN_CHUNK);
    database
      .update(schema.touchpoints)
      .set({ demotedAt: at })
      .where(and(inArray(schema.touchpoints.id, chunk), isNull(schema.touchpoints.demotedAt)))
      .run();
  }
}

/**
 * Flip a set of people from a real anchor to a placeholder one WITHOUT losing the
 * date being replaced — the shared write behind every "demote" in this file
 * (`repairImportStampAnchors` and `reconcileImportedTouchpoints`).
 *
 * The three LIVE columns end up exactly as the destructive version left them
 * (`contactAnchorReal = 0`, `anchorPhaseZero = 0`, `lastContactAt = createdAt`),
 * so a demoted person still reads "Added Nd ago" and still ages its rhythm from
 * the add date — user-visible behavior is unchanged by construction. The
 * difference is that the anchor it replaced is first copied into
 * `demotedLastContactAt` / `demotedAnchorPhaseZero`, so a later correction to the
 * demote RULE can put it back (see `restoreDemotedContactAnchors`) instead of the
 * date being gone for good.
 *
 * One statement per chunk: SQLite evaluates every `SET` expression against the
 * row's ORIGINAL values, so the preserve and the overwrite can't race.
 *
 * Guarded three ways so re-runs and re-demotes never destroy anything:
 *   - `contact_anchor_real = 1` in the WHERE — an already-demoted row is skipped
 *     entirely, so a second pass can't overwrite the stash with the placeholder.
 *   - the preserved date takes the MAX of what's already stashed and the current
 *     anchor, so a re-demote after a sync promoted the person back (see
 *     `mergeContactAnchor`) keeps the better of the two real dates.
 *   - the preserved phase flag takes the MAX (= OR) for the same reason, matching
 *     the "a clean reset on either side survives" rule in `mergeContactAnchor`.
 */
function demoteContactAnchors(
  database: NonNullable<typeof db>,
  personIds: readonly string[],
): void {
  for (let i = 0; i < personIds.length; i += SQL_IN_CHUNK) {
    const chunk = personIds.slice(i, i + SQL_IN_CHUNK);
    database
      .update(schema.people)
      .set({
        demotedLastContactAt: sql`MAX(COALESCE(${schema.people.demotedLastContactAt}, 0), ${schema.people.lastContactAt})`,
        demotedAnchorPhaseZero: sql`MAX(COALESCE(${schema.people.demotedAnchorPhaseZero}, 0), ${schema.people.anchorPhaseZero})`,
        contactAnchorReal: 0,
        anchorPhaseZero: 0,
        // Re-anchor on the true add date so it reads "Added Nd ago" and the
        // rhythm ages from there.
        lastContactAt: sql`${schema.people.createdAt}`,
      })
      .where(and(inArray(schema.people.id, chunk), eq(schema.people.contactAnchorReal, 1)))
      .run();
  }
}

/**
 * One-time, idempotent repair for installs stranded by the pre-fix import merge,
 * which stamped the import moment as a REAL last-contact for people who were
 * never actually contacted (a date-less Contacts row folded into a dated
 * messages/social row kept the placeholder `now` as `lastContactAt` yet flipped
 * `contactAnchorReal` to 1). Those rows read "last connected <import date>" with
 * NO touchpoints and their rhythm was falsely satisfied, so nobody ever became
 * due and Today stayed empty.
 *
 * Repair: for every `contactAnchorReal = 1` person with NO real touchpoint whose
 * `lastContactAt` is within `IMPORT_STAMP_ANCHOR_WINDOW_MS` of `createdAt`, flip
 * to a placeholder anchored at `createdAt` — `contactAnchorReal = 0`,
 * `anchorPhaseZero = 0` (so the rhythm phase re-staggers), `lastContactAt =
 * createdAt` (reads "Added Nd ago", not "last connected"). Conservative: a row
 * with a real touchpoint, or a `lastContactAt` clearly apart from `createdAt`
 * (a genuine dated interaction), is never touched. Idempotent — flipped rows
 * drop out of the `contactAnchorReal = 1` candidate set, so re-runs are cheap
 * no-ops. Returns the number of rows repaired.
 */
export function repairImportStampAnchors(): number {
  if (!db) return 0;
  const database = db;

  // Candidate set: everyone still flagged as a real contact (the idempotency
  // gate — flipped rows no longer match).
  const candidates = database
    .select({
      id: schema.people.id,
      lastContactAt: schema.people.lastContactAt,
      createdAt: schema.people.createdAt,
    })
    .from(schema.people)
    .where(eq(schema.people.contactAnchorReal, 1))
    .all();
  if (candidates.length === 0) return 0;

  // People with ≥1 REAL touchpoint (anything that isn't a neutral skip / seed).
  // Tombstoned rows are excluded: a demoted touchpoint must weigh exactly as much
  // as the deleted row it replaced, i.e. nothing.
  const realTouchpointIds = database
    .selectDistinct({ personId: schema.touchpoints.personId })
    .from(schema.touchpoints)
    .where(
      and(
        notInArray(schema.touchpoints.source, [...NON_REAL_TOUCHPOINT_SOURCES]),
        isNull(schema.touchpoints.demotedAt),
      ),
    )
    .all()
    .map((r) => r.personId);

  const toFix = selectImportStampAnchorRepairIds(
    candidates,
    realTouchpointIds,
    IMPORT_STAMP_ANCHOR_WINDOW_MS,
  );
  if (toFix.length === 0) return 0;

  // Same placeholder result as before, but the replaced anchor is stashed first
  // (createdAt ≈ the old stamp here, so the stash is usually within the window —
  // it still makes the flip reversible rather than final).
  demoteContactAnchors(database, toFix);
  console.log(`[dunbar] repaired ${toFix.length} import-stamp last-contact anchors`);
  bumpVersion();
  return toFix.length;
}

/**
 * Pure decision for `backfillImportedContactTouchpoints`: which real-anchored
 * people need a synthesized imported touchpoint. A row qualifies when it is
 * flagged real (in `realAnchorIds` — it reads "Last connected") AND has ZERO
 * touchpoints of any source (`personIdsWithAnyTouchpoint` excludes it). Anyone
 * who already has a touchpoint is left alone, which is also the idempotency
 * gate: once backfilled, a row has ≥1 touchpoint and never qualifies again.
 * De-duplicated, first-seen order.
 */
export function selectImportedTouchpointBackfillIds(
  realAnchorIds: readonly string[],
  personIdsWithAnyTouchpoint: readonly string[],
): string[] {
  const hasTouchpoint = new Set(personIdsWithAnyTouchpoint);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of realAnchorIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (hasTouchpoint.has(id)) continue; // already has a timeline entry → leave alone
    out.push(id);
  }
  return out;
}

/**
 * One-time, idempotent backfill for installs stranded by pre-fix imports, which
 * set a REAL last-contact date (`contactAnchorReal = 1`, so the card reads "Last
 * connected Nd ago") WITHOUT writing any touchpoint — leaving the timeline empty
 * and confusing ("Last connected …" over "No touchpoints yet"). Runs AFTER
 * `repairImportStampAnchors` in init, so rows that were actually mislabeled
 * import stamps have already been demoted to placeholders and drop out of the
 * `contactAnchorReal = 1` candidate set here — only genuinely-dated real anchors
 * with an empty timeline remain.
 *
 * Repair: insert exactly ONE neutral `Imported` touchpoint dated at the person's
 * `lastContactAt` (the only thing we reliably know for an old row is the date,
 * not the channel). Idempotent two ways: the candidate filter skips anyone who
 * already has a LIVE touchpoint, and `writeImportedTouchpoint` upserts the row
 * this person owns — so a re-run can neither double-insert nor duplicate.
 *
 * The second guarantee is why the writer resolves the row by OWNERSHIP rather than
 * by the `import_<id>` key alone. A dedupe merge repoints an import touchpoint onto
 * the surviving person but keeps its id, so a person re-created under that id later
 * found their key held by a stranger: the write landed on the stranger's row, this
 * person's timeline stayed empty, and the backfill fired again on EVERY launch —
 * each pass stamping this person's date onto the stranger and each following
 * `reconcileImportedTouchpoints` pushing it back. Two real writes per boot, forever.
 * Returns the number of rows actually backfilled.
 */
export function backfillImportedContactTouchpoints(): number {
  if (!db) return 0;
  const database = db;

  // Candidate set: real-anchored people (read "Last connected") + their date.
  const candidates = database
    .select({ id: schema.people.id, lastContactAt: schema.people.lastContactAt })
    .from(schema.people)
    .where(eq(schema.people.contactAnchorReal, 1))
    .all();
  if (candidates.length === 0) return 0;

  // Everyone who already has ≥1 LIVE touchpoint of ANY source — the
  // no-double-insert guard: we only backfill rows whose timeline is genuinely
  // empty. A tombstoned row doesn't count as a timeline entry (the destructive
  // version had deleted it), so a person left holding only tombstones is
  // backfilled exactly as they were before.
  const withTouchpoint = database
    .selectDistinct({ personId: schema.touchpoints.personId })
    .from(schema.touchpoints)
    .where(isNull(schema.touchpoints.demotedAt))
    .all()
    .map((r) => r.personId);

  const toFill = selectImportedTouchpointBackfillIds(
    candidates.map((c) => c.id),
    withTouchpoint,
  );
  if (toFill.length === 0) return 0;

  const dateById = new Map(candidates.map((c) => [c.id, c.lastContactAt]));
  let filled = 0;
  for (const id of toFill) {
    const occurredAt = dateById.get(id);
    if (occurredAt === undefined) continue;
    if (writeImportedTouchpoint(database, id, occurredAt)) filled += 1;
  }
  // Quiet when clean: only report (and invalidate) when a row actually landed, so
  // a launch that repaired nothing says nothing.
  if (filled === 0) return 0;
  console.log(`[dunbar] backfilled ${filled} imported last-contact touchpoints`);
  bumpVersion();
  return filled;
}

/** What `reconcileImportedTouchpoints` should do with a single `import` touchpoint. */
export type ImportedTouchpointAction = 'keep' | 'redate' | 'demote' | 'delete-orphan';

/**
 * Pure decision for `reconcileImportedTouchpoints`: given an `import` touchpoint
 * and its person, enforce the rule "the anchor is a REAL interaction date, never
 * the import moment". A stored `import` touchpoint is only written when the
 * import ascertained a real date, but old/merge-mangled rows can violate the
 * invariant, so classify each:
 *   - `delete-orphan`: the person is no longer a real contact
 *     (`contactAnchorReal !== 1`, e.g. later demoted) — a placeholder must have
 *     no imported touchpoint, so drop the stale row.
 *   - `demote`: the anchor sits within `windowMs` of the import/`createdAt`
 *     moment — it has NO real-interaction basis (it IS the import stamp), so the
 *     person must fall back to a placeholder AND the bogus touchpoint be deleted.
 *   - `redate`: a genuine anchor (clearly apart from `createdAt`) whose touchpoint
 *     date drifted from `lastContactAt` — re-date so the row's "Last connected"
 *     and the touchpoint agree (single source of truth for the date).
 *   - `keep`: genuine anchor, touchpoint already dated at `lastContactAt`.
 * Idempotent by construction: after applying, every surviving import touchpoint is
 * `keep` on a re-run (demoted rows lose their touchpoint and their real flag).
 */
export function classifyImportedTouchpointRepair(
  row: {
    contactAnchorReal: number;
    lastContactAt: number;
    createdAt: number;
    occurredAt: number;
  },
  windowMs: number,
): ImportedTouchpointAction {
  if (row.contactAnchorReal !== 1) return 'delete-orphan';
  if (Math.abs(row.lastContactAt - row.createdAt) <= windowMs) return 'demote';
  if (row.occurredAt !== row.lastContactAt) return 'redate';
  return 'keep';
}

/**
 * Second, RE-IMPORT-aware demote rule for `reconcileImportedTouchpoints`. The
 * `classifyImportedTouchpointRepair` window compares `lastContactAt` to
 * `createdAt`, which the identity merge defeats: a messages/social row stamped at
 * the import RUN (`imp_…`, createdAt = run) is folded into a device `contacts`
 * survivor that KEEPS its old `createdAt`, so the run-stamp anchor sits weeks
 * from `createdAt` and evades the window (exactly William Mainguy's row).
 *
 * A `source = 'contacts'` person has no interaction date of its own — its
 * `contactAnchorReal = 1` can only have come from such a merge. When the ONLY
 * evidence for that anchor is the synthetic `import` touchpoint (no genuine
 * message/call/meeting/email touchpoint corroborates it), the "real" date is an
 * unverifiable import artifact, so demote it to a placeholder and it resurfaces
 * as due. Genuine social/messages-origin rows (`source` ≠ 'contacts') and anyone
 * with a real logged interaction are left untouched.
 */
export function isUnverifiedContactImportAnchor(row: {
  contactAnchorReal: number;
  source: string;
  hasGenuineTouchpoint: boolean;
}): boolean {
  return row.contactAnchorReal === 1 && row.source === 'contacts' && !row.hasGenuineTouchpoint;
}

/**
 * One-time, idempotent reconciliation for `import` touchpoints, enforcing that an
 * imported contact's anchor is a REAL interaction date (never the import moment)
 * and that the surfaced touchpoint's date always equals `lastContactAt`. Mirrors
 * the `repairImportStampAnchors` / `correctSkipMasqueradeAnchors` style. Runs in
 * init AFTER `repairImportStampAnchors` (which handles the no-touchpoint stamp
 * masquerades) and BEFORE `backfillImportedContactTouchpoints`. Per
 * `classifyImportedTouchpointRepair`:
 *   - `demote`: TOMBSTONE the touchpoint and flip the person to a placeholder
 *     (`contactAnchorReal = 0`, `anchorPhaseZero = 0`, `lastContactAt = createdAt`)
 *     so it reads "Added" and resurfaces as due.
 *   - `delete-orphan`: tombstone the touchpoint (person already a placeholder).
 *   - `redate`: move the touchpoint's `occurredAt` onto `lastContactAt`.
 *   - `keep`: no-op.
 * Additionally applies `isUnverifiedContactImportAnchor`: a `source = 'contacts'`
 * person whose real anchor rests solely on this synthetic import touchpoint (no
 * genuine interaction touchpoint) is a re-import stamp the createdAt window can't
 * see — demote it too. Returns the number of touchpoints changed.
 *
 * NON-DESTRUCTIVE. Both "delete" paths above now write `touchpoints.demotedAt`
 * instead of running a DELETE, and the demote stashes the anchor it replaces (see
 * `demoteContactAnchors`). Nothing the user can see changes — a tombstoned row is
 * filtered out everywhere the deleted row used to be absent — but the judgement
 * is now reversible via `restoreDemotedContactAnchors`, which matters because the
 * `isUnverifiedContactImportAnchor` rule is known to be over-broad.
 *
 * That also settles the idempotency story: the scan below only looks at LIVE
 * import touchpoints, so a row this pass tombstoned is invisible to every later
 * run. The pass reports 0 changes on the second launch, stops bumping the store
 * version, and — since no row is removed — the touchpoint count stops oscillating
 * across device syncs (the deleted rows used to be resurrected by the union in
 * `mergeTouchpoints` and then re-deleted here, every single sync).
 *
 * The `redate` branch is only idempotent while it is the SOLE writer of an import
 * touchpoint's date. It was not: `backfillImportedContactTouchpoints`, running
 * right after this in init, used to address rows by their `import_<personId>` key
 * and so could stamp a DIFFERENT person's `lastContactAt` onto a row a merge had
 * handed to someone else — which this pass then dutifully re-dated back on the
 * next launch, and so on forever. The backfill now resolves the row by ownership
 * (see `writeImportedTouchpoint`), which is what makes the pair converge.
 */
export function reconcileImportedTouchpoints(): number {
  if (!db) return 0;
  const database = db;

  // Every stored LIVE import touchpoint joined to its person's anchor fields.
  // Already-tombstoned rows are settled business and never reconsidered.
  const rows = database
    .select({
      touchpointId: schema.touchpoints.id,
      personId: schema.touchpoints.personId,
      occurredAt: schema.touchpoints.occurredAt,
      contactAnchorReal: schema.people.contactAnchorReal,
      lastContactAt: schema.people.lastContactAt,
      createdAt: schema.people.createdAt,
      source: schema.people.source,
    })
    .from(schema.touchpoints)
    .innerJoin(schema.people, eq(schema.touchpoints.personId, schema.people.id))
    .where(
      and(
        eq(schema.touchpoints.source, IMPORT_TOUCHPOINT_SOURCE),
        isNull(schema.touchpoints.demotedAt),
      ),
    )
    .all();
  if (rows.length === 0) return 0;

  // People with a GENUINE interaction touchpoint (a real message/call/meeting/
  // email — anything that isn't the synthetic `import` row or a neutral
  // skip/seed). Their real anchor is corroborated, so it's never demoted below.
  // Tombstoned rows can't corroborate anything — they weigh exactly as much as
  // the deleted rows they replaced.
  const genuineTouchpointPersonIds = new Set(
    database
      .selectDistinct({ personId: schema.touchpoints.personId })
      .from(schema.touchpoints)
      .where(
        and(
          notInArray(schema.touchpoints.source, [
            IMPORT_TOUCHPOINT_SOURCE,
            ...NON_REAL_TOUCHPOINT_SOURCES,
          ]),
          isNull(schema.touchpoints.demotedAt),
        ),
      )
      .all()
      .map((r) => r.personId),
  );

  const toTombstoneTouchpointIds: string[] = [];
  const toDemotePersonIds: string[] = [];
  const toRedate: { touchpointId: string; occurredAt: number }[] = [];
  for (const r of rows) {
    const action = classifyImportedTouchpointRepair(
      {
        contactAnchorReal: r.contactAnchorReal,
        lastContactAt: r.lastContactAt,
        createdAt: r.createdAt,
        occurredAt: r.occurredAt,
      },
      IMPORT_STAMP_ANCHOR_WINDOW_MS,
    );
    // A device-contact anchor resting solely on the synthetic import touchpoint
    // is an unverifiable re-import stamp (the merge hid it from the createdAt
    // window) — demote it too.
    const unverifiedContact = isUnverifiedContactImportAnchor({
      contactAnchorReal: r.contactAnchorReal,
      source: r.source,
      hasGenuineTouchpoint: genuineTouchpointPersonIds.has(r.personId),
    });
    if (action === 'demote' || unverifiedContact) {
      toTombstoneTouchpointIds.push(r.touchpointId);
      toDemotePersonIds.push(r.personId);
    } else if (action === 'delete-orphan') {
      toTombstoneTouchpointIds.push(r.touchpointId);
    } else if (action === 'redate') {
      toRedate.push({ touchpointId: r.touchpointId, occurredAt: r.lastContactAt });
    }
  }

  const changed = toTombstoneTouchpointIds.length + toRedate.length;
  if (changed === 0) return 0;

  // Stash the anchors BEFORE the tombstones so a person whose only evidence is
  // this touchpoint still has their real date copied aside.
  demoteContactAnchors(database, toDemotePersonIds);
  tombstoneTouchpoints(database, toTombstoneTouchpointIds, Date.now());
  for (const { touchpointId, occurredAt } of toRedate) {
    database
      .update(schema.touchpoints)
      .set({ occurredAt })
      .where(eq(schema.touchpoints.id, touchpointId))
      .run();
  }
  console.log(
    `[dunbar] reconciled ${changed} import touchpoints (${toDemotePersonIds.length} demoted, ${toRedate.length} re-dated, ${toTombstoneTouchpointIds.length} tombstoned)`,
  );
  bumpVersion();
  return changed;
}

/** What `restoreDemotedContactAnchors` put back. */
export type DemotedAnchorRestore = {
  /** People whose real last-contact anchor was reinstated from the stash. */
  restoredPeople: number;
  /** Touchpoints whose tombstone was lifted, making them live rows again. */
  restoredTouchpoints: number;
};

/**
 * How many people are currently sitting on a demoted anchor whose real date is
 * still recoverable — i.e. `reconcileImportedTouchpoints`/`repairImportStampAnchors`
 * replaced their anchor and stashed the original. This is the number
 * `restoreDemotedContactAnchors()` would put back.
 */
export function countDemotedContactAnchors(): number {
  if (!db) return 0;
  return (
    db
      .select({ c: count() })
      .from(schema.people)
      .where(isNotNull(schema.people.demotedLastContactAt))
      .get()?.c ?? 0
  );
}

/**
 * UN-DEMOTE: put back the real last-contact anchors that a demote replaced, and
 * lift the tombstones off the touchpoints that held them. This is the reversal
 * the destructive version made impossible, and it exists so a future narrowing of
 * `isUnverifiedContactImportAnchor` (which is currently known to be over-broad —
 * a CSV/Messages import that resolved a genuine date and later merged into a
 * device contact is indistinguishable from a bogus import stamp) can be applied
 * to the EXISTING database without asking the user to re-import anything.
 *
 * Pass `personIds` to restore a specific subset — which is what a narrowed rule
 * will want: re-run the corrected predicate, then hand over the ids it no longer
 * demotes. Omit it to restore everyone with a stashed anchor.
 *
 * The anchor it writes back follows the same promote-safe rule as
 * `mergeContactAnchor`: the result is REAL, dated at the NEWEST of the stashed
 * date and any real date the row picked up meanwhile (a device sync can promote a
 * demoted person back — see `mergeContactAnchor` — and that newer date must not
 * be thrown away by the restore), with `anchorPhaseZero` OR'd. The stash is then
 * cleared, so the row is plainly "not demoted" again and a re-run is a no-op.
 *
 * Nothing calls this yet; it is the escape hatch that makes the demote safe.
 */
export function restoreDemotedContactAnchors(
  personIds?: readonly string[],
): DemotedAnchorRestore {
  if (!db) return { restoredPeople: 0, restoredTouchpoints: 0 };
  const database = db;

  const scope = personIds
    ? and(isNotNull(schema.people.demotedLastContactAt), inArray(schema.people.id, [...personIds]))
    : isNotNull(schema.people.demotedLastContactAt);
  const targets = database
    .select({ id: schema.people.id })
    .from(schema.people)
    .where(scope)
    .all()
    .map((r) => r.id);
  if (targets.length === 0) return { restoredPeople: 0, restoredTouchpoints: 0 };

  let restoredTouchpoints = 0;
  for (let i = 0; i < targets.length; i += SQL_IN_CHUNK) {
    const chunk = targets.slice(i, i + SQL_IN_CHUNK);
    database
      .update(schema.people)
      .set({
        lastContactAt: sql`CASE WHEN ${schema.people.contactAnchorReal} = 1
            THEN MAX(${schema.people.lastContactAt}, ${schema.people.demotedLastContactAt})
            ELSE ${schema.people.demotedLastContactAt} END`,
        anchorPhaseZero: sql`MAX(COALESCE(${schema.people.demotedAnchorPhaseZero}, 1), ${schema.people.anchorPhaseZero})`,
        contactAnchorReal: 1,
        demotedLastContactAt: null,
        demotedAnchorPhaseZero: null,
      })
      .where(inArray(schema.people.id, chunk))
      .run();

    const lifted = database
      .select({ id: schema.touchpoints.id })
      .from(schema.touchpoints)
      .where(
        and(
          inArray(schema.touchpoints.personId, chunk),
          isNotNull(schema.touchpoints.demotedAt),
        ),
      )
      .all()
      .map((r) => r.id);
    if (lifted.length > 0) {
      database
        .update(schema.touchpoints)
        .set({ demotedAt: null })
        .where(inArray(schema.touchpoints.id, lifted))
        .run();
      restoredTouchpoints += lifted.length;
    }
  }

  console.log(
    `[dunbar] restored ${targets.length} demoted contact anchors (${restoredTouchpoints} touchpoints un-tombstoned)`,
  );
  bumpVersion();
  return { restoredPeople: targets.length, restoredTouchpoints };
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

/**
 * Settings key marking Google Calendar as connected. It stores the success
 * summary string ("Sorted N people from your meetings") so the connector row
 * keeps showing Connected across navigation + relaunch. Shared with the Connect
 * screen so the connect/disconnect paths write and clear the same marker.
 */
export const CAL_CONNECTED_SETTING_KEY = 'connected_cal_google';

/** What a calendar disconnect removed, for an optional confirmation summary. */
export type CalendarDisconnectSummary = {
  meetingsRemoved: number;
  peopleRemoved: number;
  peopleKept: number;
};

/**
 * Pure decision for `disconnectCalendar`: given the people who had a calendar
 * touchpoint (captured BEFORE deletion) plus how many touchpoints each has LEFT
 * once the calendar ones are gone, split them into those to remove and those to
 * keep-and-recompute. A person is removed only when they are calendar-only
 * (came from the calendar, not in the address book, never messaged) AND have no
 * touchpoint left — anyone reinforced by a contacts/messages signal, or with a
 * non-calendar touchpoint still on file, is kept. Pure so the classification is
 * unit-testable without a database.
 */
export function planCalendarPeopleRemoval(
  affected: {
    id: string;
    source: string;
    inContacts: boolean;
    messageCount: number;
    remainingTouchpoints: number;
  }[],
): { remove: string[]; keep: string[] } {
  const remove: string[] = [];
  const keep: string[] = [];
  for (const p of affected) {
    const calendarOnly = p.source === 'calendar' && !p.inContacts && p.messageCount === 0;
    if (calendarOnly && p.remainingTouchpoints === 0) remove.push(p.id);
    else keep.push(p.id);
  }
  return { remove, keep };
}

/**
 * Disconnect Google Calendar. The OAuth token was used once and discarded, so
 * "disconnect" is purely LOCAL — there is nothing server-side to revoke.
 *
 * ALWAYS clears the connected marker so the connector row reverts to a
 * connectable "Connect" state (and can be reconnected later).
 *
 * When `removeMeetings` is true, it additionally, in one transaction:
 *  - deletes every `source='calendar'` touchpoint;
 *  - hard-deletes each calendar-only person left with nothing — no other
 *    connector signal and no remaining touchpoint. These rows are purely
 *    calendar-derived (no user curation) and write no suppression key, so a
 *    later reconnect re-creates them fresh for a full restore;
 *  - keeps people reinforced by another signal (e.g. a calendar meeting merged
 *    into a contacts row) but re-derives their in-person reps + last-contact
 *    from what's LEFT now that the calendar meetings are gone;
 * then rescores so no circle placement still reflects a calendar meeting.
 * Non-calendar data is never touched. Returns a small summary of what changed.
 */
export async function disconnectCalendar({
  removeMeetings,
}: {
  removeMeetings: boolean;
}): Promise<CalendarDisconnectSummary> {
  const summary: CalendarDisconnectSummary = {
    meetingsRemoved: 0,
    peopleRemoved: 0,
    peopleKept: 0,
  };
  if (!db || !expoDb) {
    await deleteSetting(CAL_CONNECTED_SETTING_KEY);
    return summary;
  }
  const database = db;
  const rawDb = expoDb;

  // ALWAYS revert the connector row to "Connect" so it can be reconnected.
  // Bump right away so the row flips back before any (possibly slow) data
  // removal + rescore below.
  database.delete(schema.settings).where(eq(schema.settings.key, CAL_CONNECTED_SETTING_KEY)).run();
  bumpVersion();

  if (!removeMeetings) return summary;

  // Capture who has a calendar meeting BEFORE anything is deleted, so we can
  // decide each person's fate once their calendar touchpoints are gone.
  const affectedIds = database
    .selectDistinct({ personId: schema.touchpoints.personId })
    .from(schema.touchpoints)
    .where(eq(schema.touchpoints.source, 'calendar'))
    .all()
    .map((r) => r.personId);

  rawDb.withTransactionSync(() => {
    const affectedRows =
      affectedIds.length > 0
        ? database.select().from(schema.people).where(inArray(schema.people.id, affectedIds)).all()
        : [];

    summary.meetingsRemoved =
      database
        .select({ c: count() })
        .from(schema.touchpoints)
        .where(eq(schema.touchpoints.source, 'calendar'))
        .get()?.c ?? 0;

    database.delete(schema.touchpoints).where(eq(schema.touchpoints.source, 'calendar')).run();

    const remaining =
      affectedIds.length > 0
        ? database
            .select({ personId: schema.touchpoints.personId, c: count() })
            .from(schema.touchpoints)
            .where(inArray(schema.touchpoints.personId, affectedIds))
            .groupBy(schema.touchpoints.personId)
            .all()
        : [];
    const remainingByPerson = new Map(remaining.map((r) => [r.personId, r.c]));

    const plan = planCalendarPeopleRemoval(
      affectedRows.map((p) => ({
        id: p.id,
        source: p.source,
        inContacts: p.inContacts === 1,
        messageCount: p.messageCount,
        remainingTouchpoints: remainingByPerson.get(p.id) ?? 0,
      })),
    );

    // Hard-delete calendar-only people with nothing left. These rows are purely
    // calendar-derived with no user curation, and their calendar touchpoints
    // were already deleted above, so no orphans remain. No suppression key is
    // written (unlike a user-initiated hideContactWithUndo), so a later reconnect
    // re-creates them fresh via recordCalendarMeetings for a full restore.
    for (let i = 0; i < plan.remove.length; i += 500) {
      const chunk = plan.remove.slice(i, i + 500);
      database.delete(schema.people).where(inArray(schema.people.id, chunk)).run();
    }
    summary.peopleRemoved = plan.remove.length;

    // Keep people reinforced by another signal, but re-derive their in-person
    // reps + last-contact from what's LEFT (calendar meetings are gone).
    const rowById = new Map(affectedRows.map((p) => [p.id, p]));
    for (const id of plan.keep) {
      const row = rowById.get(id);
      if (!row) continue;
      const reps =
        database
          .select({ c: count() })
          .from(schema.touchpoints)
          .where(and(eq(schema.touchpoints.personId, id), eq(schema.touchpoints.kind, 'Met up')))
          .get()?.c ?? 0;
      const last =
        database
          .select({ last: max(schema.touchpoints.occurredAt) })
          .from(schema.touchpoints)
          .where(
            and(
              eq(schema.touchpoints.personId, id),
              ne(schema.touchpoints.source, SKIP_TOUCHPOINT_SOURCE),
              isNull(schema.touchpoints.demotedAt),
            ),
          )
          .get()?.last ?? null;
      database
        .update(schema.people)
        .set({
          repsInPerson: reps,
          lastContactAt: last !== null ? Number(last) : row.createdAt,
          // A surviving real (non-skip) touchpoint keeps the anchor real + phase
          // 0; otherwise fall back to the placeholder add-date anchor (staggered).
          contactAnchorReal: last !== null ? 1 : 0,
          anchorPhaseZero: last !== null ? 1 : 0,
        })
        .where(eq(schema.people.id, id))
        .run();
    }
    summary.peopleKept = plan.keep.length;
  });

  // Circle placements must no longer reflect calendar meetings.
  await recomputeAllScores();
  bumpVersion();
  return summary;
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
  // Skip the write when the stored value is already IDENTICAL. `ON CONFLICT DO UPDATE` rewrites the
  // row regardless, and SQLite's update hook fires for that rewrite — which advances the store's
  // USER-DATA counter (see `store.ts`) and so tells the paired call-home a sync-carrying local edit
  // happened. Several foreground routines re-assert an unchanged value on EVERY pass — most
  // expensively `syncNewContacts`, which re-serializes the same ~167KB `contact_snapshot_ids` list
  // whenever the address book hasn't changed. That runs off the same `AppState` → active event as the
  // call-home, so its write lands AFTER the pass paired its digest with `versionBefore`: the next pass
  // saw a moved counter, withheld the digest, and re-pulled the whole ~23.9MB snapshot instead of
  // probing `/sync-digest.json` — self-perpetuating, so the probe could never fire. This is a
  // read-compare on the primary key, far cheaper than the write (and the WAL churn) it avoids.
  const existing = db.select().from(schema.settings).where(eq(schema.settings.key, key)).get();
  if (existing?.value !== value) {
    // A genuinely-changing PER-DEVICE key (a launch count, a throttle cursor) has to be written, but it
    // still isn't a user edit a sync must carry — so keep it out of the change-detection gate. See
    // `data/device-local-settings.ts` for the admission bar and why this can't live in the
    // change listener (the native update hook reports a table, never a key).
    // Counted for the people fold as it runs: `settings` is people-IRRELEVANT, but this write is
    // followed by a synchronous `bumpVersion()` that re-runs `computePeople` long before iOS delivers
    // the row's change event — so without a write-time count the fold cannot tell this apart from an
    // unobserved people edit and rescans every person. The throttle cursors are the worst of these:
    // they store a fresh `Date.now()`, so the identical-value guard above can never absorb them, and
    // `info_requests_last_pull` alone fired a ~600ms full scan every 3 minutes on an idle foreground
    // app. See {@link countPeopleIrrelevantWrite}.
    const write = () =>
      countPeopleIrrelevantWrite(() =>
        db!
          .insert(schema.settings)
          .values({ key, value })
          .onConflictDoUpdate({ target: schema.settings.key, set: { value } })
          .run(),
      );
    if (isDeviceLocalSettingKey(key)) runWhileWritingDeviceLocalSetting(write);
    else write();
  }
  // Web/desktop has no native SQLite change listener (native-sqlite.web.ts stubs it
  // out — see store.ts), so a settings write there never auto-invalidates the store.
  // Bump the version explicitly — like every other mutation here — so reactive
  // `useSetting` readers (e.g. the Today ▸ Birthdays gate) re-read immediately
  // instead of only after a full reload. On native this matches the change
  // listener's own bump, just synchronously.
  bumpVersion();
}

/** Remove a persisted setting so a reactive `useSetting` reader reverts to undefined. */
export async function deleteSetting(key: string): Promise<void> {
  if (!db) return;
  // Same gate exemption as `setSetting`: clearing a per-device cursor isn't a user edit either — and
  // the same write-time count for the people fold, which credits nothing when the key was absent and
  // the DELETE therefore changed no row.
  const write = () =>
    countPeopleIrrelevantWrite(() =>
      db!.delete(schema.settings).where(eq(schema.settings.key, key)).run(),
    );
  if (isDeviceLocalSettingKey(key)) runWhileWritingDeviceLocalSetting(write);
  else write();
  // Same reactivity contract as setSetting: bump so `useSetting` readers revert
  // to undefined immediately on web/desktop (no native change listener there).
  bumpVersion();
}

// --- Place geocoding cache -------------------------------------------------

/**
 * Every cached geocode result for calendar meet-up places (`ok` rows carry
 * coordinates, `failed` rows don't). Empty on web / no-database. The Where map
 * reads this to place markers and to decide which places still need geocoding.
 */
export async function listPlaceCoords(): Promise<PlaceCoordRow[]> {
  if (!db) return [];
  return timedLoad('placeCoords', () => db!.select().from(schema.placeCoords).all());
}

/**
 * Record the outcome of geocoding one place, keyed by its exact location string.
 * Pass coordinates for a hit (`ok`) or `null` for a miss (`failed`); either way
 * we stamp `geocodedAt` so a failed place is retried only rarely. Idempotent
 * upsert — re-geocoding the same place overwrites the prior row. The write fires
 * the SQLite change listener, so reactive readers (the map) refresh on their own.
 */
export async function savePlaceCoord(
  location: string,
  coords: { lat: number; lng: number } | null,
): Promise<void> {
  if (!db) return;
  const row = {
    location,
    lat: coords?.lat ?? null,
    lng: coords?.lng ?? null,
    status: (coords ? 'ok' : 'failed') as 'ok' | 'failed',
    geocodedAt: Date.now(),
  };
  db.insert(schema.placeCoords)
    .values(row)
    .onConflictDoUpdate({
      target: schema.placeCoords.location,
      set: { lat: row.lat, lng: row.lng, status: row.status, geocodedAt: row.geocodedAt },
    })
    .run();
}

// --- Import history --------------------------------------------------------

/**
 * Most-recent-first cap for the Settings ▸ Import history list.
 *
 * Generous on purpose. Device syncs are logged here too and happen far more often than content
 * imports, so a tight cap would push the user's handful of genuine Contacts/Calendar/Spreadsheet
 * rows off the end of the query within a few weeks of syncing — the one thing the history exists to
 * show. The rows are a few dozen bytes each, so keeping the whole practical history in memory costs
 * nothing, and the SETTINGS UI does the trimming (it folds older syncs behind an expander) rather
 * than the query throwing data away.
 */
const IMPORT_EVENTS_LIMIT = 500;

/**
 * Log one completed import into the append-only `import_events` history, keyed by
 * `source` (the {@link ImportSource} type) and stamped with the completion time.
 * `added`/`updated` are best-effort — pass them when the import path already
 * knows the counts (e.g. the spreadsheet pipeline returns added vs updated), and
 * omit them when a path can't cheaply produce them (contacts/calendar); the UI
 * shows the source + time either way and only adds a count summary when present.
 * Bumps the reactive store so the Settings history refreshes immediately.
 */
export async function recordImportEvent({
  source,
  added,
  updated,
}: {
  source: string;
  added?: number;
  updated?: number;
}): Promise<void> {
  if (!db) return;
  db.insert(schema.importEvents)
    .values({
      id: `ie_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      source,
      createdAt: Date.now(),
      addedCount: typeof added === 'number' ? added : null,
      updatedCount: typeof updated === 'number' ? updated : null,
    })
    .run();
  bumpVersion();
}

/**
 * Log one completed device-to-device sync into the same `import_events` history as content imports,
 * under the `'device-sync'` source. Kept separate from {@link recordImportEvent} because a sync
 * records three DELTAS (people / circles / touchpoints changed on THIS device) plus the peer it
 * combined with, where a content import records an added/updated pair — and because a sync must NOT
 * pass through `notifyImportComplete`: it is not a connectable source, so it has no business
 * entering the connected-sources set or raising the "re-sort your circles?" prompt (the sync just
 * settled circles deliberately).
 *
 * Deltas are stored verbatim, including negative ones — a union that absorbed local duplicates
 * genuinely shrinks a count, and the history says so rather than hiding it behind a clamp.
 * Bumps the reactive store so the Settings history refreshes immediately.
 */
export async function recordDeviceSyncEvent({
  peopleAdded,
  circlesAdded,
  touchpointsAdded,
  peerLabel,
}: {
  peopleAdded: number;
  circlesAdded: number;
  touchpointsAdded: number;
  peerLabel?: string;
}): Promise<void> {
  if (!db) return;
  db.insert(schema.importEvents)
    .values({
      id: `ie_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      source: DEVICE_SYNC_SOURCE,
      createdAt: Date.now(),
      addedCount: peopleAdded,
      updatedCount: null,
      circlesAdded,
      touchpointsAdded,
      peerLabel: peerLabel ?? null,
    })
    .run();
  // COALESCED, not synchronous: this is a device-local history-log row that only the Settings ▸ Import
  // history screen reads, so it never needs a same-frame refresh. Crucially, this writer runs at the
  // tail of `import.tsx`'s post-sync settle (commit → pair → seed → recordDeviceSync). A synchronous
  // `bumpVersion()` here lands one more full store bump inside that already-dense settle window, and
  // because a single bump fans out to EVERY mounted `useDbValue` loader, it pushed the burst over the
  // `use-dunbar-data` loop-breaker's per-macrotask apply limit — filing a false `db-value-runaway`
  // whose writer stack pointed right at this call. `bumpVersionSoon` moves the refresh to a later,
  // coalesced macrotask, out of that hot window. (The synchronous burst itself is also batched now.)
  bumpVersionSoon();
}

/** Past import events, most-recent-first, capped at {@link IMPORT_EVENTS_LIMIT}. */
export async function listImportEvents(): Promise<ImportEventRow[]> {
  if (!db) return [];
  return db
    .select()
    .from(schema.importEvents)
    .orderBy(desc(schema.importEvents.createdAt))
    .limit(IMPORT_EVENTS_LIMIT)
    .all();
}

/** How many reversible actions Settings ▸ History keeps undoable (newest wins). */
export const ACTION_EVENTS_LIMIT = 20;
/** How long an action stays in the History log before it is pruned (30 days). */
export const ACTION_EVENTS_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** The move-undo snapshot: the circle a person sat in BEFORE a user moved them. */
export type MoveUndo = { personId: string; from: CircleKey };

/** The kind + matching undo payload for one row of the History action log. */
export type RecordableAction =
  | { kind: 'merge'; payload: MergeUndo }
  | { kind: 'delete'; payload: HideUndo }
  | { kind: 'move'; payload: MoveUndo };

/**
 * Append a reversible action to the History log, then prune it back to the
 * newest {@link ACTION_EVENTS_LIMIT} rows and drop anything older than
 * {@link ACTION_EVENTS_MAX_AGE_MS}. `payload` is the undo snapshot captured
 * BEFORE the action ran, so `undoRecordedAction` can fully reverse it later.
 *
 * BEST-EFFORT by design: it wraps every DB touch in a try/catch and swallows,
 * so a device whose `action_events` table predates this feature (or a test
 * harness that didn't create it) can still merge/delete/move — the action just
 * won't appear in History.
 *
 * DELIBERATELY DOES NOT bump the reactive store. Every caller is a merge / delete
 * / move that ALREADY bumps (or coalesces a bump) as part of its own write, so an
 * extra bump here would buy nothing but a second full duplicate rescan per action —
 * the exact per-merge cost the batch paths were built to avoid (and asserted by the
 * "three merges → three bumps" perf test). History reflects the new row on the next
 * read, which is when Settings is next viewed; `undoRecordedAction` does bump, so an
 * undo greys its row immediately.
 */
export async function recordUndoableAction(
  action: RecordableAction,
  summary: string,
  { now = Date.now() }: { now?: number } = {},
): Promise<void> {
  if (!db) return;
  const text = summary.trim();
  if (!text) return;
  try {
    db.insert(schema.actionEvents)
      .values({
        id: `ae_${now}_${Math.random().toString(36).slice(2, 8)}`,
        kind: action.kind,
        createdAt: now,
        summary: text,
        payload: JSON.stringify(action.payload),
        undoneAt: null,
      })
      .run();
    // Age off first, then cap: delete rows past the retention window, then keep
    // only the newest N by created_at. Both are idempotent no-ops when nothing
    // qualifies, so this stays cheap on every write.
    db.delete(schema.actionEvents)
      .where(lt(schema.actionEvents.createdAt, now - ACTION_EVENTS_MAX_AGE_MS))
      .run();
    const keep = db
      .select({ id: schema.actionEvents.id })
      .from(schema.actionEvents)
      .orderBy(desc(schema.actionEvents.createdAt))
      .limit(ACTION_EVENTS_LIMIT)
      .all()
      .map((r) => r.id);
    if (keep.length > 0) {
      db.delete(schema.actionEvents).where(notInArray(schema.actionEvents.id, keep)).run();
    }
  } catch {
    // Missing table / serialization hiccup — History is a convenience layer, never
    // let it break the underlying merge/delete/move.
  }
}

/** History actions, most-recent-first, capped at {@link ACTION_EVENTS_LIMIT}. */
export async function listRecentActions(): Promise<ActionEventRow[]> {
  if (!db) return [];
  try {
    return db
      .select()
      .from(schema.actionEvents)
      .orderBy(desc(schema.actionEvents.createdAt))
      .limit(ACTION_EVENTS_LIMIT)
      .all();
  } catch {
    return [];
  }
}

/**
 * Reverse one recorded action by id: dispatch its payload to the matching
 * repository undo (`undoMerge` / `undoHide` / `setCircle` back to the prior
 * circle), then stamp `undone_at` so the row greys out and loses its button.
 * Returns true when an undoable row was found and reversed.
 *
 * Idempotent-safe: an already-undone row is skipped (the underlying undos are
 * themselves snapshot-restores, so a double tap could not corrupt data, but the
 * `undone_at` guard makes the History button a clean one-shot anyway).
 */
export async function undoRecordedAction(id: string): Promise<boolean> {
  if (!db) return false;
  let row: ActionEventRow | undefined;
  try {
    row = db.select().from(schema.actionEvents).where(eq(schema.actionEvents.id, id)).get();
  } catch {
    return false;
  }
  if (!row || row.undoneAt != null) return false;

  let payload: unknown;
  try {
    payload = JSON.parse(row.payload);
  } catch {
    return false;
  }

  try {
    if (row.kind === 'merge') {
      await undoMerge(payload as MergeUndo);
    } else if (row.kind === 'delete') {
      await undoHide(payload as HideUndo);
    } else if (row.kind === 'move') {
      const mv = payload as MoveUndo;
      if (mv && mv.personId && mv.from) await setCircle(mv.personId, mv.from);
    } else {
      return false;
    }
  } catch {
    return false;
  }

  try {
    db.update(schema.actionEvents)
      .set({ undoneAt: Date.now() })
      .where(eq(schema.actionEvents.id, id))
      .run();
  } catch {
    // The action WAS reversed; failing only to stamp it is harmless (the row keeps
    // its button, and a second tap is a safe snapshot re-restore).
  }
  bumpVersion();
  return true;
}

/** Settings key holding the running count of invites the user has sent. */
export const INVITES_SENT_SETTING = 'invites_sent';

/**
 * Increment the persisted "invites sent" counter and return the new total.
 * Bumps the reactive store so the Settings invite card count updates
 * immediately. Call this ONLY once an invite has actually launched.
 */
export async function recordInviteSent(): Promise<number> {
  const current = Number((await getSetting(INVITES_SENT_SETTING)) ?? '0');
  const next = (Number.isFinite(current) ? current : 0) + 1;
  await setSetting(INVITES_SENT_SETTING, String(next));
  bumpVersion();
  return next;
}

/** Per-circle reach-out interval days from the registry (sync, for rhythm). */
export function getCadenceDaysSync(): CadenceDays {
  return cadenceDaysFromRegistry();
}

/** Per-circle reach-out interval days from the registry (async, for hooks). */
export async function getCadenceDays(): Promise<CadenceDays> {
  return cadenceDaysFromRegistry();
}

/** Persist a new days-between-reach-outs value for a single circle (0 = never). */
export async function setCadenceDaysForCircle(circle: CircleKey, days: number): Promise<void> {
  await setCircleCadenceDays(circle, days);
}

// Circle registry mutations, re-exported through the repository gateway so
// components never import the `@/data/circles` module directly.
export { addCircle, deleteCircle, renameCircle, reorderCircles } from '@/data/circles';
export type { AddCircleInput } from '@/data/circles';
