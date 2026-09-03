/**
 * Canonical schema DDL, extracted so BOTH the native `expo-sqlite` path (`db.ts`) and the
 * desktop/web synchronous sql.js adapter run byte-for-byte identical `CREATE TABLE` statements.
 * `createSchema()` in `db.ts` applies this plus the additive `ensureColumn` migrations.
 */

/** The two sync methods `addColumnIfMissing` needs — satisfied by expo-sqlite AND the sql.js client. */
export type SchemaExecutor = {
  getAllSync<T>(sql: string): T[];
  execSync(sql: string): void;
};

/**
 * The guarded `ALTER TABLE … ADD COLUMN`, extracted here (rather than left inline in `db.ts`) so it
 * can be exercised against a REAL SQLite engine in a test — `db.ts` opens a database at import time,
 * so a test can't import it. `createSchema()`'s `ensureColumn` is a thin wrapper over this.
 *
 * Idempotent by the `PRAGMA table_info` probe: adding a column that already exists is a no-op, so
 * repeated launches never re-run the ALTER (which SQLite would reject) and never touch row data.
 */
export function addColumnIfMissing(
  exec: SchemaExecutor,
  table: string,
  column: string,
  decl: string,
): void {
  const cols = exec.getAllSync<{ name: string }>(`PRAGMA table_info(${table})`);
  if (cols.some((c) => c.name === column)) return;
  exec.execSync(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
}
export const DDL = `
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
  photo_thumb TEXT,
  email_count INTEGER NOT NULL DEFAULT 0,
  message_count INTEGER NOT NULL DEFAULT 0,
  in_contacts INTEGER NOT NULL DEFAULT 0,
  score INTEGER NOT NULL DEFAULT 0,
  circle_locked INTEGER NOT NULL DEFAULT 0,
  circle_updated_at INTEGER,
  last_contact_at INTEGER NOT NULL,
  contact_anchor_real INTEGER NOT NULL DEFAULT 0,
  anchor_phase_zero INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  note_tone TEXT,
  preferred_text_channel TEXT,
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
  info_updated_at INTEGER,
  info_request_answered_at INTEGER,
  info_fields_updated_at INTEGER,
  linkedin_url TEXT,
  added_lat REAL,
  added_lng REAL,
  demoted_last_contact_at INTEGER,
  demoted_anchor_phase_zero INTEGER,
  manual_edited_at TEXT
);

CREATE TABLE IF NOT EXISTS suppressed_identities (
  key TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT 'delete'
);

CREATE TABLE IF NOT EXISTS contact_points (
  id TEXT PRIMARY KEY NOT NULL,
  person_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  normalized_key TEXT NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 0,
  label TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS contact_points_person_idx ON contact_points (person_id);
CREATE INDEX IF NOT EXISTS contact_points_key_idx ON contact_points (kind, normalized_key);

CREATE TABLE IF NOT EXISTS relationships (
  id TEXT PRIMARY KEY NOT NULL,
  person_id TEXT NOT NULL,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  relationship TEXT NOT NULL,
  related_person_id TEXT,
  birthday_month INTEGER,
  birthday_day INTEGER,
  birthday_year INTEGER,
  source TEXT NOT NULL DEFAULT 'assistant',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS relationships_person_idx ON relationships (person_id);

CREATE TABLE IF NOT EXISTS person_tags (
  id TEXT PRIMARY KEY NOT NULL,
  person_id TEXT NOT NULL,
  tag TEXT NOT NULL,
  normalized_key TEXT NOT NULL,
  source TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS person_tags_person_idx ON person_tags (person_id);
CREATE INDEX IF NOT EXISTS person_tags_key_idx ON person_tags (person_id, normalized_key);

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
  description TEXT,
  demoted_at INTEGER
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
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS info_requests (
  id TEXT PRIMARY KEY NOT NULL,
  person_id TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  fields_json TEXT NOT NULL,
  medium TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  sent INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  received_at INTEGER,
  answer_json TEXT,
  checked_at INTEGER
);

CREATE INDEX IF NOT EXISTS info_requests_person_idx ON info_requests (person_id);
CREATE INDEX IF NOT EXISTS info_requests_status_idx ON info_requests (status);

CREATE TABLE IF NOT EXISTS import_events (
  id TEXT PRIMARY KEY NOT NULL,
  source TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  added_count INTEGER,
  updated_count INTEGER,
  touchpoints_added INTEGER,
  circles_added INTEGER,
  peer_label TEXT
);

CREATE INDEX IF NOT EXISTS import_events_created_idx ON import_events (created_at);

CREATE TABLE IF NOT EXISTS action_events (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  summary TEXT NOT NULL,
  payload TEXT NOT NULL,
  undone_at INTEGER
);

CREATE INDEX IF NOT EXISTS action_events_created_idx ON action_events (created_at);

CREATE TABLE IF NOT EXISTS paired_desktop (
  id                TEXT PRIMARY KEY NOT NULL,
  last_known_host   TEXT,
  last_known_port   INTEGER,
  token             TEXT NOT NULL,
  peer_label        TEXT NOT NULL DEFAULT 'your Mac',
  paired_at         INTEGER NOT NULL,
  last_synced_at    INTEGER,
  last_merged_digest TEXT
);

CREATE TABLE IF NOT EXISTS shared_circles (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  my_role TEXT NOT NULL,
  circle_key TEXT NOT NULL,
  op_cursor INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS shared_circle_members (
  id TEXT PRIMARY KEY NOT NULL,
  shared_circle_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  public_key TEXT NOT NULL,
  role TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  joined_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS shared_circle_members_circle_idx ON shared_circle_members (shared_circle_id);

CREATE TABLE IF NOT EXISTS shared_circle_contributions (
  id TEXT PRIMARY KEY NOT NULL,
  shared_circle_id TEXT NOT NULL,
  contributor_id TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  note TEXT,
  photo_thumb TEXT,
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  contributor_local_person_id TEXT,
  re_added_at INTEGER
);

CREATE INDEX IF NOT EXISTS shared_circle_contributions_circle_idx ON shared_circle_contributions (shared_circle_id);
CREATE INDEX IF NOT EXISTS shared_circle_contributions_contributor_idx ON shared_circle_contributions (contributor_id);

CREATE TABLE IF NOT EXISTS shared_circle_evictions (
  id TEXT PRIMARY KEY NOT NULL,
  shared_circle_id TEXT NOT NULL,
  contributor_id TEXT NOT NULL,
  target_contribution_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS shared_circle_evictions_circle_idx ON shared_circle_evictions (shared_circle_id);
CREATE INDEX IF NOT EXISTS shared_circle_evictions_target_idx ON shared_circle_evictions (target_contribution_id);

CREATE TABLE IF NOT EXISTS shared_circle_outbox (
  id TEXT PRIMARY KEY NOT NULL,
  shared_circle_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS shared_circle_outbox_circle_idx ON shared_circle_outbox (shared_circle_id);

CREATE TABLE IF NOT EXISTS shared_circle_op_cursors (
  shared_circle_id TEXT PRIMARY KEY NOT NULL,
  op_cursor INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS group_circles (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  normalized_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS group_circle_members (
  id TEXT PRIMARY KEY NOT NULL,
  group_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS group_circle_members_group_idx ON group_circle_members (group_id);
CREATE INDEX IF NOT EXISTS group_circle_members_person_idx ON group_circle_members (person_id);
`;
