import { useRouter } from 'expo-router';
import { Pin } from 'lucide-react-native';
import { memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  InteractionManager,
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
import { Popover } from '@/components/Popover';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { ComposeButton, ComposeOverlay } from '@/components/Today/ComposeOverlay';
import { lightCardLift, type Palette, Radius, Spacing } from '@/constants/theme';
import {
  addTouchpoint,
  createOrRestoreManualPerson,
  ensureMessagesContact,
  getSetting,
  setSetting,
} from '@/data/repository';
import type { Person } from '@/data/types';
import { useAssistant } from '@/hooks/use-assistant';
import {
  usePeopleWithStatus,
  useRecentConversationsWithStatus,
  useRecentlyUpdatedPeople,
  useSetting,
  useTodayData,
} from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useSelfPersonId } from '@/hooks/use-self-person';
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
import { formatPhonePretty, formatRelative, initialsFromName } from '@/lib/format';
import {
  getRecentDirections,
  getThread,
  type GroupThread,
  isMessagesThreadAvailable,
  isRecentDirectionsAvailable,
  isRecentDirectionsPushAvailable,
  openGroupThread,
  subscribeRecentDirections,
  type DirectionChannel,
  type RecentDirectionsResult,
} from '@/lib/messages-bridge';
import { perfLog, perfNow } from '@/lib/perf';
import { deriveNote, selectReconnectFeed } from '@/lib/rhythm';
import {
  getDefaultTextChannelSync,
  openText,
  resolveTextChannelWithDefault,
  whatsappDigits,
  type TextChannel,
} from '@/lib/text-client';
import {
  buildTodayStream,
  groupConversationId,
  type StreamConversation,
  type StreamItem,
  unsavedConversationId,
} from '@/lib/today-stream/build-stream';
import { resolveQuickReplySendPath, runQuickReplySend } from '@/lib/today-stream/quick-reply';
import { isWhatsappAutoSendAvailable, sendWhatsappAuto } from '@/lib/whatsapp-send';

/**
 * Vertical "unified inbox" for Today (Phase 1, READ-ONLY). Sources the stream
 * inputs — today's nudges, in-scope birthdays, recently-updated friends, the
 * reconnect feed, and recent conversations — hands them to the pure
 * {@link buildTodayStream} selector for ALL ordering/dedupe, and renders the
 * resulting `StreamItem[]` as a scrolling
 * `FlatList`. Today's reminders (birthdays + nudges + recently-updated) are pinned to the TOP and,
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

/** Max "Recently updated" reminder rows to lead with (mirrors the birthday cap). */
const RECENTLY_UPDATED_CAP = 6;
/**
 * Only surface conversations touched within this window as "recent". Widened from 45d → 180d so the
 * inbox shows more history. KEEP IN SYNC with `UNREAD_BADGE_WINDOW_MS` in dunbar-desktop/main.js — the
 * Dock unread count must count over the SAME window the stream draws, or the badge and list diverge.
 */
const CONVERSATION_WINDOW_MS = 180 * 24 * 60 * 60 * 1000;

/**
 * How many conversation rows the DEFAULT (`all`) view loads at a time. Recent + pinned threads sit
 * above the caught-up divider; older threads (interleaved with the reconnect feed) fill the rest of
 * the budget below it. Scrolling to the end grows the budget by another page (lazy-load) until the
 * whole windowed history is shown.
 */
const CONVERSATION_PAGE_SIZE = 100;

/**
 * Rows the FIRST paint's commit renders on a cold Today mount. Committing a full {@link
 * CONVERSATION_PAGE_SIZE} of conversation rows costs ~30ms/row (~3s at 100) EACH TIME TodayStream
 * re-renders, and it re-renders several times during boot (recent subset → full people list → directions
 * apply), so the un-budgeted inbox paid multiple stacked multi-second commits (measured: 3183 / 6111 /
 * 6984ms render+commit at budget 100 vs. none at budget 12). So the `all` view opens with a screenful,
 * paints, then grows to the full page after first paint (see the expand effect). Only the default `all`
 * view honours this budget; the flat filters and `handleEndReached` still page in {@link
 * CONVERSATION_PAGE_SIZE}. NOTE: the deeper fix is memoizing the rows so re-renders stop re-committing
 * them — this budget just keeps the count low through the churny boot window.
 */
const FIRST_PAINT_PAGE_SIZE = 12;

/**
 * How often (ms) the Stream re-reads live chat.db recency while it's open, so a
 * message you send/receive without leaving the inbox surfaces on its own. Paired
 * with a window-focus refresh (coming back from Messages updates immediately).
 * Desktop-only — the poll never arms off the shell (no `recentDirections` bridge).
 */
const RECENT_DIRECTIONS_POLL_MS = 15000;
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
 * Live per-person recency from the desktop Messages + WhatsApp bridge (see {@link getRecentDirections}).
 * `channel` is the app the newest message arrived on, so a reply can default to the medium the
 * conversation is actually happening in.
 */
type RecentDirectionMap = ReadonlyMap<
  string,
  { lastMessageAt: number; fromMe: boolean; unread: boolean; channel?: DirectionChannel }
>;

const EMPTY_DIRECTIONS: RecentDirectionMap = new Map();

/**
 * A recent 1:1 thread from the desktop bridge whose handle ISN'T a saved contact — an unknown number,
 * a shortcode, a business. Kept as its own tier (rather than being force-fit into `Person`) because
 * there is no card behind it: it renders from the handle alone and offers "Add contact" instead of a
 * profile. `name` is whatever macOS Contacts (or the WhatsApp profile) could resolve, and doubles as
 * the auto-file gate.
 */
type UnsavedThread = {
  handle: string;
  name: string | null;
  lastMessageAt: number;
  fromMe: boolean;
  unread: boolean;
  /** Which app the newest message came from, so a reply goes back the way it arrived. */
  channel?: DirectionChannel;
  /**
   * A name the counterpart introduced themselves as, detected in the thread (desktop reader). Advisory:
   * present only when `name` is null, and used to SUGGEST adding them — never to auto-file. Cleared
   * locally once the user dismisses the suggestion (see `SELF_INTRO_DISMISSED_KEY`).
   */
  suggestedName?: string | null;
};

const EMPTY_UNSAVED: UnsavedThread[] = [];

/**
 * Row title for an unsaved handle: a self-introduced name if one was detected, else an email as-is or a
 * phone prettified (`+1 (617) 653-0757`). A macOS/WhatsApp `name` always wins over a mere suggestion.
 */
function unsavedTitle(thread: UnsavedThread): string {
  if (thread.name) return thread.name;
  if (thread.suggestedName) return thread.suggestedName;
  return thread.handle.includes('@') ? thread.handle : formatPhonePretty(thread.handle);
}

/**
 * Map unsaved threads into conversation rows, so the inbox mirrors Messages: a number you aren't (yet)
 * tracking still shows its thread, time, snippet and unread dot, ordered by the same recency rule as
 * everyone else. The synthetic `personId` keeps the selector's dedupe and React keys intact, and
 * `handle` is what the row's thread fetch and "Add contact" action both address.
 */
function conversationsFromUnsaved(threads: UnsavedThread[]): StreamConversation[] {
  return threads.map((t) => {
    // A suggestion only counts when nothing authoritative already named the handle.
    const suggested = !t.name && t.suggestedName ? t.suggestedName : null;
    return {
      personId: unsavedConversationId(t.handle),
      name: unsavedTitle(t),
      // A Contacts-named handle (or a self-introduced suggestion) can show real initials; a bare number
      // has none (the avatar then renders as an empty tile, like the silhouette Messages shows).
      initials: t.name ? initialsFromName(t.name) : suggested ? initialsFromName(suggested) : '',
      lastMessageAt: t.lastMessageAt,
      fromMe: t.fromMe,
      unread: t.unread,
      unsaved: true,
      handle: t.handle,
      suggestedName: suggested,
      // Phone handles feed the quick-reply/WhatsApp resolution exactly as a friend's `phone` does.
      phone: t.handle.includes('@') ? undefined : t.handle,
      lastTextMedium: t.channel,
      // Signal WHY a bare number now shows a name, so the suggestion reads as a suggestion.
      fallbackSubtitle: suggested ? 'Introduced themselves' : 'Not in your contacts',
    };
  });
}

const EMPTY_GROUPS: GroupThread[] = [];

/** Settings key for the local group-read map (groupId → last-seen message timestamp). */
const GROUP_READS_KEY = 'today_group_reads_v1';

/**
 * Settings key for DISMISSED self-introduced-name suggestions (unsaved handle → ms dismissed). Purely
 * local: the desktop reader keeps detecting the intro, so without this a dismissed suggestion would
 * reappear on every refresh. A dismissed handle reverts to a bare unsaved number.
 */
const SELF_INTRO_DISMISSED_KEY = 'today_selfintro_dismissed_v1';

/**
 * Settings key for the local ARCHIVE map (conversationId → the `lastMessageAt` we saw when the user
 * archived it). Archiving is LOCAL and REVERSIBLE: it never touches Messages/WhatsApp (no scriptable
 * delete exists) — it just moves the row out of the inbox HERE. A conversation stays archived until a
 * NEWER message than the one we archived at arrives (then it resurfaces on its own), or the user
 * un-archives it. The stored string is retained from the earlier "remove from inbox" feature so an
 * existing hide isn't lost across the rename.
 */
const ARCHIVED_CONVOS_KEY = 'today_hidden_convos_v1';

/** Settings key for the local PIN map (conversationId → the ms timestamp the row was pinned). */
const PINNED_CONVOS_KEY = 'today_pinned_convos_v1';

/**
 * Settings key for the local MANUAL-UNREAD map (conversationId → the `lastMessageAt` when the user
 * marked it unread). Like the read map, macOS/WhatsApp can't store this for us; the flag holds until a
 * NEWER message arrives (any newer inbound is already unread; a newer outbound clears the intent).
 */
