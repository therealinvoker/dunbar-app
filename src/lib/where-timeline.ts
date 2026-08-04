/**
 * Pure grouping for the Where timeline. Turns per-attendee calendar touchpoints
 * into distinct MEET-UPS keyed by (calendar day + place), so the several
 * attendees of one event collapse into a single meet-up that names the place
 * and everyone you saw there. Framework-agnostic and side-effect-free.
 */

import { htmlToInlineText, htmlToPlainText } from './html-entities';
import { isGeocodableLocation, normalizePlaceKey } from './place-markers';

export type MeetupPerson = {
  id: string;
  name: string;
  initials: string;
  /** Render-ready avatar uri (inline `data:`/remote), or undefined → draw initials. */
  photoUri?: string;
};

/** One calendar-sourced meeting row: a single attendee at a moment/place. */
export type MeetupTouchpoint = {
  occurredAt: number;
  location?: string | null;
  title?: string | null;
  description?: string | null;
  person: MeetupPerson;
};

/** A grouped meet-up: when it happened, where, and who you were with. */
export type Meetup = {
  /** earliest occurredAt in the group — the moment the meet-up is pinned to */
  when: number;
  /** the place, when the event carried one; undefined for location-less meet-ups */
  location?: string;
  /** distinct event titles seen at this place that day, sorted; empty when none known */
  titles: string[];
  /** distinct event descriptions/notes seen at this place that day, sorted; empty when none known */
  descriptions: string[];
  /** everyone (deduped) you met at this place that day, sorted by name */
  people: MeetupPerson[];
};

/** Shown in place of a real location for meet-ups whose event had no place. */
export const UNKNOWN_PLACE_LABEL = 'Place not set';

/** The place to show for a meet-up, falling back to a placeholder when unset. */
export function placeLabel(meetup: Pick<Meetup, 'location'>): string {
  return meetup.location ?? UNKNOWN_PLACE_LABEL;
}

/**
 * Suffix shown after the first attendee on the Where card when a meet-up has more
 * than one person, e.g. "… and 3 more". Returns null for 0–1 people (nothing to
 * append — a single-attendee meet-up shows just the one row).
 */
export function moreAttendeesLabel(peopleCount: number): string | null {
  const remaining = peopleCount - 1;
  if (remaining <= 0) return null;
  return `… and ${remaining} more`;
}

/** Slider end-label and thumb date, e.g. "Feb 8, 2026". */
export function formatMeetupSliderDate(ms: number): string {
  return new Date(ms).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/** Lowercase strings derived from a meet-up timestamp for search matching. */
function meetupDateSearchText(when: number): string {
  const d = new Date(when);
  const parts = [
    d.toLocaleDateString('en-US', { weekday: 'long' }),
    d.toLocaleDateString('en-US', { month: 'long' }),
    d.toLocaleDateString('en-US', { month: 'short' }),
    d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    d.toLocaleDateString('en-US', { month: 'long', day: 'numeric' }),
    d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
    d.toLocaleDateString('en-US', { year: 'numeric' }),
    String(d.getDate()),
    String(d.getFullYear()),
  ];
  return parts.join(' ').toLowerCase();
}

/**
 * Case-insensitive substring filter over person names, place text, and formatted
 * date/month/year tokens. An empty query returns every meet-up unchanged.
 */
export function filterMeetups(meetups: readonly Meetup[], query: string): Meetup[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...meetups];

  return meetups.filter((m) => {
    if (m.people.some((p) => p.name.toLowerCase().includes(q))) return true;
    if (m.location?.toLowerCase().includes(q)) return true;
    if (meetupDateSearchText(m.when).includes(q)) return true;
    return false;
  });
}

/**
 * Which empty state (if any) the Where screen should show. A connected user
 * with meet-ups always sees the timeline (`null`), even before any locations
 * backfill. Only a genuinely-not-connected user gets the "connect" CTA.
 */
export type WhereEmptyState = 'not-connected' | 'no-meetups';

export function whereEmptyState(args: {
  connected: boolean;
  meetupCount: number;
}): WhereEmptyState | null {
  if (args.meetupCount > 0) return null;
  return args.connected ? 'no-meetups' : 'not-connected';
}

/** Strip HTML tags + decode entities for a single-line location; empty → undefined. */
function cleanLocation(location?: string | null): string | undefined {
  if (!location) return undefined;
  const clean = htmlToInlineText(location);
  return clean ? clean : undefined;
}

/** Strip HTML tags + decode entities for a single-line title; empty → undefined. */
function cleanTitle(title?: string | null): string | undefined {
  if (!title) return undefined;
  const clean = htmlToInlineText(title);
  return clean ? clean : undefined;
}

/**
 * Convert a raw event description/notes to readable plain text — strips HTML tags
 * (`<b>`, `<br>`, `<p>`, `<a>`, …) and decodes entities while KEEPING line breaks,
 * so the expanded card view reads naturally. The one-row preview collapses these
 * newlines to spaces at render time. Empty → undefined.
 */
