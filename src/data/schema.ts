import { integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

import type { CircleKey } from '@/constants/theme';
import type { Cadence, Channel, Touchpoint, TouchpointSource } from '@/data/types';

export const people = sqliteTable('people', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  initials: text('initials').notNull(),
  circle: text('circle').$type<CircleKey>().notNull(),
  cadence: text('cadence').$type<Cadence>().notNull(),
  channelLabel: text('channel_label').notNull().default(''),
  email: text('email'),
  phone: text('phone'),
  /** local uri of the contact's assigned photo, when available */
  photoUri: text('photo_uri'),
  /**
   * Small inline `data:image/jpeg;base64,…` thumbnail (~96px) of the same photo.
   * Unlike `photoUri` — which usually names a file in this device's document
   * directory — this travels INSIDE the database, so a device that receives a
   * sync shows real photos instead of initials. It's what renders in every
   * avatar/list/card context; `photoUri` remains the full-size original behind
   * the enlarged viewer on native.
   *
   * NULL = not generated yet (the backfill will pick the row up). Empty string =
   * generation was attempted and can't succeed (missing or undecodable file), so
   * the row is not retried forever. Readers treat both as "no thumbnail".
   */
  photoThumb: text('photo_thumb'),
  /** legacy email-frequency signal — retained for back-compat, no longer populated */
  emailCount: integer('email_count').notNull().default(0),
  /** total messages exchanged over the lookback window (companion export signal) */
  messageCount: integer('message_count').notNull().default(0),
  /** 1 if this person was found in the device address book */
  inContacts: integer('in_contacts').notNull().default(0),
  /** last computed unified closeness score (debug / sorting) */
  score: integer('score').notNull().default(0),
  /** 1 once the user manually set the circle — auto-scoring won't override it */
  circleLocked: integer('circle_locked').notNull().default(0),
  /**
   * Epoch ms of the most recent MANUAL circle move (set/remove/restore-with-ring
   * or a manual add into a chosen ring). Stamped ONLY by user moves — never by the
   * auto-scoring `resortCirclesByQuota` resort — so the device-sync merge can
   * resolve a cross-device circle disagreement by LAST-WRITE-WINS: the side whose
   * manual move is more recent wins, silently (see `resolveCircle` in
   * `db-merge.ts`). NULL = no manual move on record (a legacy row, or a contact
   * that only ever sat in an auto-assigned circle); the merge treats a NULL as
   * "oldest" so any real move on the other device beats it.
   */
  circleUpdatedAt: integer('circle_updated_at'),
  /** epoch ms of the most recent touchpoint */
  lastContactAt: integer('last_contact_at').notNull(),
  /** 1 when lastContactAt is a real contact date, 0 when it's a placeholder import stamp */
  contactAnchorReal: integer('contact_anchor_real').notNull().default(0),
  /**
   * 1 when the rhythm phase should be pinned to 0 (a clean reset). Set by every
   * real-contact path AND by a neutral Skip. Decoupled from `contactAnchorReal`
   * so a Skip can reset the rhythm clock WITHOUT masquerading as a real contact
   * (which would drive a wrong "Last connected …" label). See `recordSkip`.
   */
  anchorPhaseZero: integer('anchor_phase_zero').notNull().default(0),
  note: text('note'),
  noteTone: text('note_tone').$type<'warm' | 'calm'>(),
  /**
   * Per-friend "Text via …" channel the user chose for this person: 'messages'
   * (Apple Messages / SMS) or 'whatsapp'. NULL = not chosen yet — the first
   * "Text" tap opens a small chooser, remembers the pick here, and every later
   * tap sends straight through it. Additive + nullable so existing rows upgrade
   * cleanly (they read NULL and get the one-time chooser), and it rides the
   * device-sync full-row snapshot with no merge change.
   */
  preferredTextChannel: text('preferred_text_channel').$type<'messages' | 'whatsapp'>(),
  /** user-authored freeform note about this contact (imported from the device card or edited in-app) */
  contactNote: text('contact_note'),
  /** postal/mailing address (net-new, user-editable on the person detail screen); null when unknown */
  mailingAddress: text('mailing_address'),
  /** normalized LinkedIn profile URL (e.g. `linkedin.com/in/<slug>`); filled-empty from the LinkedIn import, null when unknown */
  linkedinUrl: text('linkedin_url'),
  /** birthday month (1-12, human-indexed), when known from the device contact card */
  birthdayMonth: integer('birthday_month'),
  /** birthday day of month (1-31), when known from the device contact card */
  birthdayDay: integer('birthday_day'),
  /** birthday year, when the device contact card includes one (often omitted) */
  birthdayYear: integer('birthday_year'),
  /**
   * LEGACY / DORMANT: the old flat 14-day Skip snooze stamp. Skip now records a
   * neutral `Skipped` touchpoint that resets the rhythm anchor (see `recordSkip`),
   * so nothing writes or reads this column anymore. Retained (never dropped) so
   * the migration stays valid on already-installed DBs that have the column.
   */
  snoozedUntil: integer('snoozed_until'),
  repsTexts: integer('reps_texts').notNull().default(0),
  repsCalls: integer('reps_calls').notNull().default(0),
  repsInPerson: integer('reps_in_person').notNull().default(0),
  /** where this person came from: seed | contacts */
  source: text('source').notNull().default('seed'),
  /** 1 when the user permanently removed this person — hidden from every list and never resurfaced on re-import */
  hidden: integer('hidden').notNull().default(0),
  /**
   * Epoch ms the person was last hidden. Orders Settings ▸ Recently removed by
   * "most recently removed", and is one half of the pair the device-sync merge
   * compares to decide whether a deletion or a restore is the user's LATER
   * intent (see `resolveHiddenState` in `db-merge.ts`).
   *
   * NULL for anyone hidden before this column existed (they sort last, undated)
   * and for anyone still visible — a restore clears it so a later re-delete
   * records a fresh stamp. A sync may re-populate it on a visible person from a
   * peer that still remembers the deletion; harmless, since every "removed"
   * read filters on `hidden = 1`.
   */
  hiddenAt: integer('hidden_at'),
  /**
   * Epoch ms the person was last DELIBERATELY brought back — undo, Recently
   * removed ▸ Restore, or an explicit re-add naming them. The counterweight to
   * `hiddenAt`: without it a restore is merely the ABSENCE of a deletion, and a
   * union-based sync cannot tell "never deleted" from "deliberately undeleted",
   * so the peer's stale `hidden = 1` silently wins and the restore evaporates.
   *
   * NEVER backfilled and never set by an import: a NULL here means "no evidence
   * the user ever asked for this person back", which the merge treats as
   * deletion-wins — the same behaviour as before this column existed. That is
   * what keeps long-hidden people hidden when syncing with an older peer.
   */
  restoredAt: integer('restored_at'),
  createdAt: integer('created_at').notNull(),
  /**
   * Epoch ms the person entered the intake ("New") circle, when known. Drives
   * the 7-day age-out clock so time-in-'new' is measured from actual entry (not
   * the original import date). NULL for anyone not currently placed in 'new', or
   * for legacy 'new' rows imported before this column existed (age-out falls back
   * to `createdAt` for those).
   */
  enteredNewAt: integer('entered_new_at'),
  /**
   * Epoch ms the contact last completed an Assistant info request (submitted
   * updated fields via a friend-update link). Surfaces them in the "New and
   * Updated" view for a 7-day recency window WITHOUT moving them out of their
   * home circle. NULL for anyone who has never submitted an update, and for
   * legacy rows imported before this column existed.
   */
  infoUpdatedAt: integer('info_updated_at'),
  /**
   * Epoch ms the contact last completed a friend-update REQUEST (answered via a
   * pending Assistant info-request link — `applyInfoRequestAnswer` /
   * `applyInfoRequestAnswerByToken` ONLY). Independent of `infoUpdatedAt`: the
   * tokenless shared-vCard path and the desktop avatar poll stamp
   * `infoUpdatedAt` but NOT this. Backs the desktop Assistant "Recently updated"
   * section so it lists only request completions. NULL for anyone who has never
   * answered a request, and for legacy rows imported before this column existed.
   */
  infoRequestAnsweredAt: integer('info_request_answered_at'),
  /**
   * Epoch ms one of the contact's INFORMATION FIELDS last changed on its own —
   * mailing address, birthday, name, email/phone. Backs the Circles "Updated"
   * pill, and nothing else.
   *
   * Narrower than `infoUpdatedAt` ON PURPOSE. `infoUpdatedAt` means "surface this
   * person in New and Updated", which the desktop avatar poll legitimately wants
   * for a refreshed photo — but a new photo is not a change to someone's details,
   * and the pill was previously derived from `infoUpdatedAt`, so it announced
   * "Updated" for photo refreshes (and, until the desktop touchpoint paths stopped
   * stamping, for merely exchanging messages). The two concerns needed separate
   * signals: this column is the strict one.
   *
   * Set only where a real informational field is written by something OTHER than
   * the user: `applyInfoRequestAnswer` (+ its token wrapper) and the tokenless
   * shared-vCard path when it applies at least one non-photo field. A MANUAL edit
   * deliberately does NOT stamp it — the user does not need a badge telling them
   * about a change they just made themselves.
   *
   * NULL = no such change on record (legacy rows, and every row before this column
   * existed). Additive + nullable, so it rides the device-sync full-row snapshot
   * and older peers upgrade cleanly.
   */
  infoFieldsUpdatedAt: integer('info_fields_updated_at'),
  /**
   * Where the user physically was when they MANUALLY added this contact, captured
   * best-effort (device GPS) at add time — so "I added them while in Cannes" makes
   * them surface under a Cannes location search on the Where map. Raw coordinates
   * (not a place string) so the Where radius match reads them directly without
   * depending on the geocode cache. NULL for imported contacts (never stamped) and
   * for manual adds where location permission was absent/denied or capture failed.
   */
  addedLat: real('added_lat'),
  addedLng: real('added_lng'),
  /**
   * The REAL `lastContactAt` that a demote replaced with `createdAt`, kept so the
   * demote is reversible. NULL means "never demoted" (the overwhelming majority).
   * Written only by `demoteContactAnchors`; read only by
   * `restoreDemotedContactAnchors`. Nothing on the rhythm/display path looks at
   * it — the live anchor columns stay exactly what they were before this column
   * existed, so a demoted person still reads as never-contacted.
   */
  demotedLastContactAt: integer('demoted_last_contact_at'),
  /** The `anchorPhaseZero` the same demote replaced with 0, so the restore is exact rather than a guess. */
  demotedAnchorPhaseZero: integer('demoted_anchor_phase_zero'),
  /**
   * FIELD-LEVEL manual-edit protection. A JSON object mapping a canonical field
   * key (`phone` | `email` | `name` | `birthday` | `contactNote` |
   * `mailingAddress`) to the epoch-ms of the user's most recent MANUAL edit of
   * that field inside Dunbar (via `setContactDetail` / `setPersonName` /
   * `setBirthday` / `setNote` / `setMailingAddress`). Two purposes:
   *  1. Re-import/enrichment must not overwrite a field the user edited (the
   *     import paths are already backfill-only for these, but the stamp makes the
   *     intent explicit and general).
   *  2. Device-sync (`db-merge.ts`) resolves a per-field conflict by treating a
   *     manual edit as the field's recency — so a manual phone edit on one device
   *     beats a stale re-imported value that happens to sit on a fresher-created
   *     row on the other device (which plain row-level `infoUpdatedAt`/`createdAt`
   *     LWW would otherwise lose).
   *
   * NULL/absent = no manual edit on record (legacy rows, imported-only fields),
   * which the merge treats as "oldest" so any real edit on a peer wins. Stored as
   * TEXT JSON (same pattern as `info_requests.fields_json`) so new protected
   * fields need no migration. Additive + nullable → older peers/rows upgrade
   * cleanly and this column rides the device-sync full-row snapshot unchanged.
   */
  manualEditedAt: text('manual_edited_at'),
});

