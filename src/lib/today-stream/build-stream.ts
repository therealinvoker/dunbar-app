import type { CircleKey } from '@/constants/theme';
import type { Person } from '@/data/types';
import type { TextChannel } from '@/lib/text-client';

/**
 * PURE ordering/merge layer for the Today "unified inbox" stream (Phase 1,
 * read-only). This mirrors how `selectReconnectFeed` in `@/lib/rhythm` is a pure
 * selector: ALL of the stream's partitioning, ordering, and dedupe logic lives
 * here (no UI, no data fetching, no `Date.now()` unless a `now` is threaded in),
 * so the contract is unit-testable in isolation and the component
 * (`TodayStream`) is left to source the inputs and render the result.
 *
 * The order the selector produces is: a TODAY REMINDERS block pinned to the TOP
 * (birthdays, then due nudges, then recently-updated friends) → all recent
 * conversations (newest first, a single tier) → the caught-up marker → the
 * reconnect feed → the end marker. See {@link buildTodayStream} for the full
 * contract and dedupe precedence.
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
  /** True ⇒ genuinely unread (inbound + `is_read = 0`), driving the blue dot and the unread count. */
  unread?: boolean;
  /**
   * True ⇒ the user PINNED this conversation. Pinned rows sort ABOVE all others in the conversation
   * tier (see {@link byRecency}) and bypass the recency window so a pin genuinely keeps the row up top.
   * Set locally by the inbox (macOS/WhatsApp can't store it); never affects dedupe.
   */
  pinned?: boolean;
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
  /**
   * The medium the friend's most recent message actually arrived on (desktop live read). Feeds the same
   * resolver as `lastMedium`, one rank BELOW an explicit per-friend choice, so a reply defaults to the
   * app the conversation is happening in rather than to the global default. Never affects ordering.
   */
  lastTextMedium?: TextChannel;
  /**
   * True ⇒ this thread's handle is NOT a saved contact (an unknown number, shortcode, or business the
   * inbox mirrors from Messages). Such a row has no `Person` behind it, so `personId` is a synthetic
   * key (see `unsavedConversationId`), the row shows the formatted handle as its title, and the detail
   * pane offers "Add contact" instead of "View profile". Ordering treats it exactly like any other
   * conversation — recency is recency.
   */
  unsaved?: boolean;
  /** The raw handle (phone or email) an `unsaved` thread belongs to — what "Add contact" files it under. */
  handle?: string;
  /**
   * For an `unsaved` thread nothing could name, a name the counterpart introduced THEMSELVES in the
   * thread (e.g. a trailing "-Dan Levitan" sign-off), detected by the desktop reader. When present the
   * inbox SUGGESTS adding them under it: the row titles with this name and the pane's "Add contact"
   * files under it. A SUGGESTION only — never auto-filed; the user Accepts (Add contact) or Dismisses.
   * Cleared locally once dismissed. Null/absent ⇒ no suggestion (a bare number).
   */
  suggestedName?: string | null;
  /**
   * True ⇒ this row is a GROUP thread (Messages or WhatsApp), not a 1:1. Like `unsaved`, it has no
   * `Person` behind it, so `personId` is a synthetic key (see {@link groupConversationId}) and the row
   * renders read-only: a group avatar, the group name, an unread dot, and its source — no reply/profile,
   * because a group has no single addressable contact. Ordering treats it as any other conversation.
   */
  group?: boolean;
  /** Which app a `group` row lives in — drives its source tag. */
  groupChannel?: TextChannel;
  /** People in a `group` (iMessage only; 0/absent when unknown), for the row's subtitle. */
  participantCount?: number;
  /** iMessage GROUP only: the chat.db chat ROWID the in-app reader loads the thread by. */
  groupChatId?: number;
  /** WhatsApp GROUP only: the session JID the in-app reader loads the thread by. */
  groupJid?: string;
};

/** Prefix marking a {@link StreamConversation.personId} as a synthetic GROUP id (not a person). */
const GROUP_ID_PREFIX = 'group:';

/**
 * The synthetic, stable `personId` for a group thread's row. Namespaced (per channel + group id) so it
 * can never collide with a real person or an unsaved handle, keeping the selector's dedupe and React
 * keys intact.
 */
export function groupConversationId(channel: string, id: string): string {
  return `${GROUP_ID_PREFIX}${channel}:${id}`;
}

/** True when an id came from {@link groupConversationId} (a group row, no `Person` behind it). */
export function isGroupConversationId(id: string): boolean {
  return id.startsWith(GROUP_ID_PREFIX);
}

