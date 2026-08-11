import type { CircleKey } from '@/constants/theme';
import type { Person } from '@/data/types';
import type { TextChannel } from '@/lib/text-client';

/**
 * PURE ordering/merge layer for the Today "unified inbox" stream (Phase 1,
 * read-only). This mirrors how `selectReconnectFeed` in `@/lib/rhythm` is a pure
 * selector: ALL of the stream's ordering, interleaving, and dedupe logic lives
 * here (no UI, no data fetching, no `Date.now()` unless a `now` is threaded in),
 * so the contract is unit-testable in isolation and the component
 * (`TodayStream`) is left to source the inputs and render the result.
 */

/**
 * One recent conversation, as surfaced to the stream. This is display-shaped
 * (not a `Person`) because a conversation is sourced from message/interaction
 * recency, which is rich on desktop and sparse on the phone — the component maps
 * whatever it has (people with a real last-contact anchor, and, on desktop, a
 * lazily-fetched last-message snippet) into this shape. Only `lastMessageAt`
 * drives ordering; `snippet`/`fromMe` are display-only and may be absent.
 */
export type StreamConversation = {
  personId: string;
  name: string;
  initials: string;
  /** ms timestamp of the most recent message/interaction — the recency sort key. */
  lastMessageAt: number;
  /** Last-message preview, when known (desktop). Absent ⇒ the row shows a fallback subtitle. */
  snippet?: string;
  /** True when the most recent message was sent by the user (for a "You: …" prefix). */
  fromMe?: boolean;
  /**
   * Display-only subtitle to show when no `snippet` is known — e.g. on the phone,
   * where conversation bodies aren't available (see the module header). Purely
   * presentational and never affects ordering.
   */
  fallbackSubtitle?: string;
  photoUri?: string;
  circle?: CircleKey;
  /**
   * The friend's phone (raw), threaded through so the inline quick-reply can resolve the target channel
   * and address a WhatsApp send — exactly as `person/[id].tsx` passes `phone` into `ConversationSection`.
   * Absent for a phone-less friend (the row then can't offer WhatsApp). Display/ordering never use it.
   */
  phone?: string;
  /**
   * The friend's saved per-friend text channel, feeding the quick-reply's target resolver
   * (`resolveTextChannelWithDefault`), mirroring the `preferredTextChannel` prop on `ConversationSection`.
   */
  preferredTextChannel?: TextChannel;
};

/**
 * One ordered item in the stream — a discriminated union. `birthday` and `nudge`
 * both carry a `Person` and render as reach-out cards (birthday wears the badge);
 * `conversation` carries a `StreamConversation`; `caughtUp` is the merged "all
 * caught up + ✦ Assistant" section shown as today's marker; `end` is the terminal
 * "that's everyone" card once the reconnect feed is exhausted.
 */
export type StreamItem =
  | { kind: 'birthday'; key: string; person: Person }
  | { kind: 'conversation'; key: string; conversation: StreamConversation }
  | { kind: 'nudge'; key: string; person: Person; reconnect?: boolean }
  | { kind: 'caughtUp'; key: string }
  | { kind: 'end'; key: string };

export type BuildTodayStreamInput = {
  /** Recent conversations (any order; this module sorts by `lastMessageAt`). */
  conversations: StreamConversation[];
  /** Today's due reach-out nudges (already selected by the caller). */
  nudges: Person[];
  /** People whose birthday is TODAY (already gated + capped by the caller). */
  birthdays: Person[];
  /** The reconnect-feed order (already selected/excluded by the caller). */
  reconnect: Person[];
};

export type BuildTodayStreamOptions = {
  /** Frozen "now" for recency windowing; defaults to `Date.now()`. */
  now?: number;
  /**
   * Drop conversations older than this many ms before `now`. Omitted ⇒ no window
   * (the caller may pre-filter). Ordering is unaffected — this only trims.
   */
  conversationWindowMs?: number;
  /** Max conversation rows to surface (most-recent first). Default 24. */
  maxConversations?: number;
  /** Max reconnect cards to surface after the caught-up marker. Default 12. */
  maxReconnect?: number;
  /**
   * Interleave one due nudge after every N conversations, so nudges are spread
   * through the recency stream rather than clustered. Default 3. Leftover nudges
   * (and all nudges when there are no conversations) trail the conversation run.
   */
  nudgeInterval?: number;
};

const DEFAULTS = {
  maxConversations: 24,
  maxReconnect: 12,
  nudgeInterval: 3,
} as const;

