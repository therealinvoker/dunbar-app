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

/**
 * Case B: rewrite legacy shared-circle contribution ids to be CIRCLE-SCOPED.
 * The row `id` used to be `<participantId>:<localContribId>` (no circle), which
 * meant contributing the SAME person to a second shared circle collided on the
 * primary key and overwrote the first. The new id is
 * `<sharedCircleId>:<participantId>:<localContribId>` so a person can live in
 * many shared circles as distinct rows. The PK stays a single TEXT column — only
 * the VALUE format changes — so no DDL/table rebuild is needed, and the relay
 * op wire identity is untouched (`<participantId>:<localContribId>`; the circle
 * is known from the relay route).
 *
 * Idempotent WITHOUT a separate guard flag: the `substr(id, 1, …)` prefix check
 * only matches rows whose id does NOT already start with `<sharedCircleId>:`, so
 * a second launch rewrites nothing. `sharedCircleId` (base62) and `participantId`
 * (base64url) never contain a `:`, so the prefix test is unambiguous. Using
 * `substr` rather than `LIKE` avoids treating `_`/`%` in the id as wildcards.
 *
 * `UPDATE OR IGNORE` makes the (astronomically unlikely) case where a rewrite
 * would collide with an already-3-part row a safe no-op: the pre-existing row
 * wins and the colliding legacy row is left untouched rather than throwing.
 */
export const SCOPE_SHARED_CONTRIBUTION_IDS_SQL: readonly string[] = [
  `UPDATE OR IGNORE shared_circle_contributions
      SET id = shared_circle_id || ':' || id
    WHERE substr(id, 1, length(shared_circle_id) + 1) <> (shared_circle_id || ':')`,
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
