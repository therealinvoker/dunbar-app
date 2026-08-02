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

/**
 * The location-bearing COMPONENTS of a composed, comma-separated mailing-address
 * line. `street` is deliberately excluded from the merge: a re-import never needs
 * to append a street to an address that already has one, and merging streets is
 * the risky case (they're the most unique, most likely to conflict). The other
 * four are the broad-area components a street-only line is typically missing.
 */
type AddressComponentKind = 'city' | 'region' | 'postal' | 'country';

/** The append order for merged-in components — narrowest → broadest, address-conventional. */
const MERGE_COMPONENT_ORDER: readonly AddressComponentKind[] = ['city', 'region', 'postal', 'country'];

/** Canadian (`A1A 1A1`) or US (`12345` / `12345-6789`) postal/ZIP code. */
const POSTAL_RE = /\b([A-Za-z]\d[A-Za-z]\s?\d[A-Za-z]\d|\d{5}(?:-\d{4})?)\b/;

/** A state/province ABBREVIATION token ("BC", "WA", "ON", "NSW"). */
const REGION_RE = /^[A-Za-z]{2,3}$/;

/** A small set of country names/aliases recognised so they aren't mistaken for a city/region. */
const COUNTRY_TOKENS = new Set([
  'canada',
  'usa',
  'us',
  'u.s.a.',
  'u.s.',
  'united states',
  'united states of america',
  'uk',
  'u.k.',
  'united kingdom',
  'england',
  'scotland',
  'wales',
  'australia',
  'mexico',
  'france',
  'germany',
  'ireland',
]);

/** The parsed broad-area components of a composed address line (street ignored). */
type ParsedAddress = Partial<Record<AddressComponentKind, string>>;

/**
 * Best-effort classify a composed, comma-separated address line into its broad-area
 * components. Heuristic (not a geocoder): a leading component containing a digit is
 * the street and is skipped; a postal/ZIP pattern is extracted wherever it appears
 * (outside the street part); a short all-letters token is the region; a recognised
 * country token is the country; the first remaining free-text component is the city.
 * Only the FIRST value of each kind is kept.
 */
function parseAddressComponents(line: string): ParsedAddress {
  const parts = line
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const out: ParsedAddress = {};
  parts.forEach((part, index) => {
    let rest = part;
    // Pull a postal/ZIP out of any non-street part (a 5-digit street number must
    // not masquerade as a US ZIP, so never scan the leading street component).
    if (index > 0) {
      const pm = rest.match(POSTAL_RE);
      if (pm && out.postal == null) {
        out.postal = pm[0].replace(/\s+/g, ' ').trim();
        rest = rest.replace(pm[0], '').replace(/\s+/g, ' ').trim();
      }
    }
    if (!rest) return;
    // A leading component with a digit is a street address → not a broad-area part.
    if (index === 0 && /\d/.test(rest)) return;
    const lower = rest.toLowerCase();
    if (out.country == null && COUNTRY_TOKENS.has(lower)) {
      out.country = rest;
      return;
    }
    if (out.region == null && REGION_RE.test(rest)) {
      out.region = rest;
      return;
    }
    if (out.city == null) {
      out.city = rest;
    }
  });
  return out;
}

/**
 * Merge broad-area components (city / region / postal / country) that `existing` is
 * MISSING but `incoming` supplies, APPENDING only the missing ones to the existing
 * line. Pure and dependency-free — the re-import fill-empty rule skips a non-empty
 * `mailingAddress`, so a Dunbar street-only address never gained the city Contacts
 * later supplies; this fills that specific gap without ever overwriting a component
 * the user already has.
 *
 * Guarantees (never destructive):
 *   - never overwrites an existing component (only appends missing kinds);
 *   - returns `existing` UNCHANGED when incoming is blank, when existing already
 *     has every component incoming offers, or when nothing can be classified;
 *   - returns `incoming` when `existing` is blank (caller's fill-empty case);
 *   - the caller is responsible for skipping manually-edited addresses.
 */
export function mergeMissingAddressComponents(
  existing: string | null | undefined,
  incoming: string | null | undefined,
): string {
  const ex = (existing ?? '').trim();
  const inc = (incoming ?? '').trim();
  if (!inc) return ex;
  if (!ex) return inc;

  const existingParsed = parseAddressComponents(ex);
  const incomingParsed = parseAddressComponents(inc);

  const missing: string[] = [];
  for (const kind of MERGE_COMPONENT_ORDER) {
    if (existingParsed[kind] != null) continue; // never overwrite what we already have
    const supplied = incomingParsed[kind];
    if (supplied != null && supplied.trim()) missing.push(supplied.trim());
  }
  if (missing.length === 0) return ex; // nothing to add → unchanged

  return [ex, ...missing].join(', ');
}
