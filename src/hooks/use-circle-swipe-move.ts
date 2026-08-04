import { useCallback, useMemo, useState } from 'react';
import { Gesture, type GestureType } from 'react-native-gesture-handler';
import {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

import type { CircleKey } from '@/constants/theme';
import { COMMIT_THRESHOLD, FAR_SWIPE_BAND, farSwipeSteps, farSwipeTargets } from '@/lib/circles';

/** Inputs for the shared horizontal swipe-to-move gesture (see the hook doc). */
export type CircleSwipeMoveParams = {
  /** person id being moved */
  id: string;
  /** person display name, forwarded to the move commit for the confirm strip */
  name: string;
  /** the circle the person currently sits in */
  fromCircle: CircleKey;
  /** full ordered circle keys, closest → most distant */
  orderKeys: readonly CircleKey[];
  /** circle one step closer (left target), or null at the inner edge */
  closerKey: CircleKey | null;
  /** circle one step more distant (right target), or null at the outer edge */
  distantKey: CircleKey | null;
  /**
   * Circle keys that are SHARED pooled circles: committing a swipe onto one is a
   * COPY into that pool (the friend keeps their personal ring), NOT a move — so
   * the card springs BACK to rest instead of sliding off. `onMove` still fires
   * (the host runs the contribute + confirmation toast). Defaults to none, so
   * surfaces without shared circles behave exactly as before (always slide off).
   */
  sharedTargetKeys?: readonly CircleKey[];
  /** card/row width — the committed card slides fully off by this distance */
  width: number;
  /** index in the source list at commit time (kept for the source-slot ghost) */
  listIndex: number;
  /** disables the drag (e.g. while multi-select is active); paging still works */
  enabled: boolean;
  /**
   * Horizontal travel (px) before the FIRST circle step commits. Defaults to the
   * Circles tab's tuned `COMMIT_THRESHOLD`; the Insights sliders pass a larger
   * value so crossing a circle there takes a clearly longer drag.
   */
  commitThreshold?: number;
  /**
   * Extra travel (px) per additional circle in a far-swipe. Defaults to the
   * Circles tab's tuned `FAR_SWIPE_BAND`; the Insights sliders pass a larger one.
   */
  farSwipeBand?: number;
  /**
   * When present, the drag blocks this external gesture (the Circles pager) so a
   * horizontal swipe never flips the page. Surfaces without a pager omit it.
   */
  pagerRef?: React.MutableRefObject<GestureType | undefined>;
  /**
   * When true, a right-swipe in the OUTERMOST circle (no farther target) deletes
   * the contact instead of no-oping — the Circles "Network" behavior. Off by
   * default so surfaces that only move (e.g. the birthdays list) never delete.
   */
  allowTerminalDelete?: boolean;
  /** Commits the circle move immediately (the caller registers the Undo strip). */
  onMove: (id: string, from: CircleKey, name: string, target: CircleKey, fromIndex: number) => void;
  /** Terminal-circle delete commit; only reached when `allowTerminalDelete`. */
  onDelete?: () => void;
  /**
   * Fires once when a reveal starts (true) and once when it ends (false) — never
   * per frame — so a host can yield an overlapping affordance (e.g. the Circles
   * A-Z index bar) for the duration of the swipe.
   */
  onRevealActiveChange?: (active: boolean) => void;
};

/**
 * The shared Circles "swipe a contact between circles" gesture, surface-agnostic
 * so both the Circles pager cards and the Insights birthdays rows drive the exact
 * same feel from ONE implementation. Dragging right commits the person one (or,
 * on a longer far-swipe, several) circle(s) outward; dragging left commits inward;
 * at an edge the drag rubber-bands and no-ops. The commit fires `onMove` with the
 * destination the release would land on — the host owns the optimistic Undo strip
 * and the repository write, so this hook stays purely about the gesture geometry.
 *
 * Returns the `pan` gesture, the live reveal target on each side (what a release
 * would commit to right now, driving the host's reveal band), and the animated
 * styles for the sliding card and the two hint bands.
 */
export function useCircleSwipeMove({
  id,
  name,
  fromCircle,
  orderKeys,
  closerKey,
  distantKey,
  sharedTargetKeys = [],
  width,
  listIndex,
  enabled,
  commitThreshold = COMMIT_THRESHOLD,
  farSwipeBand = FAR_SWIPE_BAND,
  pagerRef,
  allowTerminalDelete = false,
  onMove,
  onDelete,
  onRevealActiveChange,
}: CircleSwipeMoveParams) {
  const tx = useSharedValue(0);
  /** True once a move/delete commit starts so onFinalize won't spring back over the slide-off. */
  const committed = useSharedValue(0);
  // The signed drag-band count last reported to JS, so the reveal state only
  // updates when the finger crosses into a new band (not every frame).
  const lastStepsSV = useSharedValue(0);

  const hasLeft = closerKey !== null;
  const hasRight = distantKey !== null;
  // The outermost circle has no farther target; when the host opts in, a
  // right-swipe there deletes instead of no-oping.
  const isTerminal =
    allowTerminalDelete &&
    distantKey === null &&
    fromCircle === orderKeys[orderKeys.length - 1];

  // Progressive far-swipe targets: successive circles outward / inward of this
  // row, so drag distance selects how far. Derived from the shared pure helper.
  const { rightTargets, leftTargets } = useMemo(
    () => farSwipeTargets(orderKeys, fromCircle),
    [orderKeys, fromCircle],
  );

  // The circle a release would commit to right now (drives the live reveal
  // label). `dir` is +1 (more distant) / -1 (closer); null means "no move yet".
  const [reveal, setReveal] = useState<{ dir: 1 | -1; key: CircleKey } | null>(null);
  const applyReveal = useCallback((dir: 1 | -1 | 0, key: CircleKey | null) => {
    setReveal(dir === 0 || key === null ? null : { dir, key });
  }, []);

  // Stable JS callbacks so the optional host hooks can be driven via runOnJS.
  const handleRevealActive = useCallback(
    (active: boolean) => {
      onRevealActiveChange?.(active);
    },
    [onRevealActiveChange],
  );
  const handleDelete = useCallback(() => {
    onDelete?.();
  }, [onDelete]);

  const pan = useMemo(
    () => {
      const g = Gesture.Pan()
        // Suspend swipe-to-move while disabled (e.g. multi-selecting) so a drag
        // can't fight a tap-to-toggle; paging still works (any pager takes over).
        .enabled(enabled)
        // Small horizontal dead-zone so the row claims the drag quickly, and a
        // vertical fail-zone so a vertical scroll wins instead.
        .activeOffsetX([-8, 8])
        .failOffsetY([-14, 14])
        .onBegin(() => {
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          committed.value = 0;
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          lastStepsSV.value = 0;
        })
        // Fires once when the drag activates — the moment the reveal starts
        // showing. Single runOnJS hop, not per frame.
        .onStart(() => {
          runOnJS(handleRevealActive)(true);
        })
        .onUpdate((e) => {
          let x = e.translationX;
          // Rubber-band when there's no target on that side. In the terminal
          // circle a right drag IS a target (delete), so let it slide freely.
          if (x > 0 && !hasRight && !isTerminal) x = x * 0.22;
          if (x < 0 && !hasLeft) x = x * 0.22;
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          tx.value = x;
          // Which band the finger is in → how many circles away the release
          // would land, clamped to however many circles exist on that side.
          const bands = farSwipeSteps(Math.abs(x), commitThreshold, farSwipeBand);
          const signed = x > 0 ? bands : x < 0 ? -bands : 0;
          if (signed !== lastStepsSV.value) {
            // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
            lastStepsSV.value = signed;
            if (signed > 0 && rightTargets.length > 0) {
              const idx = Math.min(bands, rightTargets.length) - 1;
              runOnJS(applyReveal)(1, rightTargets[idx] ?? null);
            } else if (signed < 0 && leftTargets.length > 0) {
              const idx = Math.min(bands, leftTargets.length) - 1;
              runOnJS(applyReveal)(-1, leftTargets[idx] ?? null);
            } else {
              runOnJS(applyReveal)(0, null);
            }
          }
        })
        .onEnd((e) => {
          const raw = e.translationX;
          const bands = farSwipeSteps(Math.abs(raw), commitThreshold, farSwipeBand);
          if (raw > commitThreshold && hasRight && rightTargets.length > 0) {
            // Commit to the circle `bands` steps out (clamped to the last one).
            // A NORMAL move slides the row fully off (the reveal beneath already
            // names it); a COPY into a SHARED pool (target in `sharedTargetKeys`)
            // keeps the friend in their personal ring, so the card springs BACK
            // to rest instead — `onMove` still fires so the host contributes and
            // toasts.
            const target = rightTargets[Math.min(bands, rightTargets.length) - 1]!;
            const isCopy = sharedTargetKeys.includes(target);
            // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
            committed.value = 1;
            runOnJS(onMove)(id, fromCircle, name, target, listIndex);
            // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
            tx.value = isCopy
              ? withSpring(0, { damping: 18, stiffness: 220 })
              : withTiming(width, { duration: 160 });
            if (isCopy) runOnJS(applyReveal)(0, null);
          } else if (raw < -commitThreshold && hasLeft && leftTargets.length > 0) {
            const target = leftTargets[Math.min(bands, leftTargets.length) - 1]!;
            const isCopy = sharedTargetKeys.includes(target);
            committed.value = 1;
            runOnJS(onMove)(id, fromCircle, name, target, listIndex);

            tx.value = isCopy
              ? withSpring(0, { damping: 18, stiffness: 220 })
              : withTiming(-width, { duration: 160 });
            if (isCopy) runOnJS(applyReveal)(0, null);
          } else if (raw > commitThreshold && isTerminal) {
            // Terminal-circle right-swipe = delete: register the inline strip,
            // then slide the row off so the strip swaps in (mirrors a move).
             
            committed.value = 1;
            runOnJS(handleDelete)();
             
            tx.value = withTiming(width, { duration: 160 });
          } else {
             
            tx.value = withSpring(0, { damping: 18, stiffness: 220 });
            runOnJS(applyReveal)(0, null);
          }
        })
        .onFinalize((_e, success) => {
          // Always release the yielded affordance at settle (single runOnJS hop).
          runOnJS(handleRevealActive)(false);
          // Interrupted / cancelled pans must not leave a mid-drag row.
          if (!success && committed.value === 0) {
            // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
            tx.value = withSpring(0, { damping: 18, stiffness: 220 });
            runOnJS(applyReveal)(0, null);
          }
        });
      // Only block an external gesture (the pager) when the host supplies one.
      return pagerRef ? g.blocksExternalGesture(pagerRef) : g;
    },
    [
      enabled,
      commitThreshold,
      farSwipeBand,
      hasLeft,
      hasRight,
      rightTargets,
      leftTargets,
      sharedTargetKeys,
      applyReveal,
      handleRevealActive,
      handleDelete,
      id,
      name,
      fromCircle,
      isTerminal,
      onMove,
      pagerRef,
      width,
      tx,
      committed,
      lastStepsSV,
      listIndex,
    ],
  );

  // The circle each reveal names: the live far-swipe target when dragging that
  // way, else the immediate neighbour (so the label is right the instant the
  // reveal fades in, before the first band boundary).
  const distantRevealKey = reveal?.dir === 1 ? reveal.key : distantKey;
  const closerRevealKey = reveal?.dir === -1 ? reveal.key : closerKey;

  const cardStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.value }],
  }));
  const distantHintStyle = useAnimatedStyle(() => ({
    opacity: interpolate(tx.value, [0, commitThreshold], [0, 1], Extrapolation.CLAMP),
  }));
  const closerHintStyle = useAnimatedStyle(() => ({
    opacity: interpolate(tx.value, [-commitThreshold, 0], [1, 0], Extrapolation.CLAMP),
  }));

  return {
    pan,
    isTerminal,
    distantRevealKey,
    closerRevealKey,
    cardStyle,
    distantHintStyle,
    closerHintStyle,
  };
}
