import type { Person } from '@/data/types';
import { normalizeEmail, phoneKey } from '@/lib/format';

/**
 * Extra, caller-supplied strings folded into a person's search haystack — data
 * that does NOT ride on the `Person` row itself and so must be supplied by the
 * hosting screen. Carries two kinds of off-row data, both read from side tables:
 *   • FAMILY — linked family-member names, free-text family names, and
 *     relationship labels ("Sibling", "Parent", …) from the `relationships`
 *     table, so searching a kid's name or "sister" surfaces the friend, and
 *   • TAGS — free-form `person_tags` (skills, job titles, interests, location
 *     groups), so searching "Product Manager" or a place tag surfaces them.
 * The screen loads these ONCE (memoized), grouped by person id, and passes the
 * person's slice — never a per-keystroke query.
 */
export type PersonSearchExtras = readonly string[];

/** Trim + lowercase a value to a comparable token, or '' when it isn't a string. */
function normalize(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * The single source of truth for WHICH person fields friend-search matches on:
 * the case-insensitive union of every searchable text field, joined by spaces
 * and lowercased. Shared by every friend-search surface (the native
 * cross-circle results list and the desktop board's search overlay) so the set
 * of searched fields stays consistent everywhere.
 *
 * Fields folded in: name, primary phone, primary email, freeform contact note,
 * mailing address, plus any caller-supplied `extras` (family names +
 * relationship labels). Only fields that actually EXIST on `Person` are
 * included — nothing is invented. Absent/blank fields contribute nothing.
 */
export function buildPersonHaystack(person: Person, extras: PersonSearchExtras = []): string {
  const parts: unknown[] = [
    person.name,
    person.phone,
    person.email,
    person.contactNote,
    person.mailingAddress,
    ...extras,
  ];
  return parts
    .map(normalize)
    .filter((part) => part.length > 0)
    .join(' ');
}

/**
 * Does `person` match a single free-text `query` — a case-insensitive, trimmed
 * SUBSTRING found anywhere across its searchable fields (see
 * {@link buildPersonHaystack})? An empty/whitespace query matches EVERYONE (the
 * "no filter" contract the native cross-circle search relies on).
 */
export function personMatchesQuery(
  person: Person,
  query: string,
  extras: PersonSearchExtras = [],
): boolean {
  const trimmed = query.trim().toLowerCase();
  if (trimmed === '') return true;
  return buildPersonHaystack(person, extras).includes(trimmed);
}

/**
 * Does `person` match EVERY term in `terms` — token-aware AND, where each term
 * is a case-insensitive substring found somewhere across the union of the
 * person's searchable fields (see {@link buildPersonHaystack})? Powers the
 * desktop board's search overlay, where the query is tokenized (whitespace-
 * split, quoted phrases kept whole) and a contact is listed only when ALL terms
 * land across its fields. An EMPTY term list matches NOTHING (the overlay lists
 * contacts only for a real query); callers wanting the "no filter" contract
 * should use {@link personMatchesQuery} instead.
 */
export function personMatchesAllTerms(
  person: Person,
  terms: readonly string[],
  extras: PersonSearchExtras = [],
): boolean {
  if (terms.length === 0) return false;
  const haystack = buildPersonHaystack(person, extras);
  return terms.every((term) => haystack.includes(term.trim().toLowerCase()));
}

/**
 * Namespaced STRONG-IDENTITY key for a raw handle (a phone number or an email
 * address), mirroring the keys the repository dedupes people on:
 * `phone:<last-10-digits>` (robust to country codes, via {@link phoneKey}) and
 * `email:<lowercased>` (via {@link normalizeEmail}). Returns `null` when the
 * handle isn't a usable phone/email, so it can never false-match a person.
 *
 * Used to resolve a MESSAGE-search hit back to a known {@link Person} by the
 * handle the message came from: the hit's attributed `personId` can name a
 * DIFFERENT row than the contact that actually carries the avatar (a
 * message-import `imp_<phone>` row vs the Contacts `contact_…` row, or a
 * not-yet-merged duplicate), so an id-only lookup misses the photo.
 */
export function handleIdentityKey(handle: string | null | undefined): string | null {
  const raw = typeof handle === 'string' ? handle.trim() : '';
  if (!raw) return null;
  if (raw.includes('@')) {
    const email = normalizeEmail(raw);
    return email ? `email:${email}` : null;
  }
  const phone = phoneKey(raw);
  return phone ? `phone:${phone}` : null;
}

/**
 * Index `people` by their strong identities (primary phone + email) so a caller
 * can resolve a raw handle to the owning {@link Person} via
 * {@link handleIdentityKey}. First writer wins on a shared key (stable with list
 * order), matching the repository's contact index. Only fields that exist on
 * `Person` are used (the primary phone/email), so a hit on a person's SECONDARY
 * contact point won't resolve here — that person still resolves by id, the
 * primary path.
 */
export function buildPeopleByIdentity(people: readonly Person[]): Map<string, Person> {
  const byIdentity = new Map<string, Person>();
  for (const person of people) {
    if (!person) continue;
    const phone = phoneKey(person.phone ?? '');
    if (phone) {
      const key = `phone:${phone}`;
      if (!byIdentity.has(key)) byIdentity.set(key, person);
    }
    const email = normalizeEmail(person.email);
    if (email) {
      const key = `email:${email}`;
      if (!byIdentity.has(key)) byIdentity.set(key, person);
    }
  }
  return byIdentity;
}
