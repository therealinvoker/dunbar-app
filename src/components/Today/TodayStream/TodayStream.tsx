import { useRouter } from 'expo-router';
import { memo, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  type TextInputKeyPressEventData,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { TodayConnectCard } from '@/components/TodayConnectCard';
import { lightCardLift, type Palette, Radius, Spacing } from '@/constants/theme';
import { addTouchpoint } from '@/data/repository';
import type { Person } from '@/data/types';
import { useAssistant } from '@/hooks/use-assistant';
import { usePeople, useSetting, useTodayData } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useColors, useIsDark, useThemedStyles } from '@/hooks/use-theme';
import {
  BIRTHDAY_ENABLED_SETTING,
  BIRTHDAY_SCOPE_SETTING,
  type BirthdayScope,
  isBirthdayEnabled,
  parseScope,
  selectBirthdaysToday,
} from '@/lib/birthdays';
import { desktopRailInset } from '@/lib/desktop-shell';
import { openDesktopTextComposer, sendDesktopMessage } from '@/lib/desktop-text';
import { formatRelative } from '@/lib/format';
import { getRecentDirections, getThread, isMessagesThreadAvailable } from '@/lib/messages-bridge';
import { selectReconnectFeed } from '@/lib/rhythm';
import {
  getDefaultTextChannelSync,
  openText,
  resolveTextChannelWithDefault,
  whatsappDigits,
} from '@/lib/text-client';
import {
  buildTodayStream,
  type StreamConversation,
  type StreamItem,
} from '@/lib/today-stream/build-stream';
import { resolveQuickReplySendPath, runQuickReplySend } from '@/lib/today-stream/quick-reply';
import { isWhatsappAutoSendAvailable, sendWhatsappAuto } from '@/lib/whatsapp-send';

/**
 * Vertical "unified inbox" for Today (Phase 1, READ-ONLY). Sources the stream
 * inputs — recent conversations, today's nudges, in-scope birthdays, and the
 * reconnect feed — hands them to the pure {@link buildTodayStream} selector for
 * ALL ordering/dedupe, and renders the resulting `StreamItem[]` as a scrolling
 * `FlatList`. Tapping a row opens the existing person/detail + compose path; no
 * new send logic lives here (a birthday/nudge card's Text/Call/Email still flow
 * through the shared reach-out launcher, exactly as on the classic deck).
 */

/** Max birthday cards to lead with (mirrors the classic deck's cap). */
const BIRTHDAY_CAP = 6;
/** Only surface conversations touched within this window as "recent". */
const CONVERSATION_WINDOW_MS = 45 * 24 * 60 * 60 * 1000;

/**
 * Upper bound on how many recent conversations we probe for last-message direction up front (the
 * desktop bulk bridge). Bounds the candidate set to the most-recent, in-window conversations so the
 * "unread" partition never triggers an unbounded scan; matches the desktop bridge's own cap.
 */
const DIRECTION_CANDIDATE_CAP = 80;

const EMPTY_IDS: ReadonlySet<string> = new Set();
const EMPTY_DIRECTIONS: ReadonlyMap<string, boolean> = new Map();

function todayLabel(): string {
  return new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  });
}

/**
 * Ids of people whose birthday is TODAY and clear the Settings ▸ Birthdays gate
 * (master enable + per-circle scope). Mirrors the classic deck's helper so the
 * stream honours the exact same gating. Returns a shared empty set when nothing
 * qualifies, for a stable reference.
 */
function birthdayTodayIdSet(
  people: Person[],
  enabled: boolean,
  scope: BirthdayScope,
): ReadonlySet<string> {
  if (!enabled || people.length === 0) return EMPTY_IDS;
  const candidates = people.flatMap((p) =>
    p.birthday
      ? [{ id: p.id, name: p.name, circle: p.circle, month: p.birthday.month, day: p.birthday.day }]
      : [],
  );
  const matches = selectBirthdaysToday(candidates, enabled, scope, Date.now());
  return matches.length > 0 ? new Set(matches.map((b) => b.id)) : EMPTY_IDS;
}

