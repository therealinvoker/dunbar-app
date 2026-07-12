import { useRouter } from 'expo-router';
import { memo, useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Screen } from '@/components/Screen';
import { Body, Display, Eyebrow, Muted, Title } from '@/components/Text';
import {
  type CircleKey,
  type Palette,
  Radius,
  Spacing,
} from '@/constants/theme';
import { removeFromCircle, setCircle, setSetting } from '@/data/repository';
import type { Person } from '@/data/types';
import { usePeople, useSetting } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useCircleColors, useCircleMap, useCircles, useThemedStyles } from '@/hooks/use-theme';
import { formatPhonePretty } from '@/lib/format';
import { syncDailyNudgeFromSettings } from '@/lib/notifications';
import { innerCircleGate, innerCirclePrompt } from '@/lib/onboarding';

/** How many more cards to reveal each time the user nears the bottom. */
const PAGE_SIZE = 30;
/** Distance (px) from the bottom that triggers revealing the next page. */
const NEAR_BOTTOM_THRESHOLD = 360;

export default function Review() {
  const styles = useThemedStyles(makeStyles);
  const circleColors = useCircleColors();
  const circleMap = useCircleMap();
  const circles = useCircles();
  // Folders shown on the review screen — every circle in registry order, the
  // terminal (unsorted) group last.
  const ORDER = useMemo(() => circles.map((v) => v.key), [circles]);
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const people = usePeople();

  // First-run gate: a brand-new account must place at least MIN_INNER_CIRCLE
  // people in Inner before finishing, so nobody lands on an empty home screen.
  // Count from the full people list (not the search-filtered `byCircle`) so a
  // stray search query can't appear to satisfy or block the gate. Only enforced
  // while onboarding is still in progress — an existing user re-reviewing from
  // Settings is never trapped here.
  const onboardingComplete = useSetting('onboarding_complete') === '1';
  const innerCount = useMemo(
    () => people.filter((p) => p.circle === 'inner').length,
    [people],
  );
  const gate = innerCircleGate(innerCount);
  const gateActive = !onboardingComplete;
  const canFinish = onboardingComplete || gate.satisfied;

  // Progressive disclosure: Inner is open by default; the rest start collapsed
  // but show their count so nothing feels hidden. Tap a header to expand.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ inner: true });
  const toggle = (key: CircleKey) =>
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));

  const [query, setQuery] = useState('');
  // Defer the heavy filtering/render so each keystroke keeps the input snappy.
  const deferredQuery = useDeferredValue(query);
  const q = deferredQuery.trim().toLowerCase();
  const searching = q.length > 0;

  // Lazy window: render this many cards per group, growing by a page as the
  // user scrolls toward the bottom so huge groups stay smooth but nothing is
  // permanently hidden. Reset whenever the filter changes.
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset the lazy window when the deferred search query changes
    setVisibleCount(PAGE_SIZE);
  }, [q]);

  // Index people by circle, applying the search filter when one is active.
  const byCircle = useMemo(() => {
    const terminalKey = ORDER[ORDER.length - 1];
    const map: Record<string, typeof people> = {};
    for (const k of ORDER) map[k] = [];
    for (const p of people) {
      if (
        q &&
        !p.name.toLowerCase().includes(q) &&
        !(p.contactNote ? p.contactNote.toLowerCase().includes(q) : false)
      )
        continue;
      (map[p.circle] ?? (terminalKey ? map[terminalKey] : undefined))?.push(p);
    }
    return map;
  }, [people, q, ORDER]);

  // Any open group still holding back rows beyond the current window?
  const hasMore = useMemo(
    () =>
      ORDER.some(
        (key) => (searching || expanded[key]) && (byCircle[key]?.length ?? 0) > visibleCount,
      ),
    [byCircle, expanded, searching, visibleCount, ORDER],
  );

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!hasMore) return;
    const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
    const nearBottom =
      contentOffset.y + layoutMeasurement.height >= contentSize.height - NEAR_BOTTOM_THRESHOLD;
    if (nearBottom) setVisibleCount((v) => v + PAGE_SIZE);
  };

  const finish = async () => {
    // Defensive: the button is disabled until the gate is met, but never let a
    // stray call finish onboarding with an under-filled Inner circle.
    if (!canFinish) return;
    await setSetting('onboarding_complete', '1');
    void syncDailyNudgeFromSettings();
    router.replace('/(tabs)/today');
  };

  return (
    <View style={styles.root}>
      <Screen contentStyle={styles.content} onScroll={onScroll}>
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.push('/onboarding/connect'))}
          style={styles.back}
          hitSlop={8}>
          <Text style={styles.backText}>‹ Connections</Text>
        </Pressable>
        <Eyebrow>Step two</Eyebrow>
        <Display style={styles.headline}>Review your circles.</Display>
        <Body style={styles.body}>
          We sorted everyone by how often you actually talk. Move anyone who feels off.
        </Body>
        <Pressable
          onPress={() => router.push('/manage-circles')}
          style={styles.editCircles}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Add or edit circles">
          <Text style={styles.editCirclesText}>＋ Add or edit circles</Text>
        </Pressable>
        <View style={styles.search}>
          <Text style={styles.searchIcon}>⌕</Text>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search people"
            placeholderTextColor={styles.searchPlaceholder.color}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            clearButtonMode="while-editing"
            style={styles.searchInput}
          />
        </View>

        {searching && ORDER.every((k) => byCircle[k].length === 0) ? (
          <Muted style={styles.empty}>No one matches “{query.trim()}”.</Muted>
        ) : null}

        {ORDER.map((key) => {
          const members = byCircle[key] ?? [];
          if (members.length === 0) return null;
          // While searching, force every matching group open so hits are visible.
          const open = searching || expanded[key];
          return (
            <View key={key} style={styles.group}>
              <Pressable
                onPress={() => toggle(key)}
                style={styles.groupHeader}
                hitSlop={8}>
                <View style={[styles.dot, { backgroundColor: circleColors[key]?.color ?? '#9C948A' }]} />
                <Title style={styles.groupName}>{circleMap[key]?.label ?? key}</Title>
                <Muted style={styles.groupCount}>{members.length}</Muted>
                <Text style={styles.chevron}>{open ? '▾' : '▸'}</Text>
              </Pressable>

              {open ? (
                <>
                  {members.slice(0, visibleCount).map((p) => (
                    <ReviewPersonCard key={p.id} person={p} />
                  ))}
                  {members.length > visibleCount ? (
                    <Muted style={styles.moreNote}>Loading more…</Muted>
                  ) : null}
                </>
              ) : null}
            </View>
          );
        })}

        {/* Clears the pinned footer so the last card isn't hidden behind it. */}
        <View style={styles.footerSpacer} />
      </Screen>

      <View style={[styles.footer, { paddingBottom: insets.bottom + Spacing.md }]}>
        {gateActive && !gate.satisfied ? (
          <Muted style={styles.gateHint}>
            Your Inner circle is the people you most want to keep close.{' '}
            {innerCirclePrompt(gate.remaining)}
          </Muted>
        ) : null}
        <Button
          label="Looks right — continue"
          onPress={finish}
          disabled={!canFinish}
        />
      </View>
    </View>
  );
}

