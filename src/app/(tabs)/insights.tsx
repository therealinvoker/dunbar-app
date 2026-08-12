import { useRouter } from 'expo-router';
import { useEffect, useMemo } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Card } from '@/components/Card';
import { ConnectionVenn } from '@/components/ConnectionVenn';
import { ContactSelectionBar } from '@/components/ContactSelectionBar';
import { ClosenessByCircle } from '@/components/insights/ClosenessByCircle';
import { CoverageByField } from '@/components/insights/CoverageByField';
import { InsightsCard } from '@/components/insights/InsightsCard';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import { TopInteractions } from '@/components/TopInteractions';
import { UpcomingBirthdays } from '@/components/UpcomingBirthdays';
import { lightCardLift, type Palette, Radius, Spacing } from '@/constants/theme';
import { useContactSelection, type DeletableContact } from '@/hooks/use-contact-selection';
import {
  useConnectionOverlap,
  useInsights,
  usePeople,
  useTopInteractionsByYear,
  useUpcomingBirthdays,
} from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useCircleColors, useColors, useIsDark, useThemedStyles } from '@/hooks/use-theme';
// TEMPORARY (cold-start / bottom-nav diagnostic): log this tab's first commit +
// the span since the last tab press. No-op when `UNDO_DEBUG` is off.
import { noteScreenMount } from '@/lib/undo-debug';

/** Small clearance above the in-flow tab bar for the anchored selection bar / snackbar. */
const BOTTOM_CLEARANCE = Spacing.md;

/**
 * Width (px) at/above which the "Where your friends come from" section lays its
 * Venn and the "Fill in the gaps" coverage card out as two side-by-side columns
 * (desktop web / wide tablets); below it they stack vertically for phones.
 */
const WIDE_LAYOUT_BREAKPOINT = 700;

type Stat = {
  value: string;
  label: string;
  sub: string;
  accent?: boolean;
  href?: '/new-friends' | '/drifting';
};