/**
 * Map people with a REAL last-contact anchor into recency-ordered conversation
 * inputs. On desktop each row lazily hydrates its last-message snippet from the
 * bridge; here we only carry the recency anchor and a graceful fallback subtitle
 * (the person's usual channel) for the phone, where message bodies are absent.
 */
function conversationsFromPeople(people: Person[]): StreamConversation[] {
  const out: StreamConversation[] = [];
  for (const p of people) {
    if (!p.hasRealContact) continue;
    out.push({
      personId: p.id,
      name: p.name,
      initials: p.initials,
      lastMessageAt: p.lastContactAt,
      photoUri: p.photoUri,
      circle: p.circle,
      fallbackSubtitle: p.channelLabel,
      // Threaded so the inline quick-reply can resolve the target channel + address a WhatsApp send,
      // the SAME two fields `person/[id].tsx` passes into `ConversationSection`.
      phone: p.phone ?? undefined,
      preferredTextChannel: p.preferredTextChannel,
    });
  }
  return out;
}

export default function TodayStream() {
  const styles = useThemedStyles(makeStyles);
  const isDark = useIsDark();
  const insets = useSafeAreaInsets();
  const { nudges } = useTodayData();
  const allPeople = usePeople();
  const { startAssistant, dialog: assistantDialog } = useAssistant();

  const birthdayEnabled = isBirthdayEnabled(useSetting(BIRTHDAY_ENABLED_SETTING));
  const birthdayScopeRaw = useSetting(BIRTHDAY_SCOPE_SETTING);
  const birthdayScope = useMemo(() => parseScope(birthdayScopeRaw), [birthdayScopeRaw]);

  const liveById = useMemo(() => {
    const m = new Map<string, Person>();
    for (const p of allPeople) m.set(p.id, p);
    return m;
  }, [allPeople]);

  const birthdayTodayIds = useMemo(
    () => birthdayTodayIdSet(allPeople, birthdayEnabled, birthdayScope),
    [allPeople, birthdayEnabled, birthdayScope],
  );

  const birthdayPeople = useMemo(
    () =>
      [...birthdayTodayIds]
        .map((id) => liveById.get(id))
        .filter((p): p is Person => !!p)
        .slice(0, BIRTHDAY_CAP),
    [birthdayTodayIds, liveById],
  );

  const reconnect = useMemo(
    () => (allPeople.length > 0 ? selectReconnectFeed(allPeople) : []),
    [allPeople],
  );

  const conversations = useMemo(() => conversationsFromPeople(allPeople), [allPeople]);

  // The BOUNDED candidate set we probe for last-message direction: the most-recent conversations,
  // capped. Recency-sorted + capped keeps the bulk direction call bounded (never all threads); the
  // pure selector still re-applies the 45-day window, so no explicit (impure) clock is needed here.
  // Keyed by a stable id string so the fetch effect only re-runs when the candidate set changes.
  const candidateIds = useMemo(
    () =>
      [...conversations]
        .sort((a, b) => b.lastMessageAt - a.lastMessageAt)
        .slice(0, DIRECTION_CANDIDATE_CAP)
        .map((conv) => conv.personId),
    [conversations],
  );
  const candidateKey = candidateIds.join(',');

  // Desktop-only: source each candidate's LAST-MESSAGE DIRECTION up front (one bounded bulk call) so
  // the selector can lead with "unread" (they messaged last) conversations. Off the desktop the
  // bridge is absent — `getRecentDirections` then resolves unavailable and this stays empty, so every
  // conversation is "direction unknown" (not unread) and the stream is simply reminders →
  // conversations, which is correct.
  const [directionByPerson, setDirectionByPerson] =
    useState<ReadonlyMap<string, boolean>>(EMPTY_DIRECTIONS);
  useEffect(() => {
    let active = true;
    // Always resolves; an absent bridge / empty candidate set comes back unavailable-or-empty, which
    // we fold to an empty map (no unread tier). The setState is inside the async resolve, never sync.
    void getRecentDirections(candidateIds).then((res) => {
      if (!active) return;
      if (!res.available || res.directions.length === 0) {
        setDirectionByPerson((prev) => (prev === EMPTY_DIRECTIONS ? prev : EMPTY_DIRECTIONS));
        return;
      }
      const next = new Map<string, boolean>();
      for (const dir of res.directions) next.set(dir.personId, dir.isFromMe);
      setDirectionByPerson(next);
    });
    return () => {
      active = false;
    };
    // candidateKey captures the candidate set identity; candidateIds is derived from it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidateKey]);

  // Fold the sourced direction onto each conversation as `unread` (last message INBOUND). Unknown
  // direction leaves `unread` undefined, so the selector files it under the ordinary "rest" tier.
  const conversationsWithDirection = useMemo(
    () =>
      conversations.map((conv) => {
        const fromMe = directionByPerson.get(conv.personId);
        return fromMe === undefined ? conv : { ...conv, unread: fromMe === false };
      }),
    [conversations, directionByPerson],
  );

  // The pure selector owns ALL partitioning, ordering, and dedupe.
  const items = useMemo(
    () =>
      buildTodayStream(
        { conversations: conversationsWithDirection, nudges, birthdays: birthdayPeople, reconnect },
        { conversationWindowMs: CONVERSATION_WINDOW_MS },
      ),
    [conversationsWithDirection, nudges, birthdayPeople, reconnect],
  );

  const railInset = Platform.OS === 'web' ? desktopRailInset() : 0;

  const renderItem = ({ item }: { item: StreamItem }) => {
    switch (item.kind) {
      case 'conversation':
        return <ConversationRow conversation={item.conversation} styles={styles} />;
      case 'birthday':
        return (
          <View style={styles.cardSlot}>
            <TodayConnectCard person={item.person} birthdayToday onReached={NOOP} />
          </View>
        );
      case 'nudge':
        return (
          <View style={styles.cardSlot}>
            <TodayConnectCard person={item.person} onReached={NOOP} />
          </View>
        );
      case 'caughtUp':
        return (
          <CaughtUpSection
            styles={styles}
            isDark={isDark}
            onAssistant={() => startAssistant({ skipIntro: true })}
          />
        );
      case 'end':
        return (
          <View style={styles.cardSlot}>
            <Card style={[styles.messageCard, !isDark && styles.cardLight]}>
              <Display style={styles.messageTitle}>{"That's everyone for now."}</Display>
              <Muted style={styles.messageHint}>
                {"You've reached out to everyone in your circles. Beautiful work."}
              </Muted>
            </Card>
          </View>
        );
    }
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top + Spacing.lg }]}>
      <FlatList
        data={items}
        keyExtractor={(item) => item.key}
        renderItem={renderItem}
        contentContainerStyle={[
          styles.listContent,
          { paddingLeft: railInset, paddingBottom: insets.bottom + Spacing.xxxl },
        ]}
        ListHeaderComponent={
          <View style={styles.header}>
            <Eyebrow>{todayLabel()}</Eyebrow>
            <Display style={styles.headline}>
              Your <DisplayEm>inbox</DisplayEm>
            </Display>
            <Muted style={styles.subhead}>
              Recent conversations, nudges, and birthdays — all in one place.
            </Muted>
          </View>
        }
        showsVerticalScrollIndicator={false}
      />
      {assistantDialog}
    </View>
  );
}