/**
 * Stable identity keys the user has permanently removed. Any imported person
 * matching one of these keys is re-hidden instead of resurfacing. Keys are
 * namespaced by kind:
 *  - `phone:<phoneKey>`            — strong key
 *  - `email:<lowercased>`          — strong key
 *  - `name:<normalized full name>` — weak (recorded, never auto-re-hidden alone)
 *  - `namesrc:<normalized name>@<source>` — SOURCE-SCOPED composite for name-keyed
 *    social sources (Instagram / Messenger / Facebook) that carry no phone/email.
 *    Only used to re-hide a re-imported name-only person FROM THE SAME SOURCE, so
 *    the collision surface is far narrower than a bare shared name.
 *
 * NOTE: `namesrc` needs NO schema migration — `key`/`kind` are already free-form
 * TEXT, so the new kind is just a new string value in the existing columns.
 */
export const suppressedIdentities = sqliteTable('suppressed_identities', {
  key: text('key').primaryKey(),
  kind: text('kind').$type<'phone' | 'email' | 'name' | 'namesrc'>().notNull(),
  createdAt: integer('created_at').notNull(),
  // WHY a tombstone was written. A user DELETE and a MERGE both suppress the
  // absorbed/removed identity so a re-import can't resurrect it — but only a
  // delete should surface in Settings ▸ Recently deleted. `'merge'` lets that
  // screen exclude a person who was merged away (they weren't deleted), while a
  // genuine delete stays listed. Defaults to `'delete'` so every row that
  // predates this column (and any legacy/sync insert that doesn't set it) is
  // treated as a delete — the safe, still-restorable classification. LOCAL-only:
  // the sync snapshot serializes `key, kind, created_at` (see db-handoff), so
  // this never rides the wire and never churns the sync digest.
  reason: text('reason').$type<'delete' | 'merge'>().notNull().default('delete'),
});

