/**
 * Pure selection logic for the "New and Updated" intake view.
 *
 * The intake circle used to hold ONLY brand-new, unsorted device contacts. It
 * now ALSO surfaces already-sorted contacts who just completed an Assistant
 * info request — WITHOUT moving them out of their home ring. A contact stays
 * visible in "New and Updated" for the same 7-day window the intake age-out
 * uses (see `selectAgedOutNewPeople`), then silently drops out (staying in
 * their real circle the whole time).
 *
 * This module holds ONLY the side-effect-free "who counts as recently updated?"
 * and "what's the deduped New & Updated membership?" decisions so they can be
 * unit-tested in isolation. The repository (`listNewPeople`) and the Circles
 * pager read these to build the displayed list; neither ever mutates a stored
 * `circle`.
 */

import { INTAKE_CIRCLE_KEY } from '@/lib/circles';
import { NEW_CIRCLE_MAX_AGE_DAYS } from '@/lib/new-circle-ageout';
import { DAY_MS } from '@/lib/rhythm';

/**
 * How long a contact stays surfaced in "New and Updated" after completing an
 * info request. Deliberately the SAME 7-day window the intake age-out uses, so
 * an updated contact shows for exactly as long as a fresh 'new' contact would.
 */
export const NEW_UPDATE_RECENCY_DAYS = NEW_CIRCLE_MAX_AGE_DAYS;

/** The minimal shape the New & Updated selectors read off a person/row. */
export type UpdatableMember = {
  id: string;
  /** stored home circle (`people.circle`) — never mutated by these selectors */
  circle: string;
  /** display name; used to keep bare-number rows out of the intake view (see {@link hasHumanName}) */
  name?: string | null;
  /** epoch ms of the last completed info request, when known */
  infoUpdatedAt?: number | null;
  /** truthy when permanently removed (accepts the row's 0/1 or the Person bool) */
  hidden?: boolean | number | null;
};

/**
 * PURE: whether a string is a real (human) name — not a bare phone number or blank. Strips phone
 * punctuation and digits; if any character (a letter) survives, it's a name. Used to keep number-only
 * intake rows (an unsaved handle filed as its raw number, a business / robocall) out of the New view.
 */
export function hasHumanName(name: string | null | undefined): boolean {
  if (!name) return false;
  return name.replace(/[\d\s+()\-.]/g, '').length > 0;
}

/**
 * PURE: was this person's info updated within the recency window? Mirrors the
 * intake age-out boundary (`selectAgedOutNewPeople`) — visible while within
 * `maxAgeDays` and dropped once strictly older. A missing/non-finite stamp is
 * treated as "not updated" so bad data never surfaces someone; a future stamp
 * counts as recent (guards against clock skew).
 */
export function isRecentlyUpdated(
  infoUpdatedAt: number | null | undefined,
  now: number,
  maxAgeDays: number = NEW_UPDATE_RECENCY_DAYS,
): boolean {
  if (infoUpdatedAt == null || !Number.isFinite(infoUpdatedAt)) return false;
  return now - infoUpdatedAt <= maxAgeDays * DAY_MS;
}

/**
 * The Circles contact-card "Updated" badge shows for a SHORT window after an info
 * request completes — deliberately ~1 hour, NOT the multi-day New & Updated
 * membership window ({@link NEW_UPDATE_RECENCY_DAYS}). This keeps the badge reading
 * as "just updated" instead of lingering for a whole day. Scoped to the badge only
 * so the intake surfacing window is unaffected.
 */
export const RECENTLY_UPDATED_BADGE_MS = 60 * 60 * 1000;

/**
 * PURE: should the Circles "Updated" badge show for this contact? True only within
 * `windowMs` (default {@link RECENTLY_UPDATED_BADGE_MS}, ~1 hour) of the last change.
 * Same guards as {@link isRecentlyUpdated}: a missing/non-finite stamp is
 * "not updated"; a future stamp counts as recent (clock-skew tolerant).
 *
 * Takes `infoFieldsUpdatedAt` — the stamp set ONLY when a real information field
 * changed — and NOT the broader `infoUpdatedAt` that also drives New & Updated
 * membership. The badge asserts "their details changed" to the user, so it has to be
 * fed by the strict signal: `infoUpdatedAt` is set by a photo-only avatar refresh too,
 * which is a legitimate reason to surface someone but not to claim their information
 * changed. See `schema.people.infoFieldsUpdatedAt`.
 */
export function isRecentlyUpdatedForBadge(
  infoFieldsUpdatedAt: number | null | undefined,
  now: number,
  windowMs: number = RECENTLY_UPDATED_BADGE_MS,
): boolean {
  if (infoFieldsUpdatedAt == null || !Number.isFinite(infoFieldsUpdatedAt)) return false;
  return now - infoFieldsUpdatedAt <= windowMs;
}

/**
 * PURE: the "recently updated" members to surface in New & Updated that are NOT
 * already intake ('new') members — i.e. contacts kept in their home ring but
 * updated within the window. Hidden contacts are excluded. Input order is
 * preserved so a caller can pre-rank the list (e.g. by closeness score).
 */
export function selectRecentlyUpdatedMembers<T extends UpdatableMember>(
  people: readonly T[],
  now: number,
  maxAgeDays: number = NEW_UPDATE_RECENCY_DAYS,
): T[] {
  return people.filter(
    (p) =>
      !p.hidden &&
      p.circle !== INTAKE_CIRCLE_KEY &&
      isRecentlyUpdated(p.infoUpdatedAt, now, maxAgeDays),
  );
}

/**
 * PURE: the full "New and Updated" membership = intake ('new') members UNION
 * recently-updated members (kept in their home ring), deduped by id with intake
 * members first. Hidden contacts are excluded. Input order is preserved within
 * each group so a pre-ranked list stays ranked.
 */
export function selectNewAndUpdatedMembers<T extends UpdatableMember>(
  people: readonly T[],
  now: number,
  maxAgeDays: number = NEW_UPDATE_RECENCY_DAYS,
): T[] {
  // Intake members must have a real name to surface — a bare-number row (an unsaved handle filed as
  // its raw digits, or a business / robocall) never clutters the New view. Rows that don't carry a
  // `name` at all are left untouched (their membership is decided elsewhere).
  const intake = people.filter(
    (p) =>
      !p.hidden &&
      p.circle === INTAKE_CIRCLE_KEY &&
      (p.name === undefined || hasHumanName(p.name)),
  );
  const seen = new Set(intake.map((p) => p.id));
  const updated = selectRecentlyUpdatedMembers(people, now, maxAgeDays).filter(
    (p) => !seen.has(p.id),
  );
  return [...intake, ...updated];
}
