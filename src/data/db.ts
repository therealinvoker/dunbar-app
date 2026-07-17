import { drizzle } from 'drizzle-orm/expo-sqlite';
import { openDatabaseSync } from 'expo-sqlite';

import * as schema from '@/data/schema';

const DATABASE_NAME = 'dunbar.db';

/**
 * On web, expo-sqlite needs a WASM build that isn't bundled by `expo export`.
 * We only open a real database on native; the repository falls back to mock
 * data when this is null so the app still renders in a browser.
 */
const isWeb = typeof navigator !== 'undefined' && navigator.product === 'ReactNativeWeb';

export const expoDb = isWeb
  ? null
  : openDatabaseSync(DATABASE_NAME, { enableChangeListener: true });

// WAL + NORMAL cuts the per-statement commit cost several-fold. Bulk paths
// batch statements into transactions on top of this, but plenty of single-row
// writes (touchpoints, settings) still benefit.
if (expoDb) {
  expoDb.execSync('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
}

export const db = expoDb ? drizzle(expoDb, { schema }) : null;

export const hasDatabase = db !== null;

const DDL = `
CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  initials TEXT NOT NULL,
  circle TEXT NOT NULL,
  cadence TEXT NOT NULL,
  channel_label TEXT NOT NULL DEFAULT '',
  email TEXT,
  phone TEXT,
  photo_uri TEXT,
  email_count INTEGER NOT NULL DEFAULT 0,
  message_count INTEGER NOT NULL DEFAULT 0,
  in_contacts INTEGER NOT NULL DEFAULT 0,
  score INTEGER NOT NULL DEFAULT 0,
  circle_locked INTEGER NOT NULL DEFAULT 0,
  last_contact_at INTEGER NOT NULL,
  contact_anchor_real INTEGER NOT NULL DEFAULT 0,
  anchor_phase_zero INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  note_tone TEXT,
  contact_note TEXT,
  birthday_month INTEGER,
  birthday_day INTEGER,
  birthday_year INTEGER,
  snoozed_until INTEGER,
  reps_texts INTEGER NOT NULL DEFAULT 0,
  reps_calls INTEGER NOT NULL DEFAULT 0,
  reps_in_person INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'seed',
  hidden INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  entered_new_at INTEGER,
  info_updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS suppressed_identities (
  key TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS touchpoints (
  id TEXT PRIMARY KEY NOT NULL,
  person_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  channel TEXT,
  detail TEXT NOT NULL DEFAULT '',
  occurred_at INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  location TEXT,
  title TEXT,
  description TEXT
);

CREATE INDEX IF NOT EXISTS touchpoints_person_idx ON touchpoints (person_id);
CREATE INDEX IF NOT EXISTS touchpoints_occurred_idx ON touchpoints (occurred_at);

CREATE TABLE IF NOT EXISTS daily_skips (
  person_id TEXT PRIMARY KEY NOT NULL,
  day TEXT NOT NULL,
  skipped_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS daily_skips_day_idx ON daily_skips (day);

CREATE TABLE IF NOT EXISTS new_friends (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  initials TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS place_coords (
  location TEXT PRIMARY KEY NOT NULL,
  lat REAL,
  lng REAL,
  status TEXT NOT NULL,
  geocoded_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS circles (
  key TEXT PRIMARY KEY NOT NULL,
  label TEXT NOT NULL,
  short_label TEXT NOT NULL,
  position INTEGER NOT NULL,
  color TEXT,
  tint TEXT,
  cadence_days INTEGER NOT NULL,
  soft_limit INTEGER,
  is_builtin INTEGER NOT NULL DEFAULT 0,
  is_terminal INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS info_requests (
  id TEXT PRIMARY KEY NOT NULL,
  person_id TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  fields_json TEXT NOT NULL,
  medium TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  sent_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  received_at INTEGER,
  answer_json TEXT
);

CREATE INDEX IF NOT EXISTS info_requests_person_idx ON info_requests (person_id);
CREATE INDEX IF NOT EXISTS info_requests_status_idx ON info_requests (status);
`;

/** Add a column to an existing table only if it isn't already present. */
function ensureColumn(table: string, column: string, decl: string): void {
  if (!expoDb) return;
  const cols = expoDb.getAllSync<{ name: string }>(`PRAGMA table_info(${table})`);
  if (!cols.some((c) => c.name === column)) {
    expoDb.execSync(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  }
}

/** Create tables if they don't exist. Safe to call repeatedly. */
export function createSchema(): void {
  if (!expoDb) return;
  expoDb.execSync(DDL);
  // Migrations for installs created before these columns existed.
  ensureColumn('people', 'email', 'TEXT');
  ensureColumn('people', 'phone', 'TEXT');
  ensureColumn('people', 'photo_uri', 'TEXT');
  ensureColumn('people', 'email_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('people', 'message_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('people', 'in_contacts', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('people', 'score', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('people', 'circle_locked', 'INTEGER NOT NULL DEFAULT 0');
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
  // Postal/mailing address (nullable, net-new for the "information assistant"
  // flow). Older installs get the column added here; rows stay address-less
  // until the user fills it in on the person detail screen or a friend submits
  // it through a friend-update link.
  ensureColumn('people', 'mailing_address', 'TEXT');
  ensureColumn('people', 'hidden', 'INTEGER NOT NULL DEFAULT 0');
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
  // Calendar meet-up place (nullable). Older installs get the column added here;
  // rows created before it stay location-less until the next calendar re-scan.
  ensureColumn('touchpoints', 'location', 'TEXT');
  // Calendar meet-up event title (nullable). Same backfill story as location:
  // pre-existing rows gain a title on the next calendar re-scan.
  ensureColumn('touchpoints', 'title', 'TEXT');
  // Calendar meet-up event description/notes (nullable). Same backfill story as
  // location/title: pre-existing rows gain a description on the next calendar re-scan.
  ensureColumn('touchpoints', 'description', 'TEXT');
}

/** Drop every table so the next schema + seed pass behaves like a fresh install. */
export function dropAllTables(): void {
  if (!expoDb) return;
  expoDb.execSync(`
DROP TABLE IF EXISTS touchpoints;
DROP TABLE IF EXISTS people;
DROP TABLE IF EXISTS new_friends;
DROP TABLE IF EXISTS settings;
DROP TABLE IF EXISTS suppressed_identities;
DROP TABLE IF EXISTS daily_skips;
DROP TABLE IF EXISTS circles;
DROP TABLE IF EXISTS place_coords;
DROP TABLE IF EXISTS info_requests;
`);
}