/**
 * Merge recent conversations, today's nudges, birthday people, and the reconnect
 * feed into a single ordered `StreamItem[]` for the vertical inbox.
 *
 * Order:
 *  1. BIRTHDAYS — date-critical, pinned to the top.
 *  2. BODY — recent conversations (newest first) with due nudges interleaved
 *     every `nudgeInterval` rows; leftover nudges trail the run.
 *  3. CAUGHT-UP — the merged "all caught up + ✦ Assistant" section, always
 *     present as today's marker between the live body and the reconnect feed.
 *  4. RECONNECT — reconnect-feed people (capped) as reach-out cards.
 *  5. END — the terminal card, but only once the whole reconnect feed fits within
 *     the cap (nothing more to page to).
 *
 * DEDUPE — a person is rendered AT MOST ONCE, by precedence
 * `birthday > nudge > conversation > reconnect`: a birthday-today person leads as
 * a birthday card (never also a nudge/conversation/reconnect); a due nudge wins
 * over a passive conversation row (the actionable reach-out is more valuable, and
 * a genuinely-due person isn't a "recent" conversation anyway); and anyone shown
 * as a conversation is dropped from the reconnect feed.
 */
export function buildTodayStream(
  input: BuildTodayStreamInput,
  options: BuildTodayStreamOptions = {},
): StreamItem[] {
  const now = options.now ?? Date.now();
  const maxConversations = options.maxConversations ?? DEFAULTS.maxConversations;
  const maxReconnect = options.maxReconnect ?? DEFAULTS.maxReconnect;
  const nudgeInterval = Math.max(1, options.nudgeInterval ?? DEFAULTS.nudgeInterval);

  const items: StreamItem[] = [];
  // Every person id already placed, so lower-precedence tiers skip duplicates.
  const claimed = new Set<string>();

  // 1. Birthdays lead (date-critical). Highest precedence.
  for (const person of input.birthdays) {
    if (claimed.has(person.id)) continue;
    claimed.add(person.id);
    items.push({ kind: 'birthday', key: `birthday-${person.id}`, person });
  }

  // Nudges outrank conversations, so claim them BEFORE building the conversation
  // run (a due nudge for someone shouldn't also appear as a conversation row).
  const nudges: Person[] = [];
  for (const person of input.nudges) {
    if (claimed.has(person.id)) continue;
    claimed.add(person.id);
    nudges.push(person);
  }

  // Conversations: drop already-claimed people, apply the optional recency
  // window, dedupe by person (keeping the most recent entry), sort newest-first,
  // cap.
  const byPerson = new Map<string, StreamConversation>();
  for (const conv of input.conversations) {
    if (claimed.has(conv.personId)) continue;
    if (
      options.conversationWindowMs !== undefined &&
      now - conv.lastMessageAt > options.conversationWindowMs
    ) {
      continue;
    }
    const existing = byPerson.get(conv.personId);
    if (!existing || conv.lastMessageAt > existing.lastMessageAt) {
      byPerson.set(conv.personId, conv);
    }
  }
  const conversations = [...byPerson.values()].sort(byRecency).slice(0, maxConversations);
  for (const conv of conversations) claimed.add(conv.personId);

  // 2. Body: conversations (newest first) with nudges interleaved.
  let nudgeCursor = 0;
  conversations.forEach((conv, i) => {
    items.push({ kind: 'conversation', key: `conversation-${conv.personId}`, conversation: conv });
    if ((i + 1) % nudgeInterval === 0 && nudgeCursor < nudges.length) {
      const person = nudges[nudgeCursor++]!;
      items.push({ kind: 'nudge', key: `nudge-${person.id}`, person });
    }
  });
  // Any nudges not yet interleaved (incl. all of them when there are no
  // conversations) trail the conversation run, before the caught-up marker.
  for (; nudgeCursor < nudges.length; nudgeCursor++) {
    const person = nudges[nudgeCursor]!;
    items.push({ kind: 'nudge', key: `nudge-${person.id}`, person });
  }

  // 3. Caught-up / ✦ Assistant marker — always present as today's divider.
  items.push({ kind: 'caughtUp', key: 'caught-up' });

  // 4. Reconnect feed (capped) as reach-out cards, minus anyone already shown.
  const reconnect = input.reconnect.filter((person) => !claimed.has(person.id));
  for (const person of reconnect.slice(0, maxReconnect)) {
    claimed.add(person.id);
    items.push({ kind: 'nudge', key: `nudge-${person.id}`, person, reconnect: true });
  }

  // 5. End marker only when the whole reconnect feed fit within the cap — i.e.
  // there is genuinely nothing more to reveal.
  if (reconnect.length <= maxReconnect) {
    items.push({ kind: 'end', key: 'all-done' });
  }

  return items;
}

/** Newest first, with a stable id tiebreak so equal timestamps never reorder. */
function byRecency(a: StreamConversation, b: StreamConversation): number {
  if (b.lastMessageAt !== a.lastMessageAt) return b.lastMessageAt - a.lastMessageAt;
  return a.personId < b.personId ? -1 : a.personId > b.personId ? 1 : 0;
}