/**
 * Multi-value contact points for a person — several phone numbers and/or emails
 * per friend. ADDITIVE and backward-compatible: `people.phone` / `people.email`
 * remain the canonical PRIMARY (the value the dialer / Messages / Mail actions
 * launch), and a migration backfills each existing primary into this table with
 * `is_primary = 1`. Extra numbers/emails live here as additional rows so a
 * friend who owns multiple handles (iMessage/SMS on several numbers, work +
 * personal email) is fully representable — and so message-search / identity
 * resolution can union across ALL of a friend's handles, not just the primary.
 *
 * `normalized_key` is the stable match key (last-10 digits for a phone, lowercased
 * email) so lookups and the device-sync union can dedupe by (person, kind, key)
 * without re-normalizing at read time. `value` keeps the original E.164 / email
 * for display + launching. `label` is an optional user-facing tag ("Work",
 * "Mobile"), null when unknown. The primary flag mirrors which value the person
 * row still holds; readers always treat `people.phone`/`email` as authoritative
 * for the primary and use this table for the EXTRA points.
 */
export const contactPoints = sqliteTable('contact_points', {
  id: text('id').primaryKey(),
  personId: text('person_id').notNull(),
  /**
   * `phone` / `email` are user-facing handles; `contacts-id` is the STABLE source
   * identity anchor (macOS Contacts ZUNIQUEID) used only for idempotent re-import
   * matching — it never renders as a handle (every display reader filters to
   * `phone`/`email`). Free-form TEXT in SQLite, so adding the `contacts-id` kind
   * needs NO DDL/migration (same precedent as the `namesrc` suppression kind).
   */
  kind: text('kind').$type<'phone' | 'email' | 'contacts-id'>().notNull(),
  /** original stored value: E.164 phone (`+16045551234`), a lowercased email, or the raw stable id */
  value: text('value').notNull(),
  /** stable match key: last-10 digits for a phone, lowercased/trimmed email, or the raw stable id */
  normalizedKey: text('normalized_key').notNull(),
  /** 1 when this mirrors the person row's canonical primary phone/email */
  isPrimary: integer('is_primary').notNull().default(0),
  /** optional user-facing label ("Work", "Mobile"); null when unknown */
  label: text('label'),
  createdAt: integer('created_at').notNull(),
});

/**
 * Family / relationship records discovered for a person (the Assistant feature) or
 * added manually. ADDITIVE and sync-friendly, modeled on {@link contactPoints}: one
 * row per (person, family member, relationship). `people` remains untouched; a
 * person's family lives entirely here so it can be unioned across devices without
 * clobbering any single-valued column.
 *
 * `normalizedName` (lowercased/trimmed) is the stable dedupe key so the SAME
 * relationship discovered on two devices collapses cleanly in the sync union, and
 * the deterministic `id` (`rel_<personId>_<normalizedName>_<relationship>`) makes a
 * re-sync idempotent — both devices compute the identical id for the identical
 * fact. `birthday*` are optional (only set when the finding carried a birthday).
 * `source` records where the row came from (`assistant`, `assistant:imessage`,
 * `assistant:whatsapp`, `manual`, …) and is free-form TEXT so new sources need no
 * migration.
 */
export const relationships = sqliteTable('relationships', {
  id: text('id').primaryKey(),
  /** FK-by-convention to people.id (like touchpoints/contact_points) */
  personId: text('person_id').notNull(),
  /** the family member's name, as found/entered */
  name: text('name').notNull(),
  /** lowercased/trimmed name — the stable dedupe + sync-union key */
  normalizedName: text('normalized_name').notNull(),
  /** wife | husband | son | daughter | mom | dad | … (free text) OR a gender-neutral label for linked rows */
  relationship: text('relationship').notNull(),
  /**
   * FK-by-convention to another `people.id` when this family member is a LINKED person in the system
   * (vs. a free-text-only name). NULL for unlinked rows. A linked row is half of a forward/reverse
   * pair: the linked person's card carries the reversed relationship (see `@/lib/relationships`).
   * Nullable + additive so existing DBs upgrade cleanly and unlinked rows behave exactly as before.
   */
  relatedPersonId: text('related_person_id'),
  /** optional birthday month (1-12, human-indexed), when the finding carried one */
  birthdayMonth: integer('birthday_month'),
  birthdayDay: integer('birthday_day'),
  birthdayYear: integer('birthday_year'),
  /** where the row came from: assistant | assistant:imessage | assistant:whatsapp | manual | … */
  source: text('source').notNull().default('assistant'),
  createdAt: integer('created_at').notNull(),
});

