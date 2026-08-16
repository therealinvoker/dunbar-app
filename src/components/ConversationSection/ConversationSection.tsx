import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import {
  Image,
  type LayoutChangeEvent,
  Linking,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type TextInputKeyPressEventData,
  View,
} from 'react-native';

import { BrandLogo } from '@/components/BrandLogo';
import { Body, Eyebrow, Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { addTouchpoint, setPreferredTextChannel } from '@/data/repository';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import {
  type DesktopMessageResult,
  openDesktopTextComposer,
  sendDesktopMessage,
} from '@/lib/desktop-text';
import { calendarDaysBetween, initialsFromName } from '@/lib/format';
import { buildImessageUrl } from '@/lib/imessage';
import {
  getThread as defaultGetThread,
  isMessagesThreadAvailable,
  type MessagesThreadParams,
  type MessagesThreadResult,
  type ThreadItem,
} from '@/lib/messages-bridge';
import {
  buildWhatsAppUrl,
  getDefaultTextChannelSync,
  openText,
  resolveTextChannelWithDefault,
  type TextChannel,
  whatsappDigits,
} from '@/lib/text-client';

// Brand accent colors for the tiny per-row source badges. WhatsApp green + a Messages blue; the mark
// itself is tinted white via BrandLogo so both read crisply in light and dark.
const SOURCE_COLOR = { messages: '#0A84FF', whatsapp: '#25D366' } as const;

/** DOM id set on the conversation ScrollView (web) so the themed-scrollbar CSS can target it. */
export const CONVERSATION_SCROLL_ID = 'dunbar-conversation-scroll';

/**
 * The URL that opens a message's SOURCE APP (no specific thread). Used as the reliable fallback: the
 * only per-row identifier we carry is `chatId`, which is each source's INTERNAL row id — the chat.db
 * chat ROWID for Messages and the Core Data `Z_PK` for WhatsApp — neither of which is a usable public
 * deep-link identifier. Public deep-links to a specific GROUP thread are also unreliable (Messages
 * exposes no group URL scheme; a WhatsApp group link needs an invite code we don't have), so GROUP
 * rows just open the app and let the user pick the thread up there. A 1:1 row, in contrast, CAN
 * deep-link to the exact conversation via the person's handle — see {@link conversationDeepLinkUrl}.
 * On desktop web these schemes are dispatched via react-native-web's `Linking` → `window.open`, which
 * the Electron preload forwards over `dunbar-open-external` → `shell.openExternal` (both `imessage:`
 * and `whatsapp:` are allowlisted there).
 */
export function sourceAppUrl(source: ThreadItem['source']): string {
  return source === 'whatsapp' ? 'whatsapp://' : 'imessage://';
}

/**
 * PURE: the URL that deep-links a 1:1 row straight to that PERSON's conversation, using the `handle`
 * (phone/email) the section already receives — something a group row can't do (no public group id).
 *  - Messages → `imessage:<handle>`: opens the exact Messages conversation for that handle (phone OR
 *    email; iMessage addresses both). `imessage:` is allowlisted in the desktop preload.
 *  - WhatsApp → `whatsapp://send?phone=<digits>` (via {@link buildWhatsAppUrl}), but only when the
 *    handle yields phone digits — WhatsApp keys chats on the number, so an email handle can't address
 *    a WhatsApp chat.
 * Returns null when we have nothing usable (blank handle, or a non-phone handle for WhatsApp); the
 * caller then falls back to {@link sourceAppUrl} (open the app).
 */
export function conversationDeepLinkUrl(
  source: ThreadItem['source'],
  handle: string | undefined,
): string | null {
  const h = typeof handle === 'string' ? handle.trim() : '';
  if (!h) return null;
  if (source === 'whatsapp') {
    return whatsappDigits(h) ? buildWhatsAppUrl(h) : null;
  }
  return buildImessageUrl(h);
}

/** Deep-link context handed down from a clicked message-search hit, to "zero in" on that thread. */
export type ConversationFocus = {
  /** The clicked chat.db chat ROWID (the exact thread to show). */
  chatId?: number;
  /** The clicked message ROWID (highlight + scroll target). */
  messageRowId?: number;
  /** The clicked message's mac-seconds (seeds the scan so it + its history load). */
  macSeconds?: number;
};

type ConversationSectionProps = {
  /** The person whose conversation to load. */
  personId: string;
  /** Display name — used only for the accessible section label. */
  personName: string;
  /** A handle (phone/email) fallback for resolving the thread when the person isn't in the app DB. */
  handle?: string;
  /** Deep-link context from a clicked search hit; absent for a normal card open. */
  focus?: ConversationFocus;
  /** Injectable fetcher (defaults to the real desktop bridge). Tests pass a fake. */
  fetchThread?: (params: MessagesThreadParams) => Promise<MessagesThreadResult>;
  /**
   * The person's phone (raw), used by the compose bar to (a) resolve the target text channel and
   * (b) address a WhatsApp send (`whatsappDigits`). Absent for a phone-less friend — the compose bar
   * then only offers Messages (via `handle`). Kept separate from `handle` (which may be an email).
   */
  phone?: string;
  /** The person's saved per-friend text channel, feeding the compose bar's target resolver. */
  preferredTextChannel?: TextChannel;
  /**
   * Injectable DIRECT-send (macOS Messages background send). Defaults to the real desktop bridge;
   * tests pass a fake so no OS hand-off happens. `ok:true` = sent directly.
   */
  sendMessage?: (handle: string, body: string) => Promise<DesktopMessageResult>;
  /**
   * Injectable Messages PRE-FILL fallback (copies the body + opens the conversation to paste-and-send).
   * Defaults to the real `openDesktopTextComposer`; used when direct send is denied/unsupported.
   */
  openComposer?: (handle: string, body: string) => Promise<boolean>;
  /**
   * Injectable WhatsApp PRE-FILL launcher (opens `whatsapp://send?phone=…&text=…`). Defaults to the
   * real `text-client` opener (with its `wa.me` fallback). WhatsApp has no background send.
   */
  openWhatsApp?: (phone: string, body: string) => Promise<boolean>;
  /** Injectable touchpoint logger — called only on a real send/launch. Defaults to the repository. */
  logTouchpoint?: (personId: string, channel: 'text') => void;
  /** Injectable per-friend channel persist (from the compose toggle). Defaults to the repository. */
  setChannel?: (personId: string, channel: TextChannel) => void;
};

/** A day-separator label, e.g. "Today", "Yesterday", "March 14", "March 14, 2024". PURE. */
export function dayHeaderLabel(iso: string, now: number = Date.now()): string {
  const d = new Date(iso);
  const t = d.getTime();
  if (Number.isNaN(t)) return '';
  const days = calendarDaysBetween(t, now);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const sameYear = new Date(now).getFullYear() === d.getFullYear();
  return d.toLocaleDateString(
    undefined,
    sameYear ? { month: 'long', day: 'numeric' } : { year: 'numeric', month: 'long', day: 'numeric' },
  );
}

/** A short time-of-day label for a message, e.g. "9:41 AM". PURE. */
export function formatMessageTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/** One run of a message body: plain prose, or a URL to render as a clickable link. */
export type MessageTextPart = {
  /** The text to DISPLAY for this run (for a link, the URL as the sender wrote it). */
  text: string;
  /** Present only on a link run: the absolute URL to open externally. */
  url?: string;
};

// A URL inside message prose: an explicit http(s) scheme, or a bare `www.` host (which Messages
// linkifies too). The character class stops at whitespace and at the few characters that would mean we
// mis-read the surrounding markup. Trailing sentence punctuation is trimmed AFTER the match, not here,
// because `.` and `)` are perfectly legal mid-URL.
const MESSAGE_URL_RE = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;

// Punctuation at the very end of a match that almost certainly closes the SENTENCE, not the URL.
const TRAILING_PUNCT_RE = /[.,;:!?…"'’”]+$/u;

/**
 * PURE: drop the sentence punctuation a URL match greedily swallowed, so "see https://x.com/a." links
 * `https://x.com/a` and leaves the full stop as prose. A closing `)` is kept only when the URL itself
 * opened one (e.g. a Wikipedia `..._(disambiguation)` link); otherwise it closes a parenthetical the
 * sender wrote around the link.
 */
function trimUrlTail(raw: string): string {
  let url = raw.replace(TRAILING_PUNCT_RE, '');
  while (url.endsWith(')') && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) {
    url = url.slice(0, -1);
  }
  return url.replace(TRAILING_PUNCT_RE, '');
}

/**
 * PURE: split a message body into alternating prose and URL runs, so the bubble can render its links
 * as real clickable links instead of inert text. A body with no URL yields exactly ONE plain run, so
 * the overwhelmingly common case renders precisely as it did before.
 *
 * A bare `www.` host is displayed as typed but opened over `https://`. Returns `[]` for empty input.
 */
export function linkifyParts(text: string): MessageTextPart[] {
  if (typeof text !== 'string' || !text) return [];
  const parts: MessageTextPart[] = [];
  // A fresh regex per call: sharing the /g literal would carry `lastIndex` across messages.
  const re = new RegExp(MESSAGE_URL_RE.source, 'gi');
  let last = 0;
  let match: RegExpExecArray | null = re.exec(text);
  while (match !== null) {
    const display = trimUrlTail(match[0]);
    if (display) {
      if (match.index > last) parts.push({ text: text.slice(last, match.index) });
      parts.push({
        text: display,
        url: /^www\./i.test(display) ? `https://${display}` : display,
      });
      last = match.index + display.length;
      re.lastIndex = last; // re-scan any punctuation we trimmed back off as prose
    }
    match = re.exec(text);
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts.length > 0 ? parts : [{ text }];
}

/** The parsed form of a tapback/reaction message: the emoji plus the text it reacted to. */
export type ReactionText = { emoji: string; quoted?: string };

// iMessage renders a tapback as a whole sentence whose ONLY content is the reaction, e.g.
// `Liked “Will call you right back”`. Map each verb → the emoji it stands for.
const REACTION_VERB_EMOJI: Record<string, string> = {
  loved: '❤️',
  liked: '👍',
  disliked: '👎',
  'laughed at': '😂',
  emphasized: '‼️',
  questioned: '❓',
};

// A REMOVED tapback names the thing removed (`Removed a heart from …`). Map the noun → the same emoji
// so a removal still reads as "that reaction" (cleaner than an empty/negated bubble).
const REACTION_REMOVAL_EMOJI: Record<string, string> = {
  heart: '❤️',
  like: '👍',
  dislike: '👎',
  laugh: '😂',
  exclamation: '‼️',
  'question mark': '❓',
};

// Curly “ ” (what iMessage actually emits) OR straight " ". Anchored to the WHOLE string with a
// REQUIRED trailing quoted clause, so a normal message that merely contains "Liked" is never matched.
const REACTION_STANDARD_RE = /^(Loved|Liked|Disliked|Laughed at|Emphasized|Questioned) [“"]([\s\S]*)[”"]$/u;
const REACTION_REMOVAL_RE = /^Removed an? (heart|like|dislike|laugh|exclamation|question mark) from [“"]([\s\S]*)[”"]$/u;
// Custom sticker/emoji tapback (iOS 17+): an arbitrary emoji reaction whose sentence is
// `<verb> <emoji> <connector> “…”`. iMessage LOCALIZES this sentence, so match the structural
// pattern per locale — capture group 1 is the reacted-with emoji, group 2 the quoted target text.
// Add a locale by appending its `<verb> (.+?) <connector> [quotes]` regex here; the parser tries
// each in order, so the existing English handling is never disturbed.
//   • English: `Reacted <emoji> to “…”`
//   • Spanish: `Reaccionó con <emoji> a “…”`
const REACTION_CUSTOM_RES: readonly RegExp[] = [
  /^Reacted (.+?) to [“"]([\s\S]*)[”"]$/u,
  /^Reaccionó con (.+?) a [“"]([\s\S]*)[”"]$/u,
];

/**
 * PURE: if `text` is an iMessage tapback/reaction sentence, return the emoji it stands for plus the
 * quoted message it reacted to; otherwise return null (so a normal message renders unchanged). The
 * ENTIRE message body is the reaction sentence, so the match is anchored to the whole string and
 * REQUIRES the trailing quoted clause — a message that merely mentions "Liked" is NOT a false hit.
 * Handles the standard verbs, custom emoji reactions (`Reacted <emoji> to …`), and removals
 * (`Removed a like from …`, which we still surface as the mapped emoji). Supports curly “ ” and
 * straight " " quotes; the quoted context is trimmed and omitted when empty.
 */
export function formatReactionText(text: string): ReactionText | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  const standard = REACTION_STANDARD_RE.exec(trimmed);
  if (standard) {
    const emoji = REACTION_VERB_EMOJI[standard[1].toLowerCase()];
    if (emoji) return { emoji, quoted: standard[2].trim() || undefined };
  }

  const removal = REACTION_REMOVAL_RE.exec(trimmed);
  if (removal) {
    const emoji = REACTION_REMOVAL_EMOJI[removal[1].toLowerCase()];
    if (emoji) return { emoji, quoted: removal[2].trim() || undefined };
  }

  // Locale-aware arbitrary-emoji tapback (English "Reacted … to", Spanish "Reaccionó con … a", …).
  for (const re of REACTION_CUSTOM_RES) {
    const custom = re.exec(trimmed);
    if (custom && custom[1].trim()) {
      return { emoji: custom[1].trim(), quoted: custom[2].trim() || undefined };
    }
  }

  return null;
}

// chat.db truncates the quoted text in a tapback sentence to a PREFIX, ending it with an ellipsis
// (`…` or `...`), sometimes with a stray closing quote. Strip that trailing truncation marker so we
// can prefix-match against the full target message text.
function stripTruncation(s: string): string {
  return s.replace(/["”]?\s*(?:…|\.\.\.)+\s*$/u, '').trim();
}

/**
 * PURE: does a reaction's `quoted` text refer to `targetText`? True on exact equality, or when either
 * side is an ellipsized PREFIX of the other (chat.db truncates the quoted clause, and — rarely — a
 * message body itself can be a truncated placeholder). Empty/blank inputs never match.
 */
export function reactionMatchesTarget(quoted: string | undefined, targetText: string | undefined): boolean {
  const q = (quoted ?? '').trim();
  const t = (targetText ?? '').trim();
  if (!q || !t) return false;
  if (q === t) return true;
  const qPrefix = stripTruncation(q);
  if (qPrefix && t.startsWith(qPrefix)) return true;
  const tPrefix = stripTruncation(t);
  if (tPrefix && q.startsWith(tPrefix)) return true;
  return false;
}

/**
 * A message item plus any tapback reactions folded onto it. `reactionOnly` marks a row that is ITSELF
 * an unmatched reaction (rendered emoji-only, never requoting the target) because no loaded message
 * could be matched to it.
 */
export type FoldedItem = { item: ThreadItem; reactions: string[]; reactionOnly?: boolean };

/**
 * PURE: fold iMessage tapback reactions INTO the message they react to (iMessage-style), instead of
 * leaving them as standalone requoting rows. For each reaction item (detected by `formatReactionText`)
 * we find its target among the loaded NON-reaction items by matching the reaction's `quoted` text to a
 * message body (exact or ellipsized-prefix, via {@link reactionMatchesTarget}), preferring the CLOSEST
 * message by position with a tie broken toward the PRECEDING one (a reaction usually immediately
 * follows its target). The emoji is appended to that message's `reactions` (deduped so the same emoji
 * never stacks twice) and the reaction row is DROPPED. A reaction that can't be matched to any loaded
 * message stays as its own minimal `reactionOnly` row (emoji only — never the redundant requote).
 * Order and identity of the non-reaction items are preserved.
 */
export function foldReactions(items: readonly ThreadItem[]): FoldedItem[] {
  const parsed = items.map((item) => ({ item, reaction: formatReactionText(item.text) }));
  // Seed a folded slot for every non-reaction message; reaction slots start null and are either
  // attached to a target (staying null → dropped) or turned into an emoji-only fallback row.
  const folded: (FoldedItem | null)[] = parsed.map(({ item, reaction }) =>
    reaction ? null : { item, reactions: [] },
  );

  parsed.forEach(({ item, reaction }, i) => {
    if (!reaction) return;
    let bestIdx = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let j = 0; j < parsed.length; j += 1) {
      if (parsed[j].reaction) continue; // only real messages can receive a badge
      if (!reactionMatchesTarget(reaction.quoted, parsed[j].item.text)) continue;
      const dist = Math.abs(j - i);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = j;
      }
      // On an equal distance the earlier (preceding) index is visited first and kept.
    }
    if (bestIdx >= 0) {
      const target = folded[bestIdx];
      if (target && !target.reactions.includes(reaction.emoji)) target.reactions.push(reaction.emoji);
    } else {
      folded[i] = { item, reactions: [reaction.emoji], reactionOnly: true };
    }
  });

  return folded.filter((f): f is FoldedItem => f !== null);
}

/** A render row: either a day separator or a message item (which may carry folded reaction badges). */
export type ConversationRow =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'item'; key: string; item: ThreadItem; reactions: string[]; reactionOnly?: boolean };

/**
 * PURE: turn an ascending list of thread items into render rows. First folds tapback reactions into
 * their target message (see {@link foldReactions}) so a reaction shows as a badge on that message
 * rather than a separate requoting row, then inserts a day-separator row whenever the local calendar
 * day changes. Deterministic, so the list renders "by date" like a chat.
 */
export function buildConversationRows(items: readonly ThreadItem[], now: number = Date.now()): ConversationRow[] {
  const rows: ConversationRow[] = [];
  let lastDayKey = '';
  for (const folded of foldReactions(items)) {
    const { item, reactions, reactionOnly } = folded;
    const d = new Date(item.date);
    const dayKey = Number.isNaN(d.getTime()) ? 'unknown' : `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (dayKey !== lastDayKey) {
      rows.push({ kind: 'day', key: `day:${dayKey}:${item.id}`, label: dayHeaderLabel(item.date, now) });
      lastDayKey = dayKey;
    }
    rows.push({ kind: 'item', key: item.id, item, reactions, reactionOnly });
  }
  return rows;
}

/** A message (non-day) render row. */
export type ConversationItemRow = Extract<ConversationRow, { kind: 'item' }>;

/**
 * A render SEGMENT: either a `loose` run of rows shown exactly as before (1:1 messages, day
 * separators, emoji-only reactions), or a collapsible `group` run — a burst of consecutive messages
 * from ONE group/multi-participant thread (same source + chatId) that the user can accordion-minimize
 * under a single header.
 */
export type ConversationSegment =
  | { kind: 'loose'; key: string; rows: ConversationRow[] }
  | {
      kind: 'group';
      key: string;
      /** Stable per-thread key (`"<source>:<chatId>"`) — every burst of the same thread shares it, so
       *  collapsing one collapses them all (per-group state). */
      groupKey: string;
      groupName: string;
      source: ThreadItem['source'];
      rows: ConversationItemRow[];
    };

/**
 * PURE: partition the flat conversation rows into render SEGMENTS, wrapping each MAXIMAL run of
 * consecutive GROUP-chat message rows that share the same thread (source + chatId) into a collapsible
 * `group` segment; everything else stays in a `loose` segment rendered exactly as before. A day
 * separator or a message from a different thread ends a run, so ORDER and the full set of rendered
 * rows are preserved — this only ADDS a collapsible header per group burst. `groupKey` is stable per
 * thread so all of a thread's bursts share one collapse state.
 */
export function buildConversationSegments(rows: readonly ConversationRow[]): ConversationSegment[] {
  const groupKeyOf = (row: ConversationRow): string | null =>
    row.kind === 'item' && row.item.isGroup && row.item.chatId != null
      ? `${row.item.source}:${row.item.chatId}`
      : null;

  const segments: ConversationSegment[] = [];
  let i = 0;
  while (i < rows.length) {
    const key = groupKeyOf(rows[i]);
    if (key != null) {
      const run: ConversationItemRow[] = [];
      while (i < rows.length && groupKeyOf(rows[i]) === key) {
        run.push(rows[i] as ConversationItemRow);
        i += 1;
      }
      const first = run[0].item;
      segments.push({
        kind: 'group',
        key: `group:${key}:${run[0].key}`,
        groupKey: key,
        groupName: first.chatName || 'Group',
        source: first.source,
        rows: run,
      });
    } else {
      const loose: ConversationRow[] = [];
      while (i < rows.length && groupKeyOf(rows[i]) == null) {
        loose.push(rows[i]);
        i += 1;
      }
      segments.push({ kind: 'loose', key: `loose:${loose[0].key}`, rows: loose });
    }
  }
  return segments;
}

type ThreadState = {
  loaded: boolean;
  available: boolean;
  items: ThreadItem[];
  hasMore: boolean;
  nextCursor: number | null;
  whatsappAvailable: boolean;
  focusId: string | null;
};

const INITIAL_STATE: ThreadState = {
  loaded: false,
  available: false,
  items: [],
  hasMore: false,
  nextCursor: null,
  whatsappAvailable: false,
  focusId: null,
};

/**
 * The friend card's "Conversation" section (desktop web only): a combined, chronological
 * Messages + WhatsApp timeline for one person, each row badged with its source logo and aligned
 * left/right by direction. Opened from a message-search hit, it deep-links to the clicked thread and
 * highlights + scrolls to the exact clicked message; opened normally it shows the recent conversation
 * with the newest at the bottom. Older history pages in on scroll-up (bounded, cursor-based). When
 * WhatsApp is unavailable it gracefully shows Messages only.
 *
 * On native / a plain browser export (no host bridge) it renders nothing, so the friend card can mount
 * it unconditionally. All fetching goes through the injectable `fetchThread` (the real bridge by
 * default) so it is unit-testable without a desktop host.
 */
export function ConversationSection({
  personId,
  personName,
  handle,
  focus,
  fetchThread = defaultGetThread,
  phone,
  preferredTextChannel,
  sendMessage = sendDesktopMessage,
  openComposer = openDesktopTextComposer,
  openWhatsApp = (p, b) => openText('whatsapp', p, b),
  logTouchpoint = addTouchpoint,
  setChannel = setPreferredTextChannel,
}: ConversationSectionProps) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();

  const scrollRef = useRef<ScrollView>(null);
  const rowOffsets = useRef<Record<string, number>>({});
  const didScrollRef = useRef(false);

  const [state, setState] = useState<ThreadState>(INITIAL_STATE);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // Per-group EXPAND state, keyed by the stable thread key (`"<source>:<chatId>"`). Group
  // conversations default to COLLAPSED (absent = collapsed) so a friend's card opens compact — a key
  // set to `true` means the user has expanded that group. Each group toggles independently. 1:1
  // conversations are never grouped (they render as loose rows), so this never affects them.
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const toggleGroup = useCallback((groupKey: string) => {
    setExpandedGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }));
  }, []);

  // Compose bar state (the pinned "type a message" input below the timeline).
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [justSent, setJustSent] = useState(false);
  // A one-time, non-nagging caption after a permission-denied direct send, explaining the macOS
  // Automation toggle that unlocks true one-tap send (we do NOT build a settings screen for it).
  const [showEnableHint, setShowEnableHint] = useState(false);
  const [composeError, setComposeError] = useState<string | null>(null);
  // The in-session channel pick from the inline toggle (persisted too). Wins over the resolver until
  // the friend's stored preference lands on a later mount.
  const [channelOverride, setChannelOverride] = useState<TextChannel | null>(null);

  // On a real desktop host the bridge must expose getThread; when a test injects a fetcher we always
  // run. On native / plain browser (no bridge) we render nothing.
  const bridgeUsable = fetchThread !== defaultGetThread || isMessagesThreadAvailable();

  const focusChatId = focus?.chatId;
  const focusMessageRowId = focus?.messageRowId;
  const focusMacSeconds = focus?.macSeconds;

  useEffect(() => {
    if (!bridgeUsable) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- resolve the loading state when there's no bridge to fetch from
      setLoading(false);
      return;
    }
    let cancelled = false;
    didScrollRef.current = false;
    rowOffsets.current = {};
    setLoading(true);
    fetchThread({
      personId,
      handle,
      chatId: focusChatId,
      aroundMessageRowId: focusMessageRowId,
      aroundMacSeconds: focusMacSeconds,
    })
      .then((res) => {
        if (cancelled) return;
        setState({
          loaded: true,
          available: !!res.available,
          items: Array.isArray(res.items) ? res.items : [],
          hasMore: !!res.hasMore,
          nextCursor: res.nextCursor ?? null,
          whatsappAvailable: !!res.whatsappAvailable,
          focusId: res.focusId ?? null,
        });
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bridgeUsable, fetchThread, personId, handle, focusChatId, focusMessageRowId, focusMacSeconds]);

  // Once the first page is in, scroll to the deep-linked message (with a little headroom) or, for a
  // normal open, to the newest message at the bottom. Deferred so row onLayout offsets are recorded.
  useEffect(() => {
    if (loading || didScrollRef.current || state.items.length === 0) return;
    const id = setTimeout(() => {
      const sc = scrollRef.current;
      if (!sc) return;
      const focusY = state.focusId != null ? rowOffsets.current[state.focusId] : undefined;
      if (focusY != null) {
        sc.scrollTo?.({ y: Math.max(0, focusY - 56), animated: false });
      } else {
        sc.scrollToEnd?.({ animated: false });
      }
      didScrollRef.current = true;
    }, 0);
    return () => clearTimeout(id);
  }, [loading, state.items, state.focusId]);

  const loadOlder = useCallback(() => {
    if (loadingOlder || !state.hasMore || state.nextCursor == null) return;
    setLoadingOlder(true);
    fetchThread({ personId, handle, beforeMacSeconds: state.nextCursor })
      .then((res) => {
        setState((prev) => {
          const existing = new Set(prev.items.map((i) => i.id));
          const older = (Array.isArray(res.items) ? res.items : []).filter((i) => !existing.has(i.id));
          return {
            ...prev,
            items: [...older, ...prev.items],
            hasMore: !!res.hasMore,
            nextCursor: res.nextCursor ?? null,
          };
        });
        setLoadingOlder(false);
      })
      .catch(() => setLoadingOlder(false));
  }, [loadingOlder, state.hasMore, state.nextCursor, fetchThread, personId, handle]);

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (e.nativeEvent.contentOffset.y <= 24) loadOlder();
    },
    [loadOlder],
  );

  // ── Compose bar target resolution ──
  // Messages can address any handle (phone OR email); WhatsApp needs phone DIGITS and a live WhatsApp.
  const composeHandle = (handle ?? phone ?? '').trim();
  const waTarget = (phone ?? handle ?? '').trim();
  const waDigits = whatsappDigits(waTarget);
  const messagesViable = composeHandle.length > 0;
  const whatsappViable = waDigits.length > 0 && state.whatsappAvailable;
  const canCompose = messagesViable || whatsappViable;
  // Which app a send routes through: a per-friend/global resolution (pure resolver), with the inline
  // toggle's in-session pick winning. WhatsApp only when viable; default to Messages otherwise.
  const resolvedChannel = resolveTextChannelWithDefault(
    { phone: phone ?? undefined, preferredTextChannel },
    getDefaultTextChannelSync(),
  );
  const pickedChannel = channelOverride ?? resolvedChannel;
  const targetChannel: TextChannel =
    pickedChannel === 'whatsapp' && whatsappViable
      ? 'whatsapp'
      : pickedChannel === 'messages'
        ? 'messages'
        : whatsappViable && !messagesViable
          ? 'whatsapp'
          : 'messages';
  // Offer the inline Messages/WhatsApp toggle only when BOTH are viable and nothing has resolved the
  // channel yet (no per-friend override, global default is "ask"/unset).
  const showChannelToggle = resolvedChannel == null && messagesViable && whatsappViable;
  const canSend = draft.trim().length > 0 && !sending && canCompose;

  const pickChannel = (channel: TextChannel) => {
    setChannelOverride(channel);
    void setChannel(personId, channel);
  };

  // Optimistically append the just-SENT message so it appears immediately; the next real fetch
  // reconciles it. Only used for a confirmed Messages direct send (WhatsApp is prefill, not sent).
  const appendSentOptimistically = (body: string, source: ThreadItem['source']) => {
    const now = Date.now();
    const optimistic: ThreadItem = {
      id: `optimistic:${source}:${now}`,
      source,
      messageRowId: 0,
      text: body,
      isFromMe: true,
      macSeconds: Math.floor(now / 1000),
      date: new Date(now).toISOString(),
    };
    setState((prev) => ({ ...prev, items: [...prev.items, optimistic] }));
  };

  // Send is best-effort and never throws out of the UI: any failure leaves the typed text intact and
  // surfaces a quiet caption. Decision tree:
  //  • WhatsApp target → open the prefilled deep link (no direct send); on launch clear + log.
  //  • Messages target → try the true background send; on ok clear + log + optimistic append; on a
  //    permission-denied / unsupported result fall back to copy-and-open (keep the text) + log on open,
  //    surfacing the one-time "enable one-tap send" hint only for the permission case.
  const handleSend = async () => {
    const body = draft.trim();
    if (!body || sending || !canCompose) return;
    setSending(true);
    setComposeError(null);
    setJustSent(false);
    try {
      if (targetChannel === 'whatsapp') {
        const opened = await openWhatsApp(waTarget, body);
        if (opened) {
          logTouchpoint(personId, 'text');
          setDraft('');
          setJustSent(true);
        } else {
          setComposeError("Couldn't open WhatsApp. Try again.");
        }
        return;
      }

      const res = await sendMessage(composeHandle, body);
      if (res.ok) {
        logTouchpoint(personId, 'text');
        setDraft('');
        setJustSent(true);
        appendSentOptimistically(body, 'messages');
        return;
      }

      // Denied Automation permission OR an older build with no send bridge → prefill fallback.
      const opened = await openComposer(composeHandle, body);
      if (opened) {
        logTouchpoint(personId, 'text');
        // Keep the typed text — the user pastes it in Messages.
        if (res.needsAutomationPermission || res.code === 'denied') setShowEnableHint(true);
      } else {
        setComposeError("Couldn't open Messages. Try again.");
      }
    } catch {
      setComposeError("Couldn't send. Try again.");
    } finally {
      setSending(false);
    }
  };

  const onComposeChange = (text: string) => {
    setDraft(text);
    if (justSent) setJustSent(false);
    if (composeError) setComposeError(null);
  };

  // Enter-to-send (web), Shift+Enter for a newline. A no-op elsewhere / for other keys.
  const onComposeKeyPress = (e: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
    if (Platform.OS !== 'web') return;
    const native = e.nativeEvent as TextInputKeyPressEventData & { shiftKey?: boolean };
    if (native.key === 'Enter' && !native.shiftKey) {
      e.preventDefault?.();
      void handleSend();
    }
  };

  if (!bridgeUsable) return null;

  const rows = buildConversationRows(state.items);
  const segments = buildConversationSegments(rows);

  // Render one flat row (day separator or message bubble). Shared by loose segments and the expanded
  // body of a group accordion so a grouped message renders identically to an ungrouped one.
  const renderRow = (row: ConversationRow) =>
    row.kind === 'day' ? (
      <View key={row.key} style={styles.dayRow}>
        <Muted style={styles.dayLabel}>{row.label}</Muted>
      </View>
    ) : (
      <MessageRow
        key={row.key}
        item={row.item}
        handle={handle}
        reactions={row.reactions}
        reactionOnly={row.reactionOnly}
        focused={row.item.id === state.focusId}
        styles={styles}
        onLayout={(e) => {
          rowOffsets.current[row.item.id] = e.nativeEvent.layout.y;
        }}
      />
    );

  return (
    <View style={styles.section} accessibilityLabel={`Conversations with ${personName}`}>
      <Eyebrow style={styles.sectionLabel}>Conversations</Eyebrow>

      {loading && !state.loaded ? (
        <View style={styles.statusRow} accessibilityRole="text" accessibilityLabel="Loading conversation">
          <Muted>Loading conversation…</Muted>
        </View>
      ) : state.items.length === 0 ? (
        <View style={styles.statusRow} accessibilityRole="text">
          <Muted>No conversation yet.</Muted>
        </View>
      ) : (
        <>
          {/* Web-only: theme this scroll container's scrollbar to follow the active light/dark palette,
              reusing the SAME mechanism the Circles board uses (`darkScrollbarCss` in
              CirclesBoard.web.tsx) — standard `scrollbar-width`/`scrollbar-color` plus the
              `::-webkit-scrollbar` pseudo-elements. Scoped by the ScrollView's DOM id. Guarded on web
              so native (which returns null above anyway) is never handed a raw `<style>` element. */}
          {Platform.OS === 'web' ? <style>{conversationScrollbarCss(c)}</style> : null}
          <ScrollView
            ref={scrollRef}
            id={CONVERSATION_SCROLL_ID}
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            onScroll={onScroll}
            scrollEventThrottle={16}
            accessibilityLabel="Conversation messages">
            {loadingOlder ? (
              <View style={styles.statusRow} accessibilityRole="text" accessibilityLabel="Loading older messages">
                <Muted>Loading earlier messages…</Muted>
              </View>
            ) : null}
            {segments.map((seg) =>
              seg.kind === 'loose' ? (
                <Fragment key={seg.key}>{seg.rows.map(renderRow)}</Fragment>
              ) : (
                <GroupAccordion
                  key={seg.key}
                  segment={seg}
                  expanded={!!expandedGroups[seg.groupKey]}
                  onToggle={() => toggleGroup(seg.groupKey)}
                  styles={styles}
                  renderRow={renderRow}
                />
              ),
            )}
          </ScrollView>
          {!state.whatsappAvailable ? (
            <Muted style={styles.footnote}>Showing Messages only.</Muted>
          ) : null}
        </>
      )}

      {/* Compose bar (desktop web only, same gate as the section): pinned below the timeline. Sends
          directly via macOS Messages when Automation is authorized, else prefills the right native
          app (WhatsApp, or Messages copy-and-open) for the user to finish. */}
      {!loading && canCompose ? (
        <View style={styles.compose}>
          {showChannelToggle ? (
            <View style={styles.channelToggle} accessibilityRole="radiogroup" accessibilityLabel="Send via">
              {(['messages', 'whatsapp'] as const).map((ch) => {
                const selected = targetChannel === ch;
                return (
                  <Pressable
                    key={ch}
                    onPress={() => pickChannel(ch)}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    accessibilityLabel={`Send via ${ch === 'whatsapp' ? 'WhatsApp' : 'Messages'}`}
                    style={[styles.channelOption, selected && styles.channelOptionSelected]}>
                    <View style={[styles.channelDot, { backgroundColor: SOURCE_COLOR[ch] }]}>
                      <BrandLogo
                        name={ch === 'whatsapp' ? 'whatsapp' : 'imessage'}
                        size={10}
                        color="#fff"
                        accessibilityLabel=""
                      />
                    </View>
                    <Muted style={[styles.channelOptionText, selected && styles.channelOptionTextSelected]}>
                      {ch === 'whatsapp' ? 'WhatsApp' : 'Messages'}
                    </Muted>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
          <View style={styles.composeRow}>
            <TextInput
              style={styles.composeInput}
              value={draft}
              onChangeText={onComposeChange}
              onKeyPress={onComposeKeyPress}
              placeholder="Message…"
              placeholderTextColor={c.faint}
              multiline
              editable={!sending}
              accessibilityLabel="Message"
            />
            <Pressable
              onPress={handleSend}
              disabled={!canSend}
              accessibilityRole="button"
              accessibilityState={{ disabled: !canSend }}
              accessibilityLabel="Send"
              style={({ pressed }) => [
                styles.sendBtn,
                !canSend && styles.sendBtnDisabled,
                pressed && styles.rowPressed,
              ]}>
              <Body style={styles.sendBtnText}>Send</Body>
            </Pressable>
          </View>
          {justSent ? (
            <Muted style={styles.sentNote} accessibilityLiveRegion="polite">
              Sent ✓
            </Muted>
          ) : null}
          {composeError ? (
            <Muted style={styles.composeError} accessibilityRole="alert">
              {composeError}
            </Muted>
          ) : null}
          {showEnableHint ? (
            <Muted style={styles.composeHint}>
              Enable one-tap send in macOS Settings ▸ Privacy &amp; Security ▸ Automation so Dunbar can
              send in Messages directly.
            </Muted>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * A collapsible ("accordion") wrapper around one GROUP conversation burst — a run of consecutive
 * messages from a single group/multi-participant thread. The header names the group (with its source
 * badge + message count) and toggles the burst open/closed; the body renders the same message rows as
 * an ungrouped conversation would. Defaults to COLLAPSED; the caller owns the per-group expand state
 * (keyed by thread), so every burst of the same group toggles together.
 */
function GroupAccordion({
  segment,
  expanded,
  onToggle,
  styles,
  renderRow,
}: {
  segment: Extract<ConversationSegment, { kind: 'group' }>;
  expanded: boolean;
  onToggle: () => void;
  styles: ReturnType<typeof makeStyles>;
  renderRow: (row: ConversationRow) => React.ReactNode;
}) {
  const count = segment.rows.length;
  const sourceLabel = segment.source === 'whatsapp' ? 'WhatsApp' : 'Messages';
  const countLabel = `${count} message${count === 1 ? '' : 's'}`;

  return (
    <View style={styles.groupBlock}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${segment.groupName} group conversation, ${countLabel}. ${
          expanded ? 'Collapse' : 'Expand'
        }`}
        style={({ pressed }) => [styles.groupHeader, pressed && styles.rowPressed]}>
        <View style={[styles.sourceBadge, { backgroundColor: SOURCE_COLOR[segment.source] }]}>
          <BrandLogo
            name={segment.source === 'whatsapp' ? 'whatsapp' : 'imessage'}
            size={11}
            color="#fff"
            accessibilityLabel={sourceLabel}
          />
        </View>
        <View style={styles.groupHeaderText}>
          <Body style={styles.groupHeaderTitle} numberOfLines={1}>
            {segment.groupName}
          </Body>
          <Muted style={styles.groupHeaderMeta}>{countLabel}</Muted>
        </View>
        {/* Reuses the Settings-screen collapsible affordance: a `›` chevron rotated 90° when open. */}
        <Body style={[styles.groupChevron, expanded && styles.groupChevronOpen]}>›</Body>
      </Pressable>
      {expanded ? <View style={styles.groupBody}>{segment.rows.map(renderRow)}</View> : null}
    </View>
  );
}

