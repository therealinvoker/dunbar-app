import { useRouter } from 'expo-router';
import { memo, useCallback, useDeferredValue, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  type ListRenderItemInfo,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Grabber } from '@/components/Grabber';
import { SidePanel } from '@/components/SidePanel';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { restoreRemovedPerson, type RemovedPerson } from '@/data/repository';
import { useRemovedPeople } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useCircleMap, useThemedStyles } from '@/hooks/use-theme';
import { showSuccessToast } from '@/hooks/use-success-toast';
import { formatRelative } from '@/lib/format';

/**
 * Settings ▸ Your data ▸ Recently removed — the restore surface for soft-deleted
 * people.
 *
 * Removing someone in Dunbar sets `hidden = 1` and writes re-import tombstones;
 * it destroys nothing (see `hideContactWithUndo`). Their touchpoints, notes, circle,
 * birthday, address and photo all sit untouched behind that flag, indefinitely.
 * This screen is the read of that state: who is removed, how much history would
 * come back with them, and a one-tap restore.
 *
 * Restore is deliberately more than "flip the flag" — `restoreRemovedPerson`
 * also drops the tombstones that would otherwise let the next contacts sync fold
 * the person straight back out of view. Each row names the tombstones it holds
 * so that's visible rather than magic.
 *
 * The list is virtualized (fixed row height + `getItemLayout`, matching
 * `PeoplePicker`): a real removed list runs to hundreds of people, so rendering
 * them all would stall the screen on open.
 */

/** Fixed row height so a long removed list can use getItemLayout. */
const ROW_HEIGHT = 96;

const keyOf = (p: RemovedPerson) => p.id;

const getRowLayout = (_: ArrayLike<RemovedPerson> | null | undefined, index: number) => ({
  length: ROW_HEIGHT,
  offset: ROW_HEIGHT * index,
  index,
});

/**
 * The one-line summary of what a restore brings back with this person. Pure so
 * the phrasing is unit-testable and stays consistent across singular/plural and
 * the "nothing to bring back" case.
 */
export function restoreSummary(person: RemovedPerson): string {
  const parts: string[] = [];
  if (person.touchpointCount > 0) {
    parts.push(`${person.touchpointCount} touchpoint${person.touchpointCount === 1 ? '' : 's'}`);
  }
  if (person.hasNote) parts.push('a note');
  if (person.hasBirthday) parts.push('their birthday');
  if (parts.length === 0) return 'No saved history';
  return `Brings back ${parts.join(', ')}`;
}

/**
 * When this person was removed, in the app's compact relative style. Rows hidden
 * before Dunbar started stamping `hiddenAt` have no honest answer, so they say
 * so rather than inventing a date.
 */
export function removedWhenLabel(hiddenAt: number | null, now: number = Date.now()): string {
  if (hiddenAt == null) return 'Removed a while ago';
  return `Removed ${formatRelative(hiddenAt, now)}`;
}

/**
 * The identity kinds blocking this person from a re-import, in plain words.
 * Empty when nothing is tombstoned for them.
 */
export function blockedLabel(blockedBy: RemovedPerson['blockedBy']): string {
  // Map before deduping: `namesrc:` and a bare `name:` both read as "name", so
  // holding both must not render "name + name".
  const kinds = [...new Set(blockedBy.map((kind) => (kind === 'namesrc' ? 'name' : kind)))];
  if (kinds.length === 0) return '';
  return `Imports blocked by ${kinds.join(' + ')}`;
}

