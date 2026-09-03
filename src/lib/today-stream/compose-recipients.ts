import type { Person } from '@/data/types';

/**
 * PURE recipient-matching for the Today "New message" compose window. Kept free of
 * React / data access (only the `Person` shape) so the contract is unit-testable in
 * isolation and the overlay component is left to source `usePeople()` and render.
 */

/** Cap on the number of contact suggestions shown under the compose "To:" field. */
export const CONTACT_MATCH_LIMIT = 8;

/**
 * PURE: does `query` read as a phone number the user is typing (rather than a name
 * to search)? True when it is only phone-shaped characters (digits, spaces, and the
 * usual `+ ( ) - .` separators) AND carries at least 5 digits — enough to be a real
 * number, not a one-or-two-digit fragment of a name search. Drives the "Message
 * <number>" affordance for a recipient who isn't in the app yet.
 */
export function looksLikePhoneQuery(query: string): boolean {
  const q = query.trim();
  if (!q) return false;
  if (!/^[+()\-.\s\d]+$/.test(q)) return false;
  return q.replace(/\D/g, '').length >= 5;
}

/**
 * PURE: the people matching a compose "To:" `query`, capped at {@link CONTACT_MATCH_LIMIT}.
 * Matches a case-insensitive substring of the name or email, or — once the query
 * carries 3+ digits — a digits-only substring of the phone (so "555" finds
 * "(415) 555-…"). An empty query matches nothing (the field shows no dropdown until
 * the user types).
 */
export function filterComposeContacts(
  people: readonly Person[],
  query: string,
  limit: number = CONTACT_MATCH_LIMIT,
): Person[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const digits = q.replace(/\D/g, '');
  const out: Person[] = [];
  for (const p of people) {
    const nameHit = p.name.toLowerCase().includes(q);
    const emailHit = !!p.email && p.email.toLowerCase().includes(q);
    const phoneHit =
      digits.length >= 3 && !!p.phone && p.phone.replace(/\D/g, '').includes(digits);
    if (nameHit || emailHit || phoneHit) {
      out.push(p);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/**
 * PURE: the circles matching a compose "To:" `query` by label, for the "Message a
 * circle" section under the field. An empty query returns every circle (so the
 * field's resting state offers them all); a non-empty query keeps circles whose
 * label contains it (case-insensitive). Generic over the circle-view shape so this
 * stays free of theme/registry types — the caller supplies the resolved views and
 * gates on member count.
 */
export function filterComposeCircles<T extends { key: string; label: string }>(
  circles: readonly T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return circles.slice();
  return circles.filter((circle) => circle.label.toLowerCase().includes(q));
}

/**
 * PURE: given a phone-shaped `query`, is there already a person whose phone contains
 * those digits? Used to decide whether to offer the raw "Message <number>" row —
 * a number the app already knows is covered by the contact suggestions instead.
 */
export function numberIsKnown(people: readonly Person[], query: string): boolean {
  const digits = query.replace(/\D/g, '');
  if (!digits) return false;
  return people.some((p) => !!p.phone && p.phone.replace(/\D/g, '').includes(digits));
}
