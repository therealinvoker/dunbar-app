import { useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { type CircleKey, type Palette, Radius, Spacing } from '@/constants/theme';
import { useCircleMap, useThemedStyles } from '@/hooks/use-theme';
import { useCadenceDays, useSetting } from '@/hooks/use-dunbar-data';
import { setCadenceDaysForCircle, setSetting } from '@/data/repository';
import { Body, Muted, Title } from '@/components/Text';
import { CircleRhythmList } from '@/components/CircleRhythmList';
import { Dialog } from '@/components/Dialog';
import { InputDialog } from '@/components/InputDialog';
import { Toggle } from '@/components/Toggle';
import { syncDailyNudgeFromSettings } from '@/lib/notifications';
import {
  customRhythmPrompt,
  parseCustomRhythmDays,
  REACH_OUT_RHYTHM_DESCRIPTION,
  REACH_OUT_RHYTHM_LABEL,
} from '@/lib/reach-out-rhythm';
import {
  isRhythmNudgeOn,
  pausedValueForRhythmNudge,
  RHYTHM_NUDGE_DESCRIPTION,
  RHYTHM_NUDGE_LABEL,
  RHYTHM_NUDGE_SETTING,
} from '@/lib/rhythm-nudge';

/**
 * Height cap for the scrollable per-circle list. The circle registry is
 * user-extensible, so the list has no bounded height of its own — without a cap
 * a dozen circles would push the card past a phone viewport. Capping the LIST
 * (rather than the whole card) keeps the heading, the Rhythm Nudge toggle, and
 * Done pinned while only the circle rows scroll. Sized to show roughly two rows
 * at rest, which is enough to make it obvious the region scrolls.
 */
export const RHYTHM_LIST_MAX_HEIGHT = 300;

type Props = {
  visible: boolean;
  onClose: () => void;
};

/**
 * The "Reach-out rhythm" editor as a modal — a SECOND entry point to the
 * collapsible section in Settings ▸ Notifications, not a second set of settings.
 * It carries the same two things that section does: the Rhythm Nudge master
 * toggle (the stored `paused` flag) and the per-circle cadence controls (the
 * circle registry, via the shared `CircleRhythmList`). Both read and write
 * through the same hooks and repository calls Settings uses, so a change on
 * either surface shows up on the other with no refetch.
 *
 * Shaped like `ConfirmDialog` / `InputDialog`: one shared card body rendered in
 * a native centered `<Modal>` (backdrop tap / hardware back dismiss) or, on
 * desktop web, the `Dialog` primitive (scrim click / Escape dismiss).
 */
export function RhythmNudgeDialog({ visible, onClose }: Props) {
  const styles = useThemedStyles(makeStyles);
  const circleMap = useCircleMap();
  const cadenceDays = useCadenceDays();
  const [customKey, setCustomKey] = useState<CircleKey | null>(null);

  // Same inverse framing as Settings: ON means nudges are active (not paused).
  const nudgeOn = isRhythmNudgeOn(useSetting(RHYTHM_NUDGE_SETTING));

  const setNudgeOn = (next: boolean) => {
    void (async () => {
      await setSetting(RHYTHM_NUDGE_SETTING, pausedValueForRhythmNudge(next));
      // Settings re-applies the schedule from an effect whenever `paused`
      // changes; do the same from here so muting takes effect immediately
      // rather than waiting for the next foreground maintenance pass. No-ops on
      // web (the scheduler is native-only).
      //
      // Deliberately NOT done for a cadence change below: the scheduled nudge is
      // one daily trigger gated only on `paused`, and its per-circle due list is
      // re-resolved on each foreground pass — so cadence edits need no reschedule,
      // which is exactly why the Settings effect depends on [paused, hour] alone.
      await syncDailyNudgeFromSettings();
    })();
  };

  const submitCustom = (value: string) => {
    const key = customKey;
    setCustomKey(null);
    if (!key) return;
    const days = parseCustomRhythmDays(value);
    if (days !== null) void setCadenceDaysForCircle(key, days);
  };

  // Shared card content — identical on native and web.
  const body = (
    <>
      <Title style={styles.title}>{REACH_OUT_RHYTHM_LABEL}</Title>
      <Body style={styles.message}>{REACH_OUT_RHYTHM_DESCRIPTION}</Body>

      <View style={styles.nudgeRow}>
        <View style={styles.nudgeText}>
          <Title style={styles.nudgeTitle}>{RHYTHM_NUDGE_LABEL}</Title>
          <Muted style={styles.nudgeSub}>{RHYTHM_NUDGE_DESCRIPTION}</Muted>
        </View>
        <Toggle
          value={nudgeOn}
          onValueChange={setNudgeOn}
          accessibilityLabel={RHYTHM_NUDGE_LABEL}
        />
      </View>

      <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
        <CircleRhythmList onRequestCustom={setCustomKey} />
      </ScrollView>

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

  return (
    <>
      {/* Desktop web: a centered themed dialog instead of a native Modal. Widened
          past the default compact cap so a circle's chip ladder wraps to two rows
          rather than four. */}
      {Platform.OS === 'web' ? (
        <Dialog
          visible={visible && customKey === null}
          onClose={onClose}
          label={REACH_OUT_RHYTHM_LABEL}
          maxWidth={520}>
          <View style={styles.card}>{body}</View>
        </Dialog>
      ) : (
        // Only one modal at a time — hide this card while the Custom day-count
        // prompt is up so we never stack two native modals (the same guard
        // `RhythmPicker` uses).
        <Modal
          visible={visible && customKey === null}
          transparent
          animationType="fade"
          onRequestClose={onClose}>
          <Pressable style={styles.backdrop} onPress={onClose}>
            <View style={styles.center}>
              {/* Stop taps inside the card from dismissing the modal. */}
              <Pressable style={styles.card} onPress={() => {}}>
                {body}
              </Pressable>
            </View>
          </Pressable>
        </Modal>
      )}

      <InputDialog
        visible={customKey !== null}
        title="Custom rhythm"
        message={customKey ? customRhythmPrompt(circleMap[customKey]?.label ?? customKey) : undefined}
        placeholder="Days, e.g. 21"
        initialValue={customKey ? String(cadenceDays[customKey] ?? '') : ''}
        submitLabel="Save"
        keyboardType="number-pad"
        onCancel={() => setCustomKey(null)}
        onSubmit={submitCustom}
      />
    </>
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
      paddingVertical: Spacing.xl,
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
    // The master toggle reads like a Settings row: label + sub-line on the left,
    // control on the right.
    nudgeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      marginTop: 2,
    },
    nudgeText: {
      flex: 1,
      gap: 3,
    },
    nudgeTitle: {
      fontSize: 15,
    },
    nudgeSub: {
      fontSize: 12.5,
    },
    list: {
      maxHeight: RHYTHM_LIST_MAX_HEIGHT,
      // Cancel the card's padding so the shared rows' own gutter and their
      // full-width dividers line up with the card edges.
      marginHorizontal: -Spacing.lg,
    },
    listContent: {
      paddingBottom: 2,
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