const MANUAL_UNREAD_KEY = 'today_manual_unread_v1';

/** PURE: a conversation is archived while we archived it at/after its newest message. */
function isConversationArchived(
  archived: Record<string, number>,
  personId: string,
  lastMessageAt: number,
): boolean {
  const archivedAt = archived[personId];
  return archivedAt != null && archivedAt >= lastMessageAt;
}

/** PURE: a conversation is pinned whenever it has any pin timestamp (independent of new messages). */
function isConversationPinned(pinned: Record<string, number>, personId: string): boolean {
  return pinned[personId] != null;
}

/** PURE: a conversation is manually-unread while we marked it at/after its newest message. */
function isManuallyUnread(
  manual: Record<string, number>,
  personId: string,
  lastMessageAt: number,
): boolean {
  const markedAt = manual[personId];
  return markedAt != null && markedAt >= lastMessageAt;
}

/** Return a copy of `map` without `key` (identity-stable when the key is absent — no needless write). */
function omitKey(map: Record<string, number>, key: string): Record<string, number> {
  if (!(key in map)) return map;
  const next = { ...map };
  delete next[key];
  return next;
}

/** The inbox filter/sort views, in tab order. */
const INBOX_FILTERS = ['all', 'unread', 'pinned', 'archived'] as const;
type InboxFilter = (typeof INBOX_FILTERS)[number];
const INBOX_FILTER_LABEL: Record<InboxFilter, string> = {
  all: 'All',
  unread: 'Unread',
  pinned: 'Pinned',
  archived: 'Archived',
};

/** The empty-state caption for a flat filter view (never shown for `all`, which always has markers). */
function emptyFilterLabel(filter: InboxFilter): string {
  switch (filter) {
    case 'unread':
      return 'No unread conversations.';
    case 'pinned':
      return 'No pinned conversations.';
    case 'archived':
      return 'Nothing archived.';
    default:
      return '';
  }
}

/**
 * Load a persisted `conversationId → timestamp` overlay once and persist every mutation. The inbox
 * keeps four of these for state macOS/WhatsApp can't store for us — local reads, manual-unread, pins,
 * and archive. `update` takes a reducer; returning the SAME object skips the write (no needless churn).
 */
