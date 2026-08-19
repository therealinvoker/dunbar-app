import { useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';

import { type CircleKey, type Palette, Radius, Spacing } from '@/constants/theme';
import { useCircleMap, useThemedStyles } from '@/hooks/use-theme';
import { useCadenceDays, useSetting } from '@/hooks/use-dunbar-data';
import { setCadenceDaysForCircle, setSetting } from '@/data/repository';
import { Body, Title } from '@/components/Text';
import { CircleRhythmList } from '@/components/CircleRhythmList';
import { Dialog } from '@/components/Dialog';
import { InputDialog } from '@/components/InputDialog';
import { Toggle } from '@/components/Toggle';
import { syncDailyNudgeFromSettings } from '@/lib/notifications';
import { customRhythmPrompt, parseCustomRhythmDays } from '@/lib/reach-out-rhythm';
import {
  isRhythmNudgeOn,
  pausedValueForRhythmNudge,
  REACH_OUT_NUDGE_LABEL,
  RHYTHM_NUDGE_SETTING,
} from '@/lib/rhythm-nudge';

/**
 * Vertical space the dialog's own chrome needs outside the scrolling list: the
 * label-and-switch row, the pinned Done row, the card's `Spacing.lg` padding top
 * and bottom, and the inter-row gaps. Measured from the styles at the bottom of
 * this file against a real web export — a layout budget, not a spacing value,
 * hence not a token.
 */
const RHYTHM_CHROME_HEIGHT = 126;

/** Floor: about two circle rows, so even a very short viewport still shows a usable list. */
const RHYTHM_MIN_LIST_HEIGHT = 300;

/**
 * Share of the viewport the whole card may occupy. Leaves the backdrop visible
 * above and below, which is what says "dismissable overlay" rather than "screen".
 */
const RHYTHM_VIEWPORT_FRACTION = 0.75;

/**
 * PURE: how tall the per-circle list may get on a viewport of `viewportHeight`.
 *
 * The circle registry is user-extensible, so the list has no bounded height of
 * its own — uncapped, a dozen circles would push the card past a phone. Capping
 * the LIST rather than the card keeps the label, the switch, and Done pinned
 * while only the circle rows scroll.
 *
 * Was a flat 300px, chosen when the card also carried a heading, a sub-line and
 * a switch description. Those are gone, and a flat cap spent the space they
 * freed on backdrop: a circle row measures 137px, so 300px showed 2.2 rows on a
 * phone AND on a desktop window with 400px going spare. Sizing against the
 * viewport spends it on rows instead — 2.7 at 667pt, 3.8 at 860 — while keeping
 * a part-row visible at rest, which is what tells the reader the region scrolls.
 */
export function rhythmListMaxHeight(viewportHeight: number): number {
  const budget = Math.round(viewportHeight * RHYTHM_VIEWPORT_FRACTION) - RHYTHM_CHROME_HEIGHT;
  return Math.max(RHYTHM_MIN_LIST_HEIGHT, budget);
}

type Props = {
  visible: boolean;
  onClose: () => void;
};

/**
 * The "Reach-out Nudge" editor as a modal — a SECOND entry point to the
 * collapsible "Reach-out rhythm" section in Settings ▸ Notifications, not a
 * second set of settings. It carries the same two things that section does: the
 * master toggle (the stored `paused` flag) and the per-circle cadence controls
 * (the circle registry, via the shared `CircleRhythmList`). Both read and write
 * through the same hooks and repository calls Settings uses, so a change on
 * either surface shows up on the other with no refetch.
 *
 * The WORDING is deliberately shorter here than in Settings: this is a dedicated
 * surface with no sibling rows to be scanned against, so the section heading,
 * its sub-line and the toggle's own description collapse into the single label
 * beside the switch. See `REACH_OUT_NUDGE_LABEL`.
 *
 * Shaped like `ConfirmDialog` / `InputDialog`: one shared card body rendered in
 * a native centered `<Modal>` (backdrop tap / hardware back dismiss) or, on
 * desktop web, the `Dialog` primitive (scrim click / Escape dismiss).
 */
export function RhythmNudgeDialog({ visible, onClose }: Props) {
  const styles = useThemedStyles(makeStyles);
  const { height: viewportHeight } = useWindowDimensions();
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
      {/* The dialog's whole heading is this one row: the switch and the name of
          what it switches. Its accessible name is the same string that is
          visible next to it, so the reader and the screen agree. */}
      <View style={styles.nudgeRow}>
        <Title style={styles.nudgeTitle}>{REACH_OUT_NUDGE_LABEL}</Title>
        <Toggle
          value={nudgeOn}
          onValueChange={setNudgeOn}
          accessibilityLabel={REACH_OUT_NUDGE_LABEL}
        />
      </View>

      {/* The cap is applied inline from `rhythmListMaxHeight(viewportHeight)` — it
          depends on the viewport, which a static StyleSheet can't see. */}
      <ScrollView
        style={[styles.list, { maxHeight: rhythmListMaxHeight(viewportHeight) }]}
        contentContainerStyle={styles.listContent}>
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
          label={REACH_OUT_NUDGE_LABEL}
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
    // The dialog's title row: the name on the left, the switch it names on the
    // right. Sized as a heading rather than a settings row's label, because with
    // the old heading gone this line IS the heading.
    nudgeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    nudgeTitle: {
      flex: 1,
      fontSize: 17,
    },
    list: {
      flexGrow: 0,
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
