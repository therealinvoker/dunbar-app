import { Modal, Pressable, StyleSheet, View } from 'react-native';

import { Grabber } from '@/components/Grabber';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import {
  CIRCLE_SORT_OPTIONS,
  type CircleSort,
  type CircleSortField,
  sortDirectionArrow,
} from '@/lib/circle-member-sort';

type Props = {
  visible: boolean;
  /** The active sort — its field is checked/arrowed in the list. */
  sort: CircleSort;
  /**
   * Fired with the tapped field. The screen decides switch-vs-flip + persistence
   * (via `cycleCircleSort`): tapping the ACTIVE field reverses its direction,
   * tapping another switches to it at that field's default direction.
   */
  onSelect: (field: CircleSortField) => void;
  onClose: () => void;
};

/**
 * A slide-up bottom sheet (native) that lists the within-circle member sort
 * options — A–Z, Last contacted, Has photo — instead of cycling through them one
 * tap at a time. The active option shows a check plus its direction arrow (↑/↓);
 * tapping it again reverses the direction (kept open so the flip is visible),
 * while tapping another switches fields (and the screen closes the sheet). Chrome
 * mirrors {@link TextClientPicker} (Grabber, tap-outside / Cancel to dismiss,
 * slide-from-bottom) so it reads as a native sheet.
 */
export function CircleSortMenu({ visible, sort, onSelect, onClose }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Dismiss">
        {/* Stop taps inside the sheet from dismissing it. */}
        <Pressable style={styles.sheet} onPress={() => {}}>
          <Grabber />
          <Eyebrow style={styles.eyebrow}>Sort</Eyebrow>
          <Title style={styles.heading}>Sort friends by</Title>
          <Muted style={styles.subhead}>Applies to the people in every circle.</Muted>

          <View style={styles.list}>
            {CIRCLE_SORT_OPTIONS.map((option) => {
              const active = option.field === sort.field;
              return (
                <Pressable
                  key={option.field}
                  onPress={() => onSelect(option.field)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={
                    active
                      ? `Sort by ${option.label}, ${
                          sort.direction === 'asc' ? 'ascending' : 'descending'
                        } (selected, tap to reverse)`
                      : `Sort by ${option.label}`
                  }
                  style={[styles.option, active && styles.optionActive]}>
                  <Body style={[styles.optionLabel, active && styles.optionLabelActive]}>
                    {option.label}
                  </Body>
                  {active ? (
                    <Body style={[styles.trailing, { color: c.accent }]}>
                      {sortDirectionArrow(sort.direction)} ✓
                    </Body>
                  ) : null}
                </Pressable>
              );
            })}
          </View>

          <Pressable
            onPress={onClose}
            style={styles.cancel}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Cancel">
            <Body style={[styles.cancelText, { color: c.muted }]}>Done</Body>
          </Pressable>
        </Pressable>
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
    sheet: {
      backgroundColor: c.surface,
      borderTopLeftRadius: Radius.xl,
      borderTopRightRadius: Radius.xl,
      paddingHorizontal: Spacing.lg,
      paddingTop: Spacing.sm,
      paddingBottom: Spacing.xl,
      maxHeight: '85%',
    },
    eyebrow: {
      marginTop: 4,
    },
    heading: {
      fontSize: 20,
      marginTop: 4,
    },
    subhead: {
      fontSize: 13,
      marginTop: 6,
      marginBottom: Spacing.md,
    },
    list: {
      gap: 8,
      marginTop: Spacing.sm,
    },
    option: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingHorizontal: 14,
      paddingVertical: 14,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surfaceAlt,
    },
    optionActive: {
      borderColor: c.accent,
      backgroundColor: c.accentWash,
    },
    optionLabel: {
      fontSize: 15,
      fontWeight: '600',
      color: c.ink,
    },
    optionLabelActive: {
      color: c.accent,
      fontWeight: '700',
    },
    trailing: {
      fontSize: 15,
      fontWeight: '700',
    },
    cancel: {
      alignItems: 'center',
      paddingVertical: 12,
      marginTop: Spacing.md,
    },
    cancelText: {
      fontWeight: '600',
    },
  });