/**
 * A message body with its URLs rendered as real, clickable links (Messages shows link text as a link;
 * we used to render it as inert prose). Plain-text bodies — the vast majority — render as the bare
 * string, so their element tree is unchanged.
 *
 * Pressing a link opens it in the user's BROWSER and must not also trigger the surrounding row press
 * (which opens the conversation in Messages/WhatsApp), so the press event's propagation is stopped
 * before the row's handler can see it.
 */
function BubbleText({
  id,
  text,
  styles,
}: {
  id: string;
  text: string;
  styles: ReturnType<typeof makeStyles>;
}) {
  const parts = linkifyParts(text);
  if (parts.length === 1 && !parts[0].url) return <>{parts[0].text}</>;
  return (
    <>
      {parts.map((part, i) =>
        part.url ? (
          <Text
            key={`${id}:link:${i}`}
            style={styles.bubbleLink}
            accessibilityRole="link"
            accessibilityLabel={`Open link ${part.url}`}
            suppressHighlighting
            onPress={(e) => {
              // Keep the row's "open in Messages" press from firing for a link tap.
              e.stopPropagation();
              void Linking.openURL(part.url as string).catch(() => {});
            }}>
            {part.text}
          </Text>
        ) : (
          <Text key={`${id}:text:${i}`}>{part.text}</Text>
        ),
      )}
    </>
  );
}

