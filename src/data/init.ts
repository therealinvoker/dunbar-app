import {
  ensureIntakeCircle,
  healDeletedSharedCircleMappings,
  healOrphanedCircleMembers,
  loadCirclesSync,
  seedCirclesIfNeeded,
} from '@/data/circles';
import { createSchema, dropAllTables } from '@/data/db';
import {
  backfillCalendarDottedNames,
  backfillEmailBrackets,
  backfillEmbeddedEmails,
  backfillImportedContactTouchpoints,
  correctSkipMasqueradeAnchors,
  deleteNumericOnlyNamePeople,
  reconcileImportedTouchpoints,
  repairImportStampAnchors,
} from '@/data/repository';
import { seedIfNeeded } from '@/data/seed';
import { loadNameOrderSync } from '@/hooks/use-name-order';
import { incrementAppRunCount, loadAppRunCountSync } from '@/hooks/use-onboarding-hints';
import { loadUserContactIdSync } from '@/hooks/use-linked-contact';
import { loadSelfPersonIdSync } from '@/hooks/use-self-person';
import { loadCircleThemeSync, loadThemePrefSync } from '@/hooks/use-theme';
import { loadUserDisplayNameSync } from '@/hooks/use-user-display-name';
import { loadUserProfileSync } from '@/hooks/use-user-profile';
import { clearImessageCircles, clearImessageContacts } from '@/lib/imessage-bridge';
import { noteLocalDatabaseReplaced } from '@/lib/local-db-generation';
import { beginUserDataVersionSpan } from '@/lib/user-data-version-trace';

let initialized = false;

