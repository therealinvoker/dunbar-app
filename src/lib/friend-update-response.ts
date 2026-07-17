/**
 * PURE helpers for the RESPONDER side of the friend-update flow: the in-app
 * "respond to a request" screen a friend who ALSO has Dunbar sees when they open
 * a `https://thedunbar.app/friend-update/<token>` universal link.
 *
 * These map the responder's OWN Profile (`use-user-profile`) onto the requested
 * `InfoField`s so each field can be pre-filled + edited, and build the POST body
 * for the public submit endpoint (`POST /api/friend-update/:token`) from only the
 * fields the responder chose to include. Kept side-effect-free and framework-
 * agnostic so the screen stays thin and the mapping is trivially unit-testable.
 */

import type { InfoField } from '@/data/types';
import type { UserProfile } from '@/hooks/use-user-profile';
import { parseBirthdayInput } from '@/lib/birthday-input';

/** The editable draft string shown per requested field (birthday stays `M/D/Y`). */
export type FieldDrafts = Partial<Record<InfoField, string>>;

/** Whether each requested field is included in the share (consent-first, per-field). */
export type FieldIncludes = Partial<Record<InfoField, boolean>>;

/**
 * The value the responder's Profile holds for a requested field, as an editable
 * string. Birthday is surfaced as its canonical `M/D` or `M/D/Y` input form (the
 * same string the Profile stores) and parsed back to a `{ month, day, year }`
 * object only at submit time.
 */
export function prefillFieldValue(field: InfoField, profile: UserProfile): string {
  switch (field) {
    case 'mailing_address':
      return profile.mailingAddress ?? '';
    case 'email':
      return profile.email ?? '';
    case 'phone':
      return profile.phone ?? '';
    case 'birthday':
      return profile.birthday ?? '';
  }
}

/** Pre-fill an editable draft for every requested field from the responder's Profile. */
export function prefillDrafts(fields: InfoField[], profile: UserProfile): FieldDrafts {
  const drafts: FieldDrafts = {};
  for (const field of fields) drafts[field] = prefillFieldValue(field, profile);
  return drafts;
}

/**
 * The POST body for the public submit endpoint. The friend's own `name` is an
 * ALWAYS-ALLOWED extra placed INSIDE `answers` (this is where both the website
 * and the requester's `/answer` poll read it from — see `handleTokenPost` in the
 * website Worker and `infoAnswerNameUpdate` in the app repository), independent
 * of the requested-fields list.
 */
export type FriendUpdateSubmitBody = {
  answers: Record<string, unknown> & { name?: string };
};

/**
 * Build the submit body from the requested fields, their edited drafts, the
 * per-field include toggles, and the responder's name. Only INCLUDED fields with
 * a non-empty value are sent; birthday is parsed to `{ month, day, year }` and
 * dropped if unparseable (so we never post garbage the requester couldn't apply).
 * A non-empty `name` is always attached. Text values are trimmed.
 */
export function buildSubmitBody(opts: {
  fields: InfoField[];
  drafts: FieldDrafts;
  includes: FieldIncludes;
  name: string;
}): FriendUpdateSubmitBody {
  const { fields, drafts, includes, name } = opts;
  const answers: Record<string, unknown> & { name?: string } = {};

  for (const field of fields) {
    if (!includes[field]) continue;
    const raw = (drafts[field] ?? '').trim();
    if (!raw) continue;
    if (field === 'birthday') {
      const parsed = parseBirthdayInput(raw);
      if (parsed) answers.birthday = parsed;
    } else {
      answers[field] = raw;
    }
  }

  const trimmedName = name.trim();
  if (trimmedName) answers.name = trimmedName;

  return { answers };
}
