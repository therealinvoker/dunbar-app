import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type TextStyle,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/Avatar';
import { useAnyOverlayOpen } from '@/components/SidePanel/overlay-registry';
import { Muted, Title } from '@/components/Text';
import { type Palette, Radius } from '@/constants/theme';
import { mergePeopleWithUndo } from '@/data/repository';
import type { Person } from '@/data/types';
import { useAllRelationships, useAllTags, usePeople } from '@/hooks/use-dunbar-data';
import { useMessageSearch } from '@/hooks/use-message-search';
import { useDisplayName } from '@/hooks/use-name-order';
import { showSuccessToast } from '@/hooks/use-success-toast';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { type MessageHit, splitSnippetTerms, tokenizeQuery } from '@/lib/messages-bridge';
import {
  buildPeopleByIdentity,
  handleIdentityKey,
  rankPersonMatches,
} from '@/utils/person-search';

/** Most people to list in the web dropdown at once — a scannable slice, not the whole book. */
const MAX_RESULTS = 8;

/** Group headings in the combined desktop dropdown. Exported so tests assert them. */
export const FRIENDS_GROUP_LABEL = 'Friends';
export const MESSAGES_GROUP_LABEL = 'Messages';
export const MESSAGES_LOADING_LABEL = 'Loading more messages';

/** DOM id set on the results ScrollView (web) so the themed-scrollbar CSS can target it. */
export const SEARCH_RESULTS_SCROLL_ID = 'dunbar-search-results-scroll';

/** Fire the next-page fetch a little before the very bottom so it feels seamless. */
const SCROLL_LOAD_MORE_THRESHOLD = 120;

/**
 * RN Web renders the search `TextInput` as a native `<input>`; strip its UA focus
 * outline so the container border owns the (accent) focus affordance — matching
 * the app-wide focus policy. No-op off web.
 */
const webInputNoOutline =
  Platform.OS === 'web'
    ? ({ outlineStyle: 'none', outlineWidth: 0 } as unknown as TextStyle)
    : undefined;

/** Fallback initials from a display name when a hit's person isn't in the local book. */
function initialsFrom(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => t[0])
      .slice(0, 2)
      .join('')
      .toUpperCase() || '?'
  );
}

/**
 * The GLOBAL search entry point, mounted once (top-right) for every tab.
 *
 * - DESKTOP/web: an always-visible inline search box with a COMBINED results
 *   dropdown — a "Friends" group (people via `personMatchesQuery`) and a
 *   "Messages" group (contact-scoped message-content hits via the desktop
 *   `searchMessages` bridge). Selecting a friend navigates to `/person/[id]`;
 *   selecting a message hit deep-links to that person's card zeroed in on the
 *   clicked thread. Message search is gated to desktop-web (the bridge is absent
 *   on native / plain browser), with debounce + infinite-scroll paging.
 * - MOBILE/native: a search ICON that opens the full `/search` overlay, which is
 *   FRIENDS-ONLY (no chat.db on device) and preserves the cross-circle results
 *   surface (swipe-to-move + long-press multi-select). The heavy list machinery
 *   only mounts when the overlay is actually opened.
 */
export function GlobalSearch() {
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const router = useRouter();

  if (Platform.OS !== 'web') {
    return (
      <View style={[styles.nativeAnchor, { top: insets.top + 6 }]} pointerEvents="box-none">
        <Pressable
          onPress={() => router.push('/search')}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Search your people"
          style={styles.iconButton}>
          <Text style={styles.iconGlyph}>⌕</Text>
        </Pressable>
      </View>
    );
  }

  return <WebGlobalSearch styles={styles} top={insets.top + 10} />;
}

/**
 * Web-only inline search box + combined results dropdown. Split out so the people
 * list / query state (and the message-search machinery) only exist on web, where
 * this UI actually renders.
 */