const NOOP = () => {};

/**
 * One recent-conversation row: avatar, name, last-message snippet, and a compact
 * relative time. On desktop the snippet lazily hydrates from the message bridge;
 * elsewhere (the phone) it degrades to the person's usual-channel subtitle. The
 * row body is a button that opens the existing person detail + compose path; a
 * trailing "Reply" toggle expands an INLINE quick-reply below the row so the user
 * can send without leaving the stream. The reply reuses the SAME channel
 * resolution + send primitives as the desktop compose bar (see the quick-reply
 * helper), preferring the aggressive WhatsApp auto-send bridge with a prefill
 * fallback. Read-only stream items (birthday/nudge/caughtUp/end) never render it.
 */
const ConversationRow = memo(function ConversationRow({
  conversation,
  styles,
}: {
  conversation: StreamConversation;
  styles: ReturnType<typeof makeStyles>;
}) {
  const router = useRouter();
  const displayName = useDisplayName();
  const c = useColors();
  const [snippet, setSnippet] = useState<string | undefined>(conversation.snippet);
  const [fromMe, setFromMe] = useState<boolean>(conversation.fromMe ?? false);

  // Inline quick-reply state (expand-on-tap). Collapsed by default so the stream keeps its compact,
  // read-only feel until the user chooses to reply to THIS row.
  const [replyOpen, setReplyOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    // Desktop-only: pull just the latest message to preview. Bounded to this one
    // visible row, so the stream never bulk-fetches threads. Guarded against a
    // late resolve after unmount / a row recycle.
    if (conversation.snippet || !isMessagesThreadAvailable()) return;
    let active = true;
    void getThread({ personId: conversation.personId, limit: 1 }).then((res) => {
      if (!active || !res.available || res.items.length === 0) return;
      const last = res.items[res.items.length - 1];
      setSnippet(last.text);
      setFromMe(!!last.isFromMe);
    });
    return () => {
      active = false;
    };
  }, [conversation.personId, conversation.snippet]);

  const subtitle = snippet
    ? `${fromMe ? 'You: ' : ''}${snippet}`
    : conversation.fallbackSubtitle;
  const name = displayName(conversation.name);

  // ── Quick-reply target resolution ──
  // Reuse the desktop compose bar's channel resolution: Messages can address any handle; WhatsApp needs
  // phone digits. `person/[id].tsx` threads `phone` + `preferredTextChannel`; we do the same here (email
  // handles aren't carried in the stream shape — see the deferred note in the PR summary).
  const phone = conversation.phone;
  const messagesHandle = (phone ?? '').trim();
  const waDigits = phone ? whatsappDigits(phone) : '';
  const messagesViable = messagesHandle.length > 0;
  const whatsappViable = waDigits.length > 0;
  const resolvedChannel = resolveTextChannelWithDefault(
    { phone: phone ?? undefined, preferredTextChannel: conversation.preferredTextChannel },
    getDefaultTextChannelSync(),
  );
  const sendPath = resolveQuickReplySendPath({
    resolvedChannel,
    messagesViable,
    whatsappViable,
    whatsappAutoSendAvailable: isWhatsappAutoSendAvailable(),
  });
  const canReply = sendPath !== 'none';
  const canSend = draft.trim().length > 0 && !sending && canReply;

  const onDraftChange = (text: string) => {
    setDraft(text);
    if (note) setNote(null);
    if (error) setError(null);
    if (hint) setHint(null);
  };

  // Send is best-effort and never throws out of the UI: any failure keeps the typed text and surfaces a
  // quiet caption. Routing + fallbacks live in the pure `runQuickReplySend` orchestrator; here we just
  // reflect the outcome (clear vs keep the text, log a touchpoint on any launch, offer a grant hint).
  const handleSend = async () => {
    const body = draft.trim();
    if (!body || sending || !canReply) return;
    setSending(true);
    setError(null);
    setNote(null);
    try {
      const outcome = await runQuickReplySend(
        { path: sendPath, handle: messagesHandle, phone: phone ?? '', body },
        {
          sendWhatsappAuto,
          openWhatsAppPrefill: (p, b) => openText('whatsapp', p, b),
          sendMessage: sendDesktopMessage,
          openComposer: openDesktopTextComposer,
        },
      );
      switch (outcome.status) {
        case 'sent':
          addTouchpoint(conversation.personId, 'text');
          setDraft('');
          setNote('Sent ✓');
          break;
        case 'whatsapp-prefilled':
          // The draft is now in WhatsApp's composer (auto-send bridge prefill-only, or the plain deep
          // link) — clear the inline input and log the launch, mirroring ConversationSection.
          addTouchpoint(conversation.personId, 'text');
          setDraft('');
          setNote('Opened in WhatsApp');
          if (outcome.needsAccessibilityPermission) {
            setHint(
              'Turn on Accessibility for Dunbar in System Settings ▸ Privacy & Security so WhatsApp ' +
                'sends automatically. Until then it opens with your message ready to send.',
            );
          }
          break;
        case 'messages-prefilled':
          // Copy-and-open: KEEP the typed text — the user pastes it into Messages (same as the compose bar).
          addTouchpoint(conversation.personId, 'text');
          setNote('Opened Messages — paste to send');
          if (outcome.needsAutomationPermission) {
            setHint(
              'Enable one-tap send in macOS Settings ▸ Privacy & Security ▸ Automation so Dunbar can ' +
                'send in Messages directly.',
            );
          }
          break;
        case 'error':
          setError(outcome.message);
          break;
      }
    } catch {
      setError("Couldn't send. Try again.");
    } finally {
      setSending(false);
    }
  };

  // Enter-to-send (web), Shift+Enter for a newline. A no-op elsewhere / for other keys — mirrors the
  // desktop compose bar's key handling.
  const onKeyPress = (e: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
    if (Platform.OS !== 'web') return;
    const native = e.nativeEvent as TextInputKeyPressEventData & { shiftKey?: boolean };
    if (native.key === 'Enter' && !native.shiftKey) {
      e.preventDefault?.();
      void handleSend();
    }
  };

  return (
    <View style={styles.rowWrap}>
      <View style={styles.rowLine}>
        <Pressable
          testID={`conversation-row-${conversation.personId}`}
          onPress={() => router.push(`/person/${conversation.personId}`)}
          accessibilityRole="button"
          accessibilityLabel={`Open conversation with ${name}`}
          style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
          <Avatar
            id={conversation.personId}
            initials={conversation.initials}
            photoUri={conversation.photoUri}
            size={46}
          />
          <View style={styles.rowBody}>
            <View style={styles.rowTop}>
              <Title style={styles.rowName} numberOfLines={1}>
                {name}
              </Title>
              <Muted style={styles.rowTime}>{formatRelative(conversation.lastMessageAt)}</Muted>
            </View>
            {subtitle ? (
              <Muted style={styles.rowSnippet} numberOfLines={1}>
                {subtitle}
              </Muted>
            ) : null}
          </View>
        </Pressable>
        {canReply ? (
          <Pressable
            testID={`conversation-reply-toggle-${conversation.personId}`}
            onPress={() => setReplyOpen((open) => !open)}
            accessibilityRole="button"
            accessibilityState={{ expanded: replyOpen }}
            accessibilityLabel={replyOpen ? `Close reply to ${name}` : `Reply to ${name}`}
            style={({ pressed }) => [styles.replyToggle, pressed && styles.rowPressed]}>
            <Body style={styles.replyToggleText}>{replyOpen ? 'Close' : 'Reply'}</Body>
          </Pressable>
        ) : null}
      </View>
      {replyOpen && canReply ? (
        <View style={styles.replyBox}>
          <View style={styles.replyRow}>
            <TextInput
              testID={`conversation-reply-input-${conversation.personId}`}
              style={styles.replyInput}
              value={draft}
              onChangeText={onDraftChange}
              onKeyPress={onKeyPress}
              placeholder={`Message ${name}…`}
              placeholderTextColor={c.faint}
              multiline
              editable={!sending}
              accessibilityLabel={`Message to ${name}`}
            />
            <Pressable
              onPress={handleSend}
              disabled={!canSend}
              accessibilityRole="button"
              accessibilityState={{ disabled: !canSend }}
              accessibilityLabel={`Send reply to ${name}`}
              style={({ pressed }) => [
                styles.replySendBtn,
                !canSend && styles.replySendBtnDisabled,
                pressed && styles.rowPressed,
              ]}>
              <Body style={styles.replySendText}>Send</Body>
            </Pressable>
          </View>
          {note ? (
            <Muted style={styles.replyNote} accessibilityLiveRegion="polite">
              {note}
            </Muted>
          ) : null}
          {error ? (
            <Muted style={styles.replyError} accessibilityRole="alert">
              {error}
            </Muted>
          ) : null}
          {hint ? <Muted style={styles.replyHint}>{hint}</Muted> : null}
        </View>
      ) : null}
    </View>
  );
});