export default function Insights() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const isDark = useIsDark();
  const circleColors = useCircleColors();
  const router = useRouter();
  const displayName = useDisplayName();
  const insights = useInsights();
  const overlap = useConnectionOverlap();
  const { value: topInteractions, loading: topInteractionsLoading } = useTopInteractionsByYear();
  const upcomingBirthdays = useUpcomingBirthdays();
  const people = usePeople();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const total = insights.split.reduce((s, x) => s + x.count, 0) || 1;

  // First-commit stamp for the tab-press → screen-mount span (diagnostic only).
  useEffect(() => {
    noteScreenMount('insights');
  }, []);

  // Long-press → multi-select Merge/Delete + Undo, shared by BOTH Insights
  // contact lists (Birthdays + Top friends) via one `useContactSelection`
  // instance so a single bottom action bar / snackbar drives both surfaces. The
  // per-list swipe-to-move (with its own inline Undo strip) stays inside each
  // list; only these multi-select overlays need to anchor at the screen root.
  const {
    selectionMode,
    selected,
    removedIds,
    pendingDeletes,
    snack,
    enterSelection,
    toggleSelect,
    exitSelection,
    cancelDelete,
    deleteSelected,
    mergeSelected,
    handleUndo,
    reconcileRemovedIds,
  } = useContactSelection();

  // Union of everyone shown across both lists — the delete candidate pool and
  // the present-id set the shared removed-ids reconciler prunes against.
  const selectableContacts = useMemo<DeletableContact[]>(() => {
    const map = new Map<string, DeletableContact>();
    for (const b of upcomingBirthdays) map.set(b.id, { id: b.id, name: b.name });
    for (const y of topInteractions) {
      for (const f of y.friends) map.set(f.person.id, { id: f.person.id, name: f.person.name });
    }
    for (const p of people) map.set(p.id, { id: p.id, name: p.name });
    return [...map.values()];
  }, [upcomingBirthdays, topInteractions, people]);

  useEffect(() => {
    reconcileRemovedIds(new Set(selectableContacts.map((p) => p.id)));
  }, [selectableContacts, reconcileRemovedIds]);

  const selection = useMemo(
    () => ({
      selectionMode,
      selected,
      removedIds,
      pendingDeletes,
      onEnterSelection: enterSelection,
      onToggleSelect: toggleSelect,
      onCancelDelete: cancelDelete,
    }),
    [selectionMode, selected, removedIds, pendingDeletes, enterSelection, toggleSelect, cancelDelete],
  );

  const hasConnectorSignal =
    overlap.contactsTotal + overlap.calendarTotal + overlap.messagesTotal > 0;
  // On a wide/desktop-web viewport show the Venn and the "Fill in the gaps"
  // coverage card side-by-side (two equal columns); narrower phones stack them.
  const isWide = width >= WIDE_LAYOUT_BREAKPOINT;
  // The Venn now sits inside a padded card, so budget for the screen padding
  // (`Spacing.xl` each side) plus the card's own inner padding (15 each side)
  // before capping at the diagram's natural size, keeping it clear of the card
  // edges in either layout.
  const vennSize = Math.min(280, (isWide ? width / 2 : width) - Spacing.xl * 2 - 30);
  const bottom = insets.bottom + BOTTOM_CLEARANCE;

  // "New friends" is only tappable-to-sort while there is at least one new
  // person waiting to be sorted; at zero it renders as static, non-interactive
  // text (no navigation, no pressable affordance).
  const newFriendsCount = insights.newFriendsGoal.current;
  const stats: Stat[] = [
    { value: String(insights.reachOutsThisWeek), label: 'reach-outs', sub: 'this week', accent: true },
    { value: String(insights.drifting), label: 'drifting', sub: 'tap to view', href: '/drifting' },
    {
      value: `${insights.newFriendsGoal.current} / ${insights.newFriendsGoal.target}`,
      label: 'new friends',
      sub: newFriendsCount > 0 ? 'tap to sort' : 'all sorted',
      href: newFriendsCount > 0 ? '/new-friends' : undefined,
    },
    { value: String(insights.inPersonMeetings), label: 'in-person meetings', sub: 'this year' },
  ];

  return (
    <View style={styles.root}>
      <Screen tabBarPadding contentStyle={styles.content}>
        <Eyebrow>This season</Eyebrow>
        <Display style={styles.headline}>
          You showed up{' '}
          <DisplayEm>
            {insights.reachOutsThisWeek} {insights.reachOutsThisWeek === 1 ? 'time' : 'times'}
          </DisplayEm>{' '}
          this week.
        </Display>

        <View style={styles.grid}>
          {stats.map((s) => {
            const inner = (
              <Card style={[styles.statCard, !isDark && styles.cardLight]}>
                <Display style={[styles.statValue, s.accent && { color: c.accent }]}>
                  {s.value}
                </Display>
                <Body style={styles.statLabel}>{s.label}</Body>
                <Muted style={[styles.statSub, s.href && { color: c.accent }]}>{s.sub}</Muted>
              </Card>
            );
            return s.href ? (
              <Pressable
                key={s.label}
                style={styles.statPressable}
                onPress={() => router.push(s.href!)}
                accessibilityRole="button"
                accessibilityLabel={`${s.value} ${s.label}, ${s.sub}`}>
                {inner}
              </Pressable>
            ) : (
              <View key={s.label} style={styles.statPressable}>
                {inner}
              </View>
            );
          })}
        </View>

        <Eyebrow style={styles.splitLabel}>How your circles split</Eyebrow>
        <View style={styles.splitBar}>
          {insights.split.map((seg) => (
            <View
              key={seg.key}
              style={{
                flex: seg.count / total,
                backgroundColor: circleColors[seg.key].color,
              }}
            />
          ))}
        </View>
        <View style={styles.legend}>
          {insights.split.map((seg) => (
            <View key={seg.key} style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: circleColors[seg.key].color }]} />
              <Muted style={styles.legendText}>
                {seg.label} · {seg.count}
              </Muted>
            </View>
          ))}
        </View>

        <View style={[styles.connectionsRow, isWide && styles.connectionsRowWide]}>
          <InsightsCard style={isWide && styles.connectionsCellWide}>
            <Eyebrow>Where your friends come from</Eyebrow>
            {hasConnectorSignal ? (
              <View style={styles.vennWrap}>
                <ConnectionVenn overlap={overlap} size={vennSize} />
              </View>
            ) : (
              <Muted style={styles.connectionsEmpty}>
                Import contacts, calendars, or messages to see how your friends connect.
              </Muted>
            )}
          </InsightsCard>
          <CoverageByField people={people} style={isWide && styles.connectionsCellWide} />
        </View>

        <ClosenessByCircle
          people={people}
          onSelectFriend={(id) => router.push(`/person/${id}`)}
          selection={selection}
        />

        <UpcomingBirthdays
          birthdays={upcomingBirthdays}
          onSelectFriend={(id) => router.push(`/person/${id}`)}
          selection={selection}
        />

        <TopInteractions
          years={topInteractions}
          loading={topInteractionsLoading}
          onSelectFriend={(id) => router.push(`/person/${id}`)}
          selection={selection}
        />
      </Screen>

      {selectionMode ? (
        <ContactSelectionBar
          count={selected.size}
          onCancel={exitSelection}
          onDelete={() => deleteSelected(selectableContacts)}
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
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
  root: {
    flex: 1,
  },
  content: {
    gap: 0,
  },
  headline: {
    marginTop: Spacing.xs,
    marginBottom: Spacing.xl,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  statPressable: {
    width: '47.5%',
    flexGrow: 1,
  },
  statCard: {
    gap: 4,
    paddingVertical: 18,
  },
  // Light-only lift so the stat tiles separate from the Insights background;
  // shared with every other tab surface. Dark mode is left flat/untouched.
  cardLight: lightCardLift(c),
  statValue: {
    fontSize: 34,
    lineHeight: 38,
  },
  statLabel: {
    color: c.ink,
    fontWeight: '600',
    fontSize: 14,
    marginTop: 4,
  },
  statSub: {
    fontSize: 12,
  },
  splitLabel: {
    marginTop: Spacing.xxl,
    marginBottom: 10,
  },
  splitBar: {
    flexDirection: 'row',
    height: 12,
    borderRadius: Radius.pill,
    overflow: 'hidden',
  },
  legend: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 14,
    marginTop: 12,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  legendText: {
    fontSize: 12.5,
  },
  connectionsRow: {
    gap: Spacing.lg,
    // Section spacing above the two cards, previously carried by the standalone
    // eyebrow (now the Venn card's own eyebrow); matches other `splitLabel` gaps.
    marginTop: Spacing.xxl,
  },
  // Side-by-side in wide layouts: `alignItems: 'stretch'` makes the two cards
  // equal height, and each card's `flex: 1` (below) makes them equal width.
  connectionsRowWide: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  // In the two-column layout each card takes an equal half; `minWidth: 0` lets
  // them shrink rather than overflow their shared row.
  connectionsCellWide: {
    flex: 1,
    minWidth: 0,
  },
  // Center the fixed-size Venn horizontally within its (full-width) card.
  vennWrap: {
    alignItems: 'center',
  },
  connectionsEmpty: {
    marginTop: 4,
  },
  snackbarWrap: {
    position: 'absolute',
    left: Spacing.lg,
    right: Spacing.lg,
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
  });
