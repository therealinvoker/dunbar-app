import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Body, Muted, Title } from '@/components/Text';
import { type CircleKey, type Palette, Radius } from '@/constants/theme';
import { type CircleView, useCircles, useThemedStyles } from '@/hooks/use-theme';

type Props = {
  /** the currently-selected circle key (highlighted + checked) */
  selected?: CircleKey;
  onSelect: (circle: CircleKey) => void;
  /** override the circle list; defaults to the live registry via `useCircles` */
  circles?: CircleView[];
  /** circle keys to drop from the options (e.g. the intake `'new'` circle on the
   *  New contact screen) — applied to whichever source list is in use */
  excludeKeys?: readonly CircleKey[];
  style?: StyleProp<ViewStyle>;
};

/** A short cadence phrase for a circle's per-circle rhythm (or "unsorted"). */
export function cadencePhrase(view: CircleView): string {
  if (view.isTerminal) return 'unsorted';
  const d = view.cadenceDays;
  if (d <= 0) return 'never';
  if (d % 365 === 0) return d === 365 ? 'yearly' : `every ${d} days`;
  if (d % 30 === 0) return d === 30 ? 'monthly' : `every ${d / 30} months`;
  if (d % 7 === 0) return d === 7 ? 'weekly' : `every ${d / 7} weeks`;
  return `every ${d} days`;
}

/** The subtitle line for a circle row: cadence phrase + optional soft limit. */
export function circleMetaLine(view: CircleView): string {
  return view.softLimit ? `${cadencePhrase(view)} · up to ${view.softLimit}` : cadencePhrase(view);
}

/**
 * The vertical circle list shared by the "Move to circle" sheet and the
 * "Add someone" screen: one row per circle = colored dot + name + cadence
 * subtitle, with a checkmark on the selected row. Single-select; the caller
 * owns any surrounding chrome (sheet, scroll container, field label).
 */
export function CircleList({ selected, onSelect, circles, excludeKeys, style }: Props) {
  const styles = useThemedStyles(makeStyles);
  const live = useCircles();
  const source = circles ?? live;
  const list =
    excludeKeys && excludeKeys.length > 0
      ? source.filter((view) => !excludeKeys.includes(view.key))
      : source;

  return (
    <View style={style}>
      {list.map((view) => {
        const active = view.key === selected;
        const meta = circleMetaLine(view);
        return (
          <Pressable
            key={view.key}
            onPress={() => onSelect(view.key)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={`${view.label}, ${meta}`}
            style={[styles.option, active && styles.optionActive]}>
            <View style={[styles.dot, { backgroundColor: view.color }]} />
            <View style={styles.optionText}>
              <Title style={styles.optionName}>{view.label}</Title>
              <Muted style={styles.optionMeta}>{meta}</Muted>
            </View>
            {active ? <Body style={styles.check}>✓</Body> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    option: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 12,
      paddingHorizontal: 12,
      borderRadius: Radius.md,
    },
    optionActive: {
      backgroundColor: c.surfaceAlt,
    },
    dot: {
      width: 12,
      height: 12,
      borderRadius: 6,
    },
    optionText: {
      flex: 1,
      gap: 2,
    },
    optionName: {
      fontSize: 15,
    },
    optionMeta: {
      fontSize: 12,
    },
    check: {
      color: c.accent,
      fontSize: 16,
      fontWeight: '700',
    },
  });
