import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  type TextStyle,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/Avatar';
import { Muted, Title } from '@/components/Text';
import { type Palette, Radius } from '@/constants/theme';
import type { Person } from '@/data/types';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useThemedStyles } from '@/hooks/use-theme';
import { personMatchesQuery } from '@/utils/person-search';

/** Most people to list in the web dropdown at once — a scannable slice, not the whole book. */
const MAX_RESULTS = 8;

/**
 * RN Web renders the search `TextInput` as a native `<input>`; strip its UA focus
 * outline so the container border owns the (accent) focus affordance — matching
 * the app-wide focus policy. No-op off web.
 */
const webInputNoOutline =
  Platform.OS === 'web'
    ? ({ outlineStyle: 'none', outlineWidth: 0 } as unknown as TextStyle)
    : undefined;

/**
 * The GLOBAL people search entry point, mounted once (top-right) for every tab.
 *
 * - DESKTOP/web: an always-visible inline search box with a results dropdown.
 *   Typing filters the user's people via the shared `personMatchesQuery`;
 *   selecting a result navigates to `/person/[id]`. The container owns an
 *   on-brand accent focus border (the input's UA outline is stripped).
 * - MOBILE/native: a search ICON that opens the full `/search` overlay, which
 *   preserves the cross-circle results surface (swipe-to-move + long-press
 *   multi-select). Kept lightweight here so the heavy list machinery only mounts
 *   when the overlay is actually opened.
 *
 * This is additive: on the Circles desktop board the in-board search is scoped to
 * MESSAGES, while this header search covers PEOPLE, so the two never duplicate a
 * contact list.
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
 * Web-only inline search box + results dropdown. Split out so the people list /
 * query state (and its per-keystroke filter) only exist on web, where this UI
 * actually renders.
 */
function WebGlobalSearch({ styles, top }: { styles: Styles; top: number }) {
  const router = useRouter();
  const displayName = useDisplayName();
  const people = usePeople();

  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);

  const q = query.trim().toLowerCase();
  const open = q.length > 0;

  const results = useMemo(() => {
    if (!q) return [];
    const matches: Person[] = [];
    for (const p of people) {
      if (personMatchesQuery(p, q)) {
        matches.push(p);
        if (matches.length >= MAX_RESULTS) break;
      }
    }
    return matches;
  }, [people, q]);

  const onSelect = useCallback(
    (id: string) => {
      setQuery('');
      setFocused(false);
      router.push(`/person/${id}`);
    },
    [router],
  );

  return (
    <View style={[styles.webAnchor, { top }]}>
      <View style={[styles.search, focused && styles.searchFocused]}>
        <Text style={styles.searchIcon}>⌕</Text>
        <TextInput
          value={query}
          onChangeText={setQuery}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder="Search your people"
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
        <View style={styles.panel}>
          {results.length === 0 ? (
            <Muted style={styles.empty}>{`No matches for “${query.trim()}”.`}</Muted>
          ) : (
            results.map((p) => (
              <Pressable
                key={p.id}
                onPress={() => onSelect(p.id)}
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
            ))
          )}
        </View>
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
      width: 38,
      height: 38,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.borderStrong,
    },
    iconGlyph: {
      fontSize: 19,
      color: c.faint,
    },
    // Web: an inline search box + dropdown pinned to the top-right of the header.
    webAnchor: {
      position: 'absolute',
      right: 16,
      width: 260,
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
    empty: {
      paddingVertical: 10,
      paddingHorizontal: 12,
      fontSize: 13,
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
    resultMeta: {
      fontSize: 12,
    },
  });
