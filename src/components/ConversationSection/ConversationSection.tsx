import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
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

// Brand accent colors for the tiny per-row source badges. WhatsApp green + a Messages blue; the mark
// itself is tinted white via BrandLogo so both read crisply in light and dark.
const SOURCE_COLOR = { messages: '#0A84FF', whatsapp: '#25D366' } as const;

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
          <ScrollView
            ref={scrollRef}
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
  focused,
  styles,
  onLayout,
}: {
  item: ThreadItem;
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
  // A screen-reader label that names the source, and — for group rows — the group and the sender.
  const label = isGroup
    ? `${sourceLabel} group ${groupName} message from ${sender}: ${item.text}`
    : `${sourceLabel} message${isMe ? ' from you' : ''}: ${item.text}`;
  return (
    <View
      onLayout={onLayout}
      style={[styles.row, isMe ? styles.rowMe : styles.rowThem]}>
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
        <Body style={[styles.bubbleText, isMe && styles.bubbleTextMe]}>{item.text}</Body>
        <Muted style={[styles.timeText, isMe && styles.timeTextMe]}>{formatMessageTime(item.date)}</Muted>
      </View>
    </View>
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
      backgroundColor: c.surfaceAlt,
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
      backgroundColor: c.surface,
      borderTopLeftRadius: 4,
    },
    bubbleMe: {
      backgroundColor: c.accentWash,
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
