// Import the `drizzle()` factory from the /driver subpath specifically: the package index also
// re-exports `query.js` (the `useLiveQuery` hook), which imports `expo-sqlite` and would drag the
// unbundleable web WASM back into the web graph. /driver only pulls in the sqlite-core dialect.
import { drizzle } from 'drizzle-orm/expo-sqlite/driver';
import { Platform } from 'react-native';

import { addColumnIfMissing, DDL } from '@/data/ddl';
import {
  BACKFILL_CONTACT_POINTS_SQL,
  DEDUPE_CONTACT_POINTS_SQL,
  NORMALIZE_AVATAR_PATHS_SQL,
  REHOME_SELF_RELATIONSHIPS_SQL,
  SCOPE_SHARED_CONTRIBUTION_IDS_SQL,
} from '@/data/migrations';
// Platform-resolved: real `expo-sqlite` opener on native, a no-op stub on web (keeps expo-sqlite's
// unbundleable web WASM out of the `expo export --platform web` graph — see native-sqlite.web.ts).
import { openDatabaseSync } from '@/data/native-sqlite';
import type { SqlJsClient } from '@/data/sqljs-driver';
import * as schema from '@/data/schema';

const DATABASE_NAME = 'dunbar.db';

/**
 * On web/desktop, `expo-sqlite` has no usable binding — its web build needs a `wa-sqlite.wasm`
 * worker that calls `SharedArrayBuffer` (requires cross-origin isolation). Instead the HOST (the
 * Electron preload, `preload-app.js`) installs a SYNCHRONOUS sql.js client on `globalThis` BEFORE
 * this module evaluates, so we can read it synchronously here — see `sqljs-driver.ts`. It implements
 * the exact subset of the `SQLiteDatabase` sync surface the repository + Drizzle use, so the desktop
 * shows REAL data with the same schema. When no host client is present (plain `expo export` in a
 * browser), we stay `null` and the repository falls back to mock data — unchanged behavior.
 *
 * NOTE: `Platform.OS === 'web'` is the reliable web check. The previous
 * `navigator.product === 'ReactNativeWeb'` guard was never true in a browser (browsers report
 * `'Gecko'`), so `openDatabaseSync` from expo-sqlite's web build ran and crashed the desktop.
 */
const isWeb = Platform.OS === 'web';

const hostSqlClient: SqlJsClient | null = isWeb
  ? ((globalThis as { __DUNBAR_SQLJS_CLIENT__?: SqlJsClient }).__DUNBAR_SQLJS_CLIENT__ ?? null)
  : null;

// The client object drizzle + the repository talk to. On native it's the real expo-sqlite database;
// on desktop/web it's the host sql.js client (same synchronous method surface).
export const expoDb = isWeb
  ? (hostSqlClient as unknown as ReturnType<typeof openDatabaseSync> | null)
  : openDatabaseSync(DATABASE_NAME, { enableChangeListener: true });

