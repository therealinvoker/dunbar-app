import { Modal, Pressable, StyleSheet, View } from 'react-native';

import { Body, Muted, Title } from '@/components/Text';
import {
  CIRCLE_KEYS,
  CircleColors,
  type CircleKey,
  type Palette,
  Radius,
  Spacing,
} from '@/constants/theme';
import { useCircleColors, useThemedStyles } from '@/hooks/use-theme';

type Props = {
  visible: boolean;
  /** the person being moved — shown in the title and highlighted as current */
  name?: string;
  current?: CircleKey;
  onSelect: (circle: CircleKey) => void;
  onCancel: () => void;
};

const CADENCE_WORD: Record<CircleKey, string> = {
  inner: 'weekly',
  close: 'monthly',
  friends: 'quarterly',
  acquaintances: 'yearly',
  network: 'unsorted',
};

/** A theme-aware sheet for moving a person into a different circle. */
export function CirclePicker({ visible, name, current, onSelect, onCancel }: Props) {
  const styles = useThemedStyles(makeStyles);
  const circleColors = useCircleColors();

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable style={styles.backdrop} onPress={onCancel}>
        <View style={styles.sheetWrap}>
          {/* Stop taps inside the sheet from dismissing it. */}
          <Pressable style={styles.sheet} onPress={() => {}}>
            <Title style={styles.heading}>{name ? `Move ${name} to…` : 'Move to circle'}</Title>

            {CIRCLE_KEYS.map((key) => {
              const meta = CircleColors[key];
              const active = key === current;
              return (
                <Pressable
                  key={key}
                  onPress={() => onSelect(key)}
                  style={[styles.option, active && styles.optionActive]}>
                  <View style={[styles.dot, { backgroundColor: circleColors[key].color }]} />
                  <View style={styles.optionText}>
                    <Title style={styles.optionName}>{meta.label}</Title>
                    <Muted style={styles.optionMeta}>
                      {CADENCE_WORD[key]} · up to {meta.limit}
                    </Muted>
                  </View>
                  {active ? <Body style={styles.check}>✓</Body> : null}
                </Pressable>
              );
            })}

            <Pressable onPress={onCancel} style={styles.cancel} hitSlop={6}>
              <Body style={styles.cancelText}>Cancel</Body>
            </Pressable>
          </Pressable>
        </View>
      </Pressable>
    </Modal>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.4)',
      justifyContent: 'flex-end',
    },
    sheetWrap: {
      padding: Spacing.md,
    },
    sheet: {
      backgroundColor: c.surface,
      borderRadius: Radius.lg,
      padding: Spacing.md,
      gap: 6,
    },
    heading: {
      fontSize: 16,
      paddingHorizontal: 6,
      paddingTop: 4,
      paddingBottom: 8,
    },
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
    cancel: {
      alignItems: 'center',
      paddingVertical: 12,
      marginTop: 4,
    },
    cancelText: {
      color: c.muted,
      fontWeight: '600',
    },
  });
