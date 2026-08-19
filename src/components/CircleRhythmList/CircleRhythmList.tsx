import { Pressable, StyleSheet, View } from 'react-native';

import { Body, Muted, Title } from '@/components/Text';
import { type CircleKey, type Palette, Radius } from '@/constants/theme';
import { setCadenceDaysForCircle } from '@/data/repository';
import { useCadenceDays } from '@/hooks/use-dunbar-data';
import { useCircles, useColors, useThemedStyles } from '@/hooks/use-theme';
import { RHYTHM_PRESETS, rhythmChipState, rhythmValueLabel } from '@/lib/reach-out-rhythm';

type Props = {
  /**
   * Open the host's Custom day-count prompt for this circle. Delegated rather
   * than owned because the prompt is an `InputDialog` — a second modal — and only
   * the host knows whether it has to hide its own sheet/dialog first (native
   * can't stack two modals).
   */
  onRequestCustom: (circle: CircleKey) => void;
};

/**
 * The per-circle cadence controls of the "Reach-out rhythm" editor: one row per
 * circle, showing its ring colour, name, current interval, and the Never /
 * preset / Custom chips that set it.
 *
 * Rendered by BOTH entry points — Settings ▸ Notifications and the Today
 * up-to-date card's dialog — so the rows themselves can't drift apart, not just
 * the copy. It owns no cadence state: reads come from `useCadenceDays` (the
 * reactive circle registry) and writes go straight to `setCadenceDaysForCircle`,
 * so a change made on either surface shows up on the other with no refetch.
 */
export function CircleRhythmList({ onRequestCustom }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const circles = useCircles();
  const cadenceDays = useCadenceDays();

  return (
    <>
      {circles.map((circle) => {
        const key = circle.key;
        const current = cadenceDays[key] ?? 0;
        // Terminal (unsorted) circle has no rhythm accent — use a neutral tone.
        const accent = circle.isTerminal ? c.faint : circle.color;
        const { isNever, isCustom } = rhythmChipState(current);
        return (
          <View key={key} style={[styles.rhythmRow, styles.divider]}>
            <View style={styles.rhythmHeader}>
              <View style={[styles.dot, { backgroundColor: accent }]} />
              <Title style={styles.rowTitle}>{circle.label}</Title>
              <Muted style={styles.rhythmValue}>{rhythmValueLabel(current)}</Muted>
            </View>
            <View style={styles.chips}>
              <Pressable
                onPress={() => setCadenceDaysForCircle(key, 0)}
                style={[styles.chip, isNever && { backgroundColor: accent, borderColor: accent }]}
                accessibilityRole="button"
                accessibilityLabel={`${circle.label}: never`}
                accessibilityState={{ selected: isNever }}>
                <Body style={[styles.chipText, isNever && { color: c.white }]}>Never</Body>
              </Pressable>
              {RHYTHM_PRESETS.map((days) => {
                const active = current === days;
                return (
                  <Pressable
                    key={days}
                    onPress={() => setCadenceDaysForCircle(key, days)}
                    style={[styles.chip, active && { backgroundColor: accent, borderColor: accent }]}
                    accessibilityRole="button"
                    accessibilityLabel={`${circle.label}: every ${days} days`}
                    accessibilityState={{ selected: active }}>
                    <Body style={[styles.chipText, active && { color: c.white }]}>{days}</Body>
                  </Pressable>
                );
              })}
              <Pressable
                onPress={() => onRequestCustom(key)}
                style={[styles.chip, isCustom && { backgroundColor: accent, borderColor: accent }]}
                accessibilityRole="button"
                accessibilityLabel={`${circle.label}: custom number of days`}
                accessibilityState={{ selected: isCustom }}>
                <Body style={[styles.chipText, isCustom && { color: c.white }]}>
                  {isCustom ? `${current}` : 'Custom'}
                </Body>
              </Pressable>
            </View>
          </View>
        );
      })}
    </>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    divider: {
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    rhythmRow: {
      paddingHorizontal: 15,
      paddingVertical: 12,
      gap: 10,
    },
    rhythmHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    rowTitle: {
      fontSize: 15,
    },
    dot: {
      width: 10,
      height: 10,
      borderRadius: Radius.pill,
    },
    rhythmValue: {
      flex: 1,
      textAlign: 'right',
      color: c.muted,
      fontSize: 12,
    },
    chips: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    chip: {
      minWidth: 42,
      alignItems: 'center',
      paddingVertical: 7,
      paddingHorizontal: 11,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    chipText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.inkSecondary,
    },
  });
