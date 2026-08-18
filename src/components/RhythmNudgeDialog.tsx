import { Modal, Platform, Pressable, StyleSheet, View } from 'react-native';

import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import { useSetting } from '@/hooks/use-dunbar-data';
import { setSetting } from '@/data/repository';
import { Body, Muted, Title } from '@/components/Text';
import { Dialog } from '@/components/Dialog';
import { Toggle } from '@/components/Toggle';
import { syncDailyNudgeFromSettings } from '@/lib/notifications';
import {
  isRhythmNudgeOn,
  pausedValueForRhythmNudge,
  RHYTHM_NUDGE_DESCRIPTION,
  RHYTHM_NUDGE_LABEL,
  RHYTHM_NUDGE_SETTING,
} from '@/lib/rhythm-nudge';

type Props = {
  visible: boolean;
  onClose: () => void;
};

/**
 * A second, more discoverable entry point to the Rhythm Nudge switch that
 * already lives in Settings ▸ Reach-out rhythm — NOT a second setting. It reads
 * and writes the same stored `paused` flag through the shared
 * `@/lib/rhythm-nudge` helpers and renders the same copy constants, so the two
 * surfaces cannot drift apart in either state or wording.
 *
 * Shaped like `ConfirmDialog` / `InputDialog`: one shared card body rendered in
 * a native centered `<Modal>` (backdrop tap / hardware back dismiss) or, on
 * desktop web, the `Dialog` primitive (scrim click / Escape dismiss).
 */
export function RhythmNudgeDialog({ visible, onClose }: Props) {
  const styles = useThemedStyles(makeStyles);

  // Same inverse framing as Settings: ON means nudges are active (not paused).
  const nudgeOn = isRhythmNudgeOn(useSetting(RHYTHM_NUDGE_SETTING));

  const setNudgeOn = (next: boolean) => {
    void (async () => {
      await setSetting(RHYTHM_NUDGE_SETTING, pausedValueForRhythmNudge(next));
      // Settings re-applies the schedule from an effect whenever `paused`
      // changes; do the same from here so muting takes effect immediately
      // rather than waiting for the next foreground maintenance pass. No-ops on
      // web (the scheduler is native-only).
      await syncDailyNudgeFromSettings();
    })();
  };

  // Shared card content — identical on native and web.
  const body = (
    <>
      <Title style={styles.title}>{RHYTHM_NUDGE_LABEL}</Title>
      <Body style={styles.message}>{RHYTHM_NUDGE_DESCRIPTION}</Body>

      <View style={styles.switchRow}>
        {/* Visual echo of the switch position, mirroring the On/Off value on the
            collapsed Settings row. Hidden from assistive tech because the switch
            below already announces its own checked state. */}
        <Muted
          style={styles.state}
          importantForAccessibility="no"
          accessibilityElementsHidden>
          {nudgeOn ? 'On' : 'Off'}
        </Muted>
        <Toggle
          value={nudgeOn}
          onValueChange={setNudgeOn}
          accessibilityLabel={RHYTHM_NUDGE_LABEL}
        />
      </View>

      <View style={styles.actions}>
        <Pressable
          onPress={onClose}
          style={[styles.btn, styles.done]}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Done">
          <Body style={styles.doneText}>Done</Body>
        </Pressable>
      </View>
    </>
  );

  // Desktop web: a centered themed dialog instead of a native Modal.
  if (Platform.OS === 'web') {
    return (
      <Dialog visible={visible} onClose={onClose} label={RHYTHM_NUDGE_LABEL}>
        <View style={styles.card}>{body}</View>
      </Dialog>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <View style={styles.center}>
          {/* Stop taps inside the card from dismissing the modal. */}
          <Pressable style={styles.card} onPress={() => {}}>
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
    },
    center: {
      flex: 1,
      justifyContent: 'center',
      paddingHorizontal: Spacing.xl,
    },
    card: {
      backgroundColor: c.surface,
      borderRadius: Radius.lg,
      padding: Spacing.lg,
      gap: 10,
    },
    title: {
      fontSize: 17,
    },
    message: {
      fontSize: 14,
      lineHeight: 20,
    },
    // The switch and its state label sit on one row, pushed apart like the
    // Settings rows (label left, control right).
    switchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: 10,
      marginTop: 2,
    },
    state: {
      color: c.muted,
    },
    actions: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      gap: 8,
      marginTop: 6,
    },
    btn: {
      paddingVertical: 9,
      paddingHorizontal: 16,
      borderRadius: Radius.md,
    },
    done: {
      backgroundColor: c.accent,
    },
    doneText: {
      color: c.white,
      fontWeight: '600',
    },
  });
