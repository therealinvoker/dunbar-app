import { useRouter } from 'expo-router';
import { memo, useEffect, useMemo, useState } from 'react';
import { FlatList, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { TodayConnectCard } from '@/components/TodayConnectCard';
import { lightCardLift, type Palette, Spacing } from '@/constants/theme';
import type { Person } from '@/data/types';
import { useAssistant } from '@/hooks/use-assistant';
import { usePeople, useSetting, useTodayData } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useIsDark, useThemedStyles } from '@/hooks/use-theme';
import {
  BIRTHDAY_ENABLED_SETTING,
  BIRTHDAY_SCOPE_SETTING,
  type BirthdayScope,
  isBirthdayEnabled,
  parseScope,
  selectBirthdaysToday,
} from '@/lib/birthdays';
import { desktopRailInset } from '@/lib/desktop-shell';
import { formatRelative } from '@/lib/format';
import { getThread, isMessagesThreadAvailable } from '@/lib/messages-bridge';
import { selectReconnectFeed } from '@/lib/rhythm';
import {
  buildTodayStream,
  type StreamConversation,
  type StreamItem,
} from '@/lib/today-stream/build-stream';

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

  // The pure selector owns ALL ordering, interleaving, and dedupe.
  const items = useMemo(
    () =>
      buildTodayStream(
        { conversations, nudges, birthdays: birthdayPeople, reconnect },
        { conversationWindowMs: CONVERSATION_WINDOW_MS },
      ),
    [conversations, nudges, birthdayPeople, reconnect],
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
 * whole row is a button that opens the existing person detail + compose path.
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
  const [snippet, setSnippet] = useState<string | undefined>(conversation.snippet);
  const [fromMe, setFromMe] = useState<boolean>(conversation.fromMe ?? false);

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

  return (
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
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    rowPressed: {
      opacity: 0.6,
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