function usePersistedNumberMap(
  key: string,
): [Record<string, number>, (fn: (prev: Record<string, number>) => Record<string, number>) => void] {
  const [map, setMap] = useState<Record<string, number>>({});
  useEffect(() => {
    let cancelled = false;
    void getSetting(key)
      .then((raw) => {
        if (cancelled || !raw) return;
        const parsed = JSON.parse(raw) as Record<string, number>;
        if (parsed && typeof parsed === 'object') setMap(parsed);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [key]);
  const update = useCallback(
    (fn: (prev: Record<string, number>) => Record<string, number>) => {
      setMap((prev) => {
        const next = fn(prev);
        if (next === prev) return prev;
        void setSetting(key, JSON.stringify(next)).catch(() => {});
        return next;
      });
    },
    [key],
  );
  return [map, update];
}

/**
 * Map recent GROUP threads into conversation rows, so the Today inbox mirrors the group activity both
 * Messages and WhatsApp show — the piece the 1:1 `unmatched`/`directions` tiers left out. Groups behave
 * like 1:1 rows: read AND unread recent groups surface (recency-ordered, window-trimmed), each carrying
 * its own `unread` flag so the "Unread" filter and the dot stay accurate. A group has no `Person` behind
 * it, so it carries a synthetic `personId` and the `group` flag; the renderer gives it a read-only
 * {@link GroupRow} (no reply/profile, since there's no single addressable contact).
 */
function conversationsFromGroups(
  groups: GroupThread[],
  reads: Record<string, number>,
): StreamConversation[] {
  return groups.map((g) => {
    const personId = groupConversationId(g.channel, g.id);
    // Locally "read" once opened (we can't write chat.db): the dot clears until a NEWER message than
    // the one we last saw arrives, at which point the group is unread again.
    const readAt = reads[personId] ?? 0;
    const stillUnread = g.unread && readAt < g.lastMessageAt;
    return {
    personId,
    name: g.name,
    initials: '',
    lastMessageAt: g.lastMessageAt,
    fromMe: g.isFromMe,
    unread: stillUnread,
    snippet: g.snippet || undefined,
    group: true,
    groupChannel: g.channel,
    participantCount: g.participantCount,
    // Reader keys for the in-app group pane: iMessage loads by chat ROWID, WhatsApp by its JID (= id).
    groupChatId: g.channel === 'whatsapp' ? undefined : g.chatId,
    groupJid: g.channel === 'whatsapp' ? g.id : undefined,
    fallbackSubtitle:
      g.participantCount > 0 ? `${g.participantCount} people` : 'Group message',
    };
  });
}

/** Stable empty item list rendered until the deferred people load resolves (avoids the caught-up flash). */
const EMPTY_STREAM_ITEMS: StreamItem[] = [];

/**
 * Map people into recency-ordered conversation inputs. Recency comes from live
 * chat.db when available (`directions`, desktop), which is authoritative and
 * always fresher than the phone-imported `p.lastContactAt` — otherwise the anchor
 * falls back to `lastContactAt`. A person with no real contact anchor is included
 * ONLY when live recency vouches for a recent message (so today's chats surface
 * even before an import catches up). On desktop each row lazily hydrates its
 * last-message snippet from the bridge; here we carry the recency anchor, the
 * "they/you last" direction, and a graceful fallback subtitle (the person's usual
 * channel) for the phone, where message bodies are absent.
 */
function conversationsFromPeople(
  people: Person[],
  directions: RecentDirectionMap,
): StreamConversation[] {
  const out: StreamConversation[] = [];
  for (const p of people) {
    const dir = directions.get(p.id);
    if (!p.hasRealContact && !dir) continue;
    out.push({
      personId: p.id,
      name: p.name,
      initials: p.initials,
      lastMessageAt: dir ? dir.lastMessageAt : p.lastContactAt,
      fromMe: dir ? dir.fromMe : undefined,
      // Real unread state comes only from live chat.db (desktop). Absent ⇒ not unread.
      unread: dir ? dir.unread : undefined,
      photoUri: p.photoUri,
      circle: p.circle,
      fallbackSubtitle: p.channelLabel,
      // Threaded so the inline quick-reply can resolve the target channel + address a WhatsApp send,
      // the SAME two fields `person/[id].tsx` passes into `ConversationSection`.
      phone: p.phone ?? undefined,
      preferredTextChannel: p.preferredTextChannel,
      // The medium their newest message actually arrived on. Without this a reply to someone you only
      // ever WhatsApp would open Messages, because the resolver would fall through to the global
      // default. Ranks BELOW an explicit per-friend choice — see `resolveTextChannelWithDefault`.
      lastTextMedium: dir?.channel,
    });
  }
  return out;
}

/**
 * Map a flat conversation list into `conversation` stream items, pins first then newest first (the same
 * order the `all` view's selector uses). Used by the Unread / Pinned / Archived filter views, which
 * show ONLY their matching conversations — no reminders, reconnect, or caught-up markers.
 */
function conversationItems(list: StreamConversation[]): StreamItem[] {
  return [...list]
    .sort((a, b) => {
      if (!!b.pinned !== !!a.pinned) return a.pinned ? -1 : 1;
      if (b.lastMessageAt !== a.lastMessageAt) return b.lastMessageAt - a.lastMessageAt;
      return a.personId < b.personId ? -1 : a.personId > b.personId ? 1 : 0;
    })
    .map((c) => ({ kind: 'conversation' as const, key: `conversation-${c.personId}`, conversation: c }));
}

/**
 * The Lucide pin glyph a pinned row wears in its top line (before the timestamp). Wrapped in a View so
 * the "Pinned" accessibility label sits on a plain host node (findable in tests, announced to readers),
 * and tinted from the theme's muted ink so it reads as a quiet status marker, not an action.
 */
function PinIndicator() {
  const c = useColors();
  return (
    <View accessibilityLabel="Pinned">
      <Pin size={12} color={c.muted} />
    </View>
  );
}

/** How many placeholder rows the first-paint skeleton shows (a comfortable screenful). */
const SKELETON_ROW_COUNT = 8;

/**
 * First-paint loading affordance: a short column of placeholder conversation rows (avatar + two text
 * lines) shown while the inbox hydrates, so it reads as "loading" rather than a blank body that
 * suddenly pops. Purely presentational; carries an accessibility label so readers/tests can find it.
 */
const InboxSkeleton = memo(function InboxSkeleton() {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.skeletonWrap} accessibilityLabel="Loading conversations">
      {Array.from({ length: SKELETON_ROW_COUNT }).map((_, i) => (
        <View key={i} style={styles.skeletonRow}>
          <View style={styles.skeletonAvatar} />
          <View style={styles.skeletonLines}>
            <View style={[styles.skeletonLine, styles.skeletonLineName]} />
            <View style={[styles.skeletonLine, styles.skeletonLineSub]} />
          </View>
        </View>
      ))}
    </View>
  );
});

type TodayStreamProps = {
  /**
   * The Cards/Stream segmented control, injected by the `today.tsx` tab wrapper and rendered inside
   * the inbox header so switching views is available from the stream itself. Optional so the component
   * still renders standalone in tests.
   */
  viewToggle?: ReactNode;
};

// [tp6] TEMPORARY render-timing slot (remove with the rest of the perf instrumentation). Module-level +
// written through a void function so the React Compiler treats it as a side effect it can't hoist —
// unlike an in-component `const start = perfNow()`, which it cached into a constant and broke the metric.
let todayRenderStartMs = 0;
function markTodayRenderStart(): void {
  todayRenderStartMs = perfNow();
}

export default function TodayStream({ viewToggle }: TodayStreamProps) {
  // TEMPORARY (Today-mount attribution). Records THIS render's start into a module-level slot via a
  // side-effecting call. This replaces a plain `const __renderStart = perfNow()`, which the React
  // Compiler cached as a constant (so the old `render+commit` marks degenerated into "elapsed since the
  // FIRST render" — e.g. a bogus 207074ms). A void call the compiler can't hoist keeps it per-render.
  markTodayRenderStart();
  // [tp6] full render→commit time for the WHOLE Today tree (fires after React commits children, so a big
  // value here vs the <40ms render-body marks pins a freeze to the COMMIT phase; a small value means the
  // concurrent longtask is other work). Fires every commit; gated >40ms.
  useLayoutEffect(() => {
    const d = perfNow() - todayRenderStartMs;
    if (d > 40) perfLog('today render+commit [tp6]', todayRenderStartMs);
  });
  const styles = useThemedStyles(makeStyles);
  const isDark = useIsDark();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { nudges } = useTodayData();
  // Status-aware so we can hold the body blank until the deferred first scan
  // resolves (see `streamReady`), instead of flashing the "all caught up" markers
  // over an empty list on first paint.
  const { value: rawPeople, loading: peopleLoading } = usePeopleWithStatus();
  // Fast first-paint subset (recent contacts only) so the inbox's live conversations render without
  // waiting on the full people scan. Replaced by `allPeople` the moment it lands (see `basePeople`).
  const { value: rawRecentPeople } = useRecentConversationsWithStatus();
  const selfPersonId = useSelfPersonId();
  // Drop the synthetic "You" card so the user never appears in their own inbox — matching the classic
  // deck (see `today.tsx`) and the nudges, which `useTodayData` already filters via `excludeSelfPerson`.
  const allPeople = useMemo(
    () => (selfPersonId ? rawPeople.filter((p) => p.id !== selfPersonId) : rawPeople),
    [rawPeople, selfPersonId],
  );
  const recentPeople = useMemo(
    () => (selfPersonId ? rawRecentPeople.filter((p) => p.id !== selfPersonId) : rawRecentPeople),
    [rawRecentPeople, selfPersonId],
  );
  // The people that feed the CONVERSATION rows. Prefer the full list once it lands; until then use the
  // fast recent subset so the inbox paints immediately. Reminders/birthdays/reconnect stay on
  // `allPeople` on purpose — they simply fill in when the full list arrives, exactly as before.
  const basePeople = useMemo(
    () => (allPeople.length > 0 ? allPeople : recentPeople),
    [allPeople, recentPeople],
  );
  // First-paint gate: nothing to show yet AND the full list is still loading. Once the fast query lands
  // (basePeople non-empty) we show conversations; if it lands empty we hold the skeleton until the full
  // scan resolves, so the "You're all caught up" markers never flash over a not-yet-loaded inbox.
  const hydrating = basePeople.length === 0 && peopleLoading;

  // [perf] first-paint instrumentation (DUNBAR_DEBUG only). Records how long after mount the two lists
  // that gate the inbox resolve, so a laggy open can be pinned to people-load vs the chat.db recency
  // scan (logged in the directions effect below) vs render. See lib/perf.ts.
  const mountAtRef = useRef(perfNow());
  const loggedBaseRef = useRef(false);
  const loggedAllRef = useRef(false);
  const firstLiveDataRef = useRef(false);
  useEffect(() => {
    if (!loggedBaseRef.current && basePeople.length > 0) {
      loggedBaseRef.current = true;
      perfLog('inbox basePeople ready', mountAtRef.current, { people: basePeople.length });
    }
  }, [basePeople.length]);
  useEffect(() => {
    if (!loggedAllRef.current && !peopleLoading) {
      loggedAllRef.current = true;
      perfLog('inbox allPeople resolved', mountAtRef.current, { people: allPeople.length });
    }
  }, [peopleLoading, allPeople.length]);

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

  // "Recently updated" friends (info updated within the 7-day window, kept in their home ring) — the
  // reminder tier that leads the inbox alongside birthdays/nudges. Sourced + ranked by the repository;
  // mapped through `liveById` so a row shows the freshest person data, and capped like birthdays.
  const recentlyUpdatedRaw = useRecentlyUpdatedPeople();
  const recentlyUpdatedPeople = useMemo(
    () =>
      recentlyUpdatedRaw
        .map((p) => liveById.get(p.id) ?? p)
        .slice(0, RECENTLY_UPDATED_CAP),
    [recentlyUpdatedRaw, liveById],
  );

  const reconnect = useMemo(
    () => (allPeople.length > 0 ? selectReconnectFeed(allPeople) : []),
    [allPeople],
  );

  // Live per-person Messages recency (desktop only). The phone-imported `lastContactAt` is only as
  // fresh as the last sync on desktop, so today's active chats can read as "yesterday" and sort too
  // low; the bridge reads chat.db directly to give each conversation its true latest-message time and
  // direction. Absent everywhere but the desktop shell, where it degrades to the `lastContactAt`
  // anchor. Best-effort: an unavailable/empty result simply leaves the existing anchors in place.
  const [directions, setDirections] = useState<RecentDirectionMap>(EMPTY_DIRECTIONS);
  // Unsaved threads (unknown numbers) from the same bridge read — rendered as their own conversation
  // rows so the inbox shows everything Messages does, not just people who already have a card.
  const [unsavedThreads, setUnsavedThreads] = useState<UnsavedThread[]>(EMPTY_UNSAVED);
  // Recent GROUP threads (Messages + WhatsApp) from the same bridge read — surfaced as their own
  // read-only rows so the inbox mirrors the group activity both apps show. Read AND unread recent
  // groups appear (like 1:1 rows); each carries its own `unread` flag for the dot and the Unread tab.
  const [groupThreads, setGroupThreads] = useState<GroupThread[]>(EMPTY_GROUPS);
  // Handles we've already attempted to auto-file this session, so a 15s poll doesn't re-fire the
  // create for the same unsaved thread before the new person lands in `allPeople` (the repository
  // dedupes cross-session; this just avoids redundant in-flight work between polls).
  const ensuredHandlesRef = useRef<Set<string>>(new Set());
  // P3 — signature of the LAST applied snapshot (only the fields the rows render/order on). The
  // background refresh fires on every focus/tick/push; without this guard each fire would replace the
  // directions Map (and the unsaved/group arrays) with fresh identities, re-rendering the whole stream
  // — and the open conversation pane — for data that didn't actually change. When the signature matches,
  // we skip all three setStates. Kept in a ref so it survives re-renders without being a dependency.
  const recentSigRef = useRef<string>('');
  useEffect(() => {
    // Keyed on `basePeople`, NOT `allPeople`: this is the live-recency/unread read from chat.db, and
    // basePeople is the fast recent subset until the full scan lands. Running it against the subset
    // first means unread dots + true message ordering fill in for the visible rows immediately, then
    // re-fire with the full id set the moment `allPeople` takes over — instead of every row sitting on
    // its stale `lastContactAt` anchor with no unread state until the ~600ms scan completes.
    if (!isRecentDirectionsAvailable() || basePeople.length === 0) return;
    let cancelled = false;
    const ids = basePeople.map((p) => p.id);

    // Apply one recentDirections snapshot — from the cache-first pull (`run`) OR the main-driven push
    // (P2). Both carry the SAME envelope (the desktop scan is computed with ALL contacts and ignores the
    // subset `ids`), so this handler is source-agnostic.
    const apply = (res: RecentDirectionsResult) => {
      if (cancelled || !res.available) return;
      const tApply = perfNow();
      const directionsList = Array.isArray(res.directions) ? res.directions : [];
      const cutoff = Date.now() - CONVERSATION_WINDOW_MS;

      const next = new Map<
        string,
        { lastMessageAt: number; fromMe: boolean; unread: boolean; channel?: DirectionChannel }
      >();
      for (const d of directionsList) {
        next.set(d.personId, {
          lastMessageAt: d.lastMessageAt,
          fromMe: d.isFromMe,
          unread: d.unread === true,
          channel: d.channel,
        });
      }

      // Mirror the Messages and WhatsApp inboxes for threads with NO saved contact. Two different
      // jobs here, and the difference is the whole point:
      //   • DISPLAY (all of them) — every unsaved thread in the recency window becomes a row, so an
      //     unknown number you can see in Messages is visible and countable in Today too.
      //   • AUTO-FILE (named only) — only a handle macOS Contacts (or a WhatsApp profile) could NAME
      //     is created as a contact in the intake ("New") circle. A nameless number stays unsaved: it
      //     must not clutter New with businesses and robocalls, so it lives as a row with an "Add
      //     contact" action until
      //     the user decides. `ensureMessagesContact` also dedupes against existing/suppressed
      //     people, so a create never double-files; once created, the person matches into
      //     `directions` on the next pass and drops out of this tier.
      //   NOTE: the auto-file side-effect runs BEFORE the no-op guard below, so a repeat snapshot still
      //   files any handle we haven't tried yet — the guard only suppresses redundant RE-RENDERS.
      const fresh: UnsavedThread[] = [];
      for (const t of res.unmatched ?? []) {
        if (t.lastMessageAt < cutoff) continue;
        fresh.push({
          handle: t.handle,
          name: t.name ?? null,
          lastMessageAt: t.lastMessageAt,
          fromMe: t.isFromMe,
          unread: t.unread === true,
          channel: t.channel,
          // A self-introduced name (desktop reader). Surfaced as a SUGGESTION only — it deliberately
          // does NOT satisfy the auto-file gate below (that stays macOS/WhatsApp-name only), so a
          // detected stranger is never silently filed; the user confirms via "Add contact".
          suggestedName: t.suggestedName ?? null,
        });
        if (!t.name) continue;
        if (ensuredHandlesRef.current.has(t.handle)) continue;
        ensuredHandlesRef.current.add(t.handle);
        void ensureMessagesContact({
          handle: t.handle,
          name: t.name,
          lastMessageAt: t.lastMessageAt,
          firstMessageAt: t.firstMessageAt,
          inContacts: t.inContacts === true,
        });
      }

      // Recent group threads: read-only rows the inbox surfaces (read AND unread) so groups show up
      // here ordered by recency alongside 1:1s, window-trimmed like everyone else. Each row keeps its
      // own `unread` flag, so the dot and the Unread tab stay accurate.
      const freshGroups = (res.groups ?? []).filter((g) => g.lastMessageAt >= cutoff);

      // P3 — bail before any setState when nothing the inbox renders changed. The signature covers only
      // the fields the rows read (recency / direction / unread / titles), so a background refresh that
      // returns identical data costs nothing and leaves the open conversation pane's identities stable.
      const sig = JSON.stringify({
        d: directionsList.map((d) => [
          d.personId,
          d.lastMessageAt,
          d.isFromMe ? 1 : 0,
          d.unread === true ? 1 : 0,
          d.channel ?? '',
        ]),
        u: fresh.map((t) => [t.handle, t.lastMessageAt, t.fromMe ? 1 : 0, t.unread ? 1 : 0, t.name ?? '']),
        g: freshGroups.map((g) => [
          `${g.channel}:${g.id}`,
          g.lastMessageAt,
          g.isFromMe ? 1 : 0,
          g.unread ? 1 : 0,
          g.name ?? '',
          g.snippet ?? '',
          g.participantCount ?? 0,
        ]),
      });
      if (sig === recentSigRef.current) {
        perfLog('inbox directions apply', tApply, { changed: 0 });
        return;
      }
      recentSigRef.current = sig;

      setDirections(next);
      setUnsavedThreads(fresh.length > 0 ? fresh : EMPTY_UNSAVED);
      setGroupThreads(freshGroups.length > 0 ? freshGroups : EMPTY_GROUPS);

      perfLog('inbox directions apply', tApply, {
        changed: 1,
        dirs: directionsList.length,
        unsaved: fresh.length,
        groups: freshGroups.length,
      });
      // The headline number: time from tab mount to the FIRST live recency/unread paint. With the
      // desktop cache-first IPC this should be a warm-hit ~single-digit ms; a large value means the
      // scan ran cold (see the main-process [perf] recentDirections logs) or people-load gated it.
      if (!firstLiveDataRef.current) {
        firstLiveDataRef.current = true;
        // [tp5] marker (temporary, remove with perf instrumentation) — headline first-paint number.
        perfLog('inbox first live paint [tp5]', mountAtRef.current, { dirs: directionsList.length });
      }
    };

    const run = () => {
      const t0 = perfNow();
      void getRecentDirections(ids).then((res) => {
        // Round-trip of the recentDirections IPC (renderer→main→renderer). On desktop a cache hit is
        // near-instant; a cold miss carries the full chat.db + WhatsApp scan, so a big number here
        // localizes the lag to the scan rather than render.
        perfLog('inbox recentDirections IPC', t0, { available: String(res.available), ids: ids.length });
        apply(res);
      });
    };

    // Pull once immediately. With the desktop cache-first IPC this is a WARM hit the moment the tab
    // mounts (the dock-badge refresher has already scanned in the background), so the inbox paints with
    // real recency/unread instead of kicking its own cold chat.db scan — the "we only load when you hit
    // Inbox" lag. On a rare cache miss it computes once and caches for everyone.
    run();

    const hasWindow =
      typeof window !== 'undefined' && typeof window.addEventListener === 'function';

    // P2 — prefer main's PUSH over a self-poll: main already re-scans for the dock badge on boot / focus
    // / resume / 30s, so subscribing means ONE scan feeds both the badge and the inbox (no duplicate
    // chat.db work, far fewer re-renders). We keep a lightweight `focus` reconcile (a cheap cache read)
    // so returning from Messages is instant even if a push was missed. Older desktop builds without the
    // push fall back to the historical self-poll (now cache-served, so each tick is cheap).
    const pushAvailable = isRecentDirectionsPushAvailable();
    const unsubscribe = pushAvailable ? subscribeRecentDirections(apply) : () => {};
    const interval = pushAvailable ? null : setInterval(run, RECENT_DIRECTIONS_POLL_MS);
    if (hasWindow) window.addEventListener('focus', run);

    return () => {
      cancelled = true;
      unsubscribe();
      if (interval) clearInterval(interval);
      if (hasWindow) window.removeEventListener('focus', run);
    };
  }, [basePeople]);

  // Saved people + unsaved handles form ONE conversation tier — the selector orders them together by
  // recency, so an unknown number that just messaged sits above a friend from yesterday.
  //
  // Four LOCAL overlays hold state Messages/WhatsApp won't store for us, each a personId → timestamp
  // map (personId is unique across people, unsaved handles, and groups):
  //   • reads        — the lastMessageAt seen when a row was opened → clears its unread dot until a
  //                    NEWER message arrives. (Kept the `group`-era key for back-compat.)
  //   • manualUnread — the lastMessageAt when the user "Mark as unread"; forces the dot back on (beats
  //                    both chat.db and `reads`) until a newer message arrives.
  //   • pinned       — the ms the row was pinned; pins sort to the top and bypass the recency window.
  //   • archived     — the lastMessageAt when archived; drops the row from the inbox (reversibly) until
  //                    a newer message arrives or the user un-archives.
  const [groupReads, updateReads] = usePersistedNumberMap(GROUP_READS_KEY);
  const [manualUnread, updateManualUnread] = usePersistedNumberMap(MANUAL_UNREAD_KEY);
  const [pinnedConvos, updatePinned] = usePersistedNumberMap(PINNED_CONVOS_KEY);
  const [archivedConvos, updateArchived] = usePersistedNumberMap(ARCHIVED_CONVOS_KEY);
  // Handles whose self-introduced-name SUGGESTION the user dismissed (handle → ms). A dismissed handle
  // reverts to a bare number and won't re-suggest, even though the reader keeps detecting the intro.
  const [dismissedSuggestions, updateDismissedSuggestions] = usePersistedNumberMap(
    SELF_INTRO_DISMISSED_KEY,
  );

  const dismissSuggestion = useCallback(
    (handle: string) => {
      if (!handle) return;
      updateDismissedSuggestions((prev) => (handle in prev ? prev : { ...prev, [handle]: Date.now() }));
    },
    [updateDismissedSuggestions],
  );

  // Apply dismissals before the rows are built: a dismissed handle keeps its thread but drops the
  // suggested name, so it renders as the plain unsaved number it was before the suggestion.
  const displayUnsaved = useMemo(
    () =>
      unsavedThreads.some((t) => t.suggestedName && dismissedSuggestions[t.handle])
        ? unsavedThreads.map((t) =>
            t.suggestedName && dismissedSuggestions[t.handle] ? { ...t, suggestedName: null } : t,
          )
        : unsavedThreads,
    [unsavedThreads, dismissedSuggestions],
  );

  // Opening a row reads it: record the read AND clear any manual-unread the user set on it.
  const markGroupRead = useCallback(
    (personId: string, lastMessageAt: number) => {
      updateReads((prev) => ((prev[personId] ?? 0) >= lastMessageAt ? prev : { ...prev, [personId]: lastMessageAt }));
      updateManualUnread((prev) => omitKey(prev, personId));
    },
    [updateReads, updateManualUnread],
  );

  // "Mark as unread": force the dot on, and drop any local read so it can't immediately re-clear.
  const markConversationUnread = useCallback(
    (personId: string, lastMessageAt: number) => {
      updateManualUnread((prev) =>
        (prev[personId] ?? 0) >= lastMessageAt ? prev : { ...prev, [personId]: lastMessageAt },
      );
      updateReads((prev) => omitKey(prev, personId));
    },
    [updateManualUnread, updateReads],
  );

  const togglePin = useCallback(
    (personId: string) => {
      updatePinned((prev) => (personId in prev ? omitKey(prev, personId) : { ...prev, [personId]: Date.now() }));
    },
    [updatePinned],
  );

  const archiveConversation = useCallback(
    (personId: string, lastMessageAt: number) => {
      updateArchived((prev) =>
        (prev[personId] ?? 0) >= lastMessageAt ? prev : { ...prev, [personId]: lastMessageAt },
      );
    },
    [updateArchived],
  );

  const unarchiveConversation = useCallback(
    (personId: string) => {
      updateArchived((prev) => omitKey(prev, personId));
    },
    [updateArchived],
  );

  // One decorated list: every conversation with its FINAL unread state (read override, then a manual
  // "mark unread" that beats it) and its `pinned` flag folded in. Archive is computed downstream so the
  // Archived view can still find rows this drops from the inbox.
  const decorated = useMemo(
    () =>
      [
        ...conversationsFromPeople(basePeople, directions),
        ...conversationsFromUnsaved(displayUnsaved),
        ...conversationsFromGroups(groupThreads, groupReads),
      ].map((c) => {
        let unread = c.unread;
        if (unread && (groupReads[c.personId] ?? 0) >= c.lastMessageAt) unread = false;
        if (isManuallyUnread(manualUnread, c.personId, c.lastMessageAt)) unread = true;
        return { ...c, unread, pinned: isConversationPinned(pinnedConvos, c.personId) };
      }),
    [basePeople, directions, displayUnsaved, groupThreads, groupReads, manualUnread, pinnedConvos],
  );

  const activeConversations = useMemo(
    () => decorated.filter((c) => !isConversationArchived(archivedConvos, c.personId, c.lastMessageAt)),
    [decorated, archivedConvos],
  );
  const archivedConversations = useMemo(
    () => decorated.filter((c) => isConversationArchived(archivedConvos, c.personId, c.lastMessageAt)),
    [decorated, archivedConvos],
  );

  // The inbox is what the `all` view (and the reminder/reconnect tiers) build from.
  const conversations = activeConversations;

  // Which filter/sort view is active (All / Unread / Pinned / Archived).
  const [filter, setFilter] = useState<InboxFilter>('all');
  // Lazy-load budget for the `all` view. Starts at {@link FIRST_PAINT_PAGE_SIZE} (a screenful) so the
  // cold mount's commit stays cheap through the boot re-render churn, then the effect below grows it to a
  // full page after first paint. Switching filters jumps straight to the full page — a user-initiated
  // navigation, not the cold-start path.
  const [visibleCount, setVisibleCount] = useState(FIRST_PAINT_PAGE_SIZE);
  const selectFilter = useCallback((f: InboxFilter) => {
    setFilter(f);
    setVisibleCount(CONVERSATION_PAGE_SIZE);
  }, []);

  // Two-phase row budget: grow the `all` view to a full page ONLY AFTER the first real (non-empty) data
  // commit has painted, keeping the multi-second 100-row reconcile OFF the cold-boot critical path.
  // Gated on `hydrating` flipping false — NOT a bare mount timer, which fires during the empty hydrating
  // window (no gestures to wait on) and grows the budget BEFORE the first populated commit, defeating the
  // point. This effect runs AFTER the commit that cleared `hydrating`, so that commit renders at
  // FIRST_PAINT_PAGE_SIZE; the interaction-deferred bump then backfills the rest. Monotonic: only ever
  // raises the budget, so a user who already paged past a full page via `handleEndReached` is untouched.
  useEffect(() => {
    if (hydrating) return;
    const handle = InteractionManager.runAfterInteractions(() => {
      setVisibleCount((v) => (v < CONVERSATION_PAGE_SIZE ? CONVERSATION_PAGE_SIZE : v));
    });
    return () => handle.cancel();
  }, [hydrating]);
  const unreadCount = useMemo(() => activeConversations.filter((c) => c.unread).length, [activeConversations]);
  const pinnedCount = useMemo(() => activeConversations.filter((c) => c.pinned).length, [activeConversations]);
  const archivedCount = archivedConversations.length;

  // The pure selector owns ALL ordering and dedupe for the DEFAULT (`all`) view: reminders (birthdays
  // + nudges) pinned to the top, then the single conversation tier (pins first), then reconnect. The
  // three flat filters (Unread / Pinned / Archived) skip reminders + reconnect and just list their
  // matching conversations, pins first, so the view is exactly what its tab says.
  const items = useMemo(() => {
    if (filter === 'all') {
      return buildTodayStream(
        { conversations, nudges, birthdays: birthdayPeople, recentlyUpdated: recentlyUpdatedPeople, reconnect },
        { conversationWindowMs: CONVERSATION_WINDOW_MS, maxConversations: visibleCount },
      );
    }
    const source =
      filter === 'archived'
        ? archivedConversations
        : filter === 'pinned'
          ? activeConversations.filter((c) => c.pinned)
          : activeConversations.filter((c) => c.unread);
    return conversationItems(source);
  }, [filter, visibleCount, conversations, activeConversations, archivedConversations, nudges, birthdayPeople, recentlyUpdatedPeople, reconnect]);

  // Grow the lazy-load budget when the user reaches the end — but only in `all` (the flat filters list
  // everything already) and only when we actually filled the current page (fewer rows than the budget
  // means we've hit the end of the windowed history, so there's nothing left to page to).
  const shownConversationCount = useMemo(
    () => items.reduce((n, item) => (item.kind === 'conversation' ? n + 1 : n), 0),
    [items],
  );
  const handleEndReached = useCallback(() => {
    if (filter !== 'all') return;
    setVisibleCount((v) => (shownConversationCount >= v ? v + CONVERSATION_PAGE_SIZE : v));
  }, [filter, shownConversationCount]);

  // The people list is DEFERRED, so the very first render has an empty set — which
  // builds to just the "all caught up" + "that's everyone" markers and flashes them
  // before the real conversations hydrate. Hold the body blank until the first scan
  // resolves; `loading` cleanly separates that from a genuinely-empty account (which
  // then correctly shows the caught-up marker).
  const displayItems = hydrating ? EMPTY_STREAM_ITEMS : items;

  // Per-row unread state (the blue dot) is read directly off each conversation's `unread`
  // (chat.db `is_read = 0`) in the row renderer. The Dock (⌘-Tab) + "Today" sidebar unread BADGE is
  // painted from the Electron MAIN process (see main.js refreshUnreadBadge) so the count stays live on
  // every tab — not just while this inbox is mounted — which is why the renderer no longer pushes it.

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

  // The "New message" compose window, launched from the header's compose button.
  const [composeOpen, setComposeOpen] = useState(false);

  // Picking a person in the compose window opens their FULL chat (history + compose bar) rather than a
  // cramped in-modal composer: two-pane selects the right pane, single-pane navigates to their thread.
  const openPersonFromCompose = useCallback(
    (personId: string) => {
      if (twoPane) setSelectedPersonId(personId);
      else router.push(`/person/${personId}`);
    },
    [twoPane, router],
  );

  // Right-click chat menu (desktop web): the conversation whose context menu is open, or null. The
  // Popover anchors at the last pointer-down — i.e. the row the user right-clicked.
  const [menuConv, setMenuConv] = useState<StreamConversation | null>(null);
  const closeRowMenu = useCallback(() => setMenuConv(null), []);
  const onMenuTogglePin = useCallback(() => {
    setMenuConv((conv) => {
      if (conv) togglePin(conv.personId);
      return null;
    });
  }, [togglePin]);
  const onMenuToggleUnread = useCallback(() => {
    setMenuConv((conv) => {
      if (conv) {
        if (conv.unread) markGroupRead(conv.personId, conv.lastMessageAt);
        else markConversationUnread(conv.personId, conv.lastMessageAt);
      }
      return null;
    });
  }, [markGroupRead, markConversationUnread]);
  const onMenuToggleArchive = useCallback(() => {
    setMenuConv((conv) => {
      if (conv) {
        if (isConversationArchived(archivedConvos, conv.personId, conv.lastMessageAt)) {
          unarchiveConversation(conv.personId);
        } else {
          archiveConversation(conv.personId, conv.lastMessageAt);
          // Clear a right-pane selection pointing at the row we just archived.
          setSelectedPersonId((sel) => (sel === conv.personId ? null : sel));
        }
      }
      return null;
    });
  }, [archivedConvos, archiveConversation, unarchiveConversation]);

  const renderItem = ({ item }: { item: StreamItem }) => {
    switch (item.kind) {
      case 'conversation':
        return (
          <RowContextMenuTrigger onMenu={() => setMenuConv(item.conversation)}>
            {item.conversation.group ? (
              <GroupRow
                conversation={item.conversation}
                styles={styles}
                twoPane={twoPane}
                selected={twoPane && selectedPersonId === item.conversation.personId}
                onSelect={setSelectedPersonId}
                onMarkRead={markGroupRead}
              />
            ) : (
              <ConversationRow
                conversation={item.conversation}
                styles={styles}
                twoPane={twoPane}
                selected={twoPane && selectedPersonId === item.conversation.personId}
                onSelect={setSelectedPersonId}
                onMarkRead={markGroupRead}
              />
            )}
          </RowContextMenuTrigger>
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
      case 'updated':
        return (
          <ReminderRow
            person={item.person}
            variant="updated"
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
      data={displayItems}
      keyExtractor={(item) => item.key}
      renderItem={renderItem}
      // Bounded, flex viewport so the list actually WINDOWS. Without an explicit flex + `minHeight:0`, the
      // FlatList grows to its content height (all `visibleCount` rows) instead of the pane's height, so
      // RN-Web's VirtualizedList had no viewport to clip against and mounted EVERY row — that's why a full
      // render committed ~100 heavy ConversationRows at ~26ms each (~2.6s), on mount AND whenever recency/
      // unread landed. With a bounded height it renders only the visible window (~a screenful), so every
      // commit is cheap regardless of how many conversations exist.
      style={styles.listFlex}
      // Windowing budget (web-safe: no removeClippedSubviews, which blanks rows on Chromium). Render a
      // screenful up front, then a few rows per batch as the user scrolls.
      initialNumToRender={FIRST_PAINT_PAGE_SIZE}
      maxToRenderPerBatch={8}
      updateCellsBatchingPeriod={50}
      windowSize={5}
      onEndReached={handleEndReached}
      onEndReachedThreshold={0.6}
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
            Unified inbox for Messages and WhatsApp
          </Muted>
          {viewToggle}
          <View style={styles.filterBar}>
            {INBOX_FILTERS.map((f) => {
              const active = filter === f;
              const count = f === 'unread' ? unreadCount : f === 'pinned' ? pinnedCount : f === 'archived' ? archivedCount : 0;
              return (
                <Pressable
                  key={f}
                  testID={`inbox-filter-${f}`}
                  onPress={() => selectFilter(f)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={`Show ${INBOX_FILTER_LABEL[f].toLowerCase()} conversations`}
                  style={({ pressed }) => [
                    styles.filterPill,
                    active && styles.filterPillActive,
                    pressed && !active && styles.rowPressed,
                  ]}>
                  <Body style={[styles.filterPillText, active && styles.filterPillTextActive]}>
                    {INBOX_FILTER_LABEL[f]}
                    {count > 0 ? ` ${count}` : ''}
                  </Body>
                </Pressable>
              );
            })}
          </View>
          <View style={styles.composeButtonWrap}>
            <ComposeButton onPress={() => setComposeOpen(true)} />
          </View>
        </View>
      }
      ListEmptyComponent={
        // While the inbox is hydrating, show skeleton rows instead of a blank body. Otherwise: the
        // `all` view always has markers (never empty), so only the flat filters need an empty message.
        hydrating ? (
          <InboxSkeleton />
        ) : filter === 'all' ? null : (
          <View style={styles.cardSlot}>
            <Card style={[styles.messageCard, !isDark && styles.cardLight]}>
              <Muted style={styles.messageHint}>{emptyFilterLabel(filter)}</Muted>
            </Card>
          </View>
        )
      }
      showsVerticalScrollIndicator={false}
    />
  );

  // Right-click chat menu. Web-only (Popover renders nothing off-web); anchors at the cursor via the
  // Popover's last-pointer-down tracking. All actions are LOCAL and reversible — none touch
  // Messages/WhatsApp (no scriptable write exists): pin, mark read/unread, and archive/move-to-inbox.
  const menuName = menuConv?.name ?? 'conversation';
  const menuPinned = menuConv ? isConversationPinned(pinnedConvos, menuConv.personId) : false;
  const menuUnread = menuConv?.unread === true;
  const menuArchived = menuConv
    ? isConversationArchived(archivedConvos, menuConv.personId, menuConv.lastMessageAt)
    : false;
  const rowMenu = (
    <Popover visible={menuConv !== null} onClose={closeRowMenu} width={184}>
      <View style={styles.rowMenu}>
        <Pressable
          onPress={onMenuTogglePin}
          accessibilityRole="button"
          accessibilityLabel={`${menuPinned ? 'Unpin' : 'Pin'} ${menuName}`}
          style={({ pressed }) => [styles.rowMenuItem, pressed && styles.rowMenuItemPressed]}>
          <Body style={styles.rowMenuItemText}>{menuPinned ? 'Unpin' : 'Pin'}</Body>
        </Pressable>
        <Pressable
          onPress={onMenuToggleUnread}
          accessibilityRole="button"
          accessibilityLabel={`Mark ${menuName} as ${menuUnread ? 'read' : 'unread'}`}
          style={({ pressed }) => [styles.rowMenuItem, pressed && styles.rowMenuItemPressed]}>
          <Body style={styles.rowMenuItemText}>{menuUnread ? 'Mark as read' : 'Mark as unread'}</Body>
        </Pressable>
        <Pressable
          onPress={onMenuToggleArchive}
          accessibilityRole="button"
          accessibilityLabel={`${menuArchived ? 'Move' : 'Archive'} ${menuName}${menuArchived ? ' to inbox' : ''}`}
          style={({ pressed }) => [styles.rowMenuItem, pressed && styles.rowMenuItemPressed]}>
          <Body style={styles.rowMenuItemText}>{menuArchived ? 'Move to inbox' : 'Archive'}</Body>
        </Pressable>
      </View>
    </Popover>
  );

  if (twoPane) {
    const selectedPerson = selectedPersonId ? liveById.get(selectedPersonId) : undefined;
    // A selected row with no `Person` behind it is an unsaved handle — its pane reads the thread by
    // handle and offers "Add contact" where a friend's pane offers "View profile".
    const selectedUnsaved =
      !selectedPerson && selectedPersonId
        ? conversations.find((c) => c.unsaved === true && c.personId === selectedPersonId)
        : undefined;
    // A selected GROUP row opens its read-only thread pane (no reply — a group has no single contact).
    const selectedGroup =
      !selectedPerson && !selectedUnsaved && selectedPersonId
        ? conversations.find((c) => c.group === true && c.personId === selectedPersonId)
        : undefined;
    if (perfNow() - todayRenderStartMs > 40) perfLog('today render body (two-pane)', todayRenderStartMs);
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
              // NOTE: deliberately NOT keyed per conversation. Keying remounts ConversationSection (and
              // its compose <TextInput>) on every switch, and remounting the field inside the Electron
              // <webview> disrupts focus — the next click on "Message…" gets swallowed transferring
              // focus to the webview instead of landing on the field. The draft is instead cleared IN
              // PLACE by an effect in ConversationSection keyed on the conversation identity, so the
              // field's DOM node stays stable across switches.
              <RightPaneChat
                person={selectedPerson}
                lastTextMedium={directions.get(selectedPerson.id)?.channel}
                styles={styles}
              />
            ) : selectedUnsaved ? (
              <UnsavedPaneChat
                conversation={selectedUnsaved}
                styles={styles}
                onDismissSuggestion={dismissSuggestion}
              />
            ) : selectedGroup ? (
              <GroupPaneChat conversation={selectedGroup} styles={styles} />
            ) : (
              <EmptyPane styles={styles} />
            )}
          </View>
        </View>
        {assistantDialog}
        {composeOpen ? (
          <ComposeOverlay
            onClose={() => setComposeOpen(false)}
            onOpenPerson={openPersonFromCompose}
          />
        ) : null}
        {rowMenu}
      </View>
    );
  }

  if (perfNow() - todayRenderStartMs > 40) perfLog('today render body (single-pane)', todayRenderStartMs);
  return (
    <View style={[styles.root, { paddingTop: insets.top + Spacing.lg }]}>
      {list}
      {assistantDialog}
      {composeOpen ? (
        <ComposeOverlay
          onClose={() => setComposeOpen(false)}
          onOpenPerson={openPersonFromCompose}
        />
      ) : null}
      {rowMenu}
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
  lastTextMedium,
  styles,
}: {
  person: Person;
  /** Medium of their newest live message, so the pane's compose bar defaults to the right app. */
  lastTextMedium?: TextChannel;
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
          lastTextMedium={lastTextMedium}
          fillHeight
        />
      </View>
    </View>
  );
});

