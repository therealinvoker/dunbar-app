import { useRouter } from 'expo-router';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  InteractionManager,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  type TextStyle,
  useWindowDimensions,
  View,
} from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { ContactSelectionBar } from '@/components/ContactSelectionBar';
import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { SidePanel } from '@/components/SidePanel';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type CircleKey, type Palette, Radius, Spacing } from '@/constants/theme';
import type { Person } from '@/data/types';
import { useAllRelationships, useAllTags, usePeople } from '@/hooks/use-dunbar-data';
import { useCircleSwipeMove } from '@/hooks/use-circle-swipe-move';
import { useContactSelection, type PendingDelete } from '@/hooks/use-contact-selection';
import { useDisplayName } from '@/hooks/use-name-order';
import { usePendingCircleMoves } from '@/hooks/use-pending-circle-moves';
import {
  useCircleColors,
  useCircleMap,
  useCircles,
  useColors,
  useThemedStyles,
} from '@/hooks/use-theme';
import { INTAKE_CIRCLE_KEY, neighborKey } from '@/lib/circles';
import { relativeDayLabel } from '@/lib/format';
import { tokenizeQuery } from '@/lib/messages-bridge';
import { pendingMoveLabel, type PendingMove } from '@/lib/pending-move';
import { rankPersonMatches } from '@/utils/person-search';

/** Breathing room above the bottom safe area for the anchored bar / snackbar. */
const BOTTOM_CLEARANCE = Spacing.md;

/**
 * RN Web renders the search `TextInput` as a native `<input>`; strip its UA focus
 * outline so the container border owns the (accent) focus affordance instead of a
 * harsh full-width ring. No-op off web. Mirrors the PeoplePicker / GlobalSearch
 * treatment so the app's focus policy stays consistent.
 */
const webInputNoOutline =
  Platform.OS === 'web'
    ? ({ outlineStyle: 'none', outlineWidth: 0 } as unknown as TextStyle)
    : undefined;

/**
 * The GLOBAL people search overlay, reachable from every tab's top-right search
 * icon (see `GlobalSearch`). This is the native home of the cross-circle search
 * that used to live inline on the Circles board: a query filters the user's
 * people (via the shared `personMatchesQuery`, family names + relationship labels
 * folded in) and each result keeps the FULL Circles interaction set —
 *   - tap → open `/person/[id]`,
 *   - horizontal swipe → move between circles (with the inline Undo strip), and
 *   - press-and-hold → multi-select Merge/Delete —
 * driven by the same shared hooks (`useCircleSwipeMove`, `usePendingCircleMoves`,
 * `useContactSelection`) the Circles tab uses, so behavior matches exactly. A
 * right-swipe in the terminal (Network) circle deletes, just like a circle list.
 */