/**
 * Free-form tags on a person — skills, experience, job titles, interests, etc. —
 * added manually on the profile OR populated by the LinkedIn desktop import (each
 * connection's current job title + company, via the write bridge). ADDITIVE and
 * sync-friendly, modeled on {@link contactPoints} / {@link relationships}: one row
 * per (person, tag). `people` stays untouched; a person's tags live entirely here
 * so they can be unioned across devices without clobbering any single-valued column.
 *
 * `normalizedKey` (lowercased/trimmed, whitespace-collapsed) is the stable dedupe +
 * sync-union key so the SAME tag added on two devices (or re-imported) collapses
 * cleanly, and the deterministic `id` (`pt_<personId>_<normalizedKey>`) makes a
 * re-sync/re-import idempotent — both sides compute the identical id for the identical
 * tag. `source` records where the row came from (`linkedin` for the import, NULL for a
 * manual add) and is free-form/nullable TEXT so new sources need no migration.
 */
export const personTags = sqliteTable('person_tags', {
  id: text('id').primaryKey(),
  /** FK-by-convention to people.id (like touchpoints/contact_points/relationships) */
  personId: text('person_id').notNull(),
  /** the tag text, as entered/imported (display form) */
  tag: text('tag').notNull(),
  /** lowercased/trimmed, whitespace-collapsed tag — the stable dedupe + sync-union key */
  normalizedKey: text('normalized_key').notNull(),
  /** where the row came from: 'linkedin' for the import, NULL for a manual add. Free-form/nullable. */
  source: text('source'),
  createdAt: integer('created_at').notNull(),
});

export const touchpoints = sqliteTable('touchpoints', {
  id: text('id').primaryKey(),
  personId: text('person_id').notNull(),
  kind: text('kind').$type<Touchpoint['kind']>().notNull(),
  channel: text('channel').$type<Channel>(),
  detail: text('detail').notNull().default(''),
  /** epoch ms the touchpoint happened */
  occurredAt: integer('occurred_at').notNull(),
  /** seed | manual | calendar | skip */
  source: text('source').$type<TouchpointSource>().notNull().default('manual'),
  /** free-text place for calendar meet-ups (event `location`); null when unknown */
  location: text('location'),
  /** event title for calendar meet-ups (event `summary`); null when unknown */
  title: text('title'),
  /** event description/notes for calendar meet-ups (event `description`); null when unknown */
  description: text('description'),
  /**
   * TOMBSTONE stamp (epoch ms) set when the import-anchor reconciliation judged
   * this touchpoint bogus. The row is RETAINED as evidence but is treated as
   * deleted everywhere a deleted row would have been absent — the person's
   * timeline, the "has a touchpoint" guards, and the reconciliation's own scan.
   * NULL means a live touchpoint. See `demoteContactAnchors`.
   */
  demotedAt: integer('demoted_at'),
});

/**
 * LEGACY: the old per-day Skip store. Skip now records a neutral `Skipped`
 * touchpoint that resets the rhythm anchor (see `recordSkip`) — it briefly went
 * through a `people.snoozed_until` snooze in between — so nothing writes here
 * anymore. The table is retained (and cleaned up alongside deleted people) so
 * existing installs with old rows migrate cleanly without a drop.
 */
export const dailySkips = sqliteTable('daily_skips', {
  personId: text('person_id').primaryKey(),
  /** local calendar-day string (new Date().toDateString()) the skip belongs to */
  day: text('day').notNull(),
  /** epoch ms the skip happened */
  skippedAt: integer('skipped_at').notNull(),
});

export const newFriends = sqliteTable('new_friends', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  initials: text('initials').notNull(),
  meta: text('meta').notNull().default(''),
  createdAt: integer('created_at').notNull(),
});

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

/**
 * On-device geocoding cache for calendar meet-up places. Each DISTINCT free-text
 * `location` string is forward-geocoded ONCE (via `Location.geocodeAsync`) and
 * its result stored here so the Where map never re-geocodes a place needlessly
 * and stays inside Apple's geocoder rate limits. `status` records whether the
 * lookup succeeded (`ok`, with lat/lng) or produced no result (`failed`, coords
 * NULL) so failures can be retried only rarely. Keyed by the exact place string.
 */
export const placeCoords = sqliteTable('place_coords', {
  location: text('location').primaryKey(),
  lat: real('lat'),
  lng: real('lng'),
  status: text('status').$type<'ok' | 'failed'>().notNull(),
  /** epoch ms the geocode attempt resolved — drives rare retry of failures */
  geocodedAt: integer('geocoded_at').notNull(),
});

/**
 * The dynamic circle registry — the single source of truth for which circles
 * exist, their labels/colors/order, per-circle cadence, and optional soft
 * limit. Seeded with the built-in five (see `@/lib/circles`) and extended with
 * user-created circles. `people.circle` references a row here by `key`.
 * Built-ins leave `color`/`tint` NULL and follow the active named ring palette;
 * user circles store a concrete color.
 */
export const circles = sqliteTable('circles', {
  key: text('key').primaryKey(),
  label: text('label').notNull(),
  shortLabel: text('short_label').notNull(),
  /** order on the closest → most-distant axis */
  position: integer('position').notNull(),
  color: text('color'),
  tint: text('tint'),
  /** days between reach-outs; 0 = never */
  cadenceDays: integer('cadence_days').notNull(),
  softLimit: integer('soft_limit'),
  isBuiltin: integer('is_builtin').notNull().default(0),
  /** 1 for the unsorted, terminal "Network" group (always last, no cadence) */
  isTerminal: integer('is_terminal').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  /**
   * Most-recent EDIT stamp (epoch ms, nullable/net-new) — the last-write-wins
   * signal the device-sync merge (`resolveCircleRegistry`) uses to pick the
   * fresher version of a circle's label/color/order/cadence across devices.
   * Stamped on every registry edit (rename/reorder/cadence/color/soft-limit/add
   * and on a soft-delete). NULL = "no edit on record" (legacy row), treated as
   * oldest by the merge so any real edit on a peer wins.
   */
  updatedAt: integer('updated_at'),
  /**
   * Soft-delete tombstone (epoch ms, nullable/net-new). `deleteCircle` sets this
   * (instead of hard-deleting the row) so the deletion PROPAGATES across a
   * device sync without the union re-adding the peer's copy. The row STAYS in the
   * table (needed for convergence with a third device); reads filter it out. A
   * newer `updatedAt` on either side REVIVES a tombstoned circle — see
   * `resolveCircleRegistry`.
   */
  deletedAt: integer('deleted_at'),
});

