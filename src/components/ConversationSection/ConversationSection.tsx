import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type LayoutChangeEvent,
  Linking,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';

import { BrandLogo } from '@/components/BrandLogo';
import { Body, Eyebrow, Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { calendarDaysBetween } from '@/lib/format';
import {
  getThread as defaultGetThread,
  isMessagesThreadAvailable,
  type MessagesThreadParams,
  type MessagesThreadResult,
  type ThreadItem,
} from '@/lib/messages-bridge';
import { buildWhatsAppUrl, whatsappDigits } from '@/lib/text-client';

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
  return `imessage:${h}`;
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
// Custom sticker/emoji tapback (iOS 17+): `Reacted <emoji> to “…”` → keep the reacted-with emoji.
const REACTION_CUSTOM_RE = /^Reacted (.+?) to [“"]([\s\S]*)[”"]$/u;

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

  const custom = REACTION_CUSTOM_RE.exec(trimmed);
  if (custom && custom[1].trim()) {
    return { emoji: custom[1].trim(), quoted: custom[2].trim() || undefined };
  }

  return null;
}

/** A natural screen-reader phrase for a reaction, e.g. "Reacted 👍 to: Will call you right back". */
export function reactionAccessibilityText(reaction: ReactionText): string {
  return `Reacted ${reaction.emoji}${reaction.quoted ? ` to: ${reaction.quoted}` : ''}`;
}

/** A render row: either a day separator or a message item. */
export type ConversationRow =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'item'; key: string; item: ThreadItem };

/**
 * PURE: turn an ascending list of thread items into render rows, inserting a day-separator row
 * whenever the local calendar day changes. Deterministic, so the list renders "by date" like a chat.
 */
export function buildConversationRows(items: readonly ThreadItem[], now: number = Date.now()): ConversationRow[] {
  const rows: ConversationRow[] = [];
  let lastDayKey = '';
  for (const item of items) {
    const d = new Date(item.date);
    const dayKey = Number.isNaN(d.getTime()) ? 'unknown' : `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (dayKey !== lastDayKey) {
      rows.push({ kind: 'day', key: `day:${dayKey}:${item.id}`, label: dayHeaderLabel(item.date, now) });
      lastDayKey = dayKey;
    }
    rows.push({ kind: 'item', key: item.id, item });
  }
  return rows;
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
}: ConversationSectionProps) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();

  const scrollRef = useRef<ScrollView>(null);
  const rowOffsets = useRef<Record<string, number>>({});
  const didScrollRef = useRef(false);

  const [state, setState] = useState<ThreadState>(INITIAL_STATE);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);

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

  if (!bridgeUsable) return null;

  const rows = buildConversationRows(state.items);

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
            {rows.map((row) =>
              row.kind === 'day' ? (
                <View key={row.key} style={styles.dayRow}>
                  <Muted style={styles.dayLabel}>{row.label}</Muted>
                </View>
              ) : (
                <MessageRow
                  key={row.key}
                  item={row.item}
                  handle={handle}
                  focused={row.item.id === state.focusId}
                  styles={styles}
                  onLayout={(e) => {
                    rowOffsets.current[row.item.id] = e.nativeEvent.layout.y;
                  }}
                />
              ),
            )}
          </ScrollView>
          {!state.whatsappAvailable ? (
            <Muted style={styles.footnote}>Showing Messages only.</Muted>
          ) : null}
        </>
      )}
    </View>
  );
}

function MessageRow({
  item,
  handle,
  focused,
  styles,
  onLayout,
}: {
  item: ThreadItem;
  handle?: string;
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
  // A tapback reaction (`Liked “…”`) renders as its emoji, not the verbose sentence; null otherwise.
  const reaction = formatReactionText(item.text);
  // The message body as it reads for a screen reader — a natural reaction phrase, else the raw text.
  const bodyLabel = reaction ? reactionAccessibilityText(reaction) : item.text;
  // A screen-reader label that names the source, and — for group rows — the group and the sender.
  const label = isGroup
    ? `${sourceLabel} group ${groupName} message from ${sender}: ${bodyLabel}`
    : `${sourceLabel} message${isMe ? ' from you' : ''}: ${bodyLabel}`;

  // The badge + bubble are identical for both row kinds; only the row WRAPPER differs (which app/thread
  // the press opens), so factor the inner content out once.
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
        {isGroup ? (
          <Muted style={[styles.groupMeta, isMe && styles.groupMetaMe]}>
            {isMe ? groupName : `${sender} · ${groupName}`}
          </Muted>
        ) : null}
        {reaction ? (
          // Show the tapback emoji prominently, keeping the quoted message as MUTED context so the
          // user still knows WHICH message was reacted to (e.g. `👍  “Will call you right back”`).
          <View style={styles.reactionRow}>
            <Body style={styles.reactionEmoji}>{reaction.emoji}</Body>
            {reaction.quoted ? (
              <Muted style={styles.reactionQuoted}>{`“${reaction.quoted}”`}</Muted>
            ) : null}
          </View>
        ) : (
          <Body style={[styles.bubbleText, isMe && styles.bubbleTextMe]}>{item.text}</Body>
        )}
        <Muted style={[styles.timeText, isMe && styles.timeTextMe]}>{formatMessageTime(item.date)}</Muted>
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
    bubbleText: {
      fontSize: 14,
      lineHeight: 19,
      color: c.ink,
    },
    bubbleTextMe: {
      color: c.ink,
    },
    // A tapback reaction: the emoji reads large, with the quoted referenced message muted beside it.
    reactionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    reactionEmoji: {
      fontSize: 22,
      lineHeight: 26,
    },
    reactionQuoted: {
      flexShrink: 1,
      fontSize: 12.5,
      color: c.faint,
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