export default function Search() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const displayName = useDisplayName();
  const people = usePeople();
  const circles = useCircles();
  const { width } = useWindowDimensions();

  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  // Defer the heavy filter so each keystroke stays responsive on big lists.
  const deferredQuery = useDeferredValue(query);
  const q = deferredQuery.trim().toLowerCase();
  const searching = q.length > 0;

  // Hold the heavy results machinery (the cross-circle relationship scan, family
  // haystack map + per-result rows) off the OPEN transition: render the shell
  // (Grabber, title, search field, hint) instantly, then flip `ready` once the
  // navigation animation has settled so mounting `SearchResults` — which is what
  // pulls in `useAllRelationships` (an uncached DB scan) and builds the family
  // map — can never block the modal appearing. Mirrors the repo's established
  // `InteractionManager.runAfterInteractions` deferral (see `use-dunbar-data`).
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const task = InteractionManager.runAfterInteractions(() => setReady(true));
    return () => task.cancel();
  }, []);

  // The ordered circle keys a swipe walks (closest → most distant), minus the
  // intake ("New") inbox — search results move between real rings + Network.
  const orderKeys = useMemo(
    () => circles.map((v) => v.key).filter((k) => k !== INTAKE_CIRCLE_KEY),
    [circles],
  );

  // Swipe-to-move between circles (with its own inline Undo strip), sharing the
  // exact gesture + move/Undo lifecycle with Circles via the shared hooks.
  const { pendingMoves, undoingIds, commitMove, undoMove } = usePendingCircleMoves();
  const handleMove = useCallback(
    (id: string, from: CircleKey, name: string, target: CircleKey, fromIndex: number) => {
      commitMove({ id, from, to: target, name, fromIndex });
    },
    [commitMove],
  );

  // Long-press → multi-select Merge/Delete + Undo, sharing the exact lifecycle
  // with the Circles tab via the shared `useContactSelection` hook.
  const {
    selectionMode,
    selected,
    removedIds,
    pendingDeletes,
    snack,
    enterSelection,
    toggleSelect,
    exitSelection,
    onDelete,
    cancelDelete,
    deleteSelected,
    mergeSelected,
    handleUndo,
    reconcileRemovedIds,
  } = useContactSelection();

  // Keep the optimistic removed-ids set in lockstep with the reactive people list.
  useEffect(() => {
    reconcileRemovedIds(new Set(people.map((p) => p.id)));
  }, [people, reconcileRemovedIds]);

  const openPerson = useCallback((id: string) => router.push(`/person/${id}`), [router]);
  const bottom = insets.bottom + BOTTOM_CLEARANCE;

  const content = (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Grabber />

        <Eyebrow>Find</Eyebrow>

        {/* Search field: the container owns the on-brand accent focus border (the
            input's UA outline is stripped on web) — matching the app-wide focus
            policy. Auto-focused so the keyboard is up the moment the overlay opens. */}
        <View style={[styles.search, searchFocused && styles.searchFocused]}>
          <Text style={styles.searchIcon}>⌕</Text>
          <TextInput
            value={query}
            onChangeText={setQuery}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder="Search all contacts"
            placeholderTextColor={styles.searchPlaceholder.color}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            returnKeyType="search"
            accessibilityLabel="Search all contacts"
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

        <Muted style={styles.hint}>
          Tap someone to open them, swipe to move between circles, or press and hold to
          select and merge or delete.
        </Muted>

        {!searching ? (
          <Muted style={styles.empty}>Start typing to search your people.</Muted>
        ) : ready ? (
          <SearchResults
            people={people}
            q={q}
            rawQuery={query}
            width={width}
            orderKeys={orderKeys}
            removedIds={removedIds}
            pendingMoves={pendingMoves}
            undoingIds={undoingIds}
            pendingDeletes={pendingDeletes}
            selectionMode={selectionMode}
            selected={selected}
            styles={styles}
            onOpen={openPerson}
            onToggle={toggleSelect}
            onLongPress={enterSelection}
            onMove={handleMove}
            onDelete={onDelete}
            onCancelDelete={cancelDelete}
            onUndoMove={undoMove}
          />
        ) : (
          // Interactions still settling right after open — the results machinery
          // hasn't mounted yet. A brief spinner instead of a heavy synchronous
          // filter on the transition frame.
          <ActivityIndicator style={styles.resultsLoading} />
        )}
      </Screen>

      {selectionMode ? (
        <ContactSelectionBar
          count={selected.size}
          onCancel={exitSelection}
          onDelete={() => deleteSelected(people)}
          onMerge={mergeSelected}
          bottom={bottom}
        />
      ) : null}

      {snack ? (
        <View style={[styles.snackbarWrap, { bottom }]} pointerEvents="box-none">
          <View style={styles.snackbar} pointerEvents="auto">
            <Body style={styles.snackbarText} numberOfLines={1}>
              {snack.kind === 'delete'
                ? `Removed ${displayName(snack.name)}`
                : `Merged ${snack.count} contacts`}
            </Body>
            <Pressable onPress={handleUndo} hitSlop={8} accessibilityRole="button">
              <Body style={styles.snackbarAction}>Undo</Body>
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );

  // Desktop web: present as a right-hand side panel instead of a bottom sheet
  // (matches Drifting / the other overlay routes). On web the primary people
  // search is the inline header dropdown, so this route is native-first.
  if (Platform.OS === 'web') {
    return (
      <SidePanel visible onClose={() => router.back()} label="Search">
        {content}
      </SidePanel>
    );
  }

  return content;
}

type SearchResultsProps = {
  people: Person[];
  /** normalized (trimmed, lowercased) query. */
  q: string;
  /** raw query, for the "No matches for …" copy. */
  rawQuery: string;
  width: number;
  orderKeys: readonly CircleKey[];
  removedIds: Set<string>;
  pendingMoves: Map<string, PendingMove>;
  undoingIds: Set<string>;
  pendingDeletes: Map<string, PendingDelete>;
  selectionMode: boolean;
  selected: Set<string>;
  styles: ReturnType<typeof makeStyles>;
  onOpen: (id: string) => void;
  onToggle: (id: string) => void;
  onLongPress: (id: string) => void;
  onMove: (id: string, from: CircleKey, name: string, target: CircleKey, fromIndex: number) => void;
  onDelete: (p: { id: string; name: string }) => void;
  onCancelDelete: (id: string) => void;
  onUndoMove: (id: string) => void;
};

/**
 * The heavy half of the search overlay, split out so it only mounts AFTER the
 * open transition (gated on `ready` in `Search`) and only while there's an
 * active query. This is where the cross-circle recall work lives: the family
 * haystack map (built from `useAllRelationships`, an uncached DB scan) and the
 * per-result filter/rows. Keeping it out of the parent means opening the overlay
 * — and clearing the query — never pays for this on the transition frame.
 */
function SearchResults({
  people,
  q,
  rawQuery,
  width,
  orderKeys,
  removedIds,
  pendingMoves,
  undoingIds,
  pendingDeletes,
  selectionMode,
  selected,
  styles,
  onOpen,
  onToggle,
  onLongPress,
  onMove,
  onDelete,
  onCancelDelete,
  onUndoMove,
}: SearchResultsProps) {
  // EVERY family/relationship row AND every person tag, grouped by person id into
  // the exact extra strings the search haystack folds in — so searching a family
  // member's name or a relationship label ("sister"), OR a tag ("Product
  // Manager", "climbing"), surfaces the friend. Both are loaded ONCE here (not
  // per keystroke, not per person), and only once this deferred results panel has
  // mounted. Combined into a single extras map so the per-result match allocates
  // nothing per keystroke.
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

  // Whitespace-split (quoted phrases kept whole) query terms. A person matches
  // only when EVERY term lands somewhere across the union of their searchable
  // fields (AND across terms, OR across fields) — so a multi-word query like
  // "david whistler" surfaces a David who lives in Whistler even though no single
  // field holds the whole phrase.
  const terms = useMemo(() => tokenizeQuery(q), [q]);

  // Matches across every circle, ranked by match quality via the shared `rankPersonMatches` helper
  // (name hits above field-only hits; New Friends boosted so they always surface). Uncapped here.
  const results = useMemo(() => {
    if (terms.length === 0) return [];
    const ranked = rankPersonMatches(people, terms, extrasByPerson);
    return removedIds.size === 0 ? ranked : ranked.filter((p) => !removedIds.has(p.id));
  }, [people, terms, removedIds, extrasByPerson]);

  if (results.length === 0) {
    return <Muted style={styles.empty}>{`No matches for “${rawQuery.trim()}”.`}</Muted>;
  }

  return (
    <View style={styles.cards}>
      {results.map((p) => {
        const pendingDel = pendingDeletes.get(p.id);
        if (pendingDel) {
          return <PendingDeleteStrip key={p.id} del={pendingDel} onUndo={onCancelDelete} />;
        }
        const pending = pendingMoves.get(p.id);
        if (pending) {
          return (
            <SearchMoveStrip
              key={p.id}
              move={pending}
              undoing={undoingIds.has(p.id)}
              onUndo={onUndoMove}
            />
          );
        }
        return (
          <SearchRow
            key={p.id}
            person={p}
            orderKeys={orderKeys}
            width={width}
            selectionMode={selectionMode}
            selected={selected.has(p.id)}
            onOpen={onOpen}
            onToggle={onToggle}
            onLongPress={onLongPress}
            onMove={onMove}
            onDelete={onDelete}
          />
        );
      })}
    </View>
  );
}

type RowProps = {
  person: Person;
  orderKeys: readonly CircleKey[];
  width: number;
  selectionMode: boolean;
  selected: boolean;
  onOpen: (id: string) => void;
  onToggle: (id: string) => void;
  onLongPress: (id: string) => void;
  onMove: (id: string, from: CircleKey, name: string, target: CircleKey, fromIndex: number) => void;
  onDelete: (p: { id: string; name: string }) => void;
};

/**
 * A single search result: tap opens the person (or toggles it while multi-select
 * is active), press-and-hold enters multi-select, and a horizontal swipe moves
 * them between circles via the shared `useCircleSwipeMove` gesture (a right-swipe
 * in the terminal Network circle deletes). Mirrors the Drifting / Circles rows so
 * the interaction feel is identical.
 */
const SearchRow = memo(function SearchRow({
  person,
  orderKeys,
  width,
  selectionMode,
  selected,
  onOpen,
  onToggle,
  onLongPress,
  onMove,
  onDelete,
}: RowProps) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const displayName = useDisplayName();
  const circleMap = useCircleMap();
  const circleColors = useCircleColors();

  const closerKey = neighborKey(orderKeys, person.circle, 'closer');
  const distantKey = neighborKey(orderKeys, person.circle, 'distant');
  const circleLabel = circleMap[person.circle]?.label ?? person.circle;
  const meta = person.hasRealContact ? relativeDayLabel(person.lastContactAt) : 'No contact yet';

  const { pan, distantRevealKey, closerRevealKey, cardStyle, distantHintStyle, closerHintStyle } =
    useCircleSwipeMove({
      id: person.id,
      name: person.name,
      fromCircle: person.circle,
      orderKeys,
      closerKey,
      distantKey,
      width,
      listIndex: 0,
      enabled: !selectionMode,
      allowTerminalDelete: true,
      onMove,
      onDelete: () => onDelete({ id: person.id, name: person.name }),
    });

  const avatarView = circleColors[person.circle];

  return (
    <View style={styles.rowWrap}>
      {distantRevealKey ? (
        <Animated.View
          style={[
            styles.hintBand,
            styles.hintRight,
            { backgroundColor: circleColors[distantRevealKey]?.tint ?? c.surfaceAlt },
            distantHintStyle,
          ]}>
          <Body style={[styles.hintText, { color: circleColors[distantRevealKey]?.color ?? c.ink }]}>
            {`→  ${circleColors[distantRevealKey]?.label ?? distantRevealKey}`}
          </Body>
        </Animated.View>
      ) : null}
      {closerRevealKey ? (
        <Animated.View
          style={[
            styles.hintBand,
            styles.hintLeft,
            { backgroundColor: circleColors[closerRevealKey]?.tint ?? c.surfaceAlt },
            closerHintStyle,
          ]}>
          <Body style={[styles.hintText, { color: circleColors[closerRevealKey]?.color ?? c.ink }]}>
            {`${circleColors[closerRevealKey]?.label ?? closerRevealKey}  ←`}
          </Body>
        </Animated.View>
      ) : null}

      <GestureDetector gesture={pan}>
        <Animated.View style={cardStyle}>
          <Card style={[styles.row, selectionMode && selected && styles.rowSelected]}>
            <Pressable
              style={styles.headerRow}
              onPress={() => (selectionMode ? onToggle(person.id) : onOpen(person.id))}
              onLongPress={() => onLongPress(person.id)}
              accessibilityRole={selectionMode ? 'checkbox' : 'button'}
              accessibilityState={selectionMode ? { selected } : undefined}
              accessibilityLabel={
                selectionMode
                  ? `${selected ? 'Deselect' : 'Select'} ${person.name}`
                  : `Open ${person.name}`
              }
              accessibilityHint={
                selectionMode
                  ? undefined
                  : 'Swipe to move between circles, or press and hold to select and merge or delete contacts'
              }>
              {selectionMode ? (
                <View style={[styles.selectDot, selected && styles.selectDotOn]}>
                  {selected ? <Body style={styles.selectMark}>✓</Body> : null}
                </View>
              ) : null}
              <Avatar
                id={person.id}
                initials={person.initials}
                photoUri={person.photoUri}
                size={38}
                tint={avatarView?.tint}
                ink={avatarView?.color}
              />
              <View style={styles.headerText}>
                <Title style={styles.name}>{displayName(person.name)}</Title>
                <Muted style={styles.meta} numberOfLines={1}>
                  {circleLabel} · {meta}
                </Muted>
              </View>
            </Pressable>
          </Card>
        </Animated.View>
      </GestureDetector>
    </View>
  );
});

