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
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/Avatar';
import { BullseyeGlyph } from '@/components/BullseyeGlyph';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ConversationSection } from '@/components/ConversationSection';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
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
import { desktopRailInset, isDesktopShell } from '@/lib/desktop-shell';
import { openDesktopTextComposer, sendDesktopMessage } from '@/lib/desktop-text';
import { formatRelative } from '@/lib/format';
import { getThread, isMessagesThreadAvailable } from '@/lib/messages-bridge';
import { deriveNote, selectReconnectFeed } from '@/lib/rhythm';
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
 * inputs — today's nudges, in-scope birthdays, the reconnect feed, and recent
 * conversations — hands them to the pure {@link buildTodayStream} selector for
 * ALL ordering/dedupe, and renders the resulting `StreamItem[]` as a scrolling
 * `FlatList`. Today's reminders (birthdays + nudges) are pinned to the TOP and,
 * like the reconnect rows, render at the SAME compact footprint as a conversation
 * row so the whole stream reads as one uniform inbox. Tapping any row opens the
 * existing person detail (single-pane) or selects it into the right pane (desktop
 * two-pane) — exactly as the conversation rows do. No new send logic lives here.
 *
 * DESKTOP TWO-PANE: inside the Electron shell, when the usable width (window width
 * minus the {@link desktopRailInset}) clears {@link TWO_PANE_MIN_WIDTH}, the stream
 * becomes a master/detail split — the list stays on the LEFT and clicking a row
 * SELECTS that person, opening their full {@link ConversationSection} chat in the
 * RIGHT pane (empty-state placeholder until something is picked) instead of
 * navigating to `/person/[id]`. Below the breakpoint, or on the phone / a plain
 * browser (no shell), the single-pane behaviour is unchanged: a row press still
 * navigates to the person detail. The split is a pure presentation/layout concern;
 * `buildTodayStream` ordering is untouched.
 */

/** Max birthday cards to lead with (mirrors the classic deck's cap). */
const BIRTHDAY_CAP = 6;
/** Only surface conversations touched within this window as "recent". */
const CONVERSATION_WINDOW_MS = 45 * 24 * 60 * 60 * 1000;
/**
 * Minimum USABLE width (px, window width AFTER subtracting the 188px desktop rail
 * inset) at which the Today inbox splits into the two-pane master/detail layout on
 * desktop. Below this the list stays single-pane so the chat pane never gets
 * squeezed. ~900px leaves a comfortable ~360px list + ~540px chat after the rail.
 */
const TWO_PANE_MIN_WIDTH = 900;
/** Master-list content width (px) in two-pane mode; the rail inset is added on top. */
const LEFT_PANE_LIST_WIDTH = 360;