function WebGlobalSearch({ styles, top }: { styles: Styles; top: number }) {
  const router = useRouter();
  const displayName = useDisplayName();
  const c = useColors();
  const people = usePeople();
  // Hide the header search while any `SidePanel` slide-out is open: an inline
  // overlay (e.g. Share-circle) is trapped in a lower stacking context than
  // this box, so suppressing it is the durable fix for the search bleeding over
  // the panel — and searching under a full-height panel isn't meaningful.
  const overlayOpen = useAnyOverlayOpen();

  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);

  // Drag-to-merge (desktop-web): the friend result currently being dragged and
  // the friend result it's hovering over. `dropTargetId` drives the highlight on
  // the row the dragged contact would merge INTO.
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  const q = query.trim().toLowerCase();
  const open = q.length > 0;

  const peopleById = useMemo(() => {
    const map = new Map<string, Person>();
    for (const p of people) if (p?.id && !map.has(p.id)) map.set(p.id, p);
    return map;
  }, [people]);

  // Secondary index by strong identity (primary phone/email) so a MESSAGE hit
  // whose attributed `personId` names a DIFFERENT row than the contact that
  // carries the avatar — a message-import `imp_<phone>` row vs the Contacts
  // `contact_…` row, or a not-yet-merged duplicate — still resolves to the known
  // person (and shows their photo) via the handle the message came from.
  const peopleByHandle = useMemo(() => buildPeopleByIdentity(people), [people]);

  // Extra searchable strings that don't ride on the `Person` row — a person's
  // family (linked names + relationship labels) and their tags (skills, job
  // titles, interests, location groups). Loaded ONCE (memoized) and grouped by
  // person id, exactly like the native search overlay, so the desktop dropdown
  // matches on the SAME fields — searching "sister", "Product Manager", or a tag
  // surfaces the friend here too.
  const allRelationships = useAllRelationships();
  const allTags = useAllTags();
  const extrasByPerson = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const row of allRelationships) {
      const list = map.get(row.personId);
      if (list) list.push(row.name, row.relationship);
      else map.set(row.personId, [row.name, row.relationship]);
    }
    for (const row of allTags) {
      const list = map.get(row.personId);
      if (list) list.push(row.tag);
      else map.set(row.personId, [row.tag]);
    }
    return map;
  }, [allRelationships, allTags]);

  // Whitespace-split (quoted phrases kept whole) query terms, shared by BOTH the
  // friend filter below and the message-snippet emphasis. A person matches only
  // when EVERY term lands somewhere across the union of their searchable fields
  // (AND across terms, OR across fields) — so a multi-word query like
  // "david whistler" surfaces a David who lives in Whistler, instead of finding
  // no single field with the whole phrase and skipping straight to Messages.
  const terms = useMemo(() => tokenizeQuery(query), [query]);

  // Rank by match quality (name hits beat field-only hits) and cap AFTER ranking, so the strongest
  // matches win the limited slots — and a "New Friends" intake contact gets a small boost so it always
  // surfaces alongside equal-tier saved contacts instead of being cut by list order (see rankPersonMatches).
  const friendResults = useMemo(
    () => rankPersonMatches(people, terms, extrasByPerson, MAX_RESULTS),
    [people, terms, extrasByPerson],
  );

  // Message-content hits (desktop-web only — the hook is inert off web / without the bridge).
  const messages = useMessageSearch(query);

  const onSelectFriend = useCallback(
    (id: string) => {
      setQuery('');
      setFocused(false);
      router.push(`/person/${id}`);
    },
    [router],
  );

  // Merge one dragged friend result INTO another, reusing the EXACT shared merge
  // path the "Clean up contacts" screen (`duplicates.tsx`) uses —
  // `mergePeopleWithUndo` — so history, circle and fields are preserved
  // identically and the survivor is chosen by the same repository rank rule
  // (never forced by drop order). The version bump inside the merge refreshes the
  // reactive `usePeople()` list, so the absorbed contact drops out of the results
  // on its own. A no-op guard skips a contact dropped onto itself.
  const mergeFriends = useCallback(
    async (sourceId: string, targetId: string) => {
      if (!sourceId || sourceId === targetId) return;
      const result = await mergePeopleWithUndo([targetId, sourceId]);
      if (!result) return;
      const survivor = peopleById.get(result.survivorId);
      showSuccessToast(survivor ? `Merged into ${displayName(survivor.name)}` : 'Contacts merged');
    },
    [peopleById, displayName],
  );

  const clearDrag = useCallback(() => {
    setDraggingId(null);
    setDropTargetId(null);
  }, []);

  // Deep-link to the friend's card zeroed in on the clicked THREAD (chat id + message row + timestamp)
  // — the same route params the board's message hits used before this was folded into global search.
  const onSelectMessage = useCallback(
    (hit: MessageHit) => {
      setQuery('');
      setFocused(false);
      router.push({
        pathname: '/person/[id]',
        params: {
          id: hit.personId,
          threadChatId: String(hit.chatId),
          threadMessageRowId: String(hit.messageRowId),
          threadMacSeconds: String(hit.macSeconds),
        },
      });
    },
    [router],
  );

  // Near-bottom of the dropdown → lazy-load the next (older) page of message hits.
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const ne = event?.nativeEvent;
      if (!ne?.contentSize || !ne.layoutMeasurement) return;
      const distance = ne.contentSize.height - ne.contentOffset.y - ne.layoutMeasurement.height;
      if (distance <= SCROLL_LOAD_MORE_THRESHOLD) messages.loadMore();
    },
    [messages],
  );

  const hasFriends = friendResults.length > 0;
  const hasMessages = messages.hits.length > 0;
  const showEmpty = open && !hasFriends && !hasMessages && !messages.loadingMore;

  // Occluded by an open slide-out: don't render the box (all hooks above still
  // run, so this stays a valid conditional render).
  if (overlayOpen) return null;

  return (
    <View style={[styles.webAnchor, { top }]}>
      <View style={[styles.search, focused && styles.searchFocused]}>
        <Text style={styles.searchIcon}>⌕</Text>
        <TextInput
          value={query}
          onChangeText={setQuery}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder="Search friends & messages"
          placeholderTextColor={styles.searchPlaceholder.color}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          accessibilityLabel="Search your people"
          style={[styles.searchInput, webInputNoOutline]}
        />
        {query.length > 0 ? (
          <Pressable
            onPress={() => setQuery('')}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Clear search">
            <Text style={styles.searchClear}>✕</Text>
          </Pressable>
        ) : null}
      </View>

      {open ? (
        <>
          {/* Theme the dropdown's scrollbar to follow the active light/dark palette,
              reusing the SAME mechanism the conversation list / Circles board use
              (standard `scrollbar-width`/`scrollbar-color` plus the `::-webkit-scrollbar`
              pseudo-elements) so it never falls back to the light OS default in dark
              mode. Scoped to this ScrollView by its DOM id. */}
          <style>{searchResultsScrollbarCss(c)}</style>
          <ScrollView
            id={SEARCH_RESULTS_SCROLL_ID}
            style={styles.panel}
            keyboardShouldPersistTaps="handled"
            onScroll={onScroll}
            scrollEventThrottle={16}>
            {showEmpty ? (
            <Muted style={styles.empty}>{`No matches for “${query.trim()}”.`}</Muted>
          ) : null}

          {hasFriends ? (
            <View accessibilityRole="menu" accessibilityLabel={FRIENDS_GROUP_LABEL}>
              <Muted style={styles.groupCaption}>{FRIENDS_GROUP_LABEL}</Muted>
              {friendResults.map((p) => {
                const isDropTarget = dropTargetId === p.id && draggingId !== null && draggingId !== p.id;
                return (
                  // Web-only drag-to-merge wrapper: dragging one friend result onto
                  // another merges them (drop target = the row we merge INTO). The
                  // inner Pressable keeps its tap-to-open behavior; this presentational
                  // <div> only carries the HTML5 drag affordance (same DnD mechanism as
                  // the Circles board). The dragged contact's id rides in `dataTransfer`.
                  <div
                    key={p.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', p.id);
                      setDraggingId(p.id);
                    }}
                    onDragEnd={clearDrag}
                    onDragOver={(e) => {
                      // Only a DIFFERENT dragged row makes this a valid drop target;
                      // preventDefault lets the drop fire, and dropEffect shows the cue.
                      if (!draggingId || draggingId === p.id) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (dropTargetId !== p.id) setDropTargetId(p.id);
                    }}
                    onDragLeave={() => {
                      setDropTargetId((cur) => (cur === p.id ? null : cur));
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const sourceId = e.dataTransfer?.getData('text/plain') || draggingId || '';
                      clearDrag();
                      if (sourceId && sourceId !== p.id) void mergeFriends(sourceId, p.id);
                    }}
                    style={{
                      borderRadius: Radius.md,
                      opacity: draggingId === p.id ? 0.4 : 1,
                      outline: isDropTarget ? `2px solid ${c.accent}` : '2px solid transparent',
                      outlineOffset: -2,
                      background: isDropTarget ? c.accentWash : 'transparent',
                      transition: 'background 100ms ease-out',
                      cursor: 'grab',
                    }}>
                    <Pressable
                      onPress={() => onSelectFriend(p.id)}
                      accessibilityRole="button"
                      accessibilityLabel={`Open ${p.name}`}
                      style={styles.resultRow}>
                      <Avatar id={p.id} initials={p.initials} photoUri={p.photoUri} size={34} />
                      <View style={styles.resultText}>
                        <Title style={styles.resultName} numberOfLines={1}>
                          {displayName(p.name)}
                        </Title>
                        {p.email || p.phone ? (
                          <Muted style={styles.resultMeta} numberOfLines={1}>
                            {p.email || p.phone}
                          </Muted>
                        ) : null}
                      </View>
                    </Pressable>
                  </div>
                );
              })}
            </View>
          ) : null}

          {hasMessages ? (
            <View accessibilityRole="menu" accessibilityLabel={MESSAGES_GROUP_LABEL}>
              <Muted style={styles.groupCaption}>{MESSAGES_GROUP_LABEL}</Muted>
              {messages.hits.map((hit) => {
                // Resolve the hit to a known person by id first, then fall back to
                // the handle the message came from — so the row renders the SAME
                // shared Avatar (photo when the person has one, monogram otherwise)
                // as the Friends rows, even when the hit was attributed to a
                // different person row than the one holding the avatar. A hit that
                // resolves to nobody keeps the initials monogram from its name.
                const person =
                  peopleById.get(hit.personId) ??
                  peopleByHandle.get(handleIdentityKey(hit.handle) ?? '');
                const segments = splitSnippetTerms(hit.snippet, terms);
                const groupLabel = hit.isGroup
                  ? `Group · ${hit.chatName ?? 'Group chat'}`
                  : null;
                return (
                  <Pressable
                    key={`${hit.chatId}:${hit.messageRowId}`}
                    onPress={() => onSelectMessage(hit)}
                    accessibilityRole="button"
                    accessibilityLabel={`Open ${hit.personName} — message match`}
                    style={styles.resultRow}>
                    <Avatar
                      id={person?.id ?? hit.personId}
                      initials={person?.initials ?? initialsFrom(hit.personName)}
                      photoUri={person?.photoUri}
                      size={34}
                    />
                    <View style={styles.resultText}>
                      <Title style={styles.resultName} numberOfLines={1}>
                        {displayName(hit.personName)}
                      </Title>
                      {groupLabel ? (
                        <Muted style={styles.resultGroup} numberOfLines={1}>
                          {groupLabel}
                        </Muted>
                      ) : null}
                      {hit.snippet ? (
                        <Muted style={styles.resultMeta} numberOfLines={1}>
                          {segments.map((seg, i) =>
                            seg.match ? (
                              <Text key={i} style={styles.snippetMatch}>
                                {seg.text}
                              </Text>
                            ) : (
                              seg.text
                            ),
                          )}
                        </Muted>
                      ) : null}
                    </View>
                  </Pressable>
                );
              })}
              {messages.loadingMore ? (
                <Muted style={styles.loadingRow} accessibilityLabel={MESSAGES_LOADING_LABEL}>
                  {`${MESSAGES_LOADING_LABEL}…`}
                </Muted>
              ) : null}
            </View>
          ) : null}
          </ScrollView>
        </>
      ) : null}
    </View>
  );
}

