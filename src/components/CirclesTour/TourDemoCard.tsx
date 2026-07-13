import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import { Avatar } from '@/components/Avatar';
import { Body, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useCircleColors, useCircleMap, useColors, useThemedStyles } from '@/hooks/use-theme';
import { COMMIT_THRESHOLD, FAR_SWIPE_BAND } from '@/lib/circles';

/** Row geometry — mirrors the real CircleContactCard so the demo reads identically. */
const CARD_HEIGHT = 66;

/**
 * Visual magnification applied to the REAL band geometry so each stop is legible
 * on a teaching card (the live reveal saturates by `COMMIT_THRESHOLD`, so the
 * card only travels ~100px across four circles otherwise). The *band model* —
 * which circle each stop reveals — is still the real `COMMIT_THRESHOLD` /
 * `FAR_SWIPE_BAND` progression; only the on-screen travel is scaled.
 */
const DEMO_SCALE = 2.4;

/** Synthetic contact shown in the demo — no real person is ever touched. */
const DEMO_NAME = 'Alex Rivera';
const DEMO_INITIALS = 'AR';
const DEMO_META = 'Added recently';

type Mode = 'move' | 'delete' | 'deleted';

type Props = {
  /** Live visible page order (closest → most distant); the last key is Network. */
  order: readonly string[];
};

/**
 * A non-interactive contact card that mimics `CircleContactCard` and animates a
 * scripted swipe demo on the Network circle: it swipes toward CLOSER (left),
 * pausing at each circle so every reveal label shows in turn (Acquaintances →
 * Friends → Close → Inner), then reverses (right) to demonstrate that a
 * right-swipe on Network DELETES — sliding the card off, showing the "Deleted ·
 * Undo" strip, then undoing so nothing is lost. Loops until the tour advances.
 *
 * A dedicated demo card (rather than driving a real `CircleContactCard` ref) is
 * used because the live card's `tx`/`committed` are internal and entangled with
 * FlatList virtualization; this keeps the demo self-contained while reusing the
 * REAL geometry constants and the same reveal labels so it matches real behavior.
 */
