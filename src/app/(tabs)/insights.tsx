import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { Card } from '@/components/Card';
import { ConnectionVenn } from '@/components/ConnectionVenn';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import { TopInteractions } from '@/components/TopInteractions';
import { UpcomingBirthdays } from '@/components/UpcomingBirthdays';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import {
  useConnectionOverlap,
  useInsights,
  useTopInteractionsByYear,
  useUpcomingBirthdays,
} from '@/hooks/use-dunbar-data';
import { useCircleColors, useColors, useThemedStyles } from '@/hooks/use-theme';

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
  const circleColors = useCircleColors();
  const router = useRouter();
  const insights = useInsights();
  const overlap = useConnectionOverlap();
  const topInteractions = useTopInteractionsByYear();
  const upcomingBirthdays = useUpcomingBirthdays();
  const { width } = useWindowDimensions();
  const total = insights.split.reduce((s, x) => s + x.count, 0) || 1;

  const hasConnectorSignal =
    overlap.contactsTotal + overlap.calendarTotal + overlap.messagesTotal > 0;
  const vennSize = Math.min(300, width - Spacing.xl * 2);

  const stats: Stat[] = [
    { value: String(insights.reachOutsThisWeek), label: 'reach-outs', sub: 'this week', accent: true },
    { value: String(insights.drifting), label: 'drifting', sub: 'tap to view', href: '/drifting' },
    {
      value: `${insights.newFriendsGoal.current} / ${insights.newFriendsGoal.target}`,
      label: 'new friends',
      sub: 'tap to sort',
      href: '/new-friends',
    },
    { value: String(insights.inPersonMeetings), label: 'in-person meetings', sub: 'this year' },
  ];

  return (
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
            <Card style={styles.statCard}>
              <Display style={[styles.statValue, s.accent && { color: c.accent }]}>
                {s.value}
              </Display>
              <Body style={styles.statLabel}>{s.label}</Body>
              <Muted style={[styles.statSub, s.href && { color: c.accent }]}>{s.sub}</Muted>
            </Card>
          );
          return s.href ? (
            <Pressable key={s.label} style={styles.statPressable} onPress={() => router.push(s.href!)}>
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

      <Eyebrow style={styles.splitLabel}>Where your people come from</Eyebrow>
      {hasConnectorSignal ? (
        <ConnectionVenn overlap={overlap} size={vennSize} />
      ) : (
        <Muted style={styles.connectionsEmpty}>
          Import contacts, calendars, or messages to see how your people connect.
        </Muted>
      )}

      <UpcomingBirthdays
        birthdays={upcomingBirthdays}
        onSelectFriend={(id) => router.push(`/person/${id}`)}
      />

      <TopInteractions
        years={topInteractions}
        onSelectFriend={(id) => router.push(`/person/${id}`)}
      />
    </Screen>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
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
  connectionsEmpty: {
    marginTop: 4,
  },
  });