/**
 * The right pane for an UNSAVED thread (an unknown number / shortcode the inbox mirrors from Messages).
 * Same shape as {@link RightPaneChat} with two deliberate differences:
 *   • The header's action is "Add contact", not "View profile" — there is no profile to open yet.
 *     Pressing it files the handle as a contact (seeded with the number as an editable name, exactly
 *     like the compose window's brand-new-number path) and opens their drawer to be named.
 *   • Touchpoint/channel writes are NO-OPed. Those are keyed by `personId`, and this pane's id is
 *     synthetic — writing them would leave rows pointing at a person who doesn't exist. Sending still
 *     works (it addresses the raw handle); it just isn't logged until the contact exists.
 */
const UnsavedPaneChat = memo(function UnsavedPaneChat({
  conversation,
  styles,
  onDismissSuggestion,
}: {
  conversation: StreamConversation;
  styles: ReturnType<typeof makeStyles>;
  /** Dismiss a self-introduced-name suggestion (reverts the row to a bare number). */
  onDismissSuggestion?: (handle: string) => void;
}) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const handle = conversation.handle ?? '';
  // Never run the display-name reorderer over a bare number — it would shuffle the digit groups.
  const title = conversation.name;
  // A self-introduced name the counterpart supplied in-thread: "Add contact" here IS the Accept — it
  // files under `conversation.name` (the suggested name), and a dismiss reverts to the bare number.
  const suggested = conversation.suggestedName ?? null;

  const addContact = async () => {
    if (adding || !handle) return;
    setAdding(true);
    try {
      const id = await fileUnsavedContact(conversation);
      if (id) router.push(`/person/${id}`);
    } finally {
      setAdding(false);
    }
  };

  return (
    <View style={styles.rightPaneInner}>
      <Pressable
        testID={`right-pane-add-contact-${handle}`}
        onPress={addContact}
        accessibilityRole="button"
        accessibilityLabel={
          suggested ? `Add ${title} as a contact (suggested)` : `Add ${title} as a contact`
        }
        accessibilityState={{ disabled: adding }}
        style={({ pressed }) => [styles.rightHeader, pressed && styles.rowPressed]}>
        <Avatar id={conversation.personId} initials={conversation.initials} size={40} />
        <View style={styles.rightHeaderBody}>
          <Title style={styles.rightHeaderName} numberOfLines={1}>
            {title}
          </Title>
          <Muted style={styles.rightHeaderHint} numberOfLines={1}>
            {adding ? 'Adding…' : suggested ? 'Suggested friend · Add contact' : 'Add contact'}
          </Muted>
        </View>
      </Pressable>
      {suggested && onDismissSuggestion ? (
        <Pressable
          testID={`right-pane-dismiss-suggestion-${handle}`}
          onPress={() => onDismissSuggestion(handle)}
          accessibilityRole="button"
          accessibilityLabel={`Dismiss the suggestion to add ${suggested}`}
          style={({ pressed }) => [styles.suggestionDismiss, pressed && styles.rowPressed]}>
          <Muted style={styles.suggestionDismissText} numberOfLines={1}>
            Not {suggested}? Dismiss suggestion
          </Muted>
        </Pressable>
      ) : null}
      <View style={styles.rightChatFill}>
        <ConversationSection
          personId={conversation.personId}
          personName={title}
          handle={handle}
          phone={conversation.phone}
          lastTextMedium={conversation.lastTextMedium}
          logTouchpoint={noopTouchpoint}
          setChannel={noopSetChannel}
          fillHeight
        />
      </View>
    </View>
  );
});

