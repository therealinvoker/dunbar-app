import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useDisplayName } from '@/hooks/use-name-order';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import type { YearInteractions } from '@/lib/top-interactions';

type Props = {
  /** Per-year ranked friends, most-recent year first (see `computeTopInteractionsByYear`). */
  years: YearInteractions[];
  /** Open a person's detail page when their row is tapped. */
  onSelectFriend?: (personId: string) => void;
};

/**
 * Insights "Top 10 friend interactions by year": a horizontal year selector and
 * the selected year's top friends, ranked by interaction count. Presentational
 * — all aggregation happens upstream in the pure helper; this only picks a year
 * and renders. Defaults to the most recent year (first entry) selected.
 */
export function TopInteractions({ years, onSelectFriend }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const displayName = useDisplayName();

  const availableYears = useMemo(() => years.map((y) => y.year), [years]);
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  // Default to (and fall back to) the most recent year; if the selected year
  // drops out after a data change, snap back to the newest available.
  const activeYear =
    selectedYear !== null && availableYears.includes(selectedYear)
      ? selectedYear
      : (availableYears[0] ?? null);

  const active = years.find((y) => y.year === activeYear);

  return (
    <View>
      <Eyebrow style={styles.sectionLabel}>Top friends by year</Eyebrow>

      {years.length === 0 ? (
        <Muted style={styles.empty}>
          Log reach-outs or import your calendar to see who you spent the most time with each year.
        </Muted>
      ) : (
        <>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chips}
          >
            {years.map((y) => {
              const selected = y.year === activeYear;
              return (
                <Pressable
                  key={y.year}
                  onPress={() => setSelectedYear(y.year)}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`Show top friends for ${y.year}`}
                  style={[
                    styles.chip,
                    { backgroundColor: selected ? c.accent : c.surfaceAlt },
                  ]}
                >
                  <Body style={[styles.chipLabel, { color: selected ? c.white : c.inkSecondary }]}>
                    {y.year}
                  </Body>
                </Pressable>
              );
            })}
          </ScrollView>

          <View style={styles.rows}>
            {active?.friends.map((f, i) => (
              <Pressable
                key={f.person.id}
                onPress={() => onSelectFriend?.(f.person.id)}
                accessibilityRole="button"
                accessibilityLabel={`${displayName(f.person.name)}, ${f.count} ${
                  f.count === 1 ? 'interaction' : 'interactions'
                } in ${active.year}`}
              >
                <Card style={styles.row}>
                  <Muted style={styles.rank}>{i + 1}</Muted>
                  <Avatar
                    id={f.person.id}
                    initials={f.person.initials}
                    photoUri={f.person.photoUri}
                    size={38}
                  />
                  <View style={styles.rowText}>
                    <Title style={styles.name} numberOfLines={1}>
                      {displayName(f.person.name)}
                    </Title>
                    <Muted style={styles.rowMeta} numberOfLines={1}>
                      {f.count} {f.count === 1 ? 'interaction' : 'interactions'}
                    </Muted>
                  </View>
                  <Body style={[styles.count, { color: c.accent }]}>{f.count}</Body>
                </Card>
              </Pressable>
            ))}
          </View>
        </>
      )}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    sectionLabel: {
      marginTop: Spacing.xxl,
      marginBottom: 10,
    },
    empty: {
      marginTop: 4,
    },
    chips: {
      flexDirection: 'row',
      gap: 8,
      paddingVertical: 2,
      paddingRight: Spacing.xl,
    },
    chip: {
      paddingHorizontal: 14,
      paddingVertical: 7,
      borderRadius: Radius.pill,
    },
    chipLabel: {
      fontSize: 13.5,
      fontWeight: '700',
    },
    rows: {
      gap: 10,
      marginTop: Spacing.lg,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 11,
      paddingHorizontal: 13,
    },
    rank: {
      width: 18,
      fontSize: 13,
      fontWeight: '700',
      textAlign: 'center',
      color: c.faint,
    },
    rowText: {
      flex: 1,
      gap: 2,
    },
    name: {
      fontSize: 14,
    },
    rowMeta: {
      fontSize: 12,
    },
    count: {
      fontSize: 16,
      fontWeight: '700',
    },
  });
