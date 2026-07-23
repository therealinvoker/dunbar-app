import { useRouter } from 'expo-router';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { CircleList } from '@/components/CircleList';
import { Popover } from '@/components/Popover';
import { Body, Title } from '@/components/Text';
import { type CircleKey, type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';

/**
 * Circle keys never offered as a move destination. The intake ("New and
 * Updated") circle is a triage inbox contacts are filed OUT of — you can't move
 * someone INTO it — so it's excluded from every move-to picker.
 */
const MOVE_EXCLUDE_KEYS: readonly CircleKey[] = [INTAKE_CIRCLE_KEY];

type Props = {
  visible: boolean;
  /** the person being moved — shown in the title and highlighted as current */
  name?: string;
  current?: CircleKey;
  onSelect: (circle: CircleKey) => void;
  onCancel: () => void;
};

/** A theme-aware sheet for moving a person into a different circle. */
export function CirclePicker({ visible, name, current, onSelect, onCancel }: Props) {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();

  const addCircle = () => {
    // Close the sheet first, then open the add-circle screen.
    onCancel();
    router.push('/new-circle');
  };

  // Shared inner content — identical on native and web so the two branches stay
  // in sync. Native wraps it in the bottom-sheet chrome; web (desktop) renders it
  // in a Popover anchored to the trigger.
  const body = (
    <>
      <View style={styles.headerRow}>
        <Title style={styles.heading}>{name ? `Move ${name} to…` : 'Move to circle'}</Title>
        <Pressable
          onPress={addCircle}
          style={styles.addBtn}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Create a new circle">
          <Body style={styles.addBtnText}>＋ New circle</Body>
        </Pressable>
      </View>

      <ScrollView style={styles.options} showsVerticalScrollIndicator={false}>
        {/* The live registry (built-ins + user-created) drives the options
            via CircleList's default, so a newly-added circle appears here.
            The intake ("New Friends") circle is excluded — it's never a
            move destination. */}
        <CircleList selected={current} onSelect={onSelect} excludeKeys={MOVE_EXCLUDE_KEYS} />
      </ScrollView>

      <Pressable onPress={onCancel} style={styles.cancel} hitSlop={6}>
        <Body style={styles.cancelText}>Cancel</Body>
      </Pressable>
    </>
  );

  // Desktop web: a themed popover near the trigger instead of a bottom sheet.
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
          {/* Stop taps inside the sheet from dismissing it. */}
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
    // Web (Popover) body — the Popover supplies the card chrome + padding, so we
    // only need the inter-row spacing the sheet used to provide.
    webBody: {
      gap: 6,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 6,
      paddingTop: 4,
      paddingBottom: 8,
    },
    heading: {
      flex: 1,
      fontSize: 16,
    },
    // Pinned in the sheet header (top-right) so it never scrolls off / gets cut.
    addBtn: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: Radius.pill,
      backgroundColor: c.accentWash,
    },
    addBtnText: {
      color: c.accent,
      fontWeight: '700',
      fontSize: 13,
    },
    // Cap the list height so a long registry stays scrollable inside the sheet.
    options: {
      maxHeight: 380,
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
