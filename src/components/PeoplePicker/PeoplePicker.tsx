import {
  memo,
  useCallback,
  useDeferredValue,
  useMemo,
  useState,
} from 'react';
import {
  FlatList,
  type ListRenderItemInfo,
  Modal,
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
import { SidePanel } from '@/components/SidePanel';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import type { Person } from '@/data/types';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useThemedStyles } from '@/hooks/use-theme';

type Props = {
  /** Whether the picker is shown. */
  visible: boolean;
  /** Called on close (scrim/✕/Escape on web, back gesture on native, or Cancel). */
  onClose: () => void;
  /** Called with the chosen person; the picker closes itself first. */
  onSelect: (person: Person) => void;
  /** Small eyebrow above the heading. */
  title?: string;
  /** Larger heading. */
  heading?: string;
  /** Supporting line under the heading. */
  subtitle?: string;
  /** Message shown when the (filtered) list is empty. */
  emptyText?: string;
  /** Accessible label for the overlay dialog. */
  label?: string;
};

/** Fixed row height so a large (4000+) contact list can use getItemLayout. */
const SEARCH_ROW_HEIGHT = 62;

const keyOf = (p: Person) => p.id;

/**
 * RN Web renders the search `TextInput` as a native `<input>`, which matches
 * `:focus-visible` even on a mouse click — so the harsh full-width UA outline
 * would still show. Strip the input's own outline and let the surrounding
 * container own a subtle, on-brand focus affordance (borderColor) instead.
 * No-op off web.
 */
const webInputNoOutline =
  Platform.OS === 'web'
    ? ({ outlineStyle: 'none', outlineWidth: 0 } as unknown as TextStyle)
    : undefined;

const getRowLayout = (_: ArrayLike<Person> | null | undefined, index: number) => ({
  length: SEARCH_ROW_HEIGHT,
  offset: SEARCH_ROW_HEIGHT * index,
  index,
});

/**
 * A generic, searchable picker over the user's own people. Filters by name (and
 * email/phone), then hands the tapped {@link Person} to `onSelect`. Presents as
 * a right-hand SidePanel on desktop web and a slide-up Modal on native, matching
 * `InvitePicker`. Purely a chooser — it holds no domain logic, so callers decide
 * what selecting a person means (e.g. Profile links the picked person as the
 * user's own card on web).
 */
export function PeoplePicker({
  visible,
  onClose,
  onSelect,
  title = 'Your people',
  heading = 'Who are you looking for?',
  subtitle,
  emptyText = 'No people yet.',
  label = 'Pick a person',
}: Props) {
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const people = usePeople();

  const [query, setQuery] = useState('');
  // Drives the search container's on-brand focus affordance (borderColor) so the
  // input itself needs no UA outline — see `webInputNoOutline`.
  const [searchFocused, setSearchFocused] = useState(false);

  // Defer the heavy filter so each keystroke stays responsive on big lists.
  const deferredQuery = useDeferredValue(query);
  const q = deferredQuery.trim().toLowerCase();

  const results = useMemo(() => {
    if (!q) return people;
    return people.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.email ? p.email.toLowerCase().includes(q) : false) ||
        (p.phone ? p.phone.toLowerCase().includes(q) : false),
    );
  }, [people, q]);

  const close = useCallback(() => {
    setQuery('');
    onClose();
  }, [onClose]);

  const handleSelect = useCallback(
    (person: Person) => {
      setQuery('');
      onSelect(person);
    },
    [onSelect],
  );

  const renderRow = useCallback(
    (info: ListRenderItemInfo<Person>) => (
      <PersonRow person={info.item} onSelect={handleSelect} />
    ),
    [handleSelect],
  );

  const content = (
    <View style={[styles.root, { paddingTop: insets.top + Spacing.md }]}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Eyebrow>{title}</Eyebrow>
          <Title style={styles.headerTitle}>{heading}</Title>
          {subtitle ? <Muted style={styles.headerSub}>{subtitle}</Muted> : null}
        </View>
        <Pressable
          onPress={close}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Close">
          <Text style={styles.close}>✕</Text>
        </Pressable>
      </View>

      <View style={styles.searchWrap}>
        <View style={[styles.search, searchFocused && styles.searchFocused]}>
          <Text style={styles.searchIcon}>⌕</Text>
          <TextInput
            value={query}
            onChangeText={setQuery}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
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
      </View>

      <FlatList
        data={results}
        keyExtractor={keyOf}
        renderItem={renderRow}
        getItemLayout={getRowLayout}
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={9}
        removeClippedSubviews
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.listContent, { paddingBottom: Spacing.xxl + insets.bottom }]}
        ListEmptyComponent={
          <Muted style={styles.empty}>
            {q ? `No matches for “${query.trim()}”.` : emptyText}
          </Muted>
        }
      />
    </View>
  );

  // Desktop web: present as a right-hand SidePanel; native keeps a slide-up Modal.
  if (Platform.OS === 'web') {
    return (
      <SidePanel visible={visible} onClose={close} label={label}>
        {content}
      </SidePanel>
    );
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={close}>
      {content}
    </Modal>
  );
}