/**
 * One reviewable person + circle picker. Memoized so re-filtering on each
 * keystroke only re-renders cards whose data actually changed — critical with
 * thousands of contacts.
 */
const ReviewPersonCard = memo(function ReviewPersonCard({ person }: { person: Person }) {
  const styles = useThemedStyles(makeStyles);
  const circleMap = useCircleMap();
  // A person can be filed into any non-terminal (ring) circle.
  const picker = useCircles().filter((v) => !v.isTerminal);
  const router = useRouter();
  const displayName = useDisplayName();
  const detail =
    person.email || (person.phone ? formatPhonePretty(person.phone) : '') || person.channelLabel;
  const [confirmRemove, setConfirmRemove] = useState(false);

  const onSegmentPress = (opt: CircleKey) => {
    // Tapping the circle they're already in de-circles them (with confirm);
    // tapping a different circle moves them straight there.
    if (person.circle === opt) setConfirmRemove(true);
    else void setCircle(person.id, opt);
  };

  return (
    <Card style={styles.personCard}>
      <Pressable
        onPress={() => router.push(`/person/${person.id}`)}
        style={styles.personHeader}
        hitSlop={6}>
        <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={42} />
        <View style={styles.personText}>
          <Title style={styles.personName}>{displayName(person.name)}</Title>
          <Muted style={styles.personMeta} numberOfLines={1}>
            {detail}
          </Muted>
        </View>
        <Text style={styles.personChevron}>›</Text>
      </Pressable>

      <View style={styles.selectorRow}>
        <Text style={styles.selectorLabel}>CIRCLE</Text>
        <View style={styles.selector}>
          {picker.map((opt) => {
            const active = person.circle === opt.key;
            return (
              <Pressable
                key={opt.key}
                onPress={() => onSegmentPress(opt.key)}
                style={[styles.segment, active && { backgroundColor: opt.color }]}>
                <Text
                  numberOfLines={1}
                  style={[styles.segmentText, active && styles.segmentTextActive]}>
                  {opt.shortLabel}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <ConfirmDialog
        visible={confirmRemove}
        title={`Remove ${person.name} from ${circleMap[person.circle]?.label ?? person.circle}?`}
        message="They'll move back to your Network to sort later. You can add them to a circle again anytime."
        confirmLabel="Remove"
        destructive
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() => {
          setConfirmRemove(false);
          void removeFromCircle(person.id);
        }}
      />
    </Card>
  );
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
    },
    content: {
      gap: Spacing.sm,
    },
    back: {
      alignSelf: 'flex-start',
      paddingVertical: 4,
    },
    backText: {
      fontSize: 15,
      fontWeight: '600',
      color: c.accent,
    },
    headline: {
      marginTop: Spacing.xs,
    },
    body: {
      marginBottom: 2,
    },
    editCircles: {
      alignSelf: 'flex-start',
      paddingVertical: 6,
    },
    editCirclesText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.accent,
    },
    moreNote: {
      fontSize: 12.5,
      color: c.faint,
      paddingVertical: 6,
      paddingLeft: 2,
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
    empty: {
      marginTop: Spacing.md,
      fontSize: 13,
    },
    group: {
      gap: 10,
      marginTop: Spacing.md,
    },
    groupHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingVertical: 4,
    },
    dot: {
      width: 9,
      height: 9,
      borderRadius: 5,
    },
    groupName: {
      flex: 1,
      fontSize: 13,
    },
    groupCount: {
      color: c.faint,
      fontWeight: '600',
    },
    chevron: {
      color: c.faintest,
      fontSize: 13,
      width: 16,
      textAlign: 'center',
    },
    personCard: {
      gap: 12,
    },
    personHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    personText: {
      flex: 1,
      gap: 2,
    },
    personChevron: {
      color: c.faintest,
      fontSize: 22,
      paddingHorizontal: 2,
    },
    personName: {
      fontSize: 15,
    },
    personMeta: {
      fontSize: 12,
    },
    selectorRow: {
      gap: 7,
    },
    selectorLabel: {
      fontSize: 10,
      fontWeight: '700',
      letterSpacing: 0.6,
      color: c.faintest,
    },
    selector: {
      flexDirection: 'row',
      gap: 6,
    },
    segment: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: 7,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    segmentText: {
      fontSize: 10.5,
      fontWeight: '600',
      color: c.muted,
    },
    segmentTextActive: {
      color: c.white,
    },
    footerSpacer: {
      height: 72,
    },
    gateHint: {
      fontSize: 12.5,
      lineHeight: 18,
      textAlign: 'center',
      marginBottom: Spacing.sm,
      color: c.inkSecondary,
    },
    footer: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      paddingHorizontal: Spacing.xl,
      paddingTop: Spacing.md,
      backgroundColor: c.bg,
      borderTopWidth: 1,
      borderTopColor: c.border,
      shadowColor: '#000',
      shadowOpacity: 0.06,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: -3 },
    },
  });