function MessageRow({
  item,
  handle,
  reactions,
  reactionOnly,
  focused,
  styles,
  onLayout,
}: {
  item: ThreadItem;
  handle?: string;
  /** Tapback emojis folded onto this message (see `foldReactions`); empty when none. */
  reactions: string[];
  /** True when this row IS an unmatched reaction, rendered emoji-only (never requoting a target). */
  reactionOnly?: boolean;
  focused: boolean;
  styles: ReturnType<typeof makeStyles>;
  onLayout: (e: LayoutChangeEvent) => void;
}) {
  const isMe = item.isFromMe;
  const sourceLabel = item.source === 'whatsapp' ? 'WhatsApp' : 'Messages';
  const isGroup = !!item.isGroup;
  const groupName = item.chatName || 'Group';
  // Who to attribute an inbound group message to; the user's own messages read as "You".
  const sender = isMe ? 'You' : item.senderName || 'Someone';
  const hasReactions = reactions.length > 0;
  const reactionsText = reactions.join(' ');
  // Inline image attachments (photos): rendered as bounded, rounded thumbnails inside the bubble,
  // above the message text (which is preserved as-is). Guarded to entries with a usable url.
  const images = (item.attachments ?? []).filter((a) => a && typeof a.url === 'string' && !!a.url);
  // Shared contact cards (.vcf). Rendered as a named chip rather than left to the text path: a
  // card-only message has no text at all, which is what used to draw a bubble containing nothing but a
  // timestamp. The chip names WHO was shared — often a third party, so it deliberately claims nothing
  // about the sender.
  const contactCards = (item.contactCards ?? []).filter((c) => !!c);
  // A screen-reader label that names the source, and — for group rows — the group and the sender. An
  // emoji-only fallback row reads as a reaction; a reacted-to message appends its reactions naturally.
  // A card-only message has no text, so spell the card out instead — otherwise the row would announce
  // itself as an empty message, the audible form of the blank bubble.
  const cardsLabel = contactCards
    .map((c) => (c.name && c.name.trim() ? `shared ${c.name.trim()}'s contact card` : 'shared a contact card'))
    .join('; ');
  const bodyLabel = [cardsLabel, item.text].filter(Boolean).join(': ');
  const label = reactionOnly
    ? `${sourceLabel} reaction${isMe ? ' from you' : ''}: reacted ${reactionsText}`
    : (isGroup
        ? `${sourceLabel} group ${groupName} message from ${sender}: ${bodyLabel}`
        : `${sourceLabel} message${isMe ? ' from you' : ''}: ${bodyLabel}`) +
      (hasReactions ? ` · reactions: ${reactionsText}` : '');

  // The source badge + bubble are identical for every row kind; only the row WRAPPER differs (which
  // app/thread the press opens), so factor the inner content out once.
  const rowInner = (
    <>
      <View
        style={[
          styles.sourceBadge,
          { backgroundColor: SOURCE_COLOR[item.source] },
        ]}>
        <BrandLogo
          name={item.source === 'whatsapp' ? 'whatsapp' : 'imessage'}
          size={11}
          color="#fff"
          accessibilityLabel={sourceLabel}
        />
      </View>
      <View
        style={[
          styles.bubble,
          isMe ? styles.bubbleMe : styles.bubbleThem,
          focused && styles.bubbleFocused,
        ]}
        accessibilityRole="text"
        accessibilityLabel={label}
        accessibilityState={focused ? { selected: true } : undefined}>
        {isGroup && !reactionOnly ? (
          <Muted style={[styles.groupMeta, isMe && styles.groupMetaMe]}>
            {isMe ? groupName : `${sender} · ${groupName}`}
          </Muted>
        ) : null}
        {reactionOnly ? (
          // Unmatched reaction: emoji ONLY, never the redundant requote of the target text.
          <Body style={styles.reactionEmoji}>{reactionsText}</Body>
        ) : (
          <>
            {images.map((img, i) => {
              const alt = img.alt && img.alt.trim() ? img.alt.trim() : 'Photo attachment';
              // Preserve aspect ratio when the source dims are known; otherwise fall back to a fixed
              // thumbnail height. Bounded width keeps it inside the bubble on any screen.
              const ratio =
                img.width && img.height && img.width > 0 && img.height > 0
                  ? { aspectRatio: img.width / img.height }
                  : { height: 160 };
              return (
                <Image
                  key={`${item.id}:img:${i}`}
                  source={{ uri: img.url }}
                  style={[styles.attachmentImage, ratio]}
                  resizeMode="cover"
                  accessible
                  accessibilityRole="image"
                  accessibilityLabel={alt}
                />
              );
            })}
            {contactCards.map((card, i) => {
              const who = card.name && card.name.trim() ? card.name.trim() : 'Contact card';
              return (
                <View key={`${item.id}:card:${i}`} style={styles.contactCard}>
                  <View style={styles.contactCardAvatar}>
                    <Body style={styles.contactCardInitials}>
                      {card.name && card.name.trim() ? initialsFromName(card.name) : '?'}
                    </Body>
                  </View>
                  <View style={styles.contactCardMeta}>
                    <Body style={[styles.contactCardName, isMe && styles.bubbleTextMe]} numberOfLines={1}>
                      {who}
                    </Body>
                    <Muted style={styles.contactCardKind}>Contact card</Muted>
                  </View>
                </View>
              );
            })}
            {item.text ? (
              <Body style={[styles.bubbleText, isMe && styles.bubbleTextMe]}>
                <BubbleText id={item.id} text={item.text} styles={styles} />
              </Body>
            ) : null}
          </>
        )}
        <Muted style={[styles.timeText, isMe && styles.timeTextMe]}>{formatMessageTime(item.date)}</Muted>
        {hasReactions && !reactionOnly ? (
          // iMessage-style tapback badge pinned to the bubble's top OUTER corner (toward the reactor's
          // side): a subtle themed pill so the emoji reads as attached to THIS message. Absolutely
          // positioned so it never disturbs the bubble's own layout or the left/right row alignment.
          <View
            style={[styles.reactionBadge, isMe ? styles.reactionBadgeMe : styles.reactionBadgeThem]}
            pointerEvents="none">
            <Body style={styles.reactionBadgeEmoji}>{reactionsText}</Body>
          </View>
        ) : null}
      </View>
    </>
  );

  // Every row links OUT on press; any rejection (scheme unhandled / app not installed) is swallowed —
  // opening is best-effort, mirroring the app's other openers.
  //  - GROUP rows can only open the source APP: no public group deep-link exists (see `sourceAppUrl`).
  //  - 1:1 rows deep-link to the PERSON's actual conversation via their handle (`imessage:<handle>` /
  //    `whatsapp://send?phone=…`, see `conversationDeepLinkUrl`), falling back to the app when we have
  //    no usable address (blank handle, or a non-phone handle for WhatsApp).
  const deepLink = isGroup ? null : conversationDeepLinkUrl(item.source, handle);
  const openUrl = deepLink ?? sourceAppUrl(item.source);
  const openLabel = deepLink ? `Open conversation in ${sourceLabel}` : `Open in ${sourceLabel}`;

  return (
    <Pressable
      onLayout={onLayout}
      onPress={() => {
        void Linking.openURL(openUrl).catch(() => {});
      }}
      accessibilityRole="link"
      accessibilityLabel={openLabel}
      style={({ pressed }) => [
        styles.row,
        isMe ? styles.rowMe : styles.rowThem,
        pressed && styles.rowPressed,
      ]}>
      {rowInner}
    </Pressable>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    section: {
      marginTop: Spacing.xl,
    },
    sectionLabel: {
      marginBottom: 10,
    },
    statusRow: {
      paddingVertical: Spacing.md,
      alignItems: 'center',
    },
    scroll: {
      maxHeight: 340,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: Radius.md,
      // Swapped with the friend bubble: the backdrop is the base `surface` so the (now `surfaceAlt`)
      // friend bubbles separate cleanly from it in both light and dark.
      backgroundColor: c.surface,
    },
    scrollContent: {
      padding: 12,
      gap: 8,
    },
    dayRow: {
      alignItems: 'center',
      paddingVertical: 4,
    },
    dayLabel: {
      fontSize: 11.5,
      fontWeight: '600',
      color: c.faint,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      gap: 6,
      maxWidth: '88%',
    },
    rowThem: {
      alignSelf: 'flex-start',
    },
    rowMe: {
      alignSelf: 'flex-end',
      flexDirection: 'row-reverse',
    },
    // Press feedback for the group rows that link out to their source app (see MessageRow).
    rowPressed: {
      opacity: 0.6,
    },
    sourceBadge: {
      width: 18,
      height: 18,
      borderRadius: 5,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 2,
    },
    // A collapsible group conversation burst: a bordered container on the scroll backdrop so its
    // header + bubbles read as one minimizable unit (bubbles keep their own fill for contrast).
    groupBlock: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: Radius.md,
      overflow: 'hidden',
    },
    groupHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
    },
    groupHeaderText: {
      flex: 1,
    },
    groupHeaderTitle: {
      fontSize: 13.5,
      fontWeight: '600',
      color: c.ink,
    },
    groupHeaderMeta: {
      fontSize: 11.5,
      color: c.faint,
      marginTop: 1,
    },
    groupChevron: {
      color: c.faint,
      fontSize: 20,
      lineHeight: 20,
    },
    groupChevronOpen: {
      transform: [{ rotate: '90deg' }],
    },
    groupBody: {
      paddingHorizontal: 10,
      paddingBottom: 10,
      gap: 8,
    },
    bubble: {
      flexShrink: 1,
      paddingHorizontal: 11,
      paddingVertical: 7,
      borderRadius: Radius.md,
    },
    bubbleThem: {
      // Swapped with the scroll backdrop (now `surface`): the elevated `surfaceAlt` lets friend
      // bubbles read as distinct from the conversation background in both light and dark.
      backgroundColor: c.surfaceAlt,
      borderTopLeftRadius: 4,
    },
    bubbleMe: {
      // A lighter accent TINT than the near-background `accentWash` used before: in dark mode this
      // lifts the user bubble off the dark backdrop (more contrast), and in light mode it reads as a
      // clearly-tinted bubble — with `c.ink` legible on it in both. `bubbleFocused` keeps `accentWash`
      // so a focused bubble stays visually distinct from a normal user bubble.
      backgroundColor: c.accentSoft,
      borderTopRightRadius: 4,
    },
    bubbleFocused: {
      borderWidth: 1.5,
      borderColor: c.accent,
      backgroundColor: c.accentWash,
    },
    groupMeta: {
      fontSize: 11,
      fontWeight: '600',
      color: c.accent,
      marginBottom: 2,
    },
    groupMetaMe: {
      color: c.faint,
      textAlign: 'right',
    },
    // Inline image attachment thumbnail: a bounded, rounded frame that never overflows the bubble.
    // Width is capped so a photo reads as a chat thumbnail; aspect ratio (or a fixed height) is
    // applied per-image at the call site.
    attachmentImage: {
      width: 200,
      maxWidth: '100%',
      borderRadius: Radius.sm,
      marginBottom: 4,
      backgroundColor: c.surface,
    },
    // A shared contact card, as a chip inside the bubble: initials disc + who the card is for. Laid
    // out like the card it represents rather than like text, so a card-only message plainly reads as
    // "someone was shared" instead of the blank bubble this replaced.
    contactCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
      paddingVertical: Spacing.xs,
      paddingHorizontal: Spacing.sm,
      marginBottom: 4,
      borderRadius: Radius.sm,
      backgroundColor: c.surface,
    },
    contactCardAvatar: {
      width: 28,
      height: 28,
      borderRadius: 14,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.accentSoft,
    },
    contactCardInitials: {
      fontSize: 11,
      lineHeight: 14,
      color: c.accent,
    },
    // Takes the remaining width so a long name truncates inside the bubble instead of stretching it.
    contactCardMeta: {
      flexShrink: 1,
    },
    contactCardName: {
      fontSize: 14,
      lineHeight: 19,
      color: c.ink,
    },
    contactCardKind: {
      fontSize: 11,
      lineHeight: 14,
    },
    bubbleText: {
      fontSize: 14,
      lineHeight: 19,
      color: c.ink,
    },
    bubbleTextMe: {
      color: c.ink,
    },
    // A URL inside a message body: underlined + accent-tinted so it reads as tappable in both bubble
    // fills, and opens in the browser rather than the row's Messages deep link.
    bubbleLink: {
      color: c.accent,
      textDecorationLine: 'underline',
    },
    // An unmatched reaction rendered emoji-only (its own minimal row): the emoji reads large.
    reactionEmoji: {
      fontSize: 22,
      lineHeight: 26,
    },
    // iMessage-style tapback badge attached to a message bubble: a small themed pill pinned to the
    // bubble's top OUTER corner, sitting slightly proud of the edge so it reads as attached.
    reactionBadge: {
      position: 'absolute',
      top: -11,
      flexDirection: 'row',
      paddingHorizontal: 4,
      paddingVertical: 1,
      borderRadius: 11,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    // Friend (left) bubbles: badge toward the top-right edge; user (right) bubbles: top-left edge.
    reactionBadgeThem: {
      right: -4,
    },
    reactionBadgeMe: {
      left: -4,
    },
    reactionBadgeEmoji: {
      fontSize: 12,
      lineHeight: 15,
    },
    timeText: {
      marginTop: 3,
      fontSize: 10.5,
      color: c.faint,
    },
    timeTextMe: {
      textAlign: 'right',
    },
    footnote: {
      marginTop: 6,
      fontSize: 11.5,
      color: c.faint,
    },
    // The compose bar pinned below the timeline.
    compose: {
      marginTop: Spacing.sm,
      gap: 6,
    },
    // Inline Messages/WhatsApp segmented control, shown only when both are viable + unresolved.
    channelToggle: {
      flexDirection: 'row',
      gap: 6,
    },
    channelOption: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    channelOptionSelected: {
      borderColor: c.accent,
      backgroundColor: c.accentWash,
    },
    channelDot: {
      width: 16,
      height: 16,
      borderRadius: 4,
      alignItems: 'center',
      justifyContent: 'center',
    },
    channelOptionText: {
      fontSize: 12,
      color: c.muted,
      fontWeight: '600',
    },
    channelOptionTextSelected: {
      color: c.accent,
    },
    composeRow: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      gap: 8,
    },
    composeInput: {
      flex: 1,
      minHeight: 38,
      maxHeight: 120,
      paddingHorizontal: 12,
      paddingVertical: 9,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: Radius.md,
      backgroundColor: c.surface,
      color: c.ink,
      fontSize: 14,
      lineHeight: 19,
    },
    sendBtn: {
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderRadius: Radius.md,
      backgroundColor: c.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sendBtnDisabled: {
      opacity: 0.4,
    },
    sendBtnText: {
      color: c.white,
      fontSize: 14,
      fontWeight: '700',
    },
    sentNote: {
      fontSize: 11.5,
      color: c.accent,
    },
    composeError: {
      fontSize: 11.5,
      color: c.accent,
    },
    composeHint: {
      fontSize: 11.5,
      color: c.faint,
    },
  });