export default function RecentlyRemoved() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const { value: removed, loading } = useRemovedPeople();

  const [query, setQuery] = useState('');
  // Defer the filter so each keystroke stays responsive on a long removed list.
  const deferredQuery = useDeferredValue(query);
  const q = deferredQuery.trim().toLowerCase();

  const results = useMemo(() => {
    if (!q) return removed;
    return removed.filter((p) => p.name.toLowerCase().includes(q));
  }, [removed, q]);

  const handleRestore = useCallback(async (person: RemovedPerson) => {
    const done = await restoreRemovedPerson(person.id);
    if (done) showSuccessToast(`Restored ${person.name}`);
  }, []);

  const renderRow = useCallback(
    (info: ListRenderItemInfo<RemovedPerson>) => (
      <RemovedRow person={info.item} onRestore={handleRestore} />
    ),
    [handleRestore],
  );

  const content = (
    <View style={styles.root}>
      <View style={styles.header}>
        <Grabber />
        <Eyebrow>Your data</Eyebrow>
        <Display style={styles.headline}>
          Recently <DisplayEm>removed</DisplayEm>.
        </Display>
        <Muted style={styles.subhead}>
          Removing someone hides them — it never deletes anything. Restore brings the person and
          all of their saved history back, and clears the block that keeps future imports from
          re-adding them.
        </Muted>

        <View style={styles.search}>
          <Text style={styles.searchIcon}>⌕</Text>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search removed people"
            placeholderTextColor={styles.searchPlaceholder.color}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            accessibilityLabel="Search removed people"
            style={styles.searchInput}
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

      {loading ? (
        <View style={styles.loading}>
          <ActivityIndicator size="small" />
        </View>
      ) : (
        <FlatList
          data={results}
          keyExtractor={keyOf}
          renderItem={renderRow}
          getItemLayout={getRowLayout}
          initialNumToRender={10}
          maxToRenderPerBatch={10}
          windowSize={9}
          removeClippedSubviews
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <Muted style={styles.empty}>
              {q
                ? `No removed people match “${query.trim()}”.`
                : "You haven't removed anyone. If you do, they'll wait here."}
            </Muted>
          }
        />
      )}
    </View>
  );

  // Desktop web: present as a right-hand side panel instead of a bottom sheet.
  if (Platform.OS === 'web') {
    return (
      <SidePanel visible onClose={() => router.back()} label="Recently removed">
        {content}
      </SidePanel>
    );
  }

  return content;
}

/**
 * One removed person: who they were, when they went, what comes back with them,
 * and what's currently blocking their re-import. Memoized so filtering on each
 * keystroke only re-renders rows whose data changed.
 */
const RemovedRow = memo(function RemovedRow({
  person,
  onRestore,
}: {
  person: RemovedPerson;
  onRestore: (person: RemovedPerson) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const displayName = useDisplayName();
  const circleMap = useCircleMap();
  const circleLabel = circleMap[person.circle]?.label ?? person.circle;
  const summary = restoreSummary(person);
  const blocked = blockedLabel(person.blockedBy);

  return (
    <View style={styles.row}>
      <Avatar
        id={person.id}
        initials={person.initials}
        photoUri={person.photoUri ?? undefined}
        size={40}
      />
      <View style={styles.rowText}>
        <Title style={styles.rowName} numberOfLines={1}>
          {displayName(person.name)}
        </Title>
        <Muted style={styles.rowMeta} numberOfLines={1}>
          {removedWhenLabel(person.hiddenAt)} · {circleLabel}
        </Muted>
        <Muted style={styles.rowMeta} numberOfLines={1}>
          {blocked ? `${summary} · ${blocked}` : summary}
        </Muted>
      </View>
      <Pressable
        onPress={() => onRestore(person)}
        hitSlop={8}
        style={styles.restore}
        accessibilityRole="button"
        accessibilityLabel={`Restore ${person.name}`}
        accessibilityHint={`${summary}. Also clears the block on future imports.`}>
        <Body style={styles.restoreText}>Restore</Body>
      </Pressable>
    </View>
  );
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: c.bg,
    },
    header: {
      paddingHorizontal: Spacing.xl,
      paddingTop: Spacing.sm,
    },
    headline: {
      marginTop: 4,
    },
    subhead: {
      marginTop: 10,
      marginBottom: Spacing.lg,
      fontSize: 13.5,
      lineHeight: 20,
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
      marginBottom: Spacing.md,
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
    loading: {
      paddingTop: Spacing.xl,
      alignItems: 'center',
    },
    listContent: {
      paddingHorizontal: Spacing.xl,
      paddingBottom: Spacing.xxl,
    },
    row: {
      height: ROW_HEIGHT,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    rowText: {
      flex: 1,
      gap: 3,
    },
    rowName: {
      fontSize: 15,
    },
    rowMeta: {
      fontSize: 12,
    },
    restore: {
      paddingVertical: 7,
      paddingHorizontal: 14,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surfaceAlt,
    },
    restoreText: {
      fontSize: 13,
      fontWeight: '700',
      color: c.ink,
    },
    empty: {
      marginTop: Spacing.xl,
      textAlign: 'center',
      fontSize: 13.5,
    },
  });