/**
 * The "all caught up" divider + ✦ Assistant section, shown as today's marker
 * between the live body and the reconnect feed. Reuses the classic deck's
 * Assistant launcher (same `skipIntro` behaviour).
 */
function CaughtUpSection({
  styles,
  isDark,
  onAssistant,
}: {
  styles: ReturnType<typeof makeStyles>;
  isDark: boolean;
  onAssistant: () => void;
}) {
  return (
    <View style={styles.cardSlot}>
      <Card style={[styles.caughtUpCard, !isDark && styles.cardLight]}>
        <Title style={styles.caughtUpTitle}>{"You're all caught up."}</Title>
        <Muted style={styles.caughtUpHint}>
          Below are a few friends worth reconnecting with.
        </Muted>
        <Button
          label="✦ Use Dunbar Assistant"
          variant="outline"
          onPress={onAssistant}
          style={styles.assistantBtn}
        />
      </Card>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: c.bg,
    },
    listContent: {
      paddingHorizontal: Spacing.xl,
    },
    header: {
      gap: Spacing.xs,
      paddingBottom: Spacing.lg,
    },
    headline: {
      marginTop: 2,
    },
    subhead: {
      marginTop: 8,
      fontSize: 13,
    },
    // Wraps a conversation row + its (optional) expanded inline reply, carrying the divider so it spans
    // the full width beneath both.
    rowWrap: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    // The row's top line: the tappable body (opens detail) + the trailing Reply toggle.
    rowLine: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    row: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 12,
    },
    rowPressed: {
      opacity: 0.6,
    },
    // The compact "Reply" affordance at the row's trailing edge; toggles the inline composer below.
    replyToggle: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    replyToggleText: {
      fontSize: 12.5,
      fontWeight: '600',
      color: c.accent,
    },
    // The expand-on-tap inline reply composer, shown below the row line when open.
    replyBox: {
      paddingBottom: 12,
      gap: 6,
    },
    replyRow: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      gap: 8,
    },
    replyInput: {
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
    replySendBtn: {
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderRadius: Radius.md,
      backgroundColor: c.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    replySendBtnDisabled: {
      opacity: 0.4,
    },
    replySendText: {
      color: c.white,
      fontSize: 14,
      fontWeight: '700',
    },
    replyNote: {
      fontSize: 11.5,
      color: c.accent,
    },
    replyError: {
      fontSize: 11.5,
      color: c.accent,
    },
    replyHint: {
      fontSize: 11.5,
      color: c.faint,
    },
    rowBody: {
      flex: 1,
      gap: 3,
    },
    rowTop: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    rowName: {
      flexShrink: 1,
      fontSize: 16,
    },
    rowTime: {
      fontSize: 12,
      color: c.faint,
    },
    rowSnippet: {
      fontSize: 13,
      color: c.faint,
    },
    cardSlot: {
      paddingVertical: Spacing.md,
    },
    messageCard: {
      alignItems: 'center',
      justifyContent: 'center',
      gap: 10,
      paddingVertical: Spacing.xxxl,
      paddingHorizontal: Spacing.xl,
    },
    messageTitle: {
      textAlign: 'center',
    },
    messageHint: {
      textAlign: 'center',
      fontSize: 13,
    },
    caughtUpCard: {
      gap: 10,
      paddingVertical: Spacing.xl,
      paddingHorizontal: Spacing.xl,
    },
    // Light-only surface lift so the message/caught-up cards separate from the
    // Today background; shared with every other tab surface. Dark mode is flat.
    cardLight: lightCardLift(c),
    caughtUpTitle: {
      fontSize: 18,
    },
    caughtUpHint: {
      fontSize: 13,
    },
    assistantBtn: {
      marginTop: Spacing.sm,
      alignSelf: 'flex-start',
      width: 'auto',
    },
  });
