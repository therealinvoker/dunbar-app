/**
 * Pure helpers for the one-time device mailing-address backfill — the address
 * analogue of the birthday backfill helpers in `birthdays.ts`. Kept free of any
 * native (expo) or repository import so `repository.ts` can consume them without
 * a cycle and they stay unit-testable in isolation. The device-address FORMATTER
 * lives with the other raw-contact mappers in `contacts.ts` (see
 * `formatDeviceAddress`), mirroring `deviceBirthdayToEntry`.
 */

/** Existing stored mailing address for a person (null/empty = not stored). */
export type StoredAddressState = {
  mailingAddress: string | null;
};

/** A device mailing address keyed to an already-imported person id. */
export type AddressBackfillTarget = { id: string; mailingAddress: string };

/**
 * Whether the one-time address backfill should run: at most once per install
 * (guarded by `done`), but re-runnable while address storage is still empty — so
 * an install whose first run found nothing (or ran before contacts were
 * connected) still populates on a later launch once contacts exist. Mirrors
 * `shouldRunBirthdayBackfill`.
 */
export function shouldRunAddressBackfill(done: boolean, storedAddressCount: number): boolean {
  return !done || storedAddressCount === 0;
}

/** True when a stored mailing address is absent (null or blank after trim). */
function isEmptyAddress(value: string | null | undefined): boolean {
  return !value || value.trim().length === 0;
}

/**
 * The subset of device addresses that should be written: only ids that already
 * exist as people (never creates new contacts) AND whose stored address is
 * currently EMPTY — a device address never clobbers a user-entered one.
 * De-duplicated by id, preserving first-seen order. Mirrors
 * `selectBirthdayBackfillUpdates`, but with the stricter empty-only (no-clobber)
 * rule the address enrichment requires.
 */
export function selectAddressBackfillUpdates(
  existing: Map<string, StoredAddressState>,
  incoming: AddressBackfillTarget[],
): AddressBackfillTarget[] {
  const out: AddressBackfillTarget[] = [];
  const seen = new Set<string>();
  for (const e of incoming) {
    if (seen.has(e.id)) continue;
    const ex = existing.get(e.id);
    if (!ex) continue; // never create a new person
    if (!isEmptyAddress(ex.mailingAddress)) continue; // no-clobber: only fill empties
    if (isEmptyAddress(e.mailingAddress)) continue; // nothing usable to write
    seen.add(e.id);
    out.push({ id: e.id, mailingAddress: e.mailingAddress });
  }
  return out;
}