/** Create tables and seed from mock data once per app launch. Idempotent. */
export function initDatabaseSync(): void {
  if (initialized) return;
  // Whole-init span (`DUNBAR_DEBUG` only). Everything a cold start writes lands inside it, and the
  // paired call-home's baseline is read after it, so this total is the head start init gives the gate.
  const endInit = beginUserDataVersionSpan('initDatabaseSync');
  createSchema();
  // Seed/migrate the circle registry before any people are read: rhythm and
  // circle-color resolution both look the registry up synchronously. Existing
  // installs get the built-in five (carrying over any legacy per-circle
  // cadence) so their stored `people.circle` keys keep resolving.
  seedCirclesIfNeeded();
  // Non-destructive: add the special intake ("New") circle if it's missing, so
  // both fresh and upgrading installs have it before any people are read.
  ensureIntakeCircle();
  loadCirclesSync();
  // Heal the pre-fix GHOST shared circle: a circle deleted before `deleteCircle`
  // tore down shared state left a live `shared_circle_for` mapping + relay-only
  // registry row behind, keeping the deleted circle in the picker and pulled from
  // the relay every sync. This retroactively stamps the delete tombstone + tears
  // the registry down. Idempotent — once healed the mapping is gone, so it's a
  // cheap no-op on later launches (and returns immediately when nothing is deleted).
  healDeletedSharedCircleMappings();
  // Repoint anyone still sitting in a TOMBSTONED circle onto Network. Sync already
  // does this per-merge, but rows stranded by an earlier build (which exempted
  // `circleLocked` people and so left them pinned to a dead key) need clearing once.
  // Idempotent — a healthy DB matches nothing.
  healOrphanedCircleMembers();
  // Clean up ORPHANED pooled contributions — `shared_circle_contributions` rows whose
  // `shared_circle_id` has no local `shared_circles` registry AND is no live `shared_circle_for`
  // mapping target (e.g. left under a DEAD original circle id after its mapping was repointed to a
  // re-created circle). They can never render or be adopted, so tombstone them (deleted=1 + fresh
  // updated_at) via the synced contribution writer so the withdrawal rides the row-level LWW
  // preservation to the phone and never revives. Runs AFTER the ghost-mapping heal so the two don't
  // fight, and is conservatively gated so a genuinely-shared "not on this device yet" circle is never
  // pruned. Idempotent — once tombstoned, later launches find nothing. Lazy-required to dodge a
  // circles/init → shared-circles/relay/crypto import cycle. Fire-and-forget (never fails startup).
  const { pruneOrphanedSharedContributions } =
    require('@/lib/shared-circles/contributions') as typeof import('@/lib/shared-circles/contributions');
  void pruneOrphanedSharedContributions();
  seedIfNeeded();
  // Recover emails that older imports left buried in the name field. Idempotent
  // and bounded by a `LIKE '%@%'` prefilter, so it's a cheap no-op once done.
  backfillEmbeddedEmails();
  // Strip email-header angle brackets (`<addr@domain>`) that older imports left
  // on existing rows. Idempotent and bounded by a `LIKE '%<%'`/`'%>%'` prefilter.
  backfillEmailBrackets();
  // Rewrite calendar people still named by a bare email local-part
  // ("leah.vanidestine") into a spaced "Leah Vanidestine". Idempotent and
  // bounded by a `source = 'calendar'` + `NOT LIKE '% %'` prefilter.
  backfillCalendarDottedNames();
  // Remove phone-number-as-name rows the Messages import created before the
  // import-time filter existed. Idempotent — once cleaned, later launches find
  // none (a `NOT GLOB '*[A-Za-z]*'` prefilter keeps the scan cheap).
  deleteNumericOnlyNamePeople();
  // Fix installs where a pre-decoupling Skip left a person flagged as a real
  // contact (masquerading as "Last connected …"). Idempotent — once corrected,
  // matching rows drop out, so later launches are cheap no-ops.
  correctSkipMasqueradeAnchors();
  // Fix installs where the pre-fix import merge stamped the import moment as a
  // REAL last-contact for people never actually contacted (date-less Contacts
  // row folded into a dated messages/social row). Flips those to a placeholder
  // anchored at their add date so they read "Added Nd ago" and re-enter the
  // rhythm. Idempotent — repaired rows drop out, so later launches no-op.
  repairImportStampAnchors();
  // Enforce the rule that an imported contact's anchor is a REAL interaction
  // date, never the import moment: for each `import` touchpoint, demote (+
  // tombstone the bogus row) when the anchor sits within a day of `createdAt` (an
  // import stamp with no real basis), re-date a genuine touchpoint that drifted
  // off `lastContactAt`, and tombstone a stale touchpoint on a now-placeholder
  // row. Runs after the stamp repair, before the backfill. Non-destructive: no
  // row is deleted and the replaced anchor is stashed, so a wrong demote can be
  // undone by `restoreDemotedContactAnchors`. Idempotent — tombstoned rows leave
  // the scan entirely, so a re-run reports zero changes.
  // Traced under `DUNBAR_DEBUG`: this pair is the one part of init that writes USER-DATA rows on a
  // steady-state launch if it is ever non-convergent, and a write here lands BEFORE the first paired
  // call-home reads its baseline — so it withholds the digest probe for that whole pass. Both are
  // measured to write nothing on unchanged data; the trace is what proves it stays that way on the
  // phone's own data, where a merge can move `lastContactAt` and legitimately give the reconcile
  // something real to re-date.
  const endTouchpointRepair = beginUserDataVersionSpan('init.touchpointRepair');
  reconcileImportedTouchpoints();
  // Fix installs where a real-dated import set "Last connected" WITHOUT writing
  // a touchpoint — leaving the timeline empty. Runs AFTER the import-stamp
  // repair (so demoted placeholders are excluded) and inserts one neutral dated
  // "Imported" touchpoint per genuinely-dated, timeline-empty real anchor.
  // Idempotent — backfilled rows gain a touchpoint and drop out next launch.
  backfillImportedContactTouchpoints();
  endTouchpointRepair();
  loadThemePrefSync();
  loadCircleThemeSync();
  loadNameOrderSync();
  loadUserDisplayNameSync();
  // The linked contact-card id lives beside the display name; load it here so
  // the Profile row reflects the link on the first render.
  loadUserContactIdSync();
  // The rest of the user's own profile (phone/email/address/birthday/photo),
  // edited in the Profile modal, loads alongside the name + linked id.
  loadUserProfileSync();
  // The id of the person the user designated as themselves (the fixed "You"
  // column's single occupant on the desktop board), loaded here so the column
  // resolves its person on the first render.
  loadSelfPersonIdSync();
  // Cold start: bump the persisted launch counter exactly once. Guarded by
  // `initialized` above, so a re-entrant init (e.g. from calendar-sync) can't
  // double-count. First-run hints replay while this stays within the window.
  incrementAppRunCount();
  initialized = true;
  endInit();
}

/**
 * Wipe the database back to a first-launch state: drop all tables, recreate the
 * schema, and re-seed the sample data (which resets `onboarding_complete` to 0).
 *
 * Runs IN PLACE — no JS reload — so anything cached in module scope from the old
 * database is still live afterwards. The sync layer caches exactly such a fact
 * ("this database is the merge of the Mac's body"), and acting on it after a wipe
 * pushes the emptied database to the Mac. Announce the replacement first, so the
 * invalidation stands even if a later step here throws.
 */
export function resetDatabaseSync(): void {
  noteLocalDatabaseReplaced();
  dropAllTables();
  // Clear the App Group snapshots so a wiped install doesn't leave a stale
  // contact/circle list in the iMessage extension. Best-effort + native-only.
  clearImessageContacts();
  clearImessageCircles();
  createSchema();
  seedCirclesIfNeeded();
  ensureIntakeCircle();
  loadCirclesSync();
  seedIfNeeded();
  loadThemePrefSync();
  loadCircleThemeSync();
  loadNameOrderSync();
  loadUserDisplayNameSync();
  loadUserContactIdSync();
  loadUserProfileSync();
  loadSelfPersonIdSync();
  // Reset returns the app to its first-run state: the settings table (and thus
  // the run counter) was just dropped, so reload the now-zero count WITHOUT
  // incrementing — this isn't a fresh cold start, and incrementing here would
  // double-count against the init path.
  loadAppRunCountSync();
  initialized = true;
}