/** No-op writes for an unsaved thread's pane — see {@link UnsavedPaneChat}. */
const noopTouchpoint = () => {};
const noopSetChannel = () => {};

/**
 * Promote an unsaved thread to a real contact, seeded with its current title as an editable name (the
 * SAME path the compose window takes for a brand-new number, so a handle filed from either surface
 * lands identically). Returns the new/restored person id, or null when there's nothing to file.
 */
async function fileUnsavedContact(conversation: StreamConversation): Promise<string | null> {
  const handle = conversation.handle ?? '';
  if (!handle) return null;
  const { id } = await createOrRestoreManualPerson({
    name: conversation.name,
    phone: conversation.phone,
    email: conversation.phone ? undefined : handle,
  });
  return id ?? null;
}

/**
 * The right pane for a selected GROUP thread: a fixed header (group avatar + name + a "Open in
 * <app>" action that surfaces the native conversation, since Dunbar can't send into a group) above the
 * group's read-only {@link ConversationSection}. The section runs in `readOnly` group mode — it loads
 * the WHOLE thread by the group's reader key (iMessage chat ROWID, or WhatsApp JID), keeps the group
 * rows, and hides the compose bar (a group has no single addressable contact).
 */
const GroupPaneChat = memo(function GroupPaneChat({
  conversation,
  styles,
}: {
  conversation: StreamConversation;
  styles: ReturnType<typeof makeStyles>;
}) {
  const channel: DirectionChannel = conversation.groupChannel === 'whatsapp' ? 'whatsapp' : 'messages';
  const sourceLabel = channel === 'whatsapp' ? 'WhatsApp' : 'iMessage';
  return (
    <View style={styles.rightPaneInner}>
      <Pressable
        testID={`group-pane-header-${conversation.personId}`}
        onPress={() => void openGroupThread(channel)}
        accessibilityRole="button"
        accessibilityLabel={`Open ${conversation.name} in ${sourceLabel}`}
        style={({ pressed }) => [styles.rightHeader, pressed && styles.rowPressed]}>
        <View style={styles.groupAvatar}>
          <Body style={styles.groupGlyph}>{'\uD83D\uDC65'}</Body>
        </View>
        <View style={styles.rightHeaderBody}>
          <Title style={styles.rightHeaderName} numberOfLines={1}>
            {conversation.name}
          </Title>
          <Muted style={styles.rightHeaderHint} numberOfLines={1}>
            {`Open in ${sourceLabel}`}
          </Muted>
        </View>
      </Pressable>
      <View style={styles.rightChatFill}>
        <ConversationSection
          personId={conversation.personId}
          personName={conversation.name}
          groupChatId={conversation.groupChatId}
          whatsappGroupJid={conversation.groupJid}
          readOnly
          logTouchpoint={noopTouchpoint}
          setChannel={noopSetChannel}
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
  if (variant === 'updated') return { text: '✦ Updated their info', isRhythmNote: false };
  const note = deriveNote({
    circle: person.circle,
    cadence: person.cadence,
    lastContactDays: person.lastContactDays,
    intervalDays: person.intervalDays,
  });
  return note ? { text: note.note, isRhythmNote: true } : { text: person.channelLabel, isRhythmNote: false };
}

type ReminderVariant = 'birthday' | 'updated' | 'nudge' | 'reconnect';

/**
 * A compact reminder row for a birthday / recently-updated / nudge / reconnect
 * person, sized to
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
  // Nudge / reconnect rows are rhythm-based reach-out SUGGESTIONS, not actual threads — a very subtle
  // wash sets them apart from the messages they're interspersed with (and marks the "It's been a while"
  // recommendations below the caught-up divider). Birthdays stay unshaded — they're a hard date, not a suggestion.
  const isSuggestion = variant === 'nudge' || variant === 'reconnect';

  return (
    <View style={[styles.rowWrap, isSuggestion && styles.rowWrapSuggestion]}>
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
 * Web-only right-click capture for a chat row. On desktop the row's host `<div>` gets a `contextmenu`
 * listener that suppresses the browser's own menu and opens Dunbar's; on native it's a passthrough.
 * The wrapper View is layout-transparent (a plain block in the list column) so row spacing is
 * unchanged, and `onMenu` is read through a ref so the listener attaches once, not on every render.
 */
const RowContextMenuTrigger = memo(function RowContextMenuTrigger({
  onMenu,
  children,
}: {
  onMenu: () => void;
  children: ReactNode;
}) {
  const hostRef = useRef<View>(null);
  const onMenuRef = useRef(onMenu);
  useEffect(() => {
    onMenuRef.current = onMenu;
  }, [onMenu]);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = hostRef.current as unknown as HTMLElement | null;
    if (!node || typeof node.addEventListener !== 'function') return;
    const handler = (event: Event) => {
      event.preventDefault();
      onMenuRef.current();
    };
    node.addEventListener('contextmenu', handler);
    return () => node.removeEventListener('contextmenu', handler);
  }, []);
  return <View ref={hostRef}>{children}</View>;
});