function cleanDescription(description?: string | null): string | undefined {
  if (!description) return undefined;
  const clean = htmlToPlainText(description);
  return clean ? clean : undefined;
}

/**
 * The distinct, sorted places (real locations only) across a set of meet-ups —
 * the options a place filter offers. Location-less meet-ups contribute nothing.
 */
export function locatedPlaces(meetups: readonly Pick<Meetup, 'location'>[]): string[] {
  const seen = new Set<string>();
  for (const m of meetups) {
    // Only real physical places become map places — placeholders (TBD, N/A, …)
    // and virtual locations (Zoom/URL/online/phone) are excluded.
    if (isGeocodableLocation(m.location)) seen.add(m.location as string);
  }
  return [...seen].sort((a, z) => a.localeCompare(z));
}

/**
 * The user's most-common real meet-up place: the location with the most meet-ups,
 * ties broken by the most recent meet-up (then deterministically by name). Skips
 * placeholder / non-location values (TBD, N/A, …). Returns the original (display)
 * place string, or `undefined` when no meet-up carries a real location. Used to
 * center the map's initial camera on where the user meets people most often.
 */
export function mostFrequentLocatedPlace(
  meetups: readonly Pick<Meetup, 'location' | 'when'>[],
): string | undefined {
  const stats = new Map<string, { place: string; count: number; latest: number }>();
  for (const m of meetups) {
    const location = m.location;
    if (!isGeocodableLocation(location)) continue;
    const key = normalizePlaceKey(location);
    if (!key) continue;
    const existing = stats.get(key);
    if (existing) {
      existing.count += 1;
      if (m.when > existing.latest) existing.latest = m.when;
    } else {
      stats.set(key, { place: location as string, count: 1, latest: m.when });
    }
  }

  let best: { place: string; count: number; latest: number } | undefined;
  for (const s of stats.values()) {
    if (
      !best ||
      s.count > best.count ||
      (s.count === best.count && s.latest > best.latest) ||
      (s.count === best.count && s.latest === best.latest && s.place.localeCompare(best.place) < 0)
    ) {
      best = s;
    }
  }
  return best?.place;
}

/**
 * Index of the meet-up to focus when a map pin for `place` is tapped: the MOST
 * RECENT meet-up at that place. `buildMeetups` returns meet-ups ascending by
 * `when`, so the latest match is the highest matching index. Comparison is
 * normalized (decode/case/whitespace via `normalizePlaceKey`) so a pin id lines
 * up with the meet-up's location regardless of formatting. Returns -1 when no
 * meet-up matches (or `place` is empty/placeholder), so callers can no-op.
 */
export function focusIndexForPlace(
  meetups: readonly Pick<Meetup, 'location'>[],
  place: string | null | undefined,
): number {
  const key = normalizePlaceKey(place);
  if (!key) return -1;
  for (let i = meetups.length - 1; i >= 0; i -= 1) {
    if (normalizePlaceKey(meetups[i].location) === key) return i;
  }
  return -1;
}

/** Stable local-calendar-day bucket for an epoch-ms timestamp. */
function dayBucket(occurredAt: number): string {
  const d = new Date(occurredAt);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

type Bucket = {
  when: number;
  location?: string;
  titles: Set<string>;
  descriptions: Set<string>;
  people: Map<string, MeetupPerson>;
};

/**
 * Group calendar touchpoints into chronologically-sorted meet-ups. Attendees of
 * the same event (same day + place) fold into one meet-up; a person seen twice
 * at the same place that day is listed once. Location-less rows group by day
 * alone and carry an undefined `location`. Never mutates its input.
 */
export function buildMeetups(touchpoints: readonly MeetupTouchpoint[]): Meetup[] {
  const buckets = new Map<string, Bucket>();

  for (const tp of touchpoints) {
    const location = cleanLocation(tp.location);
    const title = cleanTitle(tp.title);
    const description = cleanDescription(tp.description);
    const key = `${dayBucket(tp.occurredAt)}|${location ?? ''}`;
    const existing = buckets.get(key);
    if (existing) {
      if (tp.occurredAt < existing.when) existing.when = tp.occurredAt;
      existing.people.set(tp.person.id, tp.person);
      if (title) existing.titles.add(title);
      if (description) existing.descriptions.add(description);
    } else {
      buckets.set(key, {
        when: tp.occurredAt,
        location,
        titles: new Set(title ? [title] : []),
        descriptions: new Set(description ? [description] : []),
        people: new Map([[tp.person.id, tp.person]]),
      });
    }
  }

  return [...buckets.values()]
    .map((b) => ({
      when: b.when,
      location: b.location,
      titles: [...b.titles].sort((a, z) => a.localeCompare(z)),
      descriptions: [...b.descriptions].sort((a, z) => a.localeCompare(z)),
      people: [...b.people.values()].sort((a, z) => a.name.localeCompare(z.name)),
    }))
    .sort((a, z) => a.when - z.when);
}
