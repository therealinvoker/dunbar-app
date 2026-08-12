import { useRouter } from 'expo-router';
import { memo, useEffect, useState } from 'react';
import { InteractionManager, Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';

import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { PersonCirclePicker } from '@/components/PersonCirclePicker';
import { Pill } from '@/components/Pill';
import { RhythmBar } from '@/components/RhythmBar';
import { Body, Muted, Title } from '@/components/Text';
import { type CircleKey, lightCardLift, type Palette, Radius, Spacing } from '@/constants/theme';
import { setCircle } from '@/data/repository';
import type { Person } from '@/data/types';
import { useFirstRunWiggle } from '@/hooks/use-first-run-wiggle';
import { useDisplayName } from '@/hooks/use-name-order';
import { usePersonSharedCircles } from '@/hooks/use-person-shared-circles';
import { type ReachChannel, useReachOut } from '@/hooks/use-reach-out';
import { useCircleMap, useIsDark, useThemedStyles } from '@/hooks/use-theme';
import { formatPhonePretty, relativeDayLabel } from '@/lib/format';
import { deriveNote } from '@/lib/rhythm';
// TEMPORARY (picker-latency diagnostic): stamps the launcher press so the picker
// can report its open/ready milestones as a delta. Remove with the diagnostic.
import { notePickerPress } from '@/lib/undo-debug';

/**
 * How long the rewarding "Reached out ✓" state holds before the card fades, and
 * how long the fade itself runs. Exported so the Today deck can time the card's
 * final removal to land right after the fade completes — keeping the visual and
 * the deck's membership change in lockstep.
 */
export const CELEBRATE_HOLD_MS = 1000;
export const CELEBRATE_FADE_MS = 320;

/**
 * Uniform Today-card height (mobile + desktop). The connect deck shows one card
 * at a time (native swipe pager / desktop Prev-Next carousel), so a content-sized
 * card made the box grow and shrink as you moved between people. A single fixed
 * height keeps every card identical: the reach-out actions are pinned to the
 * bottom and always fully visible, while the detail region above clips any
 * overflow (see `body` / `overflow: hidden`). Sized to fit the fullest common
 * card — a two-line name plus a phone + email — with headroom.
 */
export const TODAY_CARD_HEIGHT = 460;

type Props = {
  person: Person;
  /** Fires only when a reach-out actually launches, so the deck can retire the card. */
  onReached: (channel: ReachChannel) => void;
  /**
   * Retires the card for the day WITHOUT logging a touchpoint — the user chose to
   * skip this person. When omitted, the Skip control is not rendered.
   */
  onSkip?: () => void;
  /**
   * When true the card swaps its actions for a "Reached out ✓" success state and
   * — after a brief hold — fades itself out. The deck removes the card once the
   * fade lands (see `CELEBRATE_HOLD_MS` / `CELEBRATE_FADE_MS`). Reach-out is a
   * one-way transition, so this never toggles back to false for a live card.
   */
  celebrating?: boolean;
  /**
   * When true the card wears a "🎂 Birthday today" badge (the Today rhythm deck
   * sets this for its leading birthday cards). Purely a presentation hint — the
   * same reach-out actions are used, so a birthday wish flows through the normal
   * Text / Call / Email launcher.
   */
  birthdayToday?: boolean;
};

/**
 * A rich "contact detail" card for the Today connect deck: avatar, name, circle
 * pill, a short rhythm note, contact details, and Text / Call / Email actions
 * wired through the shared `useReachOut` hook (which handles add-a-number-on-the-fly
 * and only reports success when the native composer launches).
 */
export const TodayConnectCard = memo(function TodayConnectCard({
  person,
  onReached,
  onSkip,
  celebrating = false,
  birthdayToday = false,
}: Props) {
  const styles = useThemedStyles(makeStyles);
  const isDark = useIsDark();
  const router = useRouter();
  const displayName = useDisplayName();
  const circleMap = useCircleMap();
  const { reachOut, reachOutCompose, dialog } = useReachOut(person, onReached);
  const [pickerVisible, setPickerVisible] = useState(false);
  // Optimistic circle selection: reflect the tapped circle on the pill immediately, before the
  // deferred DB write + store reload lands (mirrors the person card). `lastCircle` tracks the last
  // authoritative value so the override drops the instant a new store value arrives.
  const [pendingCircle, setPendingCircle] = useState<CircleKey | null>(null);
  const [lastCircle, setLastCircle] = useState<CircleKey>(person.circle);
  if (person.circle !== lastCircle) {
    setLastCircle(person.circle);
    setPendingCircle(null);
  }
  const displayedCircle = pendingCircle ?? person.circle;
  const circle = circleMap[displayedCircle] ?? {
    color: '#9C948A',
    tint: '#E3DDD2',
    label: displayedCircle,
  };
  // First-run "tap me" nudge on the circle pill — hints it opens the picker.
  const circleWiggle = useFirstRunWiggle();
  // The SHARED (pooled) circles this device belongs to, so Today's picker manages ALL circle
  // membership exactly as the person card's does — personal and shared in one place.
  //
  // Resolved ONLY while the picker is open. The Today pager mounts every card the user has paged
  // through and never unmounts one (see `mountPagesUpTo`), so an unconditional lookup would run a
  // per-person shared-circle resolution for the whole deck on every store bump. Passing no id
  // keeps the hook inert; `ready` reports false until the real load lands for THIS person, so the
  // picker withholds its shared section rather than flashing "no shared circles".
  const { links: sharedCircleLinks, toggle: toggleSharedCircle, ready: sharedCirclesReady } =
    usePersonSharedCircles(pickerVisible ? person.id : undefined);

  // Hold the success state, then fade (with a subtle scale) so the card leaves
  // gracefully instead of blinking out. The deck drops the card from its list
  // once this lands; both are driven by the same constants so they stay in sync.
  // withTiming honors the OS "reduce motion" setting by default, so this jumps
  // straight to the end value when the user has that on.
  const opacity = useSharedValue(1);
  const scale = useSharedValue(1);
  useEffect(() => {
    if (!celebrating) return;
    opacity.value = withDelay(CELEBRATE_HOLD_MS, withTiming(0, { duration: CELEBRATE_FADE_MS }));
    scale.value = withDelay(CELEBRATE_HOLD_MS, withTiming(0.96, { duration: CELEBRATE_FADE_MS }));
  }, [celebrating, opacity, scale]);
  const cardAnimStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ scale: scale.value }],
  }));

  // Reassign the person's circle, mirroring circle moves elsewhere (setCircle locks the manual
  // choice so auto-scoring won't override it). The pill reflects the pick immediately via
  // `pendingCircle`, and the write is deferred off the interaction frame: `setCircle`'s synchronous
  // `bumpVersion()` reloads the whole people deck on the JS thread, which run inline would stall the
  // picker's close for seconds. Running it after interactions lets the close + optimistic pill paint
  // first; the reconciliation above drops the override once the store catches up.
  const handleSelectCircle = (next: CircleKey) => {
    setPickerVisible(false);
    if (next === displayedCircle) return;
    setPendingCircle(next);
    InteractionManager.runAfterInteractions(() => {
      void setCircle(person.id, next).catch(() => setPendingCircle(null));
    });
  };

  const note = deriveNote({
    circle: person.circle,
    cadence: person.cadence,
    lastContactDays: person.lastContactDays,
    intervalDays: person.intervalDays,
  });

  return (
    <Animated.View style={cardAnimStyle}>
      <Card style={[styles.card, !isDark && styles.cardLight]}>
        {birthdayToday ? (
          // Floating, screen-reader-labelled badge pinned to the top-right corner
          // so a birthday card is unmistakable WITHOUT growing the card: absolute
          // positioning takes it out of flow (no gap/height contribution). The
          // top row is a centered column, so the corner is clear of the avatar,
          // name, and the (centered, lower) circle pill. `accessible` collapses
          // the pill into one element announcing the plain-language label.
          <View
            style={styles.birthdayBadge}
            accessible
            accessibilityRole="text"
            accessibilityLabel="Birthday today">
            <Pill label="🎂 Birthday today" tone="accent" />
          </View>
        ) : null}
        {/* Detail region: everything above the reach-out actions. Flexes to fill
            the fixed-height card and CLIPS any overflow (a very long name/note or
            a phone + email that would otherwise push the card taller), so every
            card stays the same height while the actions below stay fully visible. */}
        <View style={styles.body}>
          <View style={styles.top}>
            <Pressable
              style={styles.identity}
              onPress={() => router.push(`/person/${person.id}`)}
              accessibilityRole="button">
              <Avatar
                id={person.id}
                initials={person.initials}
                photoUri={person.photoUri}
                size={72}
              />
              <Title style={styles.name} numberOfLines={2}>
                {displayName(person.name)}
              </Title>
            </Pressable>
            {/* Separate tap target: opens the circle picker instead of navigating. */}
            <Animated.View style={circleWiggle}>
              <Pressable
                onPress={() => {
                  notePickerPress(pickerVisible);
                  setPickerVisible(true);
                }}
                style={[styles.circlePill, { backgroundColor: circle.tint }]}
                accessibilityRole="button"
                accessibilityLabel={`Circle: ${circle.label}. Tap to change.`}>
                <View style={[styles.circleDot, { backgroundColor: circle.color }]} />
                <Body style={[styles.circleLabel, { color: circle.color }]}>{circle.label}</Body>
              </Pressable>
            </Animated.View>
          </View>

          <Muted style={styles.note} numberOfLines={2}>
            {note ? `${note.note} · ` : ''}
            {person.hasRealContact
              ? `Last contact ${relativeDayLabel(person.lastContactAt)}`
              : `Added ${relativeDayLabel(person.lastContactAt)}`}
          </Muted>
          <RhythmBar progress={person.rhythmProgress} color={circle.color} />

          {person.phone || person.email ? (
            <View style={styles.contact}>
              {person.phone ? (
                <View style={styles.contactRow}>
                  <Muted style={styles.contactLabel}>Phone</Muted>
                  <Body selectable style={styles.contactValue} numberOfLines={1}>
                    {formatPhonePretty(person.phone)}
                  </Body>
                </View>
              ) : null}
              {person.email ? (
                <View style={[styles.contactRow, !!person.phone && styles.contactDivider]}>
                  <Muted style={styles.contactLabel}>Email</Muted>
                  <Body selectable style={styles.contactValue} numberOfLines={1}>
                    {person.email}
                  </Body>
                </View>
              ) : null}
            </View>
          ) : (
            <Muted style={styles.noContact}>{person.channelLabel}</Muted>
          )}
        </View>

        {/* Once reached out, swap the actions for a rewarding confirmation so the
            tap reads as "done" while the card holds, then fades (above). */}
        {celebrating ? (
          <View style={styles.success}>
            <Pill label="Reached out ✓" tone="calm" style={styles.successPill} />
          </View>
        ) : (
          <View style={styles.actions}>
            <Button
              label="Text"
              variant="outline"
              style={styles.action}
              onPress={() => reachOut('text')}
              onLongPress={() => reachOutCompose('text')}
            />
            <Button
              label="Call"
              variant="outline"
              style={styles.action}
              onPress={() => reachOut('call')}
            />
            <Button
              label="Email"
              variant="outline"
              style={styles.action}
              onPress={() => reachOut('email')}
            />
            {onSkip ? (
              <Pressable
                onPress={onSkip}
                accessibilityRole="button"
                accessibilityLabel={`Skip ${displayName(person.name)}`}
                style={({ pressed }) => [styles.skip, pressed && styles.skipPressed]}>
                <Muted style={styles.skipLabel}>Skip</Muted>
              </Pressable>
            ) : null}
          </View>
        )}

        {dialog}
        <PersonCirclePicker
          visible={pickerVisible}
          name={displayName(person.name)}
          current={displayedCircle}
          currentLabel={circle.label}
          onSelect={handleSelectCircle}
          onCancel={() => setPickerVisible(false)}
          sharedCircles={sharedCirclesReady ? sharedCircleLinks : undefined}
          onToggleShared={toggleSharedCircle}
        />
      </Card>
    </Animated.View>
  );
},
// Today keeps the tab mounted, so every DB mutation (merge, touchpoint, circle
// change) re-runs `usePeople()` and hands this card a fresh Person object. Compare
// the fields actually rendered so an unrelated bump doesn't re-render the deck.
// The `onReached` / `onSkip` handlers only retire this same person, so their
// identity is irrelevant to output and is intentionally excluded from the compare.
(a, b) =>
  a.person.id === b.person.id &&
  a.person.name === b.person.name &&
  a.person.initials === b.person.initials &&
  a.person.photoUri === b.person.photoUri &&
  a.person.circle === b.person.circle &&
  a.person.cadence === b.person.cadence &&
  a.person.intervalDays === b.person.intervalDays &&
  a.person.lastContactDays === b.person.lastContactDays &&
  a.person.lastContactAt === b.person.lastContactAt &&
  a.person.hasRealContact === b.person.hasRealContact &&
  a.person.rhythmProgress === b.person.rhythmProgress &&
  a.person.phone === b.person.phone &&
  a.person.email === b.person.email &&
  a.person.channelLabel === b.person.channelLabel &&
  a.celebrating === b.celebrating &&
  a.birthdayToday === b.birthdayToday &&
  (a.onSkip == null) === (b.onSkip == null));

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    card: {
      // Fixed, uniform height across mobile + desktop so cards never grow or
      // shrink with content; the body below clips overflow, the actions are
      // pinned to the bottom (see TODAY_CARD_HEIGHT).
      height: TODAY_CARD_HEIGHT,
      overflow: 'hidden',
      gap: 14,
      paddingVertical: Spacing.xl,
      paddingHorizontal: Spacing.xl,
    },
    // Detail region above the actions: takes the remaining card height and clips
    // any overflowing content so the card stays a fixed height and the actions
    // below never get pushed out of view.
    body: {
      flex: 1,
      gap: 14,
      overflow: 'hidden',
    },
    // Light-only lift so the connect card separates from the Today background;
    // shared with every other tab surface. Dark mode is left flat/untouched.
    cardLight: lightCardLift(c),
    // Floating birthday badge: absolutely pinned to the card's top-right corner
    // so it overlays the corner without adding to the card's height (out of
    // flow). Inset with spacing tokens so it clears the rounded corner, and
    // raised above the card content.
    birthdayBadge: {
      position: 'absolute',
      top: Spacing.md,
      right: Spacing.md,
      zIndex: 2,
    },
    top: {
      alignItems: 'center',
      gap: 10,
    },
    identity: {
      alignItems: 'center',
      gap: 10,
    },
    name: {
      fontSize: 22,
      textAlign: 'center',
    },
    circlePill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 11,
      paddingVertical: 5,
      borderRadius: Radius.pill,
    },
    circleDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
    circleLabel: {
      fontSize: 12.5,
      fontWeight: '700',
    },
    note: {
      textAlign: 'center',
      fontSize: 13,
    },
    contact: {
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surfaceAlt,
      overflow: 'hidden',
    },
    contactRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingHorizontal: 14,
      paddingVertical: 11,
    },
    contactDivider: {
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    contactLabel: {
      fontSize: 12.5,
      fontWeight: '600',
      color: c.faint,
    },
    contactValue: {
      flexShrink: 1,
      fontSize: 14,
      color: c.ink,
      textAlign: 'right',
    },
    noContact: {
      textAlign: 'center',
      fontSize: 13,
    },
    actions: {
      flexDirection: 'row',
      gap: 9,
      marginTop: 2,
    },
    action: {
      flex: 1,
      paddingVertical: 12,
    },
    // Confirmation shown in place of the actions after a reach-out. Matched to
    // the actions' vertical rhythm so the card doesn't jump before it fades.
    success: {
      marginTop: 2,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 14,
    },
    successPill: {
      paddingHorizontal: 16,
      paddingVertical: 9,
    },
    // Secondary, muted sibling of the reach-out buttons: same rounded shape and
    // vertical rhythm, but a softer surface/border and muted label so it reads
    // as an escape hatch rather than a primary action.
    skip: {
      borderRadius: Radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 12,
      paddingHorizontal: 14,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.borderStrong,
    },
    skipPressed: {
      opacity: 0.7,
    },
    skipLabel: {
      fontSize: 13,
      fontWeight: '600',
      color: c.ink,
    },
  });
