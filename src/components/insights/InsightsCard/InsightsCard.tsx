import { StyleSheet, type ViewProps } from 'react-native';

import { Card } from '@/components/Card';
import { lightCardLift, type Palette, Spacing } from '@/constants/theme';
import { useIsDark, useThemedStyles } from '@/hooks/use-theme';

/**
 * Shared Insights surface card. Wraps the base `Card` (surface / border /
 * radius / padding) with a `gap` between stacked children and the light-mode
 * "card lift" so it separates from the Insights background (dark mode stays
 * flat, matching every other tab surface). The "Where your friends come from"
 * Venn and the "Fill in the gaps" coverage card both render through this so the
 * two sit side-by-side as visually identical cards.
 */
export function InsightsCard({ style, ...rest }: ViewProps) {
  const styles = useThemedStyles(makeStyles);
  const isDark = useIsDark();
  return <Card style={[styles.card, !isDark && styles.cardLight, style]} {...rest} />;
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    card: {
      gap: Spacing.md,
    },
    cardLight: lightCardLift(c),
  });
