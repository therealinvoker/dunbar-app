/**
 * The single source of truth for a friend's home-location PROVENANCE and its
 * authority hierarchy. A friend's "where they live" is expressed through two
 * artifacts — the address-level `people.mailingAddress` column and the
 * city-level `person_tags` rows (`source` marks their origin) — and this module
 * defines the ONE ordering used everywhere they're compared: on write (which
 * source may overwrite which), on the device-sync merge (which side wins), and
 * on read (which tags the Where rail treats as a "home").
 *
 * AUTHORITY LADDER (highest wins; a lower source never silently overwrites a
 * higher one):
 *
 *   manual  >  website  >  addressbook  >  linkedin  >  meeting-guess
 *
 *   - manual       — the user edited it in Dunbar (Phase A `manual_edited_at`,
 *                    or the manual "Group all as <place>" tag, legacy source
 *                    `'location'`).
 *   - website      — the friend supplied it via the friend-update website.
 *   - addressbook  — a macOS Contacts address, imported.
 *   - linkedin     — a LinkedIn city scan.
 *   - meeting-guess— inferred from a calendar meeting's city (LOWEST; only ever
 *                    written when the friend has no home at all).
 *
 * NO SCHEMA MIGRATION: these are `person_tags.source` string values (the column
 * is already free-form TEXT) plus the existing `people.mailingAddress` /
 * `manual_edited_at` columns — nothing structural changes.
 */

/**
 * Canonical `person_tags.source` provenance values for a home-location signal.
 * `manualGroup` keeps the LEGACY `'location'` string so existing rows (and the
 * "Group all as <place>" writer) stay valid without a data migration — it sits
 * at MANUAL authority, since grouping is a deliberate user action.
 */
export const LOCATION_SOURCE = {
  /** Manual "Group all as <place>" tag — the pre-existing `'location'` value. */
  manualGroup: 'location',
  /** A macOS Contacts address (recorded on `mailingAddress`; listed for the ladder). */
  addressbook: 'addressbook',
  /** A friend-update website answer (recorded on `mailingAddress`; listed for the ladder). */
  website: 'website',
  /** A LinkedIn city scan (city-level `person_tags` row). */
  linkedin: 'linkedin',
  /** A city inferred from a calendar meeting (LOWEST; city-level `person_tags` row). */
  meetingGuess: 'meeting-guess',
} as const;

export type LocationSource = (typeof LOCATION_SOURCE)[keyof typeof LOCATION_SOURCE];

/**
 * The `person_tags.source` values that count as a CITY-level "home" signal the
 * Where rail reads. Address-level provenance (website/addressbook) lives on
 * `people.mailingAddress`, so it is deliberately NOT in this set — those friends
 * are already placed by their mailing address. Legacy `'location'` (manual
 * group) and `'linkedin'` were both previously written as `'location'`, so
 * including both keeps old rows readable after the LinkedIn relabel.
 */
export const LOCATION_TAG_SOURCES: readonly string[] = [
  LOCATION_SOURCE.manualGroup,
  LOCATION_SOURCE.linkedin,
  LOCATION_SOURCE.meetingGuess,
];

/**
 * Numeric authority rank for a provenance source; HIGHER wins. An unknown /
 * null source is treated as MANUAL-authority (the legacy `'location'` tag and
 * any hand-written value predate this vocabulary and must never be clobbered).
 */
export function locationSourceRank(source: string | null | undefined): number {
  switch (source) {
    case LOCATION_SOURCE.meetingGuess:
      return 1;
    case LOCATION_SOURCE.linkedin:
      return 2;
    case LOCATION_SOURCE.addressbook:
      return 3;
    case LOCATION_SOURCE.website:
      return 4;
    case LOCATION_SOURCE.manualGroup: // 'location'
      return 5;
    default:
      // null / 'manual' / any legacy hand-authored value → top authority.
      return 6;
  }
}

/** True when a tag row is a low-confidence meeting-city GUESS. */
export function isMeetingGuessSource(source: string | null | undefined): boolean {
  return source === LOCATION_SOURCE.meetingGuess;
}

/** True when `candidate` may overwrite `existing` per the authority ladder (strictly higher wins). */
export function canOverwriteLocation(
  existing: string | null | undefined,
  candidate: string | null | undefined,
): boolean {
  return locationSourceRank(candidate) > locationSourceRank(existing);
}