/**
 * Outbound "information assistant" requests: one row per friend we've asked to
 * share/confirm a field (mailing address, birthday, email, phone). The token is
 * the app-generated, single-use, URL-safe id embedded in the friend-update link
 * (`https://thedunbar.app/friend-update/<token>`) and is the server-side key for
 * minting the request, polling for an answer, and purging the server copy once
 * the app has applied it. `fieldsJson` is a JSON `string[]` of canonical field
 * keys; `answerJson` holds the friend's submitted values once `status` flips to
 * `received`.
 */
export const infoRequests = sqliteTable('info_requests', {
  id: text('id').primaryKey(),
  personId: text('person_id').notNull(),
  /** app-generated, URL-safe, single-use token embedded in the friend-update link */
  token: text('token').notNull().unique(),
  /** JSON-encoded array of canonical field keys requested (mailing_address | birthday | email | phone) */
  fieldsJson: text('fields_json').notNull(),
  /** which composer the request was sent through */
  medium: text('medium').$type<'text' | 'email'>().notNull(),
  status: text('status').$type<'pending' | 'received' | 'dead' | 'expired'>().notNull().default('pending'),
  /**
   * Whether a real send was CONFIRMED (1) vs the row existing only because the
   * link was previewed (0). The token is minted + tracked at PREVIEW so a copied
   * link resolves and the answer poll watches it, but the "Waiting on…" pending
   * badge only shows once this flips to 1 on a confirmed send.
   */
  sent: integer('sent').notNull().default(0),
  /** epoch ms the request was created / the composer was opened */
  sentAt: integer('sent_at').notNull(),
  /** epoch ms the link/token stops being valid (~60 days out) */
  expiresAt: integer('expires_at').notNull(),
  /** epoch ms the friend's answer landed, once received; null while pending */
  receivedAt: integer('received_at'),
  /** JSON-encoded map of the friend's submitted answers, once received; null while pending */
  answerJson: text('answer_json'),
  /**
   * epoch ms the answer poll last CHECKED this token with the backend; null until
   * first checked. Drives round-robin fairness under the per-cycle poll cap: the
   * poll orders pending rows by `checked_at ASC` (SQLite sorts NULL first), so a
   * large backlog drains oldest-checked-first over successive cycles without ever
   * starving a row. Not user-visible; updated without bumping the reactive store.
   */
  checkedAt: integer('checked_at'),
});

/**
 * Append-only log of completed imports, one row per import completion (the same
 * moment `notifyImportComplete(source)` fires). Powers the Settings ▸ Import
 * history section so the user can see what they've imported and when. `source`
 * is the {@link ImportSource} type ('contacts' | 'calendar' | 'spreadsheet' |
 * 'whatsapp' | 'meta' | 'imessage'), plus `'device-sync'` for a completed
 * device-to-device sync — which brings data in exactly like an import does and
 * so belongs in the same log (see `DEVICE_SYNC_SOURCE` in `lib/import-history`).
 * `addedCount`/`updatedCount` are best-effort: populated when the import path
 * already knows them (e.g. the spreadsheet pipeline returns added vs updated),
 * and left NULL when a path can't cheaply produce them (contacts/calendar) —
 * the UI simply omits the count summary then.
 *
 * Deliberately NOT part of the sync `DbSnapshot`: history is a per-device record
 * of what THAT device did, so it never crosses a sync and can never be
 * duplicated by one.
 */
export const importEvents = sqliteTable('import_events', {
  id: text('id').primaryKey(),
  /** the ImportSource type this event was logged for, or 'device-sync' */
  source: text('source').notNull(),
  /** epoch ms the import completed */
  createdAt: integer('created_at').notNull(),
  /**
   * Contacts newly added by this import, when the path knows it; NULL otherwise.
   * On a 'device-sync' row this is the PEOPLE delta (`after - before`), which can
   * be negative when the union absorbed local duplicates.
   */
  addedCount: integer('added_count'),
  /** existing contacts merged/updated by this import, when known; NULL otherwise */
  updatedCount: integer('updated_count'),
  /** 'device-sync' only: touchpoints delta across the sync; NULL for content imports */
  touchpointsAdded: integer('touchpoints_added'),
  /** 'device-sync' only: circles delta across the sync; NULL for content imports */
  circlesAdded: integer('circles_added'),
  /** 'device-sync' only: which device was combined with ('your Mac' / 'your phone') */
  peerLabel: text('peer_label'),
});

/**
 * Append-only log of REVERSIBLE user actions — one row each time the user merges,
 * deletes, or moves a contact — so Settings ▸ History can offer a durable Undo
 * long after the transient "· Undo" snackbar has gone. `payload` is the SAME
 * JSON undo snapshot the in-session snackbar holds (a `MergeUndo` / `HideUndo` /
 * a `{personId, from}` move), captured BEFORE the action mutated anything, so a
 * later `undoRecordedAction` can fully reverse it. `undoneAt` stamps when it was
 * reversed (NULL while still undoable), which is all the UI needs to grey the row
 * and drop its button.
 *
 * Deliberately NOT part of the sync `DbSnapshot` — exactly like `import_events`:
 * these snapshots reference this device's row ids and can be large (a merge
 * captures every touchpoint id in the cluster), so a per-device action log stays
 * on the device that performed it and never bloats the sync body.
 */
export const actionEvents = sqliteTable('action_events', {
  id: text('id').primaryKey(),
  /** 'merge' | 'delete' | 'move' — which reversible action this row records */
  kind: text('kind').$type<'merge' | 'delete' | 'move'>().notNull(),
  /** epoch ms the action was performed */
  createdAt: integer('created_at').notNull(),
  /** human headline for the row, e.g. "Merged Diana Bolo into Diana B" */
  summary: text('summary').notNull(),
  /** JSON undo snapshot, shape keyed by `kind` (MergeUndo / HideUndo / move) */
  payload: text('payload').notNull(),
  /** epoch ms this action was undone, or NULL while it is still reversible */
  undoneAt: integer('undone_at'),
});

