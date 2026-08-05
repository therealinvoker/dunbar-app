/**
 * Foreground snapshot-diff detection of newly-added device contacts.
 *
 * Dunbar can't run true background work, so it detects contacts added on the
 * device by comparing a persisted SNAPSHOT of the identifiers it has already
 * seen against the current address book each time the app comes to the
 * foreground. Newly-added ids are imported through the hardened bulk path into
 * the intake ("New") circle for triage, and the weekly summary notification is
 * refreshed to the latest count.
 *
 * The pure helpers (`diffSnapshot`, `parseSnapshot`, `serializeSnapshot`) hold
 * all the testable logic; `syncNewContacts` is a thin runtime wrapper that wires
 * them to expo-contacts, the repository, and the notification scheduler.
 */

import { getSetting, setSetting } from '@/data/repository';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';
import {
  fetchDeviceContactIds,
  getContactsAccess,
  importContactsByIds,
} from '@/lib/contacts';
import { syncWeeklyNewContacts } from '@/lib/notifications';
import { CONTACTS_IMPORTED_KEY } from '@/lib/scoring';

/** Settings key holding the JSON array of device contact ids Dunbar has seen. */
export const CONTACT_SNAPSHOT_SETTING = 'contact_snapshot_ids';

/**
 * PURE: the ids present in `currentIds` but not in `previousIds`, de-duplicated
 * and preserving first-seen order. Empty strings are ignored. This is the whole
 * of the "what's new" logic, kept side-effect-free for unit testing.
 */
export function diffSnapshot(
  previousIds: Set<string>,
  currentIds: string[],
): { newIds: string[] } {
  const newIds: string[] = [];
  const seen = new Set<string>();
  for (const id of currentIds) {
    if (!id || previousIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    newIds.push(id);
  }
  return { newIds };
}

/** PURE: parse a persisted snapshot blob into a set of ids (tolerant of junk). */
export function parseSnapshot(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((x): x is string => typeof x === 'string'));
  } catch {
    return new Set();
  }
}

/** PURE: serialize a set/list of ids into the persisted snapshot blob. */
export function serializeSnapshot(ids: Iterable<string>): string {
  return JSON.stringify([...new Set(ids)]);
}

/**
 * PURE: whether the address book's MEMBERSHIP differs from the persisted snapshot — i.e. whether
 * re-persisting it would record anything new. Compared as sets, so a contacts read that returns the
 * same ids in a different page order is correctly seen as unchanged.
 *
 * The unchanged case is the overwhelmingly common one (the book rarely changes between foregrounds),
 * and re-persisting it is not free: `settings` rides the device-sync snapshot, so an identical rewrite
 * still fires SQLite's update hook and advances the USER-DATA counter the paired call-home reads to
 * decide whether it may offer its cheap `/sync-digest.json` probe. Because this runs off the same
 * `AppState` → active event as the call-home, a per-foreground rewrite re-dirtied that counter on
 * every pass and the probe could never fire. `newIds` already names every ADDED id; a pure size
 * comparison then catches REMOVALS without building a second diff.
 */
export function snapshotMembershipChanged(
  previousIds: Set<string>,
  currentIds: string[],
  newIds: string[],
): boolean {
  if (newIds.length > 0) return true;
  return previousIds.size !== new Set(currentIds.filter(Boolean)).size;
}

// Coalesce overlapping foreground calls into one run.
let inFlight = false;

/**
 * Foreground/launch hook: detect newly-added device contacts and file them into
 * the intake ("New") circle, then refresh the weekly summary notification. Safe
 * to call unconditionally — it no-ops unless contacts were connected at least
 * once (never reads contacts a user hasn't opted into) and permission is still
 * granted (checked without prompting). Best-effort: any failure is swallowed and
 * the snapshot is left unadvanced so the ids are retried next foreground.
 */
export async function syncNewContacts(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    const everConnected = await getSetting(CONTACTS_IMPORTED_KEY);
    if (!everConnected) return;

    const access = await getContactsAccess();
    if (!access.granted) return;

    const currentIds = await fetchDeviceContactIds();
    // An empty read is almost always a transient/failed fetch (the user had
    // contacts to connect). Skip so we never clobber the snapshot or flag the
    // whole book as "new" on a later successful read.
    if (currentIds.length === 0) return;

    const prevRaw = await getSetting(CONTACT_SNAPSHOT_SETTING);
    if (prevRaw === undefined) {
      // First run with this feature (fresh OR upgrading install): SEED the
      // snapshot with the current book so the first diff isn't "everything new".
      await setSetting(CONTACT_SNAPSHOT_SETTING, serializeSnapshot(currentIds));
      await syncWeeklyNewContacts();
      return;
    }

    const previousIds = parseSnapshot(prevRaw);
    const { newIds } = diffSnapshot(previousIds, currentIds);
    if (newIds.length > 0) {
      // Throws on fetch/persist failure → we skip the snapshot advance below and
      // retry these ids next foreground.
      await importContactsByIds(newIds, INTAKE_CIRCLE_KEY);
    }
    // Advance the snapshot only when the book's membership actually moved — see
    // `snapshotMembershipChanged`. An unchanged book is the common case, and
    // re-persisting it would churn the user-data signal the sync digest gate reads.
    if (snapshotMembershipChanged(previousIds, currentIds, newIds)) {
      await setSetting(CONTACT_SNAPSHOT_SETTING, serializeSnapshot(currentIds));
    }
    await syncWeeklyNewContacts();
  } catch {
    // Best-effort background work — never surface an error here.
  } finally {
    inFlight = false;
  }
}