/**
 * Inline confirm strip shown in place of a result while a swipe move's Undo is
 * still available: the destination label + Undo, with an "Undoing…" loader while
 * a revert is in flight. Mirrors the Drifting move strip.
 */
const SearchMoveStrip = memo(function SearchMoveStrip({
  move,
  undoing,
  onUndo,
}: {
  move: PendingMove;
  undoing: boolean;
  onUndo: (id: string) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const circleColors = useCircleColors();
  const circles = useCircles();
  const order = useMemo(() => circles.map((v) => v.key), [circles]);
  const view = circleColors[move.to] ?? { color: c.faint, tint: c.surfaceAlt, label: move.to };
  const label = pendingMoveLabel(move.from, move.to, view.label, order);

  if (undoing) {
    return (
      <View style={[styles.moveStrip, { backgroundColor: view.tint }]} accessibilityLabel="Undoing move">
        <ActivityIndicator size="small" color={view.color} />
        <Body style={[styles.pendingLabel, { color: view.color }]}>Undoing…</Body>
      </View>
    );
  }

  return (
    <View
      style={[styles.moveStrip, { backgroundColor: view.tint }]}
      accessibilityLabel={`Moving to ${view.label}. Tap Undo to reverse.`}>
      <Body style={[styles.pendingLabel, { color: view.color }]} numberOfLines={1}>
        {label}
      </Body>
      <Pressable
        onPress={() => onUndo(move.id)}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel={`Undo move to ${view.label}`}>
        <Body style={[styles.pendingUndo, { color: view.color }]}>Undo</Body>
      </Pressable>
    </View>
  );
});

/**
 * Inline confirm strip shown in place of a result after a delete commits: a red
 * "Deleted <name>" band with Undo. The shared hook defers the real hide until the
 * strip's window elapses, so tapping Undo cancels it cleanly. Mirrors Drifting.
 */
const PendingDeleteStrip = memo(function PendingDeleteStrip({
  del,
  onUndo,
}: {
  del: PendingDelete;
  onUndo: (id: string) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const displayName = useDisplayName();
  return (
    <View
      style={[styles.pendingStrip, { backgroundColor: c.dangerWash }]}
      accessibilityLabel={`Deleted ${del.name}. Tap Undo to restore.`}>
      <Body style={[styles.pendingLabel, { color: c.danger }]} numberOfLines={1}>
        Deleted {displayName(del.name)}
      </Body>
      <Pressable
        onPress={() => onUndo(del.id)}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel="Undo delete">
        <Body style={[styles.pendingUndo, { color: c.danger }]}>Undo</Body>
      </Pressable>
    </View>
  );
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
    },
    content: {
      gap: 0,
      paddingTop: Spacing.sm,
    },
    search: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginTop: 10,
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
    hint: {
      marginTop: 10,
      marginBottom: Spacing.lg,
      fontSize: 13,
      lineHeight: 19,
    },
    empty: {
      marginTop: Spacing.xl,
      textAlign: 'center',
      fontSize: 13.5,
    },
    resultsLoading: {
      marginTop: Spacing.xl,
    },
    cards: {
      gap: 12,
    },
    rowWrap: {
      borderRadius: Radius.lg,
      overflow: 'hidden',
    },
    row: {
      paddingVertical: 13,
      paddingHorizontal: 13,
    },
    hintRight: {
      justifyContent: 'flex-start',
    },
    hintLeft: {
      justifyContent: 'flex-end',
    },
    hintText: {
      fontSize: 13,
      fontWeight: '700',
    },
    moveStrip: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 16,
      paddingHorizontal: 15,
      borderRadius: Radius.lg,
    },
    rowSelected: {
      borderColor: c.accent,
      borderWidth: 1.5,
      backgroundColor: c.surfaceAlt,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    headerText: {
      flex: 1,
      gap: 2,
    },
    name: {
      fontSize: 14,
    },
    meta: {
      fontSize: 12,
    },
    selectDot: {
      width: 22,
      height: 22,
      borderRadius: 11,
      borderWidth: 1.5,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    selectDotOn: {
      backgroundColor: c.accent,
      borderColor: c.accent,
    },
    selectMark: {
      color: c.white,
      fontSize: 13,
      lineHeight: 16,
      fontWeight: '700',
    },
    pendingStrip: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 16,
      paddingHorizontal: 15,
      borderRadius: Radius.xl,
    },
    pendingLabel: {
      flex: 1,
      fontSize: 13.5,
      fontWeight: '600',
    },
    pendingUndo: {
      fontSize: 14,
      fontWeight: '700',
    },
    snackbarWrap: {
      position: 'absolute',
      left: Spacing.lg,
      right: Spacing.lg,
      zIndex: 10,
      flexDirection: 'row',
      alignItems: 'center',
    },
    snackbar: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 12,
      paddingHorizontal: 16,
      borderRadius: Radius.lg,
      backgroundColor: c.ink,
      shadowColor: '#000',
      shadowOpacity: 0.18,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 6,
    },
    snackbarText: {
      flex: 1,
      color: c.bg,
      fontSize: 13.5,
    },
    snackbarAction: {
      color: c.accentSoft,
      fontSize: 14,
      fontWeight: '700',
    },
    hintBand: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: Spacing.md,
      borderRadius: Radius.lg,
    },
  });