/** Prefix marking a {@link StreamConversation.personId} as synthetic (an unsaved handle, not a person). */
const UNSAVED_ID_PREFIX = 'unsaved:';

/**
 * The synthetic, stable `personId` for an unsaved thread's row. Namespaced so it can never collide with
 * a real person id, which keeps the selector's dedupe/`claimed` bookkeeping and React keys working
 * unchanged — an unsaved row simply never matches a birthday/nudge/reconnect person.
 */
export function unsavedConversationId(handle: string): string {
  return `${UNSAVED_ID_PREFIX}${handle}`;
}

/** True when an id came from {@link unsavedConversationId} (no `Person` row exists behind it). */
export function isUnsavedConversationId(id: string): boolean {
  return id.startsWith(UNSAVED_ID_PREFIX);
}

/**
 * One ordered item in the stream — a discriminated union. `birthday` and `nudge`
 * both carry a `Person` and render as reach-out cards (birthday wears the badge);
 * `conversation` carries a `StreamConversation`; `caughtUp` is the merged "all
 * caught up + ✦ Assistant" section shown as today's marker; `end` is the terminal
 * "that's everyone" card once the reconnect feed is exhausted.
 */
export type StreamItem =
  | { kind: 'birthday'; key: string; person: Person }
  | { kind: 'updated'; key: string; person: Person }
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
  /**
   * People whose info was updated within the recency window (already selected +
   * capped + ranked most-recent-first by the caller) — the "Recently updated"
   * reminder tier. Optional (defaults to none) so existing callers/tests are
   * unaffected.
   */
  recentlyUpdated?: Person[];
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
  /**
   * The recency cutoff (ms) that splits the conversation tier at the caught-up divider: a thread with
   * `lastMessageAt >= recentSinceMs` (and any PINNED thread) sits ABOVE the divider as the live inbox;
   * older threads fall BELOW it, interleaved with the reconnect feed. Defaults to the START OF
   * YESTERDAY relative to `now` (so today's + yesterday's threads are the "recent" inbox).
   */
  recentSinceMs?: number;
  /**
   * Max conversation rows to surface across BOTH sides of the divider, newest first. Default 100. Pinned
   * + recent threads render first and always fit; older threads fill whatever budget remains, and the
   * caller grows this (lazy-load) to page further back through history.
   */
  maxConversations?: number;
  /** Max reconnect cards to interleave into the history below the caught-up marker. Default 12. */
  maxReconnect?: number;
};

const DAY_MS = 24 * 60 * 60 * 1000;

const DEFAULTS = {
  maxConversations: 100,
  maxReconnect: 12,
} as const;

/**
 * Merge recent conversations, today's nudges, birthday people, and the reconnect
 * feed into a single ordered `StreamItem[]` for the vertical inbox.
 *
 * Order:
 *  1. TODAY REMINDERS — a single contiguous block pinned to the TOP of the inbox:
 *     BIRTHDAYS (first), then due NUDGES, then RECENTLY-UPDATED friends. These lead
 *     so today's date-critical and actionable reach-outs — and the fresh "they just
 *     updated their info" signal — are the first thing the user sees.
 *  2. RECENT CONVERSATIONS — pinned threads, then threads since `recentSinceMs`
 *     (default: start of yesterday), newest first. This is the live inbox above
 *     the divider.
 *  3. CAUGHT-UP — the merged "all caught up + ✦ Assistant" section, always present
 *     as today's marker between the live inbox and the history below.
 *  4. HISTORY — OLDER conversations (newest first) interspersed with the reconnect
 *     feed at a fixed cadence (a suggestion leads, then a few threads, repeating),
 *     so "It's been a while" reach-outs stay visible near the top instead of
 *     sinking beneath every older message. Capped by `maxConversations` (grown by
 *     the caller to lazy-load further back) and `maxReconnect`.
 *  5. END — the terminal card, but only once the whole history (older threads AND
 *     reconnect) is shown (nothing more to lazy-load).
 *
 * DEDUPE — a person is rendered AT MOST ONCE, by precedence
 * `birthday > nudge > updated > conversation > reconnect`: a birthday-today person leads the
 * reminders block as a birthday card (never also a nudge/conversation/reconnect);
 * a due nudge wins over any conversation row (the actionable reach-out is more
 * valuable, and a genuinely-due person isn't a "recent" conversation anyway), so
 * it stays in the reminders block rather than appearing as a conversation; and
 * anyone shown as a conversation is dropped from the reconnect feed.
 *
 * TODAY-ACTIVITY EXCEPTION — today's message activity "handles" a reminder, so the
 * person falls through to the conversation tier instead. A BIRTHDAY clears only when
 * YOU sent the latest message today (you've wished them); a NUDGE/reconnect clears on
 * ANY message today, in or out, because "it's been a while" is false once you've
 * exchanged messages today regardless of who wrote last.
 */
