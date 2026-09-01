import type { Person } from '@/data/types';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';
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
 * Relevance score for a matched person (higher = better), used to RANK friend-search results so a
 * capped dropdown surfaces the best hits — not just the first in list order. Tiers, by WHERE the terms
 * land in the NAME specifically (a name hit always beats a hit that only landed in email/phone/notes):
 *   4  exact full-name equals the query   ·  3  name word(s) start with the term(s)
 *   2  name merely contains the term(s)    ·  1  matched only via non-name fields   ·  0  no match
 * Plus a small INTAKE boost so a "New Friends" contact ranks just above an equal-tier saved contact —
 * this is what guarantees a freshly-imported New Friend (e.g. "stacie mori") isn't buried past the cap
 * behind other same-tier matches. Returns 0 when the person doesn't match all terms.
 */
export function scorePersonMatch(
  person: Person,
  terms: readonly string[],
  extras: PersonSearchExtras = [],
): number {
  if (terms.length === 0) return 0;
  const normTerms = terms.map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0);
  if (normTerms.length === 0) return 0;
  if (!personMatchesAllTerms(person, normTerms, extras)) return 0;

  const name = normalize(person.name);
  const words = name.split(/\s+/).filter(Boolean);
  let base: number;
  if (name === normTerms.join(' ')) {
    base = 4;
  } else if (normTerms.every((t) => words.some((w) => w.startsWith(t)))) {
    base = 3;
  } else if (normTerms.every((t) => name.includes(t))) {
    base = 2;
  } else {
    base = 1; // matched only via email / phone / note / address / family / tags
  }
  const intakeBoost = person.circle === INTAKE_CIRCLE_KEY ? 0.5 : 0;
  return base + intakeBoost;
}

/**
 * Rank people against `terms` by {@link scorePersonMatch} (desc), tie-broken by shorter (more specific)
 * name then alphabetically. Drops non-matches. Pass `limit` to cap the returned slice AFTER ranking, so
 * the cap keeps the strongest matches rather than the first-encountered ones.
 */
export function rankPersonMatches(
  people: readonly Person[],
  terms: readonly string[],
  extrasByPerson?: ReadonlyMap<string, PersonSearchExtras>,
  limit?: number,
): Person[] {
  if (terms.length === 0) return [];
  const scored: { person: Person; score: number }[] = [];
  for (const p of people) {
    const score = scorePersonMatch(p, terms, extrasByPerson?.get(p.id));
    if (score > 0) scored.push({ person: p, score });
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const an = normalize(a.person.name);
    const bn = normalize(b.person.name);
    if (an.length !== bn.length) return an.length - bn.length;
    return an.localeCompare(bn);
  });
  const ranked = scored.map((s) => s.person);
  return typeof limit === 'number' && limit >= 0 ? ranked.slice(0, limit) : ranked;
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
