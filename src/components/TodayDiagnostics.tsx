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

import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as Updates from 'expo-updates';

import { Card } from '@/components/Card';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import type { Person } from '@/data/types';
import { useThemedStyles } from '@/hooks/use-theme';
import {
  type CircleRhythmBreakdown,
  computePeopleDiagnostics,
  type PeopleDiagnostics,
} from '@/lib/today-diagnostics';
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

/** The panel's heading — reused by the on-screen title and the copied/logged text. */
const HEADING = '🔧 DEBUG — Today diagnostics';

/** One diagnostic line: a section divider or a `label: value` entry. */
type DiagEntry =
  | { kind: 'section'; text: string }
  | { kind: 'line'; label: string; value: string };

/**
 * Compact one-circle summary for the per-circle rhythm section:
 * `n=61 real=61 ph=0 days m/med/M=12/34/210 dueSel=0 duePh=7 appr=9`.
 * `ph` is the placeholder-anchored count; `dueSel` is what selection sees today
 * (phase dropped) vs `duePh`, the displayed phase-aware due count — a gap
 * between the two is the smoothing-dropped-before-selection discrepancy.
 */
function formatCircleBreakdown(b: CircleRhythmBreakdown): string {
  return (
    `n=${b.count} real=${b.realDated} ph=${b.placeholder} ` +
    `days m/med/M=${b.minDays}/${b.medianDays}/${b.maxDays} ` +
    `dueSel=${b.dueSelection} duePh=${b.duePhaseAware} appr=${b.approaching}`
  );
}

/**
 * The single ordered source of truth for the readout: the on-screen `<Line>`s,
 * the copied clipboard text, and the on-mount log all derive from this so the
 * three can never drift. Feed sections are included only when `feed` is present.
 */
function buildDiagnosticEntries(
  build: Record<string, string>,
  people: PeopleDiagnostics,
  feed?: FeedDiagnostics,
): DiagEntry[] {
  const entries: DiagEntry[] = [
    { kind: 'section', text: '— OTA build —' },
    { kind: 'line', label: 'updateId', value: build.updateId },
    { kind: 'line', label: 'createdAt', value: build.createdAt },
    { kind: 'line', label: 'channel', value: build.channel },
    { kind: 'line', label: 'runtimeVersion', value: build.runtimeVersion },
    { kind: 'line', label: 'isEmbeddedLaunch', value: build.isEmbeddedLaunch },
    { kind: 'section', text: '— People pipeline —' },
    { kind: 'line', label: 'total loaded', value: String(people.total) },
    { kind: 'line', label: 'real cadence (interval>0)', value: String(people.withRealCadence) },
    { kind: 'line', label: 'signal-blend candidates', value: String(people.signalBlend) },
    { kind: 'line', label: "intake 'new' circle", value: String(people.intakeNew) },
    { kind: 'line', label: 'network circle', value: String(people.network) },
    { kind: 'line', label: `>= NUDGE_THRESHOLD (${NUDGE_THRESHOLD})`, value: String(people.aboveNudgeThreshold) },
    { kind: 'line', label: 'by circle', value: JSON.stringify(people.byCircle) },
    { kind: 'section', text: '— Per-circle rhythm —' },
    ...people.perCircle.map(
      (b): DiagEntry => ({ kind: 'line', label: b.circle, value: formatCircleBreakdown(b) }),
    ),
  ];
  if (feed) {
    entries.push(
      { kind: 'section', text: '— Feed computation —' },
      { kind: 'line', label: 'reconnect order (frozen)', value: String(feed.feedOrderLength) },
      { kind: 'line', label: 'reconnect order (live)', value: String(feed.liveFeedOrderLength) },
      { kind: 'line', label: 'feedEligibleIds', value: String(feed.feedEligibleCount) },
      { kind: 'line', label: 'dailyExclude set', value: String(feed.dailyExcludeCount) },
      { kind: 'line', label: 'actionedIds set', value: String(feed.actionedCount) },
      { kind: 'line', label: 'baselineReached set', value: String(feed.baselineReachedCount) },
      { kind: 'section', text: '— Nudges —' },
      { kind: 'line', label: 'daily nudges', value: String(feed.dailyNudgesCount) },
    );
  }
  return entries;
}

/**
 * Serialize the full diagnostic payload to readable `label: value` text (with a
 * heading + blank-line-separated sections) for the Copy button and the on-mount
 * log. Shares `buildDiagnosticEntries`, so the copied/logged text matches the
 * on-screen panel exactly.
 */
export function serializeDiagnostics(
  build: Record<string, string>,
  people: PeopleDiagnostics,
  feed?: FeedDiagnostics,
): string {
  const lines: string[] = [HEADING];
  for (const entry of buildDiagnosticEntries(build, people, feed)) {
    if (entry.kind === 'section') lines.push('', entry.text);
    else lines.push(`${entry.label}: ${entry.value}`);
  }
  return lines.join('\n');
}

/**
 * The compact temporary diagnostic panel. Renders labeled `label: value` lines
 * for the running OTA identity and the full people → feed → nudges pipeline
 * counts, scrollable so it can't overflow, with a Copy button (the on-device
 * text can't be selected) and an on-mount log — all from one serializer.
 */
export function TodayDiagnostics({ allPeople, feed, scroll = true, maxHeight = 300 }: Props) {
  const styles = useThemedStyles(makeStyles);
  const build = readBuildIdentity();
  const people = computePeopleDiagnostics(allPeople);
  const entries = buildDiagnosticEntries(build, people, feed);
  const text = serializeDiagnostics(build, people, feed);

  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    console.log(`🔧 [TODAY DEBUG] diagnostics\n${text}`);
    // Log a fresh snapshot once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  // Plain handler (React Compiler memoizes automatically; a manual useCallback
  // that mutates the timer ref trips the preserve-memoization lint).
  const onCopy = async () => {
    await Clipboard.setStringAsync(text);
    setCopied(true);
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(false), 1500);
  };

  const body = entries.map((entry) =>
    entry.kind === 'section' ? (
      <Text key={entry.text} style={styles.section}>
        {entry.text}
      </Text>
    ) : (
      <Line key={entry.label} label={entry.label} value={entry.value} />
    ),
  );

  return (
    <Card style={styles.panel}>
      <View style={styles.headerRow}>
        <Text style={styles.heading}>{HEADING}</Text>
        <Pressable
          onPress={onCopy}
          accessibilityRole="button"
          accessibilityLabel="Copy debug info"
          style={styles.copyBtn}>
          <Text style={styles.copyBtnText}>{copied ? 'Copied ✓' : 'Copy'}</Text>
        </Pressable>
      </View>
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
      paddingHorizontal: Spacing.sm,
      paddingBottom: Spacing.sm,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: Spacing.sm,
      padding: Spacing.sm,
    },
    heading: {
      flexShrink: 1,
      fontSize: 14,
      fontWeight: '800',
      color: c.danger,
    },
    copyBtn: {
      paddingVertical: Spacing.xs,
      paddingHorizontal: Spacing.md,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.danger,
      backgroundColor: c.surface,
    },
    copyBtnText: {
      fontSize: 12,
      fontWeight: '700',
      color: c.danger,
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
