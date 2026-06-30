import { useRouter } from 'expo-router';
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  type ListRenderItemInfo,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  Gesture,
  GestureDetector,
  type GestureType,
} from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  clamp,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/Avatar';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import {
  CIRCLE_KEYS,
  CircleColors,
  type CircleKey,
  type Palette,
  Radius,
  RING_KEYS,
  Spacing,
} from '@/constants/theme';
import { setCircle } from '@/data/repository';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import type { Person } from '@/data/types';

/** Page order, left → right = closest → most distant. */
const ORDER: readonly CircleKey[] = CIRCLE_KEYS;

const CADENCE_WORD: Record<CircleKey, string> = {
  inner: 'weekly',
  close: 'monthly',
  friends: 'quarterly',
  acquaintances: 'yearly',
  network: 'unsorted',
};

const UNDO_MS = 4000;
/** Fixed row geometry so the (potentially huge) lists can use getItemLayout. */
const CARD_HEIGHT = 66;
const CARD_GAP = 10;
const ROW_HEIGHT = CARD_HEIGHT + CARD_GAP;
/** Horizontal travel before a release commits a move. */
const COMMIT_THRESHOLD = 92;

export default function Circles() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const people = usePeople();
  const { width: W } = useWindowDimensions();
  const N = ORDER.length;

  const [page, setPage] = useState(0);
  const [undo, setUndo] = useState<{ id: string; name: string; from: CircleKey; to: CircleKey } | null>(
    null,
  );
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The pager's horizontal offset. A single shared value drives both the swipe
  // gesture and the tappable page dots.
  const tx = useSharedValue(0);
  const startTx = useSharedValue(0);
  const pagerRef = useRef<GestureType | undefined>(undefined);

  // Single pass: bucket everyone by circle so we don't refilter per page.
  const { byCircle, counts } = useMemo(() => {
    const map = {
      inner: [],
      close: [],
      friends: [],
      acquaintances: [],
      network: [],
    } as Record<CircleKey, Person[]>;
    for (const p of people) (map[p.circle] ?? map.network).push(p);
    const counts = {} as Record<CircleKey, number>;
    for (const k of ORDER) counts[k] = map[k].length;
    return { byCircle: map, counts };
  }, [people]);

  const goTo = useCallback(
    (p: number) => {
      const clamped = Math.max(0, Math.min(N - 1, p));
      setPage(clamped);
      tx.value = withTiming(-clamped * W, { duration: 260 });
    },
    [N, W, tx],
  );

  const onOpen = useCallback((p: Person) => router.push(`/person/${p.id}`), [router]);

  const onMove = useCallback(
    (id: string, from: CircleKey, name: string, target: CircleKey) => {
      void setCircle(id, target);
      setUndo({ id, name, from, to: target });
      if (undoTimer.current) clearTimeout(undoTimer.current);
      undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
    },
    [],
  );

  const handleUndo = useCallback(() => {
    if (undo) void setCircle(undo.id, undo.from);
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo(null);
  }, [undo]);

  const pagerPan = useMemo(
    () =>
      Gesture.Pan()
        .withRef(pagerRef)
        // Demand a clear horizontal intent before paging, and bail on vertical
        // motion so the contact lists keep scrolling.
        .activeOffsetX([-24, 24])
        .failOffsetY([-16, 16])
        .onStart(() => {
          startTx.value = tx.value;
        })
        .onUpdate((e) => {
          tx.value = clamp(startTx.value + e.translationX, -(N - 1) * W, 0);
        })
        .onEnd((e) => {
          const current = -tx.value / W;
          let target = Math.round(current);
          if (e.velocityX < -600) target = Math.ceil(current);
          else if (e.velocityX > 600) target = Math.floor(current);
          target = Math.max(0, Math.min(N - 1, target));
          tx.value = withTiming(-target * W, { duration: 240 });
          runOnJS(setPage)(target);
        }),
    [N, W, tx, startTx],
  );

  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: tx.value }] }));

  const renderCard = useCallback(
    (info: ListRenderItemInfo<Person>, closerKey: CircleKey | null, distantKey: CircleKey | null) => (
      <CircleContactCard
        person={info.item}
        closerKey={closerKey}
        distantKey={distantKey}
        pagerRef={pagerRef}
        width={W}
        onOpen={onOpen}
        onMove={onMove}
      />
    ),
    [W, onOpen, onMove],
  );

  return (
    <View style={[styles.root, { paddingTop: insets.top + Spacing.lg }]}>
      <View style={styles.header}>
        <Eyebrow>Your circles</Eyebrow>
        <Muted style={styles.summary}>
          {people.length} {people.length === 1 ? 'person' : 'people'} · four rhythms
        </Muted>

        <View style={styles.grid}>
          {RING_KEYS.map((key) => {
            const meta = CircleColors[key];
            const idx = ORDER.indexOf(key);
            const active = idx === page;
            return (
              <Pressable
                key={key}
                onPress={() => goTo(idx)}
                style={styles.cell}
                accessibilityRole="button"
                accessibilityLabel={`Show ${meta.label}, ${counts[key]} people`}>
                <View style={[styles.cellInner, active && styles.cellActive]}>
                  <View style={[styles.ring, { borderColor: meta.color }]} />
                  <View style={styles.cellText}>
                    <Title style={styles.cellLabel} numberOfLines={1}>
                      {meta.label}
                    </Title>
                    <Muted style={styles.cellCount}>{counts[key]}</Muted>
                  </View>
                </View>
              </Pressable>
            );
          })}
        </View>

        <Muted style={styles.tagline}>
          Swipe to flip circles · drag a card left = closer, right = farther
        </Muted>

        <View style={styles.dots}>
          {ORDER.map((key, i) => {
            const active = i === page;
            return (
              <Pressable
                key={key}
                onPress={() => goTo(i)}
                hitSlop={8}
                style={styles.dotHit}
                accessibilityRole="button"
                accessibilityLabel={`Show ${CircleColors[key].label}`}>
                <View
                  style={[
                    styles.dot,
                    active
                      ? { backgroundColor: CircleColors[key].color, width: 22 }
                      : { backgroundColor: c.faintest },
                  ]}
                />
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.pagerContainer}>
        <GestureDetector gesture={pagerPan}>
          <Animated.View style={[styles.pagerRow, { width: W * N }, rowStyle]}>
            {ORDER.map((key, index) => {
              const meta = CircleColors[key];
              const members = byCircle[key];
              const closerKey = index > 0 ? ORDER[index - 1] : null;
              const distantKey = index < N - 1 ? ORDER[index + 1] : null;
              return (
                <View key={key} style={[styles.page, { width: W }]}>
                  <View style={styles.pageHeader}>
                    <View style={[styles.circleDot, { backgroundColor: meta.color }]} />
                    <Title style={styles.pageName}>{meta.label}</Title>
                    <Muted style={styles.pageCount}>
                      {counts[key]} · {CADENCE_WORD[key]}
                    </Muted>
                  </View>

                  {members.length === 0 ? (
                    <View style={styles.empty}>
                      <Muted style={styles.emptyText}>
                        No one in {meta.label.toLowerCase()} yet. Drag a card here from a
                        neighbouring circle.
                      </Muted>
                    </View>
                  ) : (
                    <FlatList
                      data={members}
                      keyExtractor={keyOf}
                      renderItem={(info) => renderCard(info, closerKey, distantKey)}
                      getItemLayout={getItemLayout}
                      initialNumToRender={10}
                      maxToRenderPerBatch={10}
                      windowSize={7}
                      removeClippedSubviews
                      showsVerticalScrollIndicator={false}
                      contentContainerStyle={[
                        styles.listContent,
                        { paddingBottom: 96 + insets.bottom },
                      ]}
                    />
                  )}
                </View>
              );
            })}
          </Animated.View>
        </GestureDetector>
      </View>

      {undo ? (
        <View style={[styles.snackbar, { bottom: 40 + insets.bottom }]}>
          <Body style={styles.snackbarText} numberOfLines={1}>
            Moved {undo.name} to {CircleColors[undo.to].label}
          </Body>
          <Pressable onPress={handleUndo} hitSlop={8}>
            <Body style={styles.snackbarAction}>Undo</Body>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const keyOf = (p: Person) => p.id;

const getItemLayout = (_: ArrayLike<Person> | null | undefined, index: number) => ({
  length: ROW_HEIGHT,
  offset: ROW_HEIGHT * index,
  index,
});

type CardProps = {
  person: Person;
  /** circle one step closer (left neighbour) — drag LEFT target, or null at the edge. */
  closerKey: CircleKey | null;
  /** circle one step more distant (right neighbour) — drag RIGHT target, or null at the edge. */
  distantKey: CircleKey | null;
  pagerRef: React.MutableRefObject<GestureType | undefined>;
  width: number;
  onOpen: (p: Person) => void;
  onMove: (id: string, from: CircleKey, name: string, target: CircleKey) => void;
};

/**
 * A single contact card with horizontal drag-to-move. Dragging right commits the
 * person one circle outward (more distant); dragging left commits one circle
 * inward (closer). At the edges (no neighbour) the drag rubber-bands and no-ops.
 * The card pan blocks the parent pager so a drag on a card never flips the page.
 */
const CircleContactCard = memo(function CircleContactCard({
  person,
  closerKey,
  distantKey,
  pagerRef,
  width,
  onOpen,
  onMove,
}: CardProps) {
  const styles = useThemedStyles(makeStyles);
  const tx = useSharedValue(0);

  const hasLeft = closerKey !== null;
  const hasRight = distantKey !== null;
  const pid = person.id;
  const pname = person.name;
  const pfrom = person.circle;

  const pan = useMemo(
    () =>
      Gesture.Pan()
        // Card drag wins over the pager: the pager can't activate until this
        // gesture fails (i.e. unless the drag is vertical / not on a card).
        .blocksExternalGesture(pagerRef)
        .activeOffsetX([-14, 14])
        .failOffsetY([-12, 12])
        .onUpdate((e) => {
          let x = e.translationX;
          // Rubber-band when there's no circle to move to on that side.
          if (x > 0 && !hasRight) x = x * 0.22;
          if (x < 0 && !hasLeft) x = x * 0.22;
          tx.value = x;
        })
        .onEnd((e) => {
          if (e.translationX > COMMIT_THRESHOLD && hasRight && distantKey) {
            tx.value = withTiming(width, { duration: 200 }, () => {
              runOnJS(onMove)(pid, pfrom, pname, distantKey);
            });
          } else if (e.translationX < -COMMIT_THRESHOLD && hasLeft && closerKey) {
            tx.value = withTiming(-width, { duration: 200 }, () => {
              runOnJS(onMove)(pid, pfrom, pname, closerKey);
            });
          } else {
            tx.value = withSpring(0, { damping: 18, stiffness: 220 });
          }
        }),
    [hasLeft, hasRight, closerKey, distantKey, pid, pname, pfrom, onMove, pagerRef, width, tx],
  );

  const cardStyle = useAnimatedStyle(() => ({ transform: [{ translateX: tx.value }] }));
  const distantHintStyle = useAnimatedStyle(() => ({
    opacity: interpolate(tx.value, [0, COMMIT_THRESHOLD], [0, 1], Extrapolation.CLAMP),
  }));
  const closerHintStyle = useAnimatedStyle(() => ({
    opacity: interpolate(tx.value, [-COMMIT_THRESHOLD, 0], [1, 0], Extrapolation.CLAMP),
  }));

  return (
    <View style={styles.cardWrap}>
      {distantKey ? (
        <Animated.View
          style={[
            styles.hint,
            styles.hintStart,
            { backgroundColor: CircleColors[distantKey].tint },
            distantHintStyle,
          ]}>
          <Body style={[styles.hintText, { color: CircleColors[distantKey].color }]}>
            {`→  ${CircleColors[distantKey].label}`}
          </Body>
        </Animated.View>
      ) : null}
      {closerKey ? (
        <Animated.View
          style={[
            styles.hint,
            styles.hintEnd,
            { backgroundColor: CircleColors[closerKey].tint },
            closerHintStyle,
          ]}>
          <Body style={[styles.hintText, { color: CircleColors[closerKey].color }]}>
            {`${CircleColors[closerKey].label}  ←`}
          </Body>
        </Animated.View>
      ) : null}

      <GestureDetector gesture={pan}>
        <Animated.View style={[styles.card, cardStyle]}>
          <Pressable
            style={styles.cardInner}
            onPress={() => onOpen(person)}
            accessibilityRole="button"
            accessibilityLabel={`Open ${person.name}`}>
            <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={40} />
            <View style={styles.cardText}>
              <Title style={styles.cardName} numberOfLines={1}>
                {person.name}
              </Title>
              <Muted style={styles.cardMeta} numberOfLines={1}>
                <Muted style={{ color: CircleColors[person.circle].color, fontWeight: '600' }}>
                  {person.cadence}
                </Muted>
                {`  ·  last ${person.lastContactDays}d ago`}
              </Muted>
            </View>
          </Pressable>
        </Animated.View>
      </GestureDetector>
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
    },
    summary: {
      marginTop: Spacing.xs,
      fontSize: 13,
      color: c.inkSecondary,
    },
    grid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      marginTop: Spacing.md,
      marginHorizontal: -4,
    },
    cell: {
      width: '50%',
      padding: 4,
    },
    cellInner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingVertical: 8,
      paddingHorizontal: 10,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    cellActive: {
      backgroundColor: c.surfaceAlt,
      borderColor: c.border,
    },
    ring: {
      width: 24,
      height: 24,
      borderRadius: 12,
      borderWidth: 3,
    },
    cellText: {
      flex: 1,
    },
    cellLabel: {
      fontSize: 13,
    },
    cellCount: {
      fontSize: 11.5,
      color: c.faint,
      fontWeight: '600',
    },
    tagline: {
      marginTop: Spacing.md,
      fontSize: 12,
      color: c.faint,
    },
    dots: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      marginTop: Spacing.lg,
      marginBottom: Spacing.md,
    },
    dotHit: {
      paddingVertical: 4,
    },
    dot: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
    pagerContainer: {
      flex: 1,
      overflow: 'hidden',
    },
    pagerRow: {
      flex: 1,
      flexDirection: 'row',
    },
    page: {
      flex: 1,
    },
    pageHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: Spacing.xl,
      paddingBottom: Spacing.md,
    },
    circleDot: {
      width: 10,
      height: 10,
      borderRadius: 5,
    },
    pageName: {
      flex: 1,
      fontSize: 15,
    },
    pageCount: {
      color: c.faint,
      fontWeight: '600',
    },
    empty: {
      paddingHorizontal: Spacing.xl,
      paddingTop: Spacing.xl,
    },
    emptyText: {
      fontSize: 13.5,
      lineHeight: 20,
    },
    listContent: {
      paddingHorizontal: Spacing.xl,
    },
    cardWrap: {
      height: CARD_HEIGHT,
      marginBottom: CARD_GAP,
      justifyContent: 'center',
    },
    hint: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      borderRadius: Radius.lg,
      justifyContent: 'center',
      paddingHorizontal: Spacing.lg,
    },
    hintStart: {
      alignItems: 'flex-start',
    },
    hintEnd: {
      alignItems: 'flex-end',
    },
    hintText: {
      fontSize: 13,
      fontWeight: '700',
    },
    card: {
      height: CARD_HEIGHT,
      borderRadius: Radius.lg,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    cardInner: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 14,
    },
    cardText: {
      flex: 1,
      gap: 2,
    },
    cardName: {
      fontSize: 14,
    },
    cardMeta: {
      fontSize: 12,
    },
    snackbar: {
      position: 'absolute',
      left: Spacing.lg,
      right: Spacing.lg,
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