const EMPTY_IDS: ReadonlySet<string> = new Set();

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

  // The pure selector owns ALL ordering and dedupe: reminders (birthdays + nudges)
  // pinned to the top, then the single conversation tier, then reconnect.
  const items = useMemo(
    () =>
      buildTodayStream(
        { conversations, nudges, birthdays: birthdayPeople, reconnect },
        { conversationWindowMs: CONVERSATION_WINDOW_MS },
      ),
    [conversations, nudges, birthdayPeople, reconnect],
  );

  const railInset = Platform.OS === 'web' ? desktopRailInset() : 0;

  // Two-pane (master/detail) gate: ONLY inside the desktop shell AND once the
  // usable width (window minus the rail inset) clears the breakpoint. Below it, or
  // on the phone / a plain browser, we stay single-pane and rows navigate as before.
  const { width } = useWindowDimensions();
  const twoPane = isDesktopShell() && width - railInset >= TWO_PANE_MIN_WIDTH;

  // Selection lives HERE (the stream owns the master list): the id of the row whose
  // chat is shown in the right pane. Only READ in two-pane mode — single-pane rows
  // navigate instead and never consult it — so a value set on a wide desktop simply
  // lies dormant if the window is narrowed to one pane, and transparently restores
  // that person's chat if it's widened back. No effect/cleanup needed.
  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(null);

  const renderItem = ({ item }: { item: StreamItem }) => {
    switch (item.kind) {
      case 'conversation':
        return (
          <ConversationRow
            conversation={item.conversation}
            styles={styles}
            twoPane={twoPane}
            selected={twoPane && selectedPersonId === item.conversation.personId}
            onSelect={setSelectedPersonId}
          />
        );
      case 'birthday':
        return (
          <ReminderRow
            person={item.person}
            variant="birthday"
            styles={styles}
            twoPane={twoPane}
            selected={twoPane && selectedPersonId === item.person.id}
            onSelect={setSelectedPersonId}
          />
        );
      case 'nudge':
        return (
          <ReminderRow
            person={item.person}
            variant={item.reconnect ? 'reconnect' : 'nudge'}
            styles={styles}
            twoPane={twoPane}
            selected={twoPane && selectedPersonId === item.person.id}
            onSelect={setSelectedPersonId}
          />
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

  // In two-pane mode the rail inset is reserved by the LEFT pane wrapper, so the
  // list's own content padding drops it (avoiding a double inset); single-pane
  // keeps insetting the list content exactly as before.
  const list = (
    <FlatList
      data={items}
      keyExtractor={(item) => item.key}
      renderItem={renderItem}
      contentContainerStyle={[
        styles.listContent,
        {
          paddingLeft: twoPane ? undefined : railInset,
          paddingBottom: insets.bottom + Spacing.xxxl,
        },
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
  );

  if (twoPane) {
    const selectedPerson = selectedPersonId ? liveById.get(selectedPersonId) : undefined;
    return (
      <View style={[styles.root, { paddingTop: insets.top + Spacing.lg }]}>
        <View style={styles.split}>
          {/* LEFT: the master list, held to a fixed width and inset past the rail. */}
          <View style={[styles.leftPane, { paddingLeft: railInset, width: railInset + LEFT_PANE_LIST_WIDTH }]}>
            {list}
          </View>
          {/* RIGHT: the selected person's full chat, or a placeholder when nothing's picked. */}
          <View style={styles.rightPane}>
            {selectedPerson ? (
              <RightPaneChat person={selectedPerson} styles={styles} />
            ) : (
              <EmptyPane styles={styles} />
            )}
          </View>
        </View>
        {assistantDialog}
      </View>
    );
  }

  return (
    <View style={[styles.root, { paddingTop: insets.top + Spacing.lg }]}>
      {list}
      {assistantDialog}
    </View>
  );
}

/**
 * The RIGHT pane of the desktop two-pane inbox: a fixed header (avatar + name,
 * pressable to open the full person detail) above the selected friend's live
 * {@link ConversationSection}, rendered in `fillHeight` (PANE) mode so it fills the
 * pane — the messages region scrolls and the compose bar pins to the bottom (like
 * Messages/WhatsApp) rather than flowing inline. The section is handed the SAME props
 * `person/[id].tsx` passes — `personId`, `personName` (display-name ordered), `handle`
 * (`phone ?? email`), `phone`, `preferredTextChannel` — plus `fillHeight`, and minus
 * the optional `focus`/`linkedin` (no deep-link context or LinkedIn surface here).
 * `ConversationSection` renders nothing without the desktop message bridge, which is
 * fine: this pane only exists inside the shell, where the bridge is present.
 */
const RightPaneChat = memo(function RightPaneChat({
  person,
  styles,
}: {
  person: Person;
  styles: ReturnType<typeof makeStyles>;
}) {
  const router = useRouter();
  const displayName = useDisplayName();
  const name = displayName(person.name);
  return (
    <View style={styles.rightPaneInner}>
      <Pressable
        testID={`right-pane-header-${person.id}`}
        onPress={() => router.push(`/person/${person.id}`)}
        accessibilityRole="button"
        accessibilityLabel={`Open ${name}'s profile`}
        style={({ pressed }) => [styles.rightHeader, pressed && styles.rowPressed]}>
        <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={40} />
        <View style={styles.rightHeaderBody}>
          <Title style={styles.rightHeaderName} numberOfLines={1}>
            {name}
          </Title>
          <Muted style={styles.rightHeaderHint} numberOfLines={1}>
            View profile
          </Muted>
        </View>
      </Pressable>
      {/* Full-height chat: no outer page-scroll here — `ConversationSection` in `fillHeight` mode owns
          its own scrolling messages region and pins the compose bar to the bottom of the pane. */}
      <View style={styles.rightChatFill}>
        <ConversationSection
          personId={person.id}
          personName={name}
          handle={person.phone ?? person.email ?? undefined}
          phone={person.phone ?? undefined}
          preferredTextChannel={person.preferredTextChannel}
          fillHeight
        />
      </View>
    </View>
  );
});

/** The right pane's resting state: a centred, muted placeholder until a row is picked. */
function EmptyPane({ styles }: { styles: ReturnType<typeof makeStyles> }) {
  return (
    <View style={styles.emptyPane} testID="today-two-pane-empty">
      <Display style={styles.emptyTitle}>Select a conversation</Display>
      <Muted style={styles.emptyHint}>
        Pick someone on the left to see your chat with them here.
      </Muted>
    </View>
  );
}

/**
 * The subtitle line for a compact reminder row, differentiating its type:
 * a birthday wears the same "🎂 Birthday today" copy as the classic card's badge;
 * a nudge / reconnect row shows its rhythm reason ("It's been a while", "Coming
 * due", …) and degrades to the person's usual-channel label when no note applies.
 *
 * `isRhythmNote` is true ONLY when the text is a live rhythm-status note from
 * `deriveNote` (not the birthday copy or the plain channel-label fallback), so the
 * row can prefix it with the brand bullseye glyph and nothing else.
 */
function reminderSubtitle(
  person: Person,
  variant: ReminderVariant,
): { text: string; isRhythmNote: boolean } {
  if (variant === 'birthday') return { text: '🎂 Birthday today', isRhythmNote: false };
  const note = deriveNote({
    circle: person.circle,
    cadence: person.cadence,
    lastContactDays: person.lastContactDays,
    intervalDays: person.intervalDays,
  });
  return note ? { text: note.note, isRhythmNote: true } : { text: person.channelLabel, isRhythmNote: false };
}

type ReminderVariant = 'birthday' | 'nudge' | 'reconnect';

/**
 * A compact reminder row for a birthday / nudge / reconnect person, sized to
 * MATCH {@link ConversationRow} (same 46px avatar, vertical padding, name line,
 * subtitle line, and the shared hairline divider via `rowWrap`) so the reminders
 * read as part of the same uniform inbox rather than as oversized cards. The whole
 * row is a single pressable that behaves EXACTLY like a conversation row: tapping
 * it selects the person into the right pane (desktop two-pane) or navigates to
 * `/person/[id]` (single-pane), where the full Text / Call / Email set lives.
 *
 * A nudge / reconnect row's rhythm-status subtitle ("In rhythm", "Coming due", …)
 * is prefixed with the brand {@link BullseyeGlyph}; the birthday copy and the
 * plain channel-label fallback are not (they aren't rhythm notes).
 */
const ReminderRow = memo(function ReminderRow({
  person,
  variant,
  styles,
  twoPane,
  selected,
  onSelect,
}: {
  person: Person;
  variant: ReminderVariant;
  styles: ReturnType<typeof makeStyles>;
  /** Desktop master/detail mode: a row press SELECTS (opens the right pane) instead of navigating. */
  twoPane: boolean;
  /** True when this row is the one shown in the right pane — gets the selected background. */
  selected: boolean;
  /** Selection setter owned by `TodayStream`; called on press in two-pane mode. */
  onSelect: (id: string) => void;
}) {
  const router = useRouter();
  const displayName = useDisplayName();
  const name = displayName(person.name);
  const { text: subtitle, isRhythmNote } = reminderSubtitle(person, variant);
  // Only a birthday carries a real "today" label in the time slot; a nudge /
  // reconnect has no message time, so we show nothing there rather than faking one.
  const timeLabel = variant === 'birthday' ? 'Today' : null;

  return (
    <View style={styles.rowWrap}>
      <View style={styles.rowLine}>
        <Pressable
          testID={`reminder-row-${person.id}`}
          onPress={() => (twoPane ? onSelect(person.id) : router.push(`/person/${person.id}`))}
          accessibilityRole="button"
          accessibilityLabel={`Open ${name}`}
          accessibilityState={twoPane ? { selected } : undefined}
          style={({ pressed }) => [
            styles.row,
            selected && styles.rowSelected,
            pressed && styles.rowPressed,
          ]}>
          <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={46} />
          <View style={styles.rowBody}>
            <View style={styles.rowTop}>
              <Title style={styles.rowName} numberOfLines={1}>
                {name}
              </Title>
              {timeLabel ? <Muted style={styles.rowTime}>{timeLabel}</Muted> : null}
            </View>
            {isRhythmNote ? (
              <View style={styles.rowSnippetRow}>
                <BullseyeGlyph testID="bullseye-glyph" size={14} />
                <Muted style={styles.rowSnippet} numberOfLines={1}>
                  {subtitle}
                </Muted>
              </View>
            ) : (
              <Muted style={styles.rowSnippet} numberOfLines={1}>
                {subtitle}
              </Muted>
            )}
          </View>
        </Pressable>
      </View>
    </View>
  );
});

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
 *
 * In two-pane mode the inline "Reply" affordance is HIDDEN: the right pane already
 * hosts a full {@link ConversationSection} composer, so an in-row quick-reply would
 * be redundant (and would compete with the pane). It stays in single-pane mode,
 * where there is no side chat. A press then SELECTS the row (opening the right
 * pane) rather than navigating to `/person/[id]`.
 */
const ConversationRow = memo(function ConversationRow({
  conversation,
  styles,
  twoPane,
  selected,
  onSelect,
}: {
  conversation: StreamConversation;
  styles: ReturnType<typeof makeStyles>;
  /** Desktop master/detail mode: a row press SELECTS (opens the right pane) instead of navigating. */
  twoPane: boolean;
  /** True when this row is the one shown in the right pane — gets the selected background. */
  selected: boolean;
  /** Selection setter owned by `TodayStream`; called on press in two-pane mode. */
  onSelect: (id: string) => void;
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
          onPress={() =>
            twoPane
              ? onSelect(conversation.personId)
              : router.push(`/person/${conversation.personId}`)
          }
          accessibilityRole="button"
          accessibilityLabel={`Open conversation with ${name}`}
          accessibilityState={twoPane ? { selected } : undefined}
          style={({ pressed }) => [
            styles.row,
            selected && styles.rowSelected,
            pressed && styles.rowPressed,
          ]}>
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
        {canReply && !twoPane ? (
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
      {replyOpen && canReply && !twoPane ? (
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
    // Desktop two-pane (master/detail) shell: the list on the left, the chat on the right.
    split: {
      flex: 1,
      flexDirection: 'row',
    },
    // LEFT pane: fixed-width master list (width incl. the rail inset is set inline), with a
    // hairline separating it from the right chat pane.
    leftPane: {
      borderRightWidth: StyleSheet.hairlineWidth,
      borderRightColor: c.border,
    },
    // RIGHT pane: fills the remaining width and hosts the selected chat / empty placeholder.
    rightPane: {
      flex: 1,
    },
    rightPaneInner: {
      flex: 1,
    },
    // The right pane's header: avatar + name, pressable to open the full person detail.
    rightHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: Spacing.xl,
      paddingVertical: Spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    rightHeaderBody: {
      flex: 1,
      gap: 2,
    },
    rightHeaderName: {
      fontSize: 16,
    },
    rightHeaderHint: {
      fontSize: 12,
      color: c.accent,
    },
    // Full-height chat container for the right pane: flexes to fill the pane below the header so the
    // embedded `ConversationSection` (fillHeight) can scroll its messages and pin its compose bar.
    rightChatFill: {
      flex: 1,
      paddingHorizontal: Spacing.xl,
      paddingVertical: Spacing.lg,
    },
    // The right pane's resting placeholder before a conversation is chosen.
    emptyPane: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: Spacing.sm,
      paddingHorizontal: Spacing.xxxl,
    },
    emptyTitle: {
      textAlign: 'center',
    },
    emptyHint: {
      textAlign: 'center',
      fontSize: 13,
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
      // Comfortable left inset so the avatar doesn't hug the row/rail edge. Sits on
      // top of `listContent`'s Spacing.xl gutter (and, on desktop, the rail inset),
      // giving the avatar clear breathing room while the divider still spans full width.
      paddingLeft: Spacing.md,
    },
    // Selected-row treatment in two-pane mode: a subtle accent wash + rounded corners so
    // the master list marks which chat the right pane is showing, without shouting.
    rowSelected: {
      backgroundColor: c.accentWash,
      borderRadius: Radius.md,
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
    // A rhythm-status subtitle: the brand bullseye glyph + the note text, aligned
    // on one line with a small gap. `flexShrink` on the text keeps it truncating.
    rowSnippetRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
    },
    rowSnippet: {
      flexShrink: 1,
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
