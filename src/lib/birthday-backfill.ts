/**
 * One-time device birthday backfill.
 *
 * So existing users get birthday reminders without waiting for a normal contact
 * re-sync, this reads `Contacts.Fields.Birthday` for the whole address book once
 * on launch (when contacts are already granted) and fills the birthday storage
 * of ALREADY-imported people. It never creates people and never touches
 * circles/scores/photos — only the birthday columns.
 *
 * It reuses the existing contacts read path (`fetchDeviceBirthdays`, which pages
 * with bounded, GC-friendly reads) and the hardened repository writer
 * (`applyBirthdayBackfill`, which batches transactions with per-row try/catch),
 * so it stays safe on very large (19k+) books. It's guarded by a persisted flag
 * so it runs at most once per install, but re-runs while birthday storage is
 * still empty (`shouldRunBirthdayBackfill`). If contacts aren't granted it skips
 * silently — the normal import/sync path populates birthdays later.
 */

import {
  applyBirthdayBackfill,
  countPeopleWithBirthday,
  getSetting,
  setSetting,
} from '@/data/repository';
import { shouldRunBirthdayBackfill } from '@/lib/birthdays';
import { syncBirthdayNotifications } from '@/lib/birthday-notifications';
import { fetchDeviceBirthdays, getContactsAccess } from '@/lib/contacts';

/** Settings key marking the one-time backfill as complete. */
export const BIRTHDAY_BACKFILL_DONE_SETTING = 'birthday_backfill_done';

// Coalesce overlapping launches/foregrounds into one run.
let inFlight = false;

/**
 * Launch hook: backfill birthdays for existing contacts once, then (re)schedule
 * reminders. Safe to call unconditionally — it no-ops when already done (and
 * storage isn't empty), when contacts aren't granted, or on web. Best-effort:
 * any failure is swallowed and the flag is left unset so it retries next launch.
 */
export async function runBirthdayBackfill(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    const done = (await getSetting(BIRTHDAY_BACKFILL_DONE_SETTING)) === '1';
    if (!shouldRunBirthdayBackfill(done, countPeopleWithBirthday())) return;

    // Never prompt here — only run when access was already granted; otherwise the
    // normal import/sync path will populate birthdays once the user connects.
    const access = await getContactsAccess();
    if (!access.granted) return;

    const entries = await fetchDeviceBirthdays();
    // An empty read is almost always a transient/failed fetch — don't mark the
    // backfill done so it retries next launch.
    if (entries.length === 0) return;

    applyBirthdayBackfill(entries);
    await setSetting(BIRTHDAY_BACKFILL_DONE_SETTING, '1');

    // Reflect any freshly-populated birthdays in the scheduled reminders.
    await syncBirthdayNotifications();
  } catch {
    // Best-effort background work — never surface an error here.
  } finally {
    inFlight = false;
  }
}
