/**
 * Pure core of the meeting-city GUESS enrichment: when Dunbar has calendar
 * meetings with a friend who has NO home on file (no mailing address, no
 * higher-authority location tag), infer their city from a meeting's city and
 * store it as a low-confidence guess so the Where roster can place them.
 *
 * Framework-agnostic and side-effect-free (no React, no database, no geocoding
 * IO), mirroring the other `src/lib` helpers so it stays trivially unit-testable.
 * The IO orchestration (forward-geocoding a meeting location to a coordinate and
 * reverse-geocoding that coordinate to a municipality) lives in the runner; this
 * module only decides — given meetings whose cities are ALREADY resolved and the
 * set of friends who already have a home — which friend gets which guess.
 *
 * PICK RULE (locked): a friend's guess is the municipality of their MOST-RECENT
 * geocodable meeting. "Where I last met them" tracks a friend who moved better
 * than an all-time mode, and it's cheap and stable to recompute from
 * `max(occurredAt)`. A tie on the exact timestamp keeps the first seen.
 *
 * ELIGIBILITY (relaxed — the "Paola" case): a friend is eligible for a guess when
 * they have no USABLE home, not merely no home STRING. A stored `mailingAddress`
 * that never resolves to coordinates (e.g. a city-less street line the geocoder
 * returns no hits for) leaves the friend un-placeable on the Where roster, so we
 * still infer their city from a meeting — but only ONCE a geocode attempt has been
 * made and FAILED (the home term is recorded `failed` in `place_coords`). A home
 * that simply hasn't been geocoded yet (no attempt) is treated as a home so we
 * never override a home that would resolve on the next background pass. A real
 * geocodable address / manual edit / website still outranks the guess and clears
 * it (see the repository's clear logic), keeping the ladder intact.
 */

import { broadAreaSearchTerm } from './friends-here';
import { normalizePlaceKey } from './place-markers';

/** The minimal shape of a person the eligibility check needs. */
export type HomePerson = {
  id: string;
  /** postal/mailing address, when known — an address means the friend has a home. */
  mailingAddress?: string | null;
};

/** One meeting, with its municipality already resolved (null when unresolved). */
export type GuessMeeting = {
  personId: string;
  /** epoch ms the meeting occurred */
  occurredAt: number;
  /** the resolved municipality for this meeting, or null when non-geocodable/unresolved */
  city: string | null;
};

/** A chosen guess: the friend and the city to stamp as their meeting-guess home. */
export type MeetingGuess = { personId: string; city: string };

/**
 * The geocode outcome for a home place term, distilled from `place_coords`:
 * `'ok'` = attempted and resolved to a usable coordinate; `'failed'` = attempted
 * and did NOT resolve. A term ABSENT from the map was never attempted.
 */
export type HomeGeocodeStatus = 'ok' | 'failed';

/**
 * Classify a mailing address as a USABLE home, given the shared `place_coords`
 * geocode outcomes (keyed by {@link normalizePlaceKey}). Mirrors the roster's own
 * resolution in `friends-here.ts`: a home resolves via the full-address key OR its
 * city component ({@link broadAreaSearchTerm}). Returns:
 *   - `'ok'`      — a home term resolved to coordinates (a real, placeable home);
 *   - `'failed'`  — a home term was ATTEMPTED and did not resolve (un-placeable);
 *   - `'untried'` — no home term has been geocoded yet (don't guess prematurely).
 * With no cache (`homeGeocodeByKey` undefined) every non-blank address is
 * `'untried'`, preserving the pre-relaxation "any address = a home" behaviour.
 */
function homeAddressStatus(
  address: string,
  homeGeocodeByKey: ReadonlyMap<string, HomeGeocodeStatus> | undefined,
): 'ok' | 'failed' | 'untried' {
  if (!homeGeocodeByKey) return 'untried';
  const fullKey = normalizePlaceKey(address);
  const cityKey = normalizePlaceKey(broadAreaSearchTerm(address));
  const full = homeGeocodeByKey.get(fullKey);
  const city = homeGeocodeByKey.get(cityKey);
  if (full === 'ok' || city === 'ok') return 'ok';
  if (full === 'failed' || city === 'failed') return 'failed';
  return 'untried';
}

/**
 * The friends who ALREADY have a USABLE home and are therefore INELIGIBLE for a
 * meeting-guess. A friend counts as "has home" when they hold a higher-authority
 * location tag (any location-kind tag that is NOT itself a meeting-guess) OR a
 * mailing address that is geocodable / not-yet-attempted. A mailing address whose
 * geocode was ATTEMPTED and FAILED does NOT count — that friend is un-placeable on
 * the roster and stays eligible so a meeting city can locate them (the "Paola"
 * case). This enforces "write a guess ONLY when the friend has no usable home".
 *
 * An existing meeting-guess deliberately does NOT count as a home here, so the
 * enrichment can refresh a stale guess when the friend's most-recent meeting city
 * changes. Pure.
 */
export function peopleWithHome(args: {
  people: readonly HomePerson[];
  /** personIds that hold a NON-guess location tag (manual-group / linkedin / …). */
  authoritativeTagPersonIds: ReadonlySet<string>;
  /**
   * normalized-place-key → geocode outcome from `place_coords`. An absent key was
   * never attempted. Omit to keep the legacy "any non-blank address is a home"
   * behaviour (no home is ever reclassified as un-placeable).
   */
  homeGeocodeByKey?: ReadonlyMap<string, HomeGeocodeStatus>;
}): Set<string> {
  const out = new Set<string>();
  for (const person of args.people) {
    // An explicit authoritative tag (manual / website / linkedin) is always a
    // home — never overridden by a guess, per the precedence ladder.
    if (args.authoritativeTagPersonIds.has(person.id)) {
      out.add(person.id);
      continue;
    }
    const address = (person.mailingAddress ?? '').trim();
    if (!address) continue; // no home string → eligible
    // Has an address: a home unless its geocode was attempted and failed.
    if (homeAddressStatus(address, args.homeGeocodeByKey) !== 'failed') {
      out.add(person.id);
    }
  }
  return out;
}

/**
 * Pick each eligible friend's guessed home city — the municipality of their
 * MOST-RECENT geocodable meeting. A friend already in `peopleWithHome` is
 * skipped (guess only when no home). Meetings with a null/blank city
 * (non-geocodable or not yet resolved) are ignored for the pick. Deterministic
 * and pure: input order decides ties on identical `occurredAt`.
 */
export function selectMeetingGuesses(args: {
  meetings: readonly GuessMeeting[];
  peopleWithHome: ReadonlySet<string>;
}): MeetingGuess[] {
  const best = new Map<string, { occurredAt: number; city: string }>();
  for (const meeting of args.meetings) {
    if (args.peopleWithHome.has(meeting.personId)) continue;
    const city = (meeting.city ?? '').trim();
    if (!city) continue;
    const cur = best.get(meeting.personId);
    // Strictly-greater keeps the FIRST meeting seen on an exact-timestamp tie.
    if (!cur || meeting.occurredAt > cur.occurredAt) {
      best.set(meeting.personId, { occurredAt: meeting.occurredAt, city });
    }
  }
  const out: MeetingGuess[] = [];
  for (const [personId, { city }] of best) out.push({ personId, city });
  return out;
}