export function buildTodayStream(
  input: BuildTodayStreamInput,
  options: BuildTodayStreamOptions = {},
): StreamItem[] {
  const now = options.now ?? Date.now();
  const maxConversations = options.maxConversations ?? DEFAULTS.maxConversations;
  const maxReconnect = options.maxReconnect ?? DEFAULTS.maxReconnect;
  // Default the recent/older cutoff to the start of yesterday, so today's + yesterday's threads are the
  // "recent" inbox above the divider and everything older drops into the history below it.
  const startOfTodayForSplit = new Date(now).setHours(0, 0, 0, 0);
  const recentSince = options.recentSinceMs ?? startOfTodayForSplit - DAY_MS;

  const items: StreamItem[] = [];
  // Every person id already placed, so lower-precedence tiers skip duplicates.
  const claimed = new Set<string>();

  // Reminders (birthday / nudge) are "reach out today" to-dos, and today's message activity handles
  // them — the freshest signal we have (live chat.db recency on desktop, more current than the
  // imported `lastContactAt`). Two thresholds, deliberately different:
  //   • reachedToday — YOU sent the latest message today (outbound). Clears a BIRTHDAY: you've wished
  //     them, so drop the reminder and show the thread.
  //   • activeToday  — ANY message today, in or out. Clears a NUDGE / reconnect: "it's been a while"
  //     is simply false if you two exchanged messages today, regardless of who wrote last (this is the
  //     "I messaged Paul today but he still shows 'It's been a while'" fix). A birthday is NOT cleared
  //     by an inbound-only message — you should still be reminded to wish them.
  // A cleared reminder isn't claimed here, so the person falls through to the conversation tier and
  // shows as their thread (with the unread dot when their latest inbound is unread).
  const startOfToday = new Date(now).setHours(0, 0, 0, 0);
  const reachedToday = new Set<string>();
  const activeToday = new Set<string>();
  for (const conv of input.conversations) {
    if (conv.lastMessageAt >= startOfToday) {
      activeToday.add(conv.personId);
      if (conv.fromMe === true) reachedToday.add(conv.personId);
    }
  }

  // 1. Today reminders block, pinned to the TOP. Birthdays are highest precedence:
  // claim them FIRST so a birthday-today person never also appears as a nudge or a
  // conversation row — UNLESS already reached today (then it becomes a conversation).
  for (const person of input.birthdays) {
    if (claimed.has(person.id)) continue;
    if (reachedToday.has(person.id)) continue;
    claimed.add(person.id);
    items.push({ kind: 'birthday', key: `birthday-${person.id}`, person });
  }
  // Nudges follow the birthdays (still above conversations): a due nudge outranks
  // any conversation row, so claim it here so the same person can't reappear below —
  // unless there's been ANY message today (then it's a live conversation, not a nudge).
  for (const person of input.nudges) {
    if (claimed.has(person.id)) continue;
    if (activeToday.has(person.id)) continue;
    claimed.add(person.id);
    items.push({ kind: 'nudge', key: `nudge-${person.id}`, person });
  }
  // Recently-updated friends close the reminders block (still pinned above conversations). Lower
  // precedence than birthday/nudge, so a person who's ALSO one of those shows there instead. Like a
  // nudge, a thread active TODAY supersedes the (now-stale) "updated their info" note — the live
  // conversation wins — so it only claims otherwise-quiet people and never buries an active chat.
  for (const person of input.recentlyUpdated ?? []) {
    if (claimed.has(person.id)) continue;
    if (activeToday.has(person.id)) continue;
    claimed.add(person.id);
    items.push({ kind: 'updated', key: `updated-${person.id}`, person });
  }

  // Conversations: drop already-claimed people, apply the optional recency window,
  // dedupe by person (keeping the most recent entry).
  const byPerson = new Map<string, StreamConversation>();
  for (const conv of input.conversations) {
    if (claimed.has(conv.personId)) continue;
    // A PINNED conversation bypasses the recency window — pinning is an explicit "keep this visible",
    // so it shouldn't age out of the inbox the way an unpinned thread does.
    if (
      !conv.pinned &&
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

  // Split at the divider: pinned threads (any age) + threads since `recentSince` sit ABOVE as the live
  // inbox; older threads drop BELOW into the history. `byRecency` already sorts pinned-first then
  // newest-first, so each side stays correctly ordered.
  const sorted = [...byPerson.values()].sort(byRecency);
  const above: StreamConversation[] = [];
  const older: StreamConversation[] = [];
  for (const conv of sorted) {
    if (conv.pinned || conv.lastMessageAt >= recentSince) above.push(conv);
    else older.push(conv);
  }

  // The page budget caps how many CONVERSATIONS render across both sides. Pinned + recent render first
  // and always fit; older threads take whatever budget is left (the caller grows it to lazy-load more).
  const aboveShown = above.slice(0, maxConversations);
  const olderBudget = Math.max(0, maxConversations - aboveShown.length);
  const olderShown = older.slice(0, olderBudget);

  // 2. ABOVE the divider: pinned + recent, newest first.
  for (const conv of aboveShown) {
    claimed.add(conv.personId);
    items.push({ kind: 'conversation', key: `conversation-${conv.personId}`, conversation: conv });
  }

  // 3. Caught-up / ✦ Assistant marker — always present as the divider.
  items.push({ kind: 'caughtUp', key: 'caught-up' });

  // 4. BELOW the divider: older threads INTERLEAVED with the reconnect feed. Claim the older threads
  // first so a reconnect person already shown as a thread is dropped from the feed.
  for (const conv of olderShown) claimed.add(conv.personId);
  const reconnectEligible = input.reconnect.filter((person) => !claimed.has(person.id));
  const reconnectShown = reconnectEligible.slice(0, maxReconnect);
  for (const entry of interleaveHistory(olderShown, reconnectShown)) {
    if (entry.kind === 'conversation') {
      items.push({
        kind: 'conversation',
        key: `conversation-${entry.conversation.personId}`,
        conversation: entry.conversation,
      });
    } else {
      claimed.add(entry.person.id);
      items.push({ kind: 'nudge', key: `nudge-${entry.person.id}`, person: entry.person, reconnect: true });
    }
  }

  // 5. End marker only when the whole history is shown — no older threads trimmed by the page budget
  // and no reconnect people trimmed by the cap — i.e. there is genuinely nothing more to lazy-load.
  const olderComplete = olderShown.length === older.length;
  const reconnectComplete = reconnectShown.length === reconnectEligible.length;
  if (olderComplete && reconnectComplete) {
    items.push({ kind: 'end', key: 'all-done' });
  }

  return items;
}

/** One row of the history feed below the divider — an older thread or a reconnect suggestion. */
type HistoryEntry =
  | { kind: 'conversation'; conversation: StreamConversation }
  | { kind: 'reconnect'; person: Person };

/** How many older threads sit between each interspersed reconnect suggestion. */
const RECONNECT_INTERVAL = 3;

/**
 * Interleave older threads (kept in their newest-first order) with reconnect people (kept in the
 * caller's priority order) by CADENCE, not recency: lead with a reconnect suggestion — matching the
 * "Below are a few friends worth reconnecting with" copy — then `RECONNECT_INTERVAL` older threads,
 * and repeat. Interspersing this way keeps the suggestions VISIBLE near the top of the history instead
 * of sinking to the bottom (reconnect people are, by definition, old contacts, so sorting the merged
 * list by recency would bury every suggestion beneath all the older messages).
 */
function interleaveHistory(convos: StreamConversation[], people: Person[]): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  let ci = 0;
  let pi = 0;
  while (ci < convos.length || pi < people.length) {
    if (pi < people.length) {
      out.push({ kind: 'reconnect', person: people[pi] });
      pi += 1;
    }
    for (let k = 0; k < RECONNECT_INTERVAL && ci < convos.length; k += 1) {
      out.push({ kind: 'conversation', conversation: convos[ci] });
      ci += 1;
    }
  }
  return out;
}

/** Pinned first, then newest first, with a stable id tiebreak so equal timestamps never reorder. */
function byRecency(a: StreamConversation, b: StreamConversation): number {
  if (!!b.pinned !== !!a.pinned) return a.pinned ? -1 : 1;
  if (b.lastMessageAt !== a.lastMessageAt) return b.lastMessageAt - a.lastMessageAt;
  return a.personId < b.personId ? -1 : a.personId > b.personId ? 1 : 0;
}