// WAL + NORMAL cuts the per-statement commit cost several-fold on native. Bulk paths batch
// statements into transactions on top of this, but plenty of single-row writes (touchpoints,
// settings) still benefit. (The sql.js host is in-memory + exported to disk, so WAL doesn't apply.)
if (expoDb && !isWeb) {
  expoDb.execSync('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
}

export const db = expoDb ? drizzle(expoDb, { schema }) : null;

export const hasDatabase = db !== null;

/**
 * Add a column to an existing table only if it isn't already present. The guard itself lives in
 * `ddl.ts` (`addColumnIfMissing`) so it can be tested against a real SQLite engine; this only binds
 * it to the open database.
 */
function ensureColumn(table: string, column: string, decl: string): void {
  if (!expoDb) return;
  addColumnIfMissing(expoDb, table, column, decl);
}

/** Create tables if they don't exist. Safe to call repeatedly. */
export function createSchema(): void {
  if (!expoDb) return;
  expoDb.execSync(DDL);
  // Migrations for installs created before these columns existed.
  ensureColumn('people', 'email', 'TEXT');
  ensureColumn('people', 'phone', 'TEXT');
  ensureColumn('people', 'photo_uri', 'TEXT');
  // Inline photo thumbnail (nullable). Older installs get the column added here
  // and stay NULL until the thumbnail backfill fills them in a few rows at a
  // time; nothing is generated eagerly, so adding it costs an existing install
  // nothing at launch.
  ensureColumn('people', 'photo_thumb', 'TEXT');
  ensureColumn('people', 'email_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('people', 'message_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('people', 'in_contacts', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('people', 'score', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('people', 'circle_locked', 'INTEGER NOT NULL DEFAULT 0');
  // Most-recent MANUAL circle-move stamp (nullable, net-new). Older installs get
  // the column added here and read NULL ("no manual move on record"), which the
  // device-sync merge treats as "oldest" — so any real move on a peer beats a
  // legacy row and the last-write-wins resolution self-heals after one re-move.
  // NEVER backfilled: inventing a stamp would make a legacy circle look like a
  // fresh manual move and could wrongly win a merge. Only genuine manual moves
  // (setCircle/removeFromCircle/restore-with-ring/manual-add-with-ring) write it;
  // the auto-scoring resort deliberately does not.
  ensureColumn('people', 'circle_updated_at', 'INTEGER');
  ensureColumn('people', 'contact_anchor_real', 'INTEGER NOT NULL DEFAULT 0');
  // Phase-zero anchor, decoupled from "real contact". Brand-new column defaults
  // to 0, so on the migration launch (only) backfill it to preserve today's
  // phase behavior: every row that currently reads as a real contact keeps its
  // clean phase-0 rhythm. Guarded to run ONCE (right after the column is added),
  // so later launches never clobber values written by the app or the skip
  // correction migration (`correctSkipMasqueradeAnchors`).
  const peopleHadPhaseZero = expoDb
    .getAllSync<{ name: string }>(`PRAGMA table_info(people)`)
    .some((col) => col.name === 'anchor_phase_zero');
  ensureColumn('people', 'anchor_phase_zero', 'INTEGER NOT NULL DEFAULT 0');
  if (!peopleHadPhaseZero) {
    expoDb.execSync('UPDATE people SET anchor_phase_zero = 1 WHERE contact_anchor_real = 1');
  }
  ensureColumn('people', 'contact_note', 'TEXT');
  // Per-friend preferred text channel ('messages' | 'whatsapp'), nullable +
  // net-new. Older installs get the column added here and read NULL ("not chosen
  // yet"), so the first "Text" tap shows the one-time channel chooser. Rides the
  // device-sync full-row snapshot without a merge change.
  ensureColumn('people', 'preferred_text_channel', 'TEXT');
  // Postal/mailing address (nullable, net-new for the "information assistant"
  // flow). Older installs get the column added here; rows stay address-less
  // until the user fills it in on the person detail screen or a friend submits
  // it through a friend-update link.
  ensureColumn('people', 'mailing_address', 'TEXT');
  // Normalized LinkedIn profile URL (nullable, net-new). Filled-empty by the
  // desktop LinkedIn importer (connection URL + message profile URLs) and
  // merged fill-empty across device sync; never overwritten once set. Older
  // installs get the column added here; rows stay URL-less until an import fills it.
  ensureColumn('people', 'linkedin_url', 'TEXT');
  ensureColumn('people', 'hidden', 'INTEGER NOT NULL DEFAULT 0');
  // When the person was hidden, so Settings ▸ Recently removed can order by
  // recency. Deliberately NOT backfilled: installs that already hold hidden rows
  // have no record of when each delete happened, and inventing a stamp would
  // fabricate an ordering. Those rows show no date and sort after the dated ones.
  ensureColumn('people', 'hidden_at', 'INTEGER');
  // When the person was last deliberately brought back, so the device-sync merge
  // can tell a restore from "never deleted" and let the LATER intent win. Also
  // deliberately NOT backfilled, and for a stronger reason than `hidden_at`: a
  // non-NULL value here is the only thing that can outrank a deletion, so
  // inventing one would resurrect people the user removed on purpose. Absent
  // means "no restore on record" and the merge keeps them hidden.
  ensureColumn('people', 'restored_at', 'INTEGER');
  // Contact birthday (nullable). Older installs get the columns added here; rows
  // stay birthday-less until the next contact import/sync backfills them from the
  // device card. Month is stored 1-12 (human), day 1-31, year optional.
  ensureColumn('people', 'birthday_month', 'INTEGER');
  ensureColumn('people', 'birthday_day', 'INTEGER');
  ensureColumn('people', 'birthday_year', 'INTEGER');
  // LEGACY / DORMANT snooze stamp (nullable). Skip now records a neutral
  // touchpoint that resets the rhythm anchor instead (see `recordSkip`), so
  // nothing writes/reads this. Kept so the ADD COLUMN stays a valid no-op on
  // installs that already have it, and never dropped on installs that don't.
  ensureColumn('people', 'snoozed_until', 'INTEGER');
  // Intake ("New") circle entry stamp (nullable). Older installs get the column
  // added here; rows stay NULL until the next time someone is placed into 'new'
  // (import/sync or a manual move). The 7-day age-out falls back to `created_at`
  // for any legacy 'new' row that predates this column.
  ensureColumn('people', 'entered_new_at', 'INTEGER');
  // Assistant info-update stamp (nullable). Older installs get the column added
  // here; rows stay NULL until the next time a contact completes an info request
  // (see `applyInfoRequestAnswer`). Drives the 7-day "New and Updated" recency
  // window without ever moving the contact out of their home circle.
  ensureColumn('people', 'info_updated_at', 'INTEGER');
  // Friend-update REQUEST completion stamp (nullable). Older installs get the
  // column added here; rows stay NULL until a contact answers a pending Assistant
  // info request (see `applyInfoRequestAnswer` / `applyInfoRequestAnswerByToken`).
  // Independent of `info_updated_at` (the shared-vCard + avatar-poll paths do NOT
  // stamp this); backs the desktop "Recently updated" section.
  ensureColumn('people', 'info_request_answered_at', 'INTEGER');
  // INFORMATION-FIELD change stamp (nullable) — the strict signal behind the Circles
  // "Updated" pill. Older installs get the column added here and stay NULL until a
  // real field (address/birthday/name/email/phone) is next written by a friend's
  // answer or a shared card. Narrower than `info_updated_at`, which also covers a
  // photo-only avatar refresh: that surfaces in "New and Updated" but must not claim
  // the person's details changed.
  ensureColumn('people', 'info_fields_updated_at', 'INTEGER');
  // Add-location stamp (nullable). Older installs get the columns added here; rows
  // stay NULL until a NEW manual contact is added with location permission granted
  // (imported contacts are never stamped). Feeds the Where location search so a
  // contact added "while in Cannes" surfaces under a Cannes search.
  ensureColumn('people', 'added_lat', 'REAL');
  ensureColumn('people', 'added_lng', 'REAL');
  // Calendar meet-up place (nullable). Older installs get the column added here;
  // rows created before it stay location-less until the next calendar re-scan.
  ensureColumn('touchpoints', 'location', 'TEXT');
  // Calendar meet-up event title (nullable). Same backfill story as location:
  // pre-existing rows gain a title on the next calendar re-scan.
  ensureColumn('touchpoints', 'title', 'TEXT');
  // Calendar meet-up event description/notes (nullable). Same backfill story as
  // location/title: pre-existing rows gain a description on the next calendar re-scan.
  ensureColumn('touchpoints', 'description', 'TEXT');
  // Links a family/relationship row to another person in the system (vs. a free-text-only name),
  // so linking auto-creates a reverse row and edits/deletes keep the pair consistent. Nullable and
  // net-new: pre-existing rows read NULL ("unlinked"), which is exactly today's behavior.
  ensureColumn('relationships', 'related_person_id', 'TEXT');
  // Non-destructive demote bookkeeping (nullable, net-new). The import-anchor
  // reconciliation used to DELETE the offending touchpoint and overwrite the
  // person's real `last_contact_at` with `created_at`, which made a wrong demote
  // unrecoverable. It now TOMBSTONES the touchpoint (`touchpoints.demoted_at`)
  // and stashes the anchor it replaced (`people.demoted_last_contact_at` +
  // `demoted_anchor_phase_zero`) so `restoreDemotedContactAnchors` can undo it.
  // NULL everywhere means "not demoted", which is the correct reading for every
  // pre-existing row: rows demoted by older builds already lost their date, and
  // nothing local can bring it back — only these columns stop the NEXT one.
  ensureColumn('people', 'demoted_last_contact_at', 'INTEGER');
  ensureColumn('people', 'demoted_anchor_phase_zero', 'INTEGER');
  // Field-level manual-edit protection (JSON map field→epoch-ms), nullable + net-new. Older installs
  // get the column added here and read NULL ("no manual edit on record"), which the import paths and
  // the device-sync merge both treat as "oldest" — exactly today's behaviour — until the user edits a
  // field. Rides the device-sync full-row snapshot with no merge-shape change. Mirrored in the
  // desktop's appdb.js so a synced manual edit is never lost.
  ensureColumn('people', 'manual_edited_at', 'TEXT');
  ensureColumn('touchpoints', 'demoted_at', 'INTEGER');
  // Device syncs are now logged into the same import history as content imports, and a sync's
  // interesting numbers are three DELTAS, not the one added/updated pair a contacts import produces.
  // Nullable and net-new, so every pre-existing content-import row stays valid reading NULL ("this
  // path didn't produce that count") and the history UI omits what it doesn't have.
  ensureColumn('import_events', 'touchpoints_added', 'INTEGER');
  ensureColumn('import_events', 'circles_added', 'INTEGER');
  ensureColumn('import_events', 'peer_label', 'TEXT');
  // Digest of the last snapshot the paired call-home fully merged, persisted on the (non-synced)
  // paired-desktop record so a COLD JS start (app launch / OTA reload / iOS having killed the app) can
  // offer it to the `/sync-digest.json` probe and SKIP the ~23.9MB pull on the very first foreground when
  // the Mac hasn't moved — the in-memory memo alone dies on every relaunch. Nullable, net-new, and
  // never part of `readLocalSnapshot`, so it survives relaunch without ever crossing a sync.
  ensureColumn('paired_desktop', 'last_merged_digest', 'TEXT');
  // Circle-registry last-write-wins stamps (nullable, net-new). `updated_at` is
  // stamped on every circle EDIT (rename/reorder/cadence/color/soft-limit/add)
  // and `deleted_at` is the soft-delete tombstone `deleteCircle` sets instead of
  // hard-deleting the row, so a rename/recolor/reorder/delete PROPAGATES across a
  // device sync (see `resolveCircleRegistry` in `db-merge.ts`). Never backfilled:
  // NULL `updated_at` = "no edit on record" (merge treats it as oldest), NULL
  // `deleted_at` = "not deleted". Migration-only, so it MUST be added here (and
  // mirrored in the desktop's appdb.js) or a synced circle's edit/delete is lost.
  ensureColumn('circles', 'updated_at', 'INTEGER');
  ensureColumn('circles', 'deleted_at', 'INTEGER');
  // Why a tombstone was written — 'delete' (the user removed someone) vs 'merge'
  // (the row was absorbed into a survivor). Both suppress a re-import, but only a
  // delete belongs in Settings ▸ Recently deleted. Net-new; every pre-existing
  // row (and any sync/legacy insert that omits it) reads the 'delete' default, so
  // genuine deletes stay listed and restorable. LOCAL-only: the sync snapshot
  // serializes only key/kind/created_at (see db-handoff), so this never crosses a
  // device sync and never churns the sync digest — meaning a merge performed on a
  // PEER can't mark the tombstone here, so a merged-away person can still appear
  // under Recently deleted on a device that only learned of the merge over sync.
  ensureColumn('suppressed_identities', 'reason', "TEXT NOT NULL DEFAULT 'delete'");
  // Confirmed-send flag on info requests (net-new for mint-on-preview). Rows are
  // now created at PREVIEW time so a copied friend-update link resolves
  // immediately and the answer poll watches the token; this column stays 0 until
  // a real send is confirmed, and only then does the "Waiting on…" pending badge
  // show. Older installs only ever wrote rows on a confirmed send under the old
  // flow, so backfill existing rows to 1 (right after the column is added) to
  // preserve their badge; new preview-minted rows default to 0.
  const infoRequestsHadSent = expoDb
    .getAllSync<{ name: string }>(`PRAGMA table_info(info_requests)`)
    .some((col) => col.name === 'sent');
  ensureColumn('info_requests', 'sent', 'INTEGER NOT NULL DEFAULT 0');
  if (!infoRequestsHadSent) {
    expoDb.execSync('UPDATE info_requests SET sent = 1');
  }
  // Round-robin cursor for the capped answer poll (nullable → existing rows start
  // "never checked" and are drained first). Additive + nullable, so older installs
  // just gain the column and cost nothing at launch.
  ensureColumn('info_requests', 'checked_at', 'INTEGER');
  // When the contributor last DELIBERATELY (re-)added this contact to the pool —
  // as opposed to merely editing a contribution that was already in it. Nullable
  // and net-new: every pre-existing row reads NULL ("no re-add on record"), which
  // the eviction visibility rule treats as oldest, so nothing changes for a pool
  // with no evictions. It is what lets an author's deliberate re-add out-rank a
  // peer's earlier eviction WITHOUT either side writing into the other's id
  // namespace (see `isContributionEvicted` in `lib/shared-circles/evictions.ts`).
  ensureColumn('shared_circle_contributions', 're_added_at', 'INTEGER');
  // Contact avatars used to be stored as absolute document-directory paths,
  // which rot when iOS reassigns the app container UUID and are meaningless on
  // a second device after a QR sync. Normalize them to the relative reference
  // resolved against the current document directory at render time.
  for (const sql of NORMALIZE_AVATAR_PATHS_SQL) expoDb.execSync(sql);
  // Collapse contact points that duplicate another row's (person, kind, value)
  // before the backfill can re-mint one. A no-op once each value has one row.
  for (const sql of DEDUPE_CONTACT_POINTS_SQL) expoDb.execSync(sql);
  // Backfill the canonical phone/email primaries into the additive contact_points
  // table (idempotent INSERT OR IGNORE with deterministic ids). Runs after the
  // DDL created the table above; a no-op once every primary is already present.
  for (const sql of BACKFILL_CONTACT_POINTS_SQL) expoDb.execSync(sql);
  // Case B: rewrite legacy shared-circle contribution ids from the old
  // `<participantId>:<localContribId>` form to the circle-scoped
  // `<sharedCircleId>:<participantId>:<localContribId>` form, so the same person
  // can be contributed to many shared circles. Idempotent + guarded by a prefix
  // check (see SCOPE_SHARED_CONTRIBUTION_IDS_SQL). Runs on the desktop sql.js
  // host too (this is where those relay-only rows live in the embedded web app).
  for (const sql of SCOPE_SHARED_CONTRIBUTION_IDS_SQL) expoDb.execSync(sql);
  // Re-home relationships written against the synthetic "You" id onto the real
  // self person row (and re-key their deterministic id). Nobody can be asked to
  // run a repair script, so this heals on launch. Idempotent, and a no-op when no
  // self person is designated. See REHOME_SELF_RELATIONSHIPS_SQL.
  for (const sql of REHOME_SELF_RELATIONSHIPS_SQL) expoDb.execSync(sql);
}

/** Drop every table so the next schema + seed pass behaves like a fresh install. */
export function dropAllTables(): void {
  if (!expoDb) return;
  expoDb.execSync(`
DROP TABLE IF EXISTS touchpoints;
DROP TABLE IF EXISTS contact_points;
DROP TABLE IF EXISTS relationships;
DROP TABLE IF EXISTS person_tags;
DROP TABLE IF EXISTS people;
DROP TABLE IF EXISTS new_friends;
DROP TABLE IF EXISTS settings;
DROP TABLE IF EXISTS suppressed_identities;
DROP TABLE IF EXISTS daily_skips;
DROP TABLE IF EXISTS circles;
DROP TABLE IF EXISTS place_coords;
DROP TABLE IF EXISTS info_requests;
DROP TABLE IF EXISTS import_events;
DROP TABLE IF EXISTS action_events;
DROP TABLE IF EXISTS paired_desktop;
DROP TABLE IF EXISTS shared_circles;
DROP TABLE IF EXISTS shared_circle_members;
DROP TABLE IF EXISTS shared_circle_contributions;
DROP TABLE IF EXISTS shared_circle_evictions;
DROP TABLE IF EXISTS shared_circle_outbox;
`);
}
