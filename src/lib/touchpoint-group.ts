import type { Person, Touchpoint } from '@/data/types';
import { buildImessageUrl } from '@/lib/imessage';
import { isLinkedinTouchpoint, linkedinProfileHref } from '@/lib/linkedin';
import { buildWhatsAppUrl, whatsappDigits } from '@/lib/text-client';

/**
 * The "Recent touchpoints" list groups a friend's interactions by DAY and, within a day, collapses a
 * run of same-kind interactions ("Texted" ×11) into ONE summarized, tappable row. These pure helpers
 * do the grouping, the day-header wording, and the per-row deep link so the screen stays a thin
 * renderer and the whole transform is unit-testable in isolation (mirrors `sharedCirclePills` /
 * `touchpointToggleLabel`, which likewise live outside the component body).
 *
 * We bucket by each touchpoint's `whenLabel` — the app's own canonical relative label
 * (`formatRelative`, calendar-day precise for the recent items that cause the repetition) — so the
 * grouping needs no extra stored field and its day boundaries always agree with the rest of the app's
 * "Nd ago" wording. Older items collapse to their coarser week/month bucket, which is exactly the
 * behaviour we want (they were never the wall-of-identical-rows problem).
 */

/** One collapsed run of same-kind touchpoints within a day. */
export type TouchpointKindGroup = {
  /** React key: `<dayKey>:<kind>`. */
  key: string;
  kind: Touchpoint['kind'];
  /** How many touchpoints of this kind fell on this day (drives the "· 11 messages" summary). */
  count: number;
  /** The newest touchpoint in the run (input is newest-first) — carries detail/source/channel for
   *  the row's badge + the deep-link target. */
  sample: Touchpoint;
};

/** All of a day's touchpoints, grouped by kind, under a single relative-day header. */
export type TouchpointDayGroup = {
  /** The `whenLabel` bucket (stable React key). */
  key: string;
  /** Prettified header, e.g. "Today" / "Yesterday" / "2 days ago" / "3 weeks ago". */
  label: string;
  groups: TouchpointKindGroup[];
};

/**
 * PURE: expand a compact `whenLabel` ("today" / "yesterday" / "2d ago" / "3w ago" / "5mo ago" /
 * "1y ago") into a Title-cased day header consistent with the app's relative-time wording
 * (`src/lib/format.ts`): "Today", "Yesterday", "2 days ago", "3 weeks ago", …. An unrecognized value
 * is just capitalized so a future label form still reads sensibly rather than breaking.
 */
