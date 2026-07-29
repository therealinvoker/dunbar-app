import { Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Popover } from '@/components/Popover';
import { Body, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import { RELATIONSHIP_OPTIONS, type RelationshipLabel } from '@/lib/relationships';

type Props = {
  visible: boolean;
  /** the label to show as currently selected (highlighted + a checkmark) */
  current?: string;
  /** heading copy — defaults to "Relationship" */
  title?: string;
  onSelect: (label: RelationshipLabel) => void;
  onCancel: () => void;
};

/**
 * A theme-aware picker for the gender-neutral relationship labels. Desktop web renders it as a
 * Popover anchored to the trigger; native keeps the app's bottom-sheet Modal. Selecting a label is
 * the whole interaction — the caller closes it and writes the change (which, for a linked row, also
 * updates the reverse).
 */
export function RelationshipLabelPicker({ visible, current, title = 'Relationship', onSelect, onCancel }: Props) {
  const styles = useThemedStyles(makeStyles);

  const body = (
    <>
      <Title style={styles.heading}>{title}</Title>
      <ScrollView style={styles.options} showsVerticalScrollIndicator={false}>
        {RELATIONSHIP_OPTIONS.map((label) => {
          const selected = current === label;
          return (
            <Pressable
              key={label}
              onPress={() => onSelect(label)}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={label}
              style={[styles.option, selected && styles.optionSelected]}>
              <Body style={[styles.optionText, selected && styles.optionTextSelected]}>{label}</Body>
              {selected ? <Body style={styles.check}>✓</Body> : null}
            </Pressable>
          );
        })}
      </ScrollView>
      <Pressable onPress={onCancel} style={styles.cancel} hitSlop={6} accessibilityRole="button">
        <Body style={styles.cancelText}>Cancel</Body>
      </Pressable>
    </>
  );

  if (Platform.OS === 'web') {
    return (
      <Popover visible={visible} onClose={onCancel}>
        <View style={styles.webBody}>{body}</View>
      </Popover>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable style={styles.backdrop} onPress={onCancel}>
        <View style={styles.sheetWrap}>
          <Pressable style={styles.sheet} onPress={() => {}}>
            {body}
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
    webBody: {
      gap: 6,
    },
    heading: {
      fontSize: 16,
      paddingHorizontal: 6,
      paddingTop: 4,
      paddingBottom: 8,
    },
    options: {
      maxHeight: 380,
    },
    option: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 12,
      paddingVertical: 12,
      borderRadius: Radius.md,
    },
    optionSelected: {
      backgroundColor: c.accentWash,
    },
    optionText: {
      fontSize: 15,
      color: c.ink,
    },
    optionTextSelected: {
      color: c.accent,
      fontWeight: '700',
    },
    check: {
      color: c.accent,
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