export function TourDemoCard({ order }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const circleColors = useCircleColors();
  const circleMap = useCircleMap();
  const { width } = useWindowDimensions();

  const networkKey = order[order.length - 1] ?? 'network';
  // Circles closer than Network, nearest-first: the stops the demo pauses at.
  const leftTargets = useMemo(() => {
    const i = order.indexOf(networkKey);
    return i <= 0 ? [] : order.slice(0, i).reverse();
  }, [order, networkKey]);

  const tx = useSharedValue(0);
  const [mode, setMode] = useState<Mode>('move');
  const [revealKey, setRevealKey] = useState<string | null>(null);

  useEffect(() => {
    const animateTx = (to: number, duration: number) => {
      tx.value = withTiming(to, { duration, easing: Easing.inOut(Easing.cubic) });
    };
    const setTx = (to: number) => {
      tx.value = to;
    };

    // Each frame applies its effect, then holds `dur` ms before the next.
    const frames: { dur: number; apply: () => void }[] = [];
    frames.push({
      dur: 700,
      apply: () => {
        setMode('move');
        setRevealKey(null);
        animateTx(0, 300);
      },
    });
    leftTargets.forEach((key, k) => {
      const offset = -(COMMIT_THRESHOLD + k * FAR_SWIPE_BAND) * DEMO_SCALE;
      frames.push({
        dur: 900,
        apply: () => {
          setMode('move');
          setRevealKey(key);
          animateTx(offset, 440);
        },
      });
    });
    // Ease back to center before showing the delete direction.
    frames.push({ dur: 650, apply: () => animateTx(0, 380) });
    // Reverse: right-swipe on Network reveals Delete.
    frames.push({
      dur: 900,
      apply: () => {
        setRevealKey(null);
        setMode('delete');
        animateTx((COMMIT_THRESHOLD + FAR_SWIPE_BAND) * DEMO_SCALE, 440);
      },
    });
    // Commit: the card slides fully off, uncovering the Delete band.
    frames.push({ dur: 280, apply: () => animateTx(width, 220) });
    // The "Deleted · Undo" strip takes the card's place.
    frames.push({ dur: 1600, apply: () => setMode('deleted') });
    // Undo: bring the (never-lost) card back from off-screen.
    frames.push({
      dur: 900,
      apply: () => {
        setMode('move');
        setRevealKey(null);
        setTx(width);
        animateTx(0, 460);
      },
    });

    let idx = 0;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const frame = frames[idx]!;
      frame.apply();
      idx = (idx + 1) % frames.length;
      timer = setTimeout(tick, frame.dur);
    };
    tick();
    return () => {
      clearTimeout(timer);
      cancelAnimation(tx);
    };
  }, [leftTargets, width, tx]);

  const cardStyle = useAnimatedStyle(() => ({ transform: [{ translateX: tx.value }] }));
  const closerHintStyle = useAnimatedStyle(() => ({
    opacity: interpolate(tx.value, [-COMMIT_THRESHOLD, 0], [1, 0], Extrapolation.CLAMP),
  }));
  const deleteHintStyle = useAnimatedStyle(() => ({
    opacity: interpolate(tx.value, [0, COMMIT_THRESHOLD], [0, 1], Extrapolation.CLAMP),
  }));

  const revealColor = revealKey ? circleColors[revealKey]?.color ?? c.faint : c.faint;
  const revealTint = revealKey ? circleColors[revealKey]?.tint ?? c.surfaceAlt : c.surfaceAlt;
  const revealLabel = revealKey ? circleMap[revealKey]?.label ?? revealKey : '';

  return (
    <View style={styles.wrap} pointerEvents="none">
      {mode === 'move' && revealKey ? (
        <Animated.View
          style={[styles.hint, styles.hintRow, { backgroundColor: revealTint }, closerHintStyle]}>
          <View style={styles.undoCluster}>
            <Grip color={revealColor} />
            <Body style={[styles.hintUndo, { color: revealColor }]}>Undo</Body>
          </View>
          <Body style={[styles.hintText, { color: revealColor }]}>{`${revealLabel}  \u2190`}</Body>
        </Animated.View>
      ) : null}

      {mode === 'delete' ? (
        <Animated.View
          style={[styles.hint, styles.hintRow, { backgroundColor: c.dangerWash }, deleteHintStyle]}>
          <Body style={[styles.hintText, { color: c.danger }]}>Delete</Body>
        </Animated.View>
      ) : null}

      {mode === 'deleted' ? (
        <View style={[styles.pendingWrap, { backgroundColor: c.dangerWash }]}>
          <Body style={[styles.pendingLabel, styles.pendingDeleteLabel, { color: c.danger }]} numberOfLines={1}>
            Deleted {DEMO_NAME}
          </Body>
          <View style={styles.undoCluster}>
            <Grip color={c.danger} />
            <Body style={[styles.pendingUndo, { color: c.danger }]}>Undo</Body>
          </View>
        </View>
      ) : (
        <Animated.View style={[styles.card, cardStyle]}>
          <View style={styles.cardInner}>
            <Avatar
              id="tour-demo"
              initials={DEMO_INITIALS}
              size={40}
              tint={circleColors[networkKey]?.tint}
              ink={circleColors[networkKey]?.color}
            />
            <View style={styles.cardText}>
              <Title style={styles.cardName} numberOfLines={1}>
                {DEMO_NAME}
              </Title>
              <Muted style={styles.cardMeta} numberOfLines={1}>
                {DEMO_META}
              </Muted>
            </View>
          </View>
        </Animated.View>
      )}
    </View>
  );
}

/** Grip dots hinting the strip / reveal is swipeable — mirrors the real card. */
function Grip({ color }: { color: string }) {
  const styles = useThemedStyles(makeStyles);
  const dot = [styles.gripDot, { backgroundColor: color }];
  return (
    <View style={styles.gripCol}>
      <View style={dot} />
      <View style={dot} />
      <View style={dot} />
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    wrap: {
      height: CARD_HEIGHT,
      justifyContent: 'center',
    },
    card: {
      height: CARD_HEIGHT,
      borderRadius: Radius.lg,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
      shadowColor: '#000',
      shadowOpacity: 0.1,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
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
    hintRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    hintText: {
      fontSize: 13,
      fontWeight: '700',
    },
    hintUndo: {
      fontSize: 14,
      fontWeight: '700',
    },
    pendingWrap: {
      height: CARD_HEIGHT,
      borderRadius: Radius.lg,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: Spacing.lg,
      overflow: 'hidden',
    },
    pendingLabel: {
      fontSize: 13,
      fontWeight: '700',
    },
    pendingDeleteLabel: {
      flexShrink: 1,
      marginRight: 12,
    },
    pendingUndo: {
      fontSize: 14,
      fontWeight: '700',
    },
    undoCluster: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    gripCol: {
      gap: 3,
    },
    gripDot: {
      width: 3,
      height: 3,
      borderRadius: 1.5,
    },
  });