/**
 * The single paired-desktop record — the peer the phone remembers so it can
 * "call home" and pull the desktop's snapshot whenever the app becomes active,
 * WITHOUT re-scanning a QR each time. A singleton (`id = 'desktop'`): one phone
 * pairs with one Mac. Stores the desktop's last-known LAN host/port, the shared
 * LAN token used at pair time, a human label, and the pair/last-synced stamps.
 *
 * SECURITY: `token` is the same spike-grade LAN bearer token the QR/deep-link
 * already carries (see `generateToken` in `full-db-wire.ts`); it is not an auth
 * secret. It is kept ON-DEVICE only.
 *
 * Deliberately NOT part of the sync `DbSnapshot` — exactly like `import_events`,
 * this is a per-device record of THIS phone's pairing and must never cross a
 * sync (it is never read into `readLocalSnapshot`, so it can never be
 * serialized to `/sync-snapshot.json` or applied onto a peer). Losing it on a
 * device wipe simply means the user re-pairs on the next manual sync.
 */
export const pairedDesktop = sqliteTable('paired_desktop', {
  /** constant singleton id — always {@link PAIRED_DESKTOP_ID} ('desktop') */
  id: text('id').primaryKey(),
  /** the desktop's last-known reachable LAN IPv4; null until a connect resolves one */
  lastKnownHost: text('last_known_host'),
  /** the desktop's last-known LAN port; null until a connect resolves one */
  lastKnownPort: integer('last_known_port'),
  /** the shared LAN token used to pair (same one the QR carried) — on-device only */
  token: text('token').notNull(),
  /** human label for the peer shown in Settings ('your Mac' by default) */
  peerLabel: text('peer_label').notNull().default('your Mac'),
  /** epoch ms the pairing was established */
  pairedAt: integer('paired_at').notNull(),
  /** epoch ms of the most recent successful call-home connect; null until the first */
  lastSyncedAt: integer('last_synced_at'),
  /**
   * Digest of the last snapshot the paired call-home fully merged. Persisted here (on the non-synced
   * pairing record) so a COLD JS start can offer it to the `/sync-digest.json` probe and skip the full
   * ~23.9MB pull when the Mac is unchanged; null until the first converged sync. Never synced.
   */
  lastMergedDigest: text('last_merged_digest'),
});

/**
 * SHARED (pooled) CIRCLES — a SEPARATE data path from device sync (never routed
 * through `db-merge.ts` / `sync-devices.ts`). A shared circle is a relay-brokered,
 * end-to-end-encrypted pool that several participants each contribute their own
 * contacts to. This table holds the local view of a circle the user created or
 * joined. `circleKey` is the E2E symmetric content key and is LOCAL-ONLY — it is
 * never uploaded to the relay in the clear (only wrapped to invite tokens).
 */
export const sharedCircles = sqliteTable('shared_circles', {
  /** globally-unique random circle id (shared across all participants) */
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** participantId (base64url ed25519 pubkey) of the circle owner */
  createdBy: text('created_by').notNull(),
  createdAt: integer('created_at').notNull(),
  /** this device's role in the circle */
  myRole: text('my_role').$type<'owner' | 'member'>().notNull(),
  /**
   * base64 of the 32-byte symmetric content key. LOCAL ONLY — every contribution
   * payload is encrypted with it before upload; the relay never sees it.
   */
  circleKey: text('circle_key').notNull(),
  /** last-applied relay op `seq`; 0 before the first pull. Advances monotonically. */
  opCursor: integer('op_cursor').notNull().default(0),
});

/**
 * Members of a shared circle (the union of everyone who created or joined it),
 * with the ed25519 public key used to verify their signed ops. `status` tracks
 * invite lifecycle (`invited` → `active`, later `revoked` in Phase 2).
 */
export const sharedCircleMembers = sqliteTable('shared_circle_members', {
  /** composite id `<sharedCircleId>:<participantId>` — deterministic + idempotent */
  id: text('id').primaryKey(),
  sharedCircleId: text('shared_circle_id').notNull(),
  /** base64url ed25519 pubkey — the member's stable participant id */
  participantId: text('participant_id').notNull(),
  displayName: text('display_name').notNull().default(''),
  /** base64 ed25519 public key used to verify this member's signatures */
  publicKey: text('public_key').notNull(),
  role: text('role').$type<'owner' | 'member'>().notNull(),
  status: text('status').$type<'invited' | 'active' | 'revoked'>().notNull().default('active'),
  joinedAt: integer('joined_at').notNull(),
});

/**
 * The pooled contacts themselves — the decrypted, applied contributions from
 * every member. The `id` is NAMESPACED `<participantId>:<localContribId>` so two
 * members can never collide (the cross-user fusion the device-sync merge would
 * cause is impossible here). Each contributor OWNS their own rows: only their
 * signed ops may mutate a row whose `contributorId` matches them. `deleted` is a
 * tombstone (withdrawal), and `updatedAt` drives last-writer-wins convergence.
 */
export const sharedCircleContributions = sqliteTable('shared_circle_contributions', {
  /** `<participantId>:<localContribId>` — globally unique across contributors */
  id: text('id').primaryKey(),
  sharedCircleId: text('shared_circle_id').notNull(),
  /** participantId of the contributor who owns (and alone may edit) this row */
  contributorId: text('contributor_id').notNull(),
  name: text('name').notNull(),
  phone: text('phone'),
  email: text('email'),
  note: text('note'),
  /** small inline `data:image/jpeg;base64,…` thumbnail, when shared */
  photoThumb: text('photo_thumb'),
  updatedAt: integer('updated_at').notNull(),
  /** 1 = tombstoned (withdrawn); hidden everywhere a deleted row would be absent */
  deleted: integer('deleted').notNull().default(0),
  /** the contributor's OWN local person id — meaningful only to them; null otherwise */
  contributorLocalPersonId: text('contributor_local_person_id'),
  /**
   * When the AUTHOR last DELIBERATELY (re-)added this contact to the pool, as
   * opposed to editing a contribution that was already in it. Null = never
   * re-added (the ordinary case). It rides the op payload, so every member reads
   * the same value, and it is the ONLY thing that can out-rank a peer's
   * {@link sharedCircleEvictions} row — see `lib/shared-circles/evictions.ts`.
   * Keeping the signal on the AUTHOR's own row (rather than letting a re-add
   * tombstone the evictor's row) is what preserves "only a row's own author may
   * mutate it" while still making removal reversible by the contributor.
   */
  reAddedAt: integer('re_added_at'),
});

