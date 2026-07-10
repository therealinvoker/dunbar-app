import { useRouter } from 'expo-router';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Body, Muted, Title } from '@/components/Text';
import { type CircleKey, type Palette, Radius, Spacing } from '@/constants/theme';
import { type CircleView, useCircles, useThemedStyles } from '@/hooks/use-theme';

type Props = {
  visible: boolean;
  /** the person being moved — shown in the title and highlighted as current */
  name?: string;
  current?: CircleKey;
  onSelect: (circle: CircleKey) => void;
  onCancel: () => void;
};

/** A short cadence phrase for a circle's per-circle rhythm (or "unsorted"). */
function cadencePhrase(view: CircleView): string {
  if (view.isTerminal) return 'unsorted';
  const d = view.cadenceDays;
  if (d <= 0) return 'never';
  if (d % 365 === 0) return d === 365 ? 'yearly' : `every ${d} days`;
  if (d % 30 === 0) return d === 30 ? 'monthly' : `every ${d / 30} months`;
  if (d % 7 === 0) return d === 7 ? 'weekly' : `every ${d / 7} weeks`;
  return `every ${d} days`;
}

/** A theme-aware sheet for moving a person into a different circle. */
export function CirclePicker({ visible, name, current, onSelect, onCancel }: Props) {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  // The live registry (built-ins + user-created) drives the options, so a
  // newly-added circle appears here automatically.
  const circles = useCircles();

  const addCircle = () => {
    // Close the sheet first, then open the add-circle screen.
    onCancel();
    router.push('/new-circle');
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable style={styles.backdrop} onPress={onCancel}>
        <View style={styles.sheetWrap}>
          {/* Stop taps inside the sheet from dismissing it. */}
          <Pressable style={styles.sheet} onPress={() => {}}>
            <Title style={styles.heading}>{name ? `Move ${name} to…` : 'Move to circle'}</Title>

            <ScrollView style={styles.options} showsVerticalScrollIndicator={false}>
              {circles.map((view) => {
                const active = view.key === current;
                const meta = view.softLimit
                  ? `${cadencePhrase(view)} · up to ${view.softLimit}`
                  : cadencePhrase(view);
                return (
                  <Pressable
                    key={view.key}
                    onPress={() => onSelect(view.key)}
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

              <Pressable
                onPress={addCircle}
                style={styles.addOption}
                accessibilityRole="button"
                accessibilityLabel="Create a new circle">
                <View style={styles.addPlus}>
                  <Body style={styles.addPlusGlyph}>＋</Body>
                </View>
                <Title style={styles.addText}>New circle</Title>
              </Pressable>
            </ScrollView>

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
    // Cap the list height so a long registry stays scrollable inside the sheet.
    options: {
      maxHeight: 380,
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
    addOption: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 12,
      paddingHorizontal: 12,
      borderRadius: Radius.md,
      marginTop: 2,
    },
    addPlus: {
      width: 12,
      height: 12,
      alignItems: 'center',
      justifyContent: 'center',
    },
    addPlusGlyph: {
      color: c.accent,
      fontSize: 15,
      fontWeight: '700',
    },
    addText: {
      fontSize: 15,
      color: c.accent,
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