/** Shared prop shape for the two conversation-list rows ({@link ConversationRow} / {@link GroupRow}). */
type StreamRowProps = {
  conversation: StreamConversation;
  styles: ReturnType<typeof makeStyles>;
  twoPane: boolean;
  selected: boolean;
  onSelect: (id: string) => void;
  onMarkRead: (id: string, lastMessageAt: number) => void;
};

/**
 * memo comparator for the conversation-list rows. WITHOUT it the rows re-reconcile on every TodayStream
 * re-render: the derived `items`/`conversations` are rebuilt each pass, so `item.conversation` is a FRESH
 * object every time even when its content is unchanged, which defeats memo's reference check. On a cold
 * boot TodayStream re-renders several times in the first few seconds (basePeople → full `allPeople` 199→
 * 8307 → directions apply), and each pass re-committed all ~100 rows at ~25ms/row — the 2078ms
 * `render+commit` measured when `allPeople` resolved, plus the same tax on every conversation SELECT.
 * Comparing the conversation by VALUE (its fields are flat primitives) lets an unchanged row skip the
 * re-render entirely, so `allPeople` landing is free and a select only re-renders the two rows whose
 * `selected` actually flipped. The other props are already referentially stable (`styles` per theme,
 * `onSelect`/`onMarkRead` memoized), so a plain identity check on them is correct.
 */