/**
 * EVICTIONS — one member's request that a contribution CONTRIBUTED BY SOMEONE
 * ELSE leave the shared pool. Any member may remove any pooled contact (the
 * product rule), but nobody may write into another participant's id namespace,
 * so an eviction is a row of the EVICTOR's own: its `id` is
 * `<sharedCircleId>:<evictorParticipantId>:<uuid>` and it merely NAMES the
 * contribution it hides in {@link targetContributionId}. The author's
 * contribution row — and their local `people` record — are never touched.
 *
 * On the wire an eviction is an ordinary signed + encrypted op, so
 * `verifyAndDecodeOp`'s existing signer-equals-id-prefix check admits it
 * unchanged and the relay needs no modification at all.
 *
 * Like a contribution, an eviction is a tombstone-able, last-writer-wins row:
 * `revoked = 1` un-evicts, and `updatedAt` orders concurrent writes.
 */
export const sharedCircleEvictions = sqliteTable('shared_circle_evictions', {
  /** `<sharedCircleId>:<evictorParticipantId>:<uuid>` — always in the EVICTOR's namespace */
  id: text('id').primaryKey(),
  sharedCircleId: text('shared_circle_id').notNull(),
  /** participantId of the member who asked for the removal (and alone may edit this row) */
  contributorId: text('contributor_id').notNull(),
  /** the WIRE id `<authorParticipantId>:<localContribId>` of the contribution being removed */
  targetContributionId: text('target_contribution_id').notNull(),
  updatedAt: integer('updated_at').notNull(),
  /** 1 = the eviction itself was withdrawn (un-evict); the contact returns to the pool */
  revoked: integer('revoked').notNull().default(0),
});

/**
 * PER-DEVICE OUTBOX of relay ops this device has committed LOCALLY but has not
 * yet had acknowledged by the relay — the durable half of "a change you make
 * offline still reaches everyone".
 *
 * A local add / edit / withdraw / eviction writes its own table row first (so
 * the UI reflects it instantly) and then tries to publish. That publish is
 * best-effort: a dormant or unreachable relay returns `null` and, before this
 * table existed, NOTHING recorded the failure and nothing ever retried — the
 * pull loop only ever pulls. The change stayed on the device forever while the
 * confirmation copy told the user it had reached everyone.
 *
 * An OUTBOX rather than a `published_at` column on each table, for three
 * reasons: it is op-KIND agnostic (contributions and evictions enqueue
 * identically, and a future kind costs nothing), it keeps this per-device retry
 * bookkeeping out of `shared_circle_contributions` — a table that crosses the
 * phone↔desktop full-DB wire, where a "have I pushed this?" flag has no coherent
 * meaning — and, housed in its own table, it can be classified in
 * `BOOKKEEPING_TABLES` by table NAME so its writes never dirty the sync digest.
 *
 * COALESCING is structural: {@link id} is `<kind>:<subjectId>`, so N offline
 * edits of the same subject collapse to ONE pending entry, and the flush
 * re-reads the CURRENT row at send time — so exactly one op carrying the FINAL
 * state is published, which is precisely what last-writer-wins wants.
 */
export const sharedCircleOutbox = sqliteTable('shared_circle_outbox', {
  /** `<kind>:<subjectId>` — deterministic, so repeated edits coalesce onto one entry */
  id: text('id').primaryKey(),
  sharedCircleId: text('shared_circle_id').notNull(),
  /** which store {@link subjectId} points into — `contribution` | `eviction` */
  kind: text('kind').$type<'contribution' | 'eviction'>().notNull(),
  /** the circle-scoped LOCAL row id of the record to re-read and publish */
  subjectId: text('subject_id').notNull(),
  /** the subject's `updatedAt` when it was enqueued — the ack is only cleared against THIS value */
  updatedAt: integer('updated_at').notNull(),
  /** first enqueue time, so the oldest unsent op is retried first */
  createdAt: integer('created_at').notNull(),
});

/**
 * PER-DEVICE relay-consumption watermark for each shared circle — the last relay op `seq` this device
 * has pulled + applied, moved by the foreground poll ({@link import('@/lib/shared-circles/sync').pullAndApply}).
 *
 * This lives in its OWN table, DELIBERATELY SEPARATE from the {@link sharedCircles} registry, for one
 * reason: it is pure per-device BOOKKEEPING (see `BOOKKEEPING_TABLES` in `data/store.ts`). The cursor
 * advances on the ~3-minute poll's own schedule with no user-data change behind it, and it never crosses
 * to the paired desktop (each device keeps its own). It USED to be an `op_cursor` COLUMN on the synced
 * `shared_circles` table, so every poll's write fired the native change hook and advanced the user-data
 * counter the paired call-home reads to gate its cheap `/sync-digest.json` probe — the "phantom +N on an
 * idle foreground" that re-pulled the whole ~23.9MB snapshot. Bracketing that write in
 * `runWhileApplyingSyncSnapshot` (commit eb0de81) suppressed it ONLY when the native change event was
 * delivered inline or within the suppression-credit's grace window; on iOS the event lands a tick (or
 * more) late, and once the credit had drained the write advanced the counter anyway. A DEDICATED
 * bookkeeping TABLE is the durable fix: the change listener classifies it by table NAME (the only thing
 * the native hook reports), so its writes NEVER advance the user-data counter regardless of when the
 * event is delivered — while a GENUINE `shared_circles` edit (rename, roster) is a DIFFERENT table and
 * still counts, so it still forces the pass that carries it to the desktop.
 *
 * Not part of the device-sync `DbSnapshot` (like `group_circles`), so it never rides the JSON snapshot.
 * Across a full-DB replace it is preserved LOCAL-WINS alongside the relay registry (see
 * `RELAY_REGISTRY_TABLES` in `lib/db-handoff.ts`); a circle newly ADOPTED via merge simply has no row
 * here, so {@link import('@/data/shared-circles').getOpCursor} reads 0 and the device re-pulls the whole
 * op log — the same reset-on-adopt behaviour the old column's `mergeSharedCircles` special-case gave.
 */