/**
 * Themed-scrollbar CSS for the conversation ScrollView (WEB ONLY), reusing the SAME mechanism as the
 * Circles board scroll containers (`darkScrollbarCss` in CirclesBoard.web.tsx): the STANDARD
 * `scrollbar-width` / `scrollbar-color` properties (honored by the desktop Electron/Chromium shell and
 * Firefox) PLUS the `::-webkit-scrollbar` pseudo-elements for older WebKit. Token-driven — a
 * `borderStrong` thumb on a transparent track, with a `muted` hover — so the thumb/track FOLLOW the
 * active light/dark palette (the passed `c` is already the resolved palette). Scoped to the
 * conversation ScrollView by its DOM id (`CONVERSATION_SCROLL_ID`) so it never touches other scrollers.
 */
export function conversationScrollbarCss(c: Palette): string {
  const sel = `#${CONVERSATION_SCROLL_ID}`;
  return `
${sel} {
  scrollbar-width: thin;
  scrollbar-color: ${c.borderStrong} transparent;
}
${sel}::-webkit-scrollbar { width: 10px; height: 10px; }
${sel}::-webkit-scrollbar-track { background: transparent; }
${sel}::-webkit-scrollbar-thumb {
  background: ${c.borderStrong};
  border-radius: 8px;
  border: 2px solid transparent;
  background-clip: padding-box;
}
${sel}::-webkit-scrollbar-thumb:hover { background: ${c.muted}; }
${sel}::-webkit-scrollbar-corner { background: transparent; }
`;
}