/**
 * A single searchable person row: avatar + name + a hint of which contact
 * details are on file. Memoized so re-filtering on each keystroke only
 * re-renders rows whose data changed.
 */
const PersonRow = memo(function PersonRow({
  person,
  onSelect,
}: {
  person: Person;
  onSelect: (p: Person) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const displayName = useDisplayName();
  const hasPhone = !!person.phone?.trim();
  const hasEmail = !!person.email?.trim();
  const hint =
    hasPhone && hasEmail ? 'Phone & email' : hasPhone ? 'Phone' : hasEmail ? 'Email' : 'No details';
  return (
    <Pressable
      style={styles.row}
      onPress={() => onSelect(person)}
      accessibilityRole="button"
      accessibilityLabel={`Select ${person.name}`}>
      <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={40} />
      <View style={styles.rowText}>
        <Title style={styles.rowName} numberOfLines={1}>
          {displayName(person.name)}
        </Title>
        <Muted style={styles.rowHint} numberOfLines={1}>
          {hint}
        </Muted>
      </View>
      <Body style={styles.rowChevron}>›</Body>
    </Pressable>
  );
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: c.bg,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: Spacing.md,
      paddingHorizontal: Spacing.xl,
      paddingBottom: Spacing.md,
    },
    headerText: {
      flex: 1,
      gap: 4,
    },
    headerTitle: {
      fontSize: 20,
    },
    headerSub: {
      fontSize: 13,
      marginTop: 2,
    },
    close: {
      fontSize: 16,
      fontWeight: '700',
      color: c.faint,
      paddingTop: 2,
    },
    searchWrap: {
      paddingHorizontal: Spacing.xl,
      marginBottom: Spacing.md,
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
    // Focused: swap the resting border to the warm accent (borderWidth unchanged,
    // so nothing shifts) — a clean, on-brand alternative to the UA outline box.
    searchFocused: {
      borderColor: c.accent,
    },
    searchIcon: {
      fontSize: 17,
      color: c.faint,
    },
    searchPlaceholder: {
      color: c.faintest,
    },
    searchInput: {
      flex: 1,
      paddingVertical: 11,
      fontSize: 15,
      color: c.ink,
    },
    searchClear: {
      fontSize: 14,
      fontWeight: '700',
      color: c.faint,
      paddingHorizontal: 2,
    },
    listContent: {
      paddingHorizontal: Spacing.xl,
    },
    row: {
      height: SEARCH_ROW_HEIGHT,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    rowText: {
      flex: 1,
      gap: 2,
    },
    rowName: {
      fontSize: 15,
    },
    rowHint: {
      fontSize: 12,
    },
    rowChevron: {
      color: c.faintest,
      fontSize: 22,
      marginTop: -2,
    },
    empty: {
      marginTop: Spacing.xl,
      textAlign: 'center',
      fontSize: 13.5,
    },
  });
