/**
 * One-time device mailing-address backfill.
 *
 * So existing users get postal addresses without waiting for a normal contact
 * re-sync, this reads `Contacts.Fields.Addresses` for the whole address book once
 * on launch (when contacts are already granted) and fills the `mailingAddress`
 * of ALREADY-imported people whose column is still empty. It never creates
 * people and never touches circles/scores/photos — only the address column, and
 * only when it's empty (so it can't clobber a user-entered address).
 *
 * It reuses the existing contacts read path (`fetchDeviceAddresses`, which pages
 * with bounded, GC-friendly reads) and the hardened repository writer
 * (`applyAddressBackfill`, which batches transactions with per-row try/catch), so
 * it stays safe on very large (19k+) books. It's guarded by a persisted flag so
 * it runs at most once per install, but re-runs while address storage is still
 * empty (`shouldRunAddressBackfill`). If contacts aren't granted it skips
 * silently — the normal import/sync path populates addresses later. Mirrors
 * `runBirthdayBackfill`.
 */

import {
  applyAddressBackfill,
  countPeopleWithAddress,
  getSetting,
  setSetting,
} from '@/data/repository';
import { fetchDeviceAddresses, getContactsAccess } from '@/lib/contacts';
import { shouldRunAddressBackfill } from '@/lib/contact-address';

/** Settings key marking the one-time backfill as complete. */
export const ADDRESS_BACKFILL_DONE_SETTING = 'address_backfill_done';

// Coalesce overlapping launches/foregrounds into one run.
let inFlight = false;

/**
 * Launch hook: backfill mailing addresses for existing contacts once. Safe to
 * call unconditionally — it no-ops when already done (and storage isn't empty),
 * when contacts aren't granted, or on web. Best-effort: any failure is swallowed
 * and the flag is left unset so it retries next launch.
 */
export async function runAddressBackfill(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    const done = (await getSetting(ADDRESS_BACKFILL_DONE_SETTING)) === '1';
    if (!shouldRunAddressBackfill(done, countPeopleWithAddress())) return;

    // Never prompt here — only run when access was already granted; otherwise the
    // normal import/sync path will populate addresses once the user connects.
    const access = await getContactsAccess();
    if (!access.granted) return;

    const entries = await fetchDeviceAddresses();
    // An empty read is almost always a transient/failed fetch — don't mark the
    // backfill done so it retries next launch.
    if (entries.length === 0) return;

    applyAddressBackfill(entries);
    await setSetting(ADDRESS_BACKFILL_DONE_SETTING, '1');
  } catch {
    // Best-effort background work — never surface an error here.
  } finally {
    inFlight = false;
  }
}