type Styles = ReturnType<typeof makeStyles>;

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    // Native: a small floating search icon pinned to the top-right corner.
    nativeAnchor: {
      position: 'absolute',
      right: 12,
      zIndex: 50,
    },
    iconButton: {
      width: 44,
      height: 44,
      borderRadius: 22,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.borderStrong,
    },
    iconGlyph: {
      fontSize: 26,
      color: c.faint,
    },
    // Web: an inline search box + dropdown pinned to the top-right of the header.
    webAnchor: {
      position: 'absolute',
      right: 16,
      width: 300,
      zIndex: 50,
    },
    search: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 12,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    searchFocused: {
      borderColor: c.accent,
    },
    searchIcon: {
      fontSize: 16,
      color: c.faint,
    },
    searchPlaceholder: {
      color: c.faintest,
    },
    searchInput: {
      flex: 1,
      paddingVertical: 9,
      fontSize: 14,
      color: c.ink,
    },
    searchClear: {
      fontSize: 13,
      fontWeight: '700',
      color: c.faint,
      paddingHorizontal: 2,
    },
    panel: {
      marginTop: 6,
      maxHeight: 440,
      paddingVertical: 6,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
      shadowColor: '#000',
      shadowOpacity: 0.18,
      shadowRadius: 14,
      shadowOffset: { width: 0, height: 6 },
      elevation: 8,
    },
    groupCaption: {
      paddingTop: 6,
      paddingBottom: 2,
      paddingHorizontal: 12,
      fontSize: 11,
      fontWeight: '700',
      letterSpacing: 0.6,
      textTransform: 'uppercase',
      color: c.faint,
    },
    empty: {
      paddingVertical: 10,
      paddingHorizontal: 12,
      fontSize: 13,
    },
    loadingRow: {
      paddingVertical: 8,
      paddingHorizontal: 12,
      fontSize: 12,
    },
    resultRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingVertical: 8,
      paddingHorizontal: 12,
    },
    resultText: {
      flex: 1,
      gap: 1,
    },
    resultName: {
      fontSize: 14,
    },
    resultGroup: {
      fontSize: 11,
      color: c.faint,
    },
    resultMeta: {
      fontSize: 12,
    },
    snippetMatch: {
      fontWeight: '700',
      color: c.ink,
    },
  });

/**
 * Themed-scrollbar CSS for the search-results dropdown (WEB ONLY), mirroring the
 * conversation list (`conversationScrollbarCss`) and Circles board scrollers: the
 * STANDARD `scrollbar-width` / `scrollbar-color` (honored by the desktop
 * Electron/Chromium shell and Firefox) PLUS the `::-webkit-scrollbar`
 * pseudo-elements for older WebKit. Token-driven — a thin, subtle `borderStrong`
 * thumb on a transparent track (matching the dropdown's `surface` background),
 * with a `muted` hover — so it FOLLOWS the active light/dark palette instead of
 * falling back to the light OS default. Scoped to this ScrollView by its DOM id.
 */
export function searchResultsScrollbarCss(c: Palette): string {
  const sel = `#${SEARCH_RESULTS_SCROLL_ID}`;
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