export function touchpointGroupHeader(whenLabel: string): string {
  const w = (whenLabel ?? '').trim();
  if (!w) return '';
  if (w === 'today') return 'Today';
  if (w === 'yesterday') return 'Yesterday';
  const m = /^(\d+)(d|w|mo|y) ago$/.exec(w);
  if (m) {
    const n = Number(m[1]);
    const unit = m[2] === 'd' ? 'day' : m[2] === 'w' ? 'week' : m[2] === 'mo' ? 'month' : 'year';
    return `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  }
  return w.charAt(0).toUpperCase() + w.slice(1);
}

/** PURE: the singular/plural noun a collapsed count uses for a given kind ("11 messages"). */
export function touchpointCountNoun(kind: Touchpoint['kind']): { one: string; many: string } {
  switch (kind) {
    case 'Texted':
    case 'Messaged':
      return { one: 'message', many: 'messages' };
    case 'Phone call':
      return { one: 'call', many: 'calls' };
    case 'Email':
      return { one: 'email', many: 'emails' };
    case 'Voice note':
      return { one: 'voice note', many: 'voice notes' };
    case 'Met up':
      return { one: 'meetup', many: 'meetups' };
    default:
      return { one: 'touchpoint', many: 'touchpoints' };
  }
}

/** PURE: the "· 11 messages" summary text for a collapsed multi-touchpoint run. */
export function touchpointCountLabel(kind: Touchpoint['kind'], count: number): string {
  const noun = touchpointCountNoun(kind);
  return `${count} ${count === 1 ? noun.one : noun.many}`;
}

/**
 * PURE: fold a newest-first touchpoint list into day groups, collapsing each same-kind run within a
 * day. Days keep their newest-first input order; within a day, kinds keep first-seen order. The
 * `sample` is the newest touchpoint of each kind-run (its detail/source/channel drive the row).
 */
export function groupTouchpointsByDay(
  touchpoints: readonly Touchpoint[],
): TouchpointDayGroup[] {
  const days: TouchpointDayGroup[] = [];
  const dayByKey = new Map<string, TouchpointDayGroup>();
  for (const t of touchpoints) {
    const dayKey = t.whenLabel ?? '';
    let day = dayByKey.get(dayKey);
    if (!day) {
      day = { key: dayKey, label: touchpointGroupHeader(dayKey), groups: [] };
      dayByKey.set(dayKey, day);
      days.push(day);
    }
    const existing = day.groups.find((g) => g.kind === t.kind);
    if (existing) existing.count += 1;
    else day.groups.push({ key: `${dayKey}:${t.kind}`, kind: t.kind, count: 1, sample: t });
  }
  return days;
}

/** A resolved deep link for a touchpoint row: where to open + its accessible action phrase. */
export type TouchpointDeepLink = { url: string; label: string };

/** The person fields a touchpoint deep link needs to address the right conversation. */
export type TouchpointDeepLinkPerson = Pick<Person, 'phone' | 'email' | 'linkedinUrl'> & {
  /** A reachable email that lives off the person row (first contact-point email), when the primary is unset. */
  fallbackEmail?: string;
};

/**
 * PURE: the deep link a touchpoint row opens, or `null` when the kind isn't openable (a meet-up,
 * a neutral Skip/Imported anchor). Honest about platform limits — Messages/Mail expose no public
 * deep link to a specific message or timestamp, so we open the CONVERSATION as close as the OS allows:
 *
 *  - LinkedIn message → the friend's LinkedIn profile (`linkedinProfileHref`).
 *  - Email            → `mailto:<addr>` (opens Mail; composes to them — no thread-open scheme exists).
 *  - Texted / Phone call / Voice note / Messaged → the person's Messages conversation via their
 *    handle: `imessage:<handle>` on the desktop shell (the preload forwards it to macOS Messages,
 *    matching the ConversationSection 1:1 row) and `sms:<handle>` on mobile (iOS opens Messages to
 *    that handle; it can't scroll to a past message). A WhatsApp-channel touchpoint with phone digits
 *    opens `whatsapp://send?phone=…` instead.
 *
 * `isDesktop` is the caller's `isDesktopShell()` reading (kept as a param so this stays pure/testable).
 */
export function touchpointDeepLink(
  sample: Touchpoint,
  person: TouchpointDeepLinkPerson,
  { isDesktop }: { isDesktop: boolean },
): TouchpointDeepLink | null {
  if (isLinkedinTouchpoint(sample)) {
    const href = linkedinProfileHref(person.linkedinUrl);
    return href ? { url: href, label: 'Open LinkedIn profile' } : null;
  }

  const email = (person.email ?? person.fallbackEmail ?? '').trim();
  if (sample.kind === 'Email' || sample.channel === 'email') {
    return email ? { url: `mailto:${email}`, label: 'Open in Mail' } : null;
  }

  if (
    sample.kind === 'Texted' ||
    sample.kind === 'Phone call' ||
    sample.kind === 'Voice note' ||
    sample.kind === 'Messaged'
  ) {
    const phone = (person.phone ?? '').trim();
    const handle = phone || email;
    if (!handle) return null;
    if (sample.channel === 'whatsapp') {
      const target = phone || handle;
      if (whatsappDigits(target)) {
        return { url: buildWhatsAppUrl(target), label: 'Open conversation in WhatsApp' };
      }
      // No usable phone digits → fall through to Messages, which addresses an email identity too.
    }
    const url = isDesktop ? buildImessageUrl(handle) : `sms:${handle}`;
    return { url, label: 'Open conversation in Messages' };
  }

  // Met up (calendar/manual), Skipped, Imported: no conversation to open.
  return null;
}
