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
 * The `NOT EXISTS` guard is what makes that ACTUALLY idempotent. `INSERT OR
 * IGNORE` only ignores a collision on the row **id**, but the real uniqueness
 * rule is (person, kind, normalized value) — and this is not the only writer of
 * that value. The calendar importer mints `cp_cal_<email>_email_primary`, and an
 * identity merge re-points an absorbed person's points onto the survivor keeping
 * their original ids. Either way the same email already lives under a DIFFERENT
 * id, the id-keyed `OR IGNORE` does not fire, and this inserts a duplicate.
 *
 * That was not theoretical: it put 9 duplicate primary emails on the desktop,
 * which re-mints them on EVERY `/sync-push` hydrate (`createSchema` runs from
 * `hydrateFromBytes`). Because `hasSnapshotDelta` keys contact points by row id,
 * those 9 ids made every idle pass a non-empty delta → auto-apply → 20.6MB push →
 * hydrate → re-mint. A self-sustaining ~35MB-per-idle-sync loop from a guard on
 * the wrong column. See DEDUPE_CONTACT_POINTS_SQL for clearing the ones already
 * written.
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
    WHERE phone IS NOT NULL AND trim(phone) <> ''
      AND NOT EXISTS (
            SELECT 1 FROM contact_points cp
             WHERE cp.person_id = people.id AND cp.kind = 'phone'
               AND cp.normalized_key = substr(replace(replace(replace(replace(replace(people.phone, '+', ''), '-', ''), ' ', ''), '(', ''), ')', ''), -10))`,
  `INSERT OR IGNORE INTO contact_points
      (id, person_id, kind, value, normalized_key, is_primary, label, created_at)
   SELECT 'cp_' || id || '_email_primary', id, 'email', email,
          lower(trim(email)), 1, NULL, created_at
     FROM people
    WHERE email IS NOT NULL AND trim(email) <> ''
      AND NOT EXISTS (
            SELECT 1 FROM contact_points cp
             WHERE cp.person_id = people.id AND cp.kind = 'email'
               AND cp.normalized_key = lower(trim(people.email)))`,
];

/**
 * Clear contact points that duplicate another row's (person, kind, normalized
 * value) — the ones the id-keyed `INSERT OR IGNORE` above already let through
 * before it carried a value guard. Runs BEFORE the backfill so a re-mint can't
 * race it, and is naturally idempotent: once each value has a single row the
 * `EXISTS` never matches and this deletes nothing.
 *
 * Survivor rule: highest `is_primary`, then lowest `id`. A row is deleted only
 * when another row for the SAME value outranks it, so exactly one survives per
 * group. Preferring `is_primary` keeps the displayed handle; the `id` tiebreak
 * makes the choice deterministic, which is what lets two devices that each hold
 * the same value land on the SAME surviving id and stop reading each other's
 * copy as a delta. Verified against the live pair: the desktop's 9 duplicates
 * all resolve to exactly the row the phone had already kept.
 *
 * An EMPTY `normalized_key` is excluded. The column is NOT NULL, so a value that
 * normalizes to nothing lands as `''` — and two rows sharing `''` are two
 * DIFFERENT unnormalizable values, not a duplicate. Collapsing them would
 * silently drop a handle, so they are left strictly alone.
 */
export const DEDUPE_CONTACT_POINTS_SQL: readonly string[] = [
  `DELETE FROM contact_points
    WHERE contact_points.normalized_key <> ''
      AND EXISTS (
          SELECT 1 FROM contact_points keeper
           WHERE keeper.person_id = contact_points.person_id
             AND keeper.kind = contact_points.kind
             AND keeper.normalized_key = contact_points.normalized_key
             AND (keeper.is_primary > contact_points.is_primary
                  OR (keeper.is_primary = contact_points.is_primary
                      AND keeper.id < contact_points.id)))`,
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

/**
 * Re-home relationship rows anchored to the SYNTHETIC self/"You" person id onto
 * the user's real self `people` row.
 *
 * The "You" card is built from the profile settings, not from a row — it carries
 * the reserved id `'you'` (`SELF_COLUMN_KEY` / `SELF_PROFILE_PERSON_ID`) and
 * nothing in `people` matches it. The desktop Assistant used that id as a write
 * target and the `addRelationships` bridge write had no existence check, so
 * accepting an owner-targeted family suggestion ("Ellie is your daughter")
 * inserted a row anchored to `'you'`: reported as a success, then invisible
 * forever, because relationships are only ever read back through their owner's
 * card. `addRelationship` now refuses a target with no person row; this heals the
 * rows already written.
 *
 * THE OWNER IS RESOLVED BY DESIGNATION, NEVER BY NAME — `user_self_person_id` is
 * the row the user explicitly picked in Settings ▸ Profile (see
 * `@/hooks/use-self-person`). A real database holds mail-derived junk people
 * sharing the owner's name, which is exactly what a name match would pick. With
 * no designation (or one whose row is gone/hidden) this does NOTHING: the rows
 * are left for a later launch rather than guessed at or deleted.
 *
 * ONLY the sentinel is in scope. A row anchored to some other missing id (a
 * person deleted after the fact) is left alone — `'you'` is the only id that
 * provably means "the owner", and re-homing a deleted contact's family onto the
 * user's own card would invent data.
 *
 * Both statements are gated on the sentinel, so a second launch matches nothing:
 * idempotent, and safe on the desktop host where `createSchema` also runs on
 * every sync hydrate.
 *
 * The re-key in the second statement is not optional. `relationships.id` is
 * DETERMINISTIC (`rel_<personId>_<normalizedName>_<relationship>`, see
 * {@link relationshipId}) and that is what makes the fill-empty dedupe and the
 * device-sync union converge. Moving `person_id` while leaving
 * `rel_you_ellie_daughter` behind would leave an id that no longer derives from
 * its owner, so the next "Ellie / daughter" write would compute a different id,
 * find nothing, and insert a duplicate. The DELETE runs first so the re-key can't
 * collide with a fact the self row already records; `UPDATE OR IGNORE` is the
 * belt-and-braces guard behind it.
 */
export const REHOME_SELF_RELATIONSHIPS_SQL: readonly string[] = [
  `DELETE FROM relationships
    WHERE relationships.person_id = 'you'
      AND NOT EXISTS (SELECT 1 FROM people WHERE people.id = 'you')
      AND EXISTS (SELECT 1 FROM people
                   WHERE people.id = (SELECT value FROM settings WHERE key = 'user_self_person_id')
                     AND people.hidden = 0)
      AND EXISTS (
          SELECT 1 FROM relationships keeper
           WHERE keeper.person_id = (SELECT value FROM settings WHERE key = 'user_self_person_id')
             AND keeper.normalized_name = relationships.normalized_name
             AND lower(trim(keeper.relationship)) = lower(trim(relationships.relationship)))`,
  `UPDATE OR IGNORE relationships
      SET person_id = (SELECT value FROM settings WHERE key = 'user_self_person_id'),
          id = 'rel_' || (SELECT value FROM settings WHERE key = 'user_self_person_id')
               || '_' || normalized_name || '_' || lower(trim(relationship))
    WHERE relationships.person_id = 'you'
      AND NOT EXISTS (SELECT 1 FROM people WHERE people.id = 'you')
      AND EXISTS (SELECT 1 FROM people
                   WHERE people.id = (SELECT value FROM settings WHERE key = 'user_self_person_id')
                     AND people.hidden = 0)`,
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
