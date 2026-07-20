/**
 * TEMPORARY on-device diagnostic readout for the "Today shows no suggestions"
 * bug. Renders ALWAYS (no empty-state gate) as a visible banner at the top of
 * Today AND as a "🔧 Debug info" section in Settings, and also `console.log`s
 * the same payload on mount. It reports (a) which OTA bundle is actually live
 * via `expo-updates` and (b) the people-pipeline (+ Today-only feed-computation)
 * counts so we can see precisely where the feed drains to empty for a populated
 * book, in every state.
 *
 * This is a DEBUGGING INSTRUMENT, not a fix — it changes no feed/selector
 * logic. Marked with a "🔧 DEBUG" heading so it's obvious and easy to remove.
 */

import { useEffect } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Updates from 'expo-updates';

import { Card } from '@/components/Card';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import type { Person } from '@/data/types';
import { useThemedStyles } from '@/hooks/use-theme';
import { computePeopleDiagnostics } from '@/lib/today-diagnostics';
import { NUDGE_THRESHOLD } from '@/lib/rhythm';

/** Live feed-computation counts the Today deck already has on hand. */
export type FeedDiagnostics = {
  /** length of the frozen reconnect order (`feedOrder`) currently paged through */
  feedOrderLength: number;
  /** length of the live reconnect order (`liveFeedOrder` = selectReconnectFeed(allPeople)) */
  liveFeedOrderLength: number;
  /** length of `feedEligibleIds` (what the deck can actually show) */
  feedEligibleCount: number;
  /** size of the `dailyExclude` set (today's frozen nudge ids) */
  dailyExcludeCount: number;
  /** size of the session-`actioned` id set */
  actionedCount: number;
  /** size of the already-reached-today `baselineReached` set */
  baselineReachedCount: number;
  /** number of daily nudges computed (`useTodayData().nudges.length`) */
  dailyNudgesCount: number;
};

type Props = {
  allPeople: readonly Person[];
  /**
   * Today-only live feed-computation counts. Omitted in Settings, where the
   * frozen/live order + exclusion-set sizes don't exist; those sections are then
   * hidden and only build identity + people-pipeline counts render.
   */
  feed?: FeedDiagnostics;
  /**
   * Scroll the panel internally (Today banner, bounded height). Set false in
   * Settings where the surrounding screen already scrolls, so it lays out as a
   * plain block without a nested scroll view.
   */
  scroll?: boolean;
  /** Max height for the internal scroll banner (Today). Ignored when scroll=false. */
  maxHeight?: number;
};

/** Read one `expo-updates` value, coercing null/undefined/throw to "n/a". */
function safe(read: () => unknown): string {
  try {
    const v = read();
    if (v === null || v === undefined || v === '') return 'n/a';
    return String(v);
  } catch {
    return 'n/a';
  }
}

/** Format the running bundle's createdAt Date readably, or "n/a". */
function formatCreatedAt(): string {
  try {
    const d = Updates.createdAt;
    if (!d) return 'n/a';
    return d.toLocaleString();
  } catch {
    return 'n/a';
  }
}

/** The running OTA bundle identity from `expo-updates` (n/a where unavailable). */
export function readBuildIdentity(): Record<string, string> {
  return {
    updateId: safe(() => Updates.updateId),
    createdAt: formatCreatedAt(),
    channel: safe(() => Updates.channel),
    runtimeVersion: safe(() => Updates.runtimeVersion),
    isEmbeddedLaunch: safe(() => Updates.isEmbeddedLaunch),
  };
}

/**
 * The compact temporary diagnostic panel. Renders labeled `label: value` lines
 * for the running OTA identity and the full people → feed → nudges pipeline
 * counts, scrollable so it can't overflow, and logs the same payload once on
 * mount for capture off-device.
 */
export function TodayDiagnostics({ allPeople, feed, scroll = true, maxHeight = 300 }: Props) {
  const styles = useThemedStyles(makeStyles);
  const build = readBuildIdentity();
  const people = computePeopleDiagnostics(allPeople);
  const byCircle = JSON.stringify(people.byCircle);

  useEffect(() => {
    console.log('🔧 [TODAY DEBUG] diagnostics', { build, people, feed });
    // Log a fresh snapshot once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const body = (
    <>
      <Text style={styles.heading}>🔧 DEBUG — Today diagnostics</Text>

      <Text style={styles.section}>— OTA build —</Text>
      <Line label="updateId" value={build.updateId} />
      <Line label="createdAt" value={build.createdAt} />
      <Line label="channel" value={build.channel} />
      <Line label="runtimeVersion" value={build.runtimeVersion} />
      <Line label="isEmbeddedLaunch" value={build.isEmbeddedLaunch} />

      <Text style={styles.section}>— People pipeline —</Text>
      <Line label="total loaded" value={String(people.total)} />
      <Line label="real cadence (interval>0)" value={String(people.withRealCadence)} />
      <Line label="signal-blend candidates" value={String(people.signalBlend)} />
      <Line label="intake 'new' circle" value={String(people.intakeNew)} />
      <Line label="network circle" value={String(people.network)} />
      <Line label={`>= NUDGE_THRESHOLD (${NUDGE_THRESHOLD})`} value={String(people.aboveNudgeThreshold)} />
      <Line label="by circle" value={byCircle} />

      {feed ? (
        <>
          <Text style={styles.section}>— Feed computation —</Text>
          <Line label="reconnect order (frozen)" value={String(feed.feedOrderLength)} />
          <Line label="reconnect order (live)" value={String(feed.liveFeedOrderLength)} />
          <Line label="feedEligibleIds" value={String(feed.feedEligibleCount)} />
          <Line label="dailyExclude set" value={String(feed.dailyExcludeCount)} />
          <Line label="actionedIds set" value={String(feed.actionedCount)} />
          <Line label="baselineReached set" value={String(feed.baselineReachedCount)} />

          <Text style={styles.section}>— Nudges —</Text>
          <Line label="daily nudges" value={String(feed.dailyNudgesCount)} />
        </>
      ) : null}
    </>
  );

  return (
    <Card style={styles.panel}>
      {scroll ? (
        <ScrollView
          style={{ maxHeight }}
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator
          nestedScrollEnabled>
          {body}
        </ScrollView>
      ) : (
        <View style={styles.content}>{body}</View>
      )}
    </Card>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value}>{value}</Text>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    panel: {
      borderColor: c.danger,
      borderWidth: 2,
      borderRadius: Radius.md,
    },
    content: {
      gap: Spacing.xs,
      padding: Spacing.sm,
    },
    heading: {
      fontSize: 14,
      fontWeight: '800',
      color: c.danger,
      marginBottom: Spacing.xs,
    },
    section: {
      fontSize: 12,
      fontWeight: '700',
      color: c.inkSecondary,
      marginTop: Spacing.xs,
    },
    row: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'flex-start',
      gap: Spacing.sm,
    },
    label: {
      flexShrink: 1,
      fontSize: 12,
      color: c.muted,
    },
    value: {
      flexShrink: 1,
      textAlign: 'right',
      fontSize: 12,
      fontWeight: '600',
      color: c.ink,
    },
  });