function streamRowPropsEqual(prev: StreamRowProps, next: StreamRowProps): boolean {
  if (
    prev.selected !== next.selected ||
    prev.twoPane !== next.twoPane ||
    prev.onSelect !== next.onSelect ||
    prev.onMarkRead !== next.onMarkRead ||
    prev.styles !== next.styles
  ) {
    return false;
  }
  const a = prev.conversation;
  const b = next.conversation;
  if (a === b) return true;
  const keys = Object.keys(a) as (keyof StreamConversation)[];
  if (keys.length !== Object.keys(b).length) return false;
  for (const k of keys) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

/**
 * One unread GROUP row. A group has no single addressable contact — WhatsApp exposes no group URL and
 * Messages no scriptable open-by-guid — so Dunbar can't host the thread or a reply inline. Tapping it
 * therefore SURFACES the group in its native app (Messages / WhatsApp), where the group (unread, so it
 * sorts to the top) is one glance away. The row mirrors the unread group activity both apps show, with a
 * group avatar, the name, a source tag, the last-message snippet (or a "N people" fallback), a relative
 * time, and the unread dot.
 */
const GroupRow = memo(function GroupRow({
  conversation,
  styles,
  twoPane,
  selected,
  onSelect,
  onMarkRead,
}: {
  conversation: StreamConversation;
  styles: ReturnType<typeof makeStyles>;
  /** Desktop master/detail: a press opens the read-only group thread in the right pane. */
  twoPane: boolean;
  selected: boolean;
  onSelect: (personId: string) => void;
  /** Record that this group has been opened (clears its unread dot locally). */
  onMarkRead: (personId: string, lastMessageAt: number) => void;
}) {
  const channel: DirectionChannel = conversation.groupChannel === 'whatsapp' ? 'whatsapp' : 'messages';
  const sourceLabel = channel === 'whatsapp' ? 'WhatsApp' : 'iMessage';
  const subtitle =
    conversation.snippet
      ? `${conversation.fromMe ? 'You: ' : ''}${conversation.snippet}`
      : conversation.fallbackSubtitle;
  // We can host the thread in-app when we're in the two-pane shell, the message bridge is present, and
  // we have a reader key (iMessage chat ROWID, or a WhatsApp JID). Otherwise fall back to surfacing the
  // group in its native app (the single-pane phone has no bridge, and an un-plumbed row has no key).
  const hasReaderKey = channel === 'whatsapp' ? !!conversation.groupJid : conversation.groupChatId != null;
  const canOpenInApp = twoPane && hasReaderKey && isMessagesThreadAvailable();
  const label = canOpenInApp
    ? `Open ${conversation.name} conversation`
    : `Open ${conversation.name} in ${sourceLabel}`;
  return (
    <View style={styles.rowWrap}>
      <View style={styles.rowLine}>
        <Pressable
          testID={`group-row-${conversation.personId}`}
          onPress={() => {
            // Opening the group (in-app OR native) counts as reading it — clear the unread dot locally.
            onMarkRead(conversation.personId, conversation.lastMessageAt);
            if (canOpenInApp) onSelect(conversation.personId);
            else void openGroupThread(channel);
          }}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={twoPane ? { selected } : undefined}
          style={({ pressed }) => [styles.row, selected && styles.rowSelected, pressed && styles.rowPressed]}>
          {conversation.unread === true && !conversation.fromMe ? (
            <View
              testID={`group-unread-${conversation.personId}`}
              style={styles.unreadDot}
              pointerEvents="none"
            />
          ) : null}
          <View style={styles.groupAvatar}>
            <Body style={styles.groupGlyph}>{'\uD83D\uDC65'}</Body>
          </View>
          <View style={styles.rowBody}>
            <View style={styles.rowTop}>
              <Title style={styles.rowName} numberOfLines={1}>
                {conversation.name}
              </Title>
              {conversation.pinned ? <PinIndicator /> : null}
              <Muted style={styles.rowTime}>{formatRelative(conversation.lastMessageAt)}</Muted>
            </View>
            <View style={styles.groupSubRow}>
              <View style={styles.groupTag}>
                <Muted style={styles.groupTagText}>{sourceLabel}</Muted>
              </View>
              {subtitle ? (
                <Muted style={styles.groupSubtitle} numberOfLines={1}>
                  {subtitle}
                </Muted>
              ) : null}
            </View>
          </View>
        </Pressable>
      </View>
    </View>
  );
}, streamRowPropsEqual);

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
  onMarkRead,
}: {
  conversation: StreamConversation;
  styles: ReturnType<typeof makeStyles>;
  /** Desktop master/detail mode: a row press SELECTS (opens the right pane) instead of navigating. */
  twoPane: boolean;
  /** True when this row is the one shown in the right pane — gets the selected background. */
  selected: boolean;
  /** Selection setter owned by `TodayStream`; called on press in two-pane mode. */
  onSelect: (id: string) => void;
  /** Records a local read (clears the unread dot) when the row is opened. See `markGroupRead`. */
  onMarkRead: (id: string, lastMessageAt: number) => void;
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
    // `handle` is set only for an unsaved thread, whose synthetic id resolves to no contact — the
    // bridge then scopes the read to the raw handle instead. Undefined for a friend, so their lookup
    // by `personId` is unchanged.
    //
    // A person's thread deliberately folds in the GROUP chats they're in (for the person-detail view),
    // so the single newest message can belong to a group they're in — which would misrepresent this
    // 1:1 row as if the group message were theirs (a group has its OWN row). The inbox preview must be
    // the person's DIRECT thread, so pull a small page and take the newest NON-group message; if the
    // recent window is all group chatter, show no snippet (the fallback subtitle) rather than a group's.
    void getThread({ personId: conversation.personId, handle: conversation.handle, limit: 20 }).then(
      (res) => {
        if (!active || !res.available || res.items.length === 0) return;
        const direct = res.items.filter((i) => !i.isGroup);
        const last = direct[direct.length - 1];
        if (!last) return;
        setSnippet(last.text);
        setFromMe(!!last.isFromMe);
      },
    );
    return () => {
      active = false;
    };
  }, [conversation.personId, conversation.handle, conversation.snippet]);

  const subtitle = snippet
    ? `${fromMe ? 'You: ' : ''}${snippet}`
    : conversation.fallbackSubtitle;
  // An unsaved row's title is a raw handle (or a name straight from macOS Contacts), so it skips the
  // display-name orderer — reordering "+1 (617) 653-0757" would shuffle its digit groups.
  const name = conversation.unsaved ? conversation.name : displayName(conversation.name);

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
    // Reply where they wrote from: without this, answering a WhatsApp-only thread would route to
    // Messages via the global default. Still loses to an explicit per-friend choice.
    conversation.lastTextMedium,
  );
  const sendPath = resolveQuickReplySendPath({
    resolvedChannel,
    messagesViable,
    whatsappViable,
    whatsappAutoSendAvailable: isWhatsappAutoSendAvailable(),
  });
  const canReply = sendPath !== 'none';
  const canSend = draft.trim().length > 0 && !sending && canReply;

  // Touchpoints are keyed by `personId`. An unsaved row's id is synthetic, so logging one would leave a
  // touchpoint pointing at a person who doesn't exist — the send itself still goes out (it addresses
  // the raw handle); it's simply not logged until the handle is filed as a contact.
  const logSendTouchpoint = () => {
    if (!conversation.unsaved) addTouchpoint(conversation.personId, 'text');
  };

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
          logSendTouchpoint();
          setDraft('');
          setNote('Sent ✓');
          break;
        case 'whatsapp-prefilled':
          // The draft is now in WhatsApp's composer (auto-send bridge prefill-only, or the plain deep
          // link) — clear the inline input and log the launch, mirroring ConversationSection.
          logSendTouchpoint();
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
          logSendTouchpoint();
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
          onPress={() => {
            // Opening a conversation reads it: clear the unread dot locally (chat.db is read-only to
            // us) so it stays cleared after you move off, matching Messages/WhatsApp.
            if (conversation.unread) onMarkRead(conversation.personId, conversation.lastMessageAt);
            if (twoPane) {
              onSelect(conversation.personId);
              return;
            }
            // Single-pane: an unsaved handle has no `/person/[id]` to open, so a press FILES it (the
            // same action as the pane's "Add contact") and lands on the new drawer to be named.
            if (conversation.unsaved) {
              void fileUnsavedContact(conversation).then((id) => {
                if (id) router.push(`/person/${id}`);
              });
              return;
            }
            router.push(`/person/${conversation.personId}`);
          }}
          accessibilityRole="button"
          accessibilityLabel={
            conversation.unsaved
              ? `Add ${name} as a contact`
              : `Open conversation with ${name}`
          }
          accessibilityState={twoPane ? { selected } : undefined}
          style={({ pressed }) => [
            styles.row,
            selected && styles.rowSelected,
            pressed && styles.rowPressed,
          ]}>
          {/* Unread marker: a blue dot in the left gutter, mirroring Messages / WhatsApp. Shows only
              for a GENUINELY unread inbound latest (chat.db `is_read = 0`, via `conversation.unread`) —
              a message you've already read never dots. `!fromMe` also clears it the instant you fire an
              inline reply (local `fromMe` flips), before the next poll confirms. Absolutely positioned
              so it never shifts the avatar or breaks alignment with the reminder rows. */}
          {conversation.unread === true && !fromMe ? (
            <View
              testID={`conversation-unread-${conversation.personId}`}
              style={styles.unreadDot}
              pointerEvents="none"
            />
          ) : null}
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
              {conversation.pinned ? <PinIndicator /> : null}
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
}, streamRowPropsEqual);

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
    // Bounds the FlatList to its pane's height so VirtualizedList has a viewport to window against.
    // `minHeight: 0` lets the flex child shrink below its content height (required for the inner scroll
    // to engage under web flexbox) instead of expanding to fit every row.
    listFlex: {
      flex: 1,
      minHeight: 0,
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
    // The "Not <name>? Dismiss suggestion" affordance under an unsaved thread's suggested-friend header.
    suggestionDismiss: {
      paddingHorizontal: Spacing.xl,
      paddingBottom: Spacing.sm,
    },
    suggestionDismissText: {
      fontSize: 12,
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
    // The compose button floats at the top-right of the header, aligned with the
    // date eyebrow — the standard "new message" affordance for an inbox.
    composeButtonWrap: {
      position: 'absolute',
      top: 0,
      right: 0,
    },
    headline: {
      marginTop: 2,
    },
    subhead: {
      marginTop: 8,
      fontSize: 13,
    },
    // Inbox filter/sort tabs (All / Unread / Pinned / Archived), a pill row under the header.
    filterBar: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      marginTop: Spacing.sm,
    },
    filterPill: {
      paddingVertical: 5,
      paddingHorizontal: 12,
      borderRadius: Radius.pill,
      backgroundColor: c.surfaceAlt,
    },
    filterPillActive: {
      backgroundColor: c.accent,
    },
    filterPillText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.muted,
    },
    filterPillTextActive: {
      color: c.white,
    },
    // Wraps a conversation row + its (optional) expanded inline reply, carrying the divider so it spans
    // the full width beneath both.
    rowWrap: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    // A very subtle full-width wash behind rhythm reach-out SUGGESTIONS (nudges + "It's been a while"
    // reconnect rows), so they read as recommendations distinct from the message threads around them.
    rowWrapSuggestion: {
      backgroundColor: c.surfaceAlt,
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
      // Symmetric right inset so the trailing time ("Today") clears the row's right edge —
      // otherwise it hugs the rounded border/background of the selected-row pill.
      paddingRight: Spacing.md,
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
    // Right-click chat menu (inside the Popover card, which owns surface/border/shadow/padding).
    rowMenu: {
      gap: 1,
    },
    rowMenuItem: {
      paddingVertical: 5,
      paddingHorizontal: 10,
      borderRadius: Radius.md,
    },
    rowMenuItemPressed: {
      backgroundColor: c.surfaceAlt,
    },
    rowMenuItemText: {
      fontSize: 14,
      fontWeight: '400',
      color: c.ink,
    },
    // Unread dot (they messaged last). iOS system blue to read unambiguously as "unread",
    // matching Messages / WhatsApp. Sits in the row's left inset, vertically centered.
    unreadDot: {
      position: 'absolute',
      left: 2,
      top: '50%',
      marginTop: -4,
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: '#0A84FF',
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
    // Group row: a neutral tile with a group glyph in place of the person avatar.
    groupAvatar: {
      width: 46,
      height: 46,
      borderRadius: 23,
      backgroundColor: c.surfaceAlt,
      alignItems: 'center',
      justifyContent: 'center',
    },
    groupGlyph: {
      fontSize: 22,
    },
    // Source tag + snippet share one truncating line under the group name.
    groupSubRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    groupTag: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: Radius.sm,
      backgroundColor: c.surfaceAlt,
    },
    groupTagText: {
      fontSize: 11,
      color: c.faint,
    },
    groupSubtitle: {
      flexShrink: 1,
      fontSize: 13,
      color: c.faint,
    },
    cardSlot: {
      paddingVertical: Spacing.md,
    },
    skeletonWrap: {
      paddingTop: Spacing.sm,
    },
    skeletonRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 14,
    },
    skeletonAvatar: {
      width: 38,
      height: 38,
      borderRadius: 19,
      backgroundColor: c.surfaceAlt,
    },
    skeletonLines: {
      flex: 1,
      gap: 8,
    },
    skeletonLine: {
      height: 11,
      borderRadius: Radius.sm,
      backgroundColor: c.surfaceAlt,
    },
    skeletonLineName: {
      width: '45%',
    },
    skeletonLineSub: {
      width: '72%',
      opacity: 0.6,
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
