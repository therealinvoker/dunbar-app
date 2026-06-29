import { StyleSheet, View } from 'react-native';

import { type Palette, Radius } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

type Props = {
  /** 0..1 progress toward the next reach-out (1 = overdue) */
  progress: number;
  color?: string;
};

export function RhythmBar({ progress, color }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const pct = Math.max(0.04, Math.min(1, progress));
  return (
    <View style={styles.track}>
      <View
        style={[styles.fill, { width: `${pct * 100}%`, backgroundColor: color ?? c.accent }]}
      />
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    track: {
      height: 4,
      borderRadius: Radius.pill,
      backgroundColor: c.surfaceAlt,
      overflow: 'hidden',
    },
    fill: {
      height: '100%',
      borderRadius: Radius.pill,
    },
  });
