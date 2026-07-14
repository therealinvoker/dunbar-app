import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  clamp,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Line } from 'react-native-svg';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Spacing } from '@/constants/theme';
import { CAL_CONNECTED_SETTING_KEY } from '@/data/repository';
import { useCalendarMeetups, useSetting } from '@/hooks/use-dunbar-data';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { placeLabel, whereEmptyState } from '@/lib/where-timeline';

/** Horizontal inset so edge nodes and the thumb never clip the track bounds. */
const TRACK_INSET = 18;

function formatWhen(ms: number): string {
  return new Date(ms).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatShort(ms: number): string {
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export default function Where() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();

  // Every calendar meet-up feeds the timeline — including ones whose place isn't
  // known yet (locations backfill on the next calendar re-sync). A connected
  // user therefore sees their timeline immediately instead of a false "connect"
  // prompt; unlocated meet-ups just render a placeholder place label.
  const meetups = useCalendarMeetups();
  const n = meetups.length;
  const hasUnlocated = useMemo(() => meetups.some((m) => !m.location), [meetups]);

  // Connected when the persisted connect marker is set OR any calendar meet-up
  // already exists (a returning user with pre-location touchpoints).
  const calConnectedSetting = useSetting(CAL_CONNECTED_SETTING_KEY) !== undefined;
  const connected = calConnectedSetting || n > 0;
  const emptyState = whereEmptyState({ connected, meetupCount: n });

  // The same JS renders a longer, taller scrubber in landscape; the app is
  // portrait-locked today, so this only takes effect once a future native build
  // unlocks landscape orientation (Phase 2) — no further JS change needed then.
  const landscape = width > height;
  const scrubHeight = landscape ? 104 : 76;
  const nodeRadius = landscape ? 7 : 5;
  const thumbSize = landscape ? 26 : 22;

  const trackWidth = width - Spacing.xl * 2;
  const span = Math.max(0, trackWidth - TRACK_INSET * 2);
  const step = n > 1 ? span / (n - 1) : 0;
  const posX = (i: number): number => TRACK_INSET + (n === 1 ? span / 2 : i * step);

  const [focusedIndex, setFocusedIndex] = useState(0);
  const thumbX = useSharedValue(TRACK_INSET);
  const startX = useSharedValue(0);
  const reportedIndex = useSharedValue(0);

  // Land on the most recent meet-up when the data (or the track width) changes,
  // and keep the thumb pinned to that node.
  useEffect(() => {
    const last = Math.max(0, n - 1);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- focus the newest meet-up once data/layout settles
    setFocusedIndex(last);
    reportedIndex.value = last;
    thumbX.value = TRACK_INSET + (n === 1 ? span / 2 : last * step);
  }, [n, span, step, reportedIndex, thumbX]);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .onStart(() => {
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          startX.value = thumbX.value;
        })
        .onUpdate((e) => {
          const x = clamp(startX.value + e.translationX, TRACK_INSET, TRACK_INSET + span);
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          thumbX.value = x;
          const i = n <= 1 ? 0 : clamp(Math.round((x - TRACK_INSET) / step), 0, n - 1);
          if (i !== reportedIndex.value) {
            // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
            reportedIndex.value = i;
            runOnJS(setFocusedIndex)(i);
          }
        })
        .onEnd(() => {
          const target = TRACK_INSET + (n === 1 ? span / 2 : reportedIndex.value * step);
          // eslint-disable-next-line react-hooks/immutability -- Reanimated shared value; .value assignment is the intended mutation API
          thumbX.value = withTiming(target, { duration: 160 });
        }),
    [n, span, step, thumbX, startX, reportedIndex],
  );

  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: thumbX.value - thumbSize / 2 }],
  }));

  const idx = Math.min(focusedIndex, Math.max(0, n - 1));
  const focused = n > 0 ? meetups[idx] : undefined;

  return (
    <View style={[styles.root, { paddingTop: insets.top + Spacing.lg }]}>
      <View style={styles.header}>
        <Eyebrow>Where</Eyebrow>
        <Display style={styles.headline}>
          Places you&apos;ve <DisplayEm>been</DisplayEm>
        </Display>
        <Muted style={styles.subhead}>
          Scrub the timeline to revisit where you met people and who was there.
        </Muted>
      </View>

      {focused ? (
        <>
          <View style={styles.focus}>
            <Card style={styles.card}>
              <Eyebrow style={styles.cardWhen}>{formatWhen(focused.when)}</Eyebrow>
              <Title style={[styles.place, !focused.location && styles.placeUnknown]}>
                {placeLabel(focused)}
              </Title>
              <Muted style={styles.withLabel}>
                {focused.people.length === 1 ? 'With' : `With ${focused.people.length} people`}
              </Muted>
              <View style={styles.people}>
                {focused.people.map((p) => (
                  <Pressable
                    key={p.id}
                    style={styles.personRow}
                    onPress={() => router.push(`/person/${p.id}`)}
                    accessibilityRole="button"
                    accessibilityLabel={`Open ${p.name}`}>
                    <Avatar id={p.id} initials={p.initials} size={36} />
                    <Body style={styles.personName}>{p.name}</Body>
                  </Pressable>
                ))}
              </View>
            </Card>
          </View>

          <View style={styles.scrubWrap}>
            <GestureDetector gesture={pan}>
              <View style={[styles.track, { width: trackWidth, height: scrubHeight }]}>
                <Svg width={trackWidth} height={scrubHeight}>
                  <Line
                    x1={TRACK_INSET}
                    y1={scrubHeight / 2}
                    x2={trackWidth - TRACK_INSET}
                    y2={scrubHeight / 2}
                    stroke={c.border}
                    strokeWidth={2}
                    strokeLinecap="round"
                  />
                  {meetups.map((m, i) => (
                    <Circle
                      key={`${m.when}-${m.location ?? 'none'}`}
                      cx={posX(i)}
                      cy={scrubHeight / 2}
                      r={nodeRadius}
                      fill={i === idx ? c.accent : c.faintest}
                    />
                  ))}
                </Svg>
                <Animated.View
                  style={[
                    styles.thumb,
                    {
                      width: thumbSize,
                      height: thumbSize,
                      borderRadius: thumbSize / 2,
                      top: (scrubHeight - thumbSize) / 2,
                      backgroundColor: c.accent,
                      borderColor: c.surface,
                    },
                    thumbStyle,
                  ]}
                />
              </View>
            </GestureDetector>
            {n > 1 ? (
              <View style={[styles.axis, { width: trackWidth }]}>
                <Muted>{formatShort(meetups[0].when)}</Muted>
                <Muted>{formatShort(meetups[n - 1].when)}</Muted>
              </View>
            ) : null}
            {hasUnlocated ? (
              <Muted style={styles.syncNote}>Places fill in as your calendar re-syncs.</Muted>
            ) : null}
          </View>
        </>
      ) : (
        <View style={styles.empty}>
          <Muted style={styles.emptyText}>
            {emptyState === 'no-meetups'
              ? "No meet-ups yet — once you share calendar events with people, they'll show up here."
              : 'Connect Google Calendar to see where you\u2019ve met people.'}
          </Muted>
        </View>
      )}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: c.bg,
    },
    header: {
      paddingHorizontal: Spacing.xl,
      gap: Spacing.xs,
    },
    headline: {
      marginTop: 2,
    },
    subhead: {
      marginTop: 8,
      fontSize: 13,
    },
    focus: {
      flex: 1,
      justifyContent: 'center',
      paddingHorizontal: Spacing.xl,
    },
    card: {
      gap: 6,
    },
    cardWhen: {
      color: c.accent,
    },
    place: {
      fontSize: 20,
      marginTop: 2,
    },
    placeUnknown: {
      color: c.faint,
      fontStyle: 'italic',
    },
    withLabel: {
      marginTop: 6,
    },
    people: {
      marginTop: Spacing.sm,
      gap: Spacing.sm,
    },
    personRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.md,
    },
    personName: {
      color: c.ink,
      fontWeight: '600',
    },
    scrubWrap: {
      paddingHorizontal: Spacing.xl,
      paddingBottom: Spacing.xl,
    },
    track: {
      justifyContent: 'center',
    },
    thumb: {
      position: 'absolute',
      left: 0,
      borderWidth: 3,
    },
    axis: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      marginTop: 2,
    },
    syncNote: {
      marginTop: Spacing.sm,
      textAlign: 'center',
      fontSize: 11.5,
    },
    empty: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: Spacing.xxl,
    },
    emptyText: {
      textAlign: 'center',
      fontSize: 14,
      lineHeight: 20,
    },
  });