export const sharedCircleOpCursors = sqliteTable('shared_circle_op_cursors', {
  /** the shared circle's global id — one cursor row per joined circle */
  sharedCircleId: text('shared_circle_id').primaryKey(),
  /** last-applied relay op `seq`; 0 before the first pull. Advances monotonically. */
  opCursor: integer('op_cursor').notNull().default(0),
});

/**
 * LOCAL-ONLY group circles — the durable, user-visible grouping created by the
 * desktop Where "Group all as <place>" action. A group circle gathers friends
 * under a named label (e.g. "Vancouver") that they JOIN **in addition to** their
 * closeness ring: membership here NEVER reads or writes `people.circle`, so a
 * person keeps their Inner/Outer ring AND appears in the group column
 * (multi-membership), exactly the coexistence the shared-circle pool gives — but
 * without any of its E2E-crypto / relay machinery, because this grouping is
 * purely on-device.
 *
 * Deliberately DEVICE-LOCAL: unlike `people`/`person_tags` it is NOT part of the
 * device-sync `DbSnapshot`, so it never crosses a sync (it stays on the device
 * that made it). This is why it can be a brand-new pair of tables with zero merge
 * changes. The companion `source:'location'` person tag (which powers the Where
 * rail matching) is written SEPARATELY and independently — the tag drives
 * "Friends here"; this group circle is the durable board column.
 *
 * `normalizedKey` (lowercased/trimmed/whitespace-collapsed name) is the stable
 * dedupe key and the deterministic `id` (`gc_<normalizedKey>`) makes "Group all
 * as Vancouver" a create-OR-find: re-running finds the same row instead of making
 * a duplicate.
 */
export const groupCircles = sqliteTable('group_circles', {
  /** deterministic `gc_<normalizedKey>` so re-grouping the same place is create-or-find */
  id: text('id').primaryKey(),
  /** display name, as entered (e.g. "Vancouver") */
  name: text('name').notNull(),
  /** lowercased/trimmed, whitespace-collapsed name — the stable dedupe key */
  normalizedKey: text('normalized_key').notNull(),
  createdAt: integer('created_at').notNull(),
  /** most-recent membership-change stamp (epoch ms); null until first edited */
  updatedAt: integer('updated_at'),
});

/**
 * Membership rows for {@link groupCircles}. The composite `id`
 * `<groupId>:<personId>` makes re-adding a person IDEMPOTENT (a no-op via
 * `onConflictDoNothing`) and a removal a single deterministic delete. Removing a
 * membership row NEVER touches `people.circle` — a member dragged out of the
 * group column leaves the group only, keeping their closeness ring intact.
 */
export const groupCircleMembers = sqliteTable('group_circle_members', {
  /** `<groupId>:<personId>` — deterministic + idempotent */
  id: text('id').primaryKey(),
  groupId: text('group_id').notNull(),
  /** FK-by-convention to people.id */
  personId: text('person_id').notNull(),
  createdAt: integer('created_at').notNull(),
});

export type PersonRow = typeof people.$inferSelect;
export type PersonInsert = typeof people.$inferInsert;
export type TouchpointRow = typeof touchpoints.$inferSelect;
export type TouchpointInsert = typeof touchpoints.$inferInsert;
export type ContactPointRow = typeof contactPoints.$inferSelect;
export type ContactPointInsert = typeof contactPoints.$inferInsert;
export type RelationshipRow = typeof relationships.$inferSelect;
export type RelationshipInsert = typeof relationships.$inferInsert;
export type PersonTagRow = typeof personTags.$inferSelect;
export type PersonTagInsert = typeof personTags.$inferInsert;
export type NewFriendRow = typeof newFriends.$inferSelect;
export type SettingRow = typeof settings.$inferSelect;
export type CircleRow = typeof circles.$inferSelect;
export type CircleInsert = typeof circles.$inferInsert;
export type SuppressedIdentityRow = typeof suppressedIdentities.$inferSelect;
export type SuppressedIdentityInsert = typeof suppressedIdentities.$inferInsert;
export type DailySkipRow = typeof dailySkips.$inferSelect;
export type DailySkipInsert = typeof dailySkips.$inferInsert;
export type PlaceCoordRow = typeof placeCoords.$inferSelect;
export type PlaceCoordInsert = typeof placeCoords.$inferInsert;
export type InfoRequestRow = typeof infoRequests.$inferSelect;
export type InfoRequestInsert = typeof infoRequests.$inferInsert;
export type ImportEventRow = typeof importEvents.$inferSelect;
export type ImportEventInsert = typeof importEvents.$inferInsert;
export type ActionEventRow = typeof actionEvents.$inferSelect;
export type ActionEventInsert = typeof actionEvents.$inferInsert;
export type PairedDesktopRow = typeof pairedDesktop.$inferSelect;
export type PairedDesktopInsert = typeof pairedDesktop.$inferInsert;
export type SharedCircleRow = typeof sharedCircles.$inferSelect;
export type SharedCircleInsert = typeof sharedCircles.$inferInsert;
export type SharedCircleMemberRow = typeof sharedCircleMembers.$inferSelect;
export type SharedCircleMemberInsert = typeof sharedCircleMembers.$inferInsert;
export type SharedCircleContributionRow = typeof sharedCircleContributions.$inferSelect;
export type SharedCircleContributionInsert = typeof sharedCircleContributions.$inferInsert;
export type SharedCircleEvictionRow = typeof sharedCircleEvictions.$inferSelect;
export type SharedCircleEvictionInsert = typeof sharedCircleEvictions.$inferInsert;
export type SharedCircleOutboxRow = typeof sharedCircleOutbox.$inferSelect;
export type SharedCircleOutboxInsert = typeof sharedCircleOutbox.$inferInsert;
export type GroupCircleRow = typeof groupCircles.$inferSelect;
export type GroupCircleInsert = typeof groupCircles.$inferInsert;
export type GroupCircleMemberRow = typeof groupCircleMembers.$inferSelect;
export type GroupCircleMemberInsert = typeof groupCircleMembers.$inferInsert;
