import type { InfoSuggestion } from '@/hooks/use-info-suggestions';
import type { InfoField } from '@/data/types';
import { firstNameOf } from '@/lib/broadcast';
import { FIELD_CHIP_LABELS, INFO_FIELD_ORDER } from '@/lib/info-request';

/**
 * Pure helpers that turn the flat `use-info-suggestions` store into the copy + shape the persistent
 * toast and the Assistant review list render. Kept side-effect-free (no React, no store) so both
 * surfaces derive identically from the SAME source of truth, and the copy rules are unit-testable in
 * isolation.
 */

/** One friend's pending suggestions, grouped for the Assistant list (newest friend first). */
export type PersonSuggestionGroup = {
  personId: string;
  /** The person's pending suggestions, in canonical field order. */
  items: InfoSuggestion[];
  /** The most recent arrival time across this friend's items (drives group ordering). */
  latestReceivedAt: number;
};

/** Short noun for a field in toast copy (e.g. "Address update from Jane"). */
const FIELD_UPDATE_NOUN: Record<InfoField, string> = {
  mailing_address: 'Address',
  birthday: 'Birthday',
  email: 'Email',
  phone: 'Phone',
};

const orderOf = (f: InfoField): number => INFO_FIELD_ORDER.indexOf(f);

/**
 * Group the flat suggestion list by friend, ordering each friend's fields canonically and the groups
 * themselves newest-first (the friend whose latest suggestion arrived most recently leads).
 */
export function groupSuggestionsByPerson(suggestions: InfoSuggestion[]): PersonSuggestionGroup[] {
  const byPerson = new Map<string, InfoSuggestion[]>();
  for (const s of suggestions) {
    const list = byPerson.get(s.personId) ?? [];
    list.push(s);
    byPerson.set(s.personId, list);
  }
  const groups: PersonSuggestionGroup[] = [...byPerson.entries()].map(([personId, items]) => ({
    personId,
    items: [...items].sort((a, b) => orderOf(a.field) - orderOf(b.field)),
    latestReceivedAt: items.reduce((max, s) => Math.max(max, s.receivedAt), 0),
  }));
  return groups.sort((a, b) => b.latestReceivedAt - a.latestReceivedAt);
}

/**
 * PURE: a one-line summary of the field(s) a friend proposed, for an Assistant list row — e.g. one
 * field → "New mailing address"; several → "Mailing address, Email".
 */
export function suggestionRowLabel(items: InfoSuggestion[]): string {
  const ordered = [...items].sort((a, b) => orderOf(a.field) - orderOf(b.field));
  if (ordered.length === 1) return `New ${FIELD_CHIP_LABELS[ordered[0].field].toLowerCase()}`;
  return ordered.map((s) => FIELD_CHIP_LABELS[s.field]).join(', ');
}

/**
 * PURE: the persistent-toast message for the WHOLE pending set, field-aware and friend-aware:
 *   - one friend, one field   → "Address update from Jane"
 *   - one friend, many fields → "Updated info from Jane"
 *   - several friends         → "{n} suggested updates" (n = total pending fields)
 * `nameFor` resolves a personId to a display name (falls back to a friendly generic when unknown).
 * Returns '' when nothing is pending, so the caller can clear the toast.
 */
export function suggestionToastMessage(
  suggestions: InfoSuggestion[],
  nameFor: (personId: string) => string | undefined,
): string {
  const groups = groupSuggestionsByPerson(suggestions);
  if (groups.length === 0) return '';
  if (groups.length === 1) {
    const group = groups[0];
    const first = firstNameOf(nameFor(group.personId) ?? '');
    if (group.items.length === 1) return `${FIELD_UPDATE_NOUN[group.items[0].field]} update from ${first}`;
    return `Updated info from ${first}`;
  }
  return `${suggestions.length} suggested updates`;
}
