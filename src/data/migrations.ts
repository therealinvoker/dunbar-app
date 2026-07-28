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
