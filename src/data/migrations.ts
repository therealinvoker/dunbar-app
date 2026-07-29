/**
 * Data migrations applied by `createSchema()` after the DDL, kept here (rather
 * than inline in `db.ts`) so they run identically on native and the desktop
 * sql.js host AND can be exercised against a real SQLite engine in tests —
 * `db.ts` opens a database at import time, so it can't be imported by one.
 */

/** Folder name, duplicated as a SQL literal (see `@/lib/avatar-path`). */
const AVATARS_MARKER = '/contact-avatars/';

/**
 * Rewrite contact-avatar paths from the ABSOLUTE document-directory uri older
 * builds persisted (`file:///var/mobile/Containers/Data/Application/<container
 * uuid>/Documents/contact-avatars/x.png`) to the device-independent relative
 * reference (`contact-avatars/x.png`) that `resolveStoredPhotoUri` rebases onto
 * the current document directory at render time.
 *
 * Non-destructive and idempotent: the `LIKE` guard only matches rows pointing
 * into our OWN avatars folder — `data:` images, remote URLs and OS cache paths
 * are left untouched — and a rewritten value no longer contains the leading
 * slash the guard looks for, so re-running matches nothing. No file is read,
 * moved or deleted; only the reference is shortened, and the file it names is
 * unchanged on disk.
 */
/**
 * Backfill the canonical `people.phone` / `people.email` primaries into the
 * additive `contact_points` table so every existing friend already owns their
 * one number/email as a contact point (`is_primary = 1`) the moment the table
 * ships — before any UI or import writes extra points.
 *
 * Idempotent by a DETERMINISTIC id (`cp_<personId>_<kind>_primary`) + `INSERT OR
 * IGNORE`: re-running on every launch inserts nothing once the primary is
 * present, and never touches the person row or any user-added extra points. The
 * two devices in a sync each derive the SAME deterministic id for the same
 * person's primary, so a later union dedupes them cleanly (see `db-merge.ts`).
 *
 * `normalized_key` is computed in SQL to match `phoneKey` (digits only, last 10)
 * and `normalizeEmail` (lowercased/trimmed) closely enough for dedupe; the
 * authoritative identity match still runs in JS (`phoneKey`/`normalizeEmail`)
 * where an exotic stored value needs it. Stored phones are already E.164
 * (`toE164`), so stripping `+ - ( ) space` yields the digit string we slice.
 *
 * Only NON-EMPTY primaries are backfilled — a person with no phone/email gets no
 * contact point, exactly as before.
 */
export const BACKFILL_CONTACT_POINTS_SQL: readonly string[] = [
  `INSERT OR IGNORE INTO contact_points
      (id, person_id, kind, value, normalized_key, is_primary, label, created_at)
   SELECT 'cp_' || id || '_phone_primary', id, 'phone', phone,
          substr(replace(replace(replace(replace(replace(phone, '+', ''), '-', ''), ' ', ''), '(', ''), ')', ''), -10),
          1, NULL, created_at
     FROM people
    WHERE phone IS NOT NULL AND trim(phone) <> ''`,
  `INSERT OR IGNORE INTO contact_points
      (id, person_id, kind, value, normalized_key, is_primary, label, created_at)
   SELECT 'cp_' || id || '_email_primary', id, 'email', email,
          lower(trim(email)), 1, NULL, created_at
     FROM people
    WHERE email IS NOT NULL AND trim(email) <> ''`,
];

export const NORMALIZE_AVATAR_PATHS_SQL: readonly string[] = [
  `UPDATE people
      SET photo_uri = 'contact-avatars/' ||
          substr(photo_uri, instr(photo_uri, '${AVATARS_MARKER}') + length('${AVATARS_MARKER}'))
    WHERE photo_uri LIKE '%${AVATARS_MARKER}%'`,
  // The user's own profile photo lives in settings, written by the same helper.
  `UPDATE settings
      SET value = 'contact-avatars/' ||
          substr(value, instr(value, '${AVATARS_MARKER}') + length('${AVATARS_MARKER}'))
    WHERE key = 'user_profile_image' AND value LIKE '%${AVATARS_MARKER}%'`,
];
