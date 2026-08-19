import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, View } from 'react-native';

import { InputDialog } from '@/components/InputDialog';
import { Popover } from '@/components/Popover';
import { Body, Muted, Title } from '@/components/Text';
import { type CircleKey, type Palette, Radius, Spacing } from '@/constants/theme';
import { setCadenceDaysForCircle } from '@/data/repository';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

/** Day presets offered in the picker (mirrors the Settings rhythm editor). */
const RHYTHM_PRESETS = [3, 7, 14, 30, 60, 90, 180, 365] as const;

type Props = {
  visible: boolean;
  /** the circle whose rhythm is being edited */
  circleKey?: CircleKey;
  label?: string;
  /** the circle's ring color, used to accent the selected chip */
  color?: string;
  /** current days between reach-outs (0 = never) */
  currentDays: number;
  onClose: () => void;
};

/**
 * A theme-aware popup for setting a single circle's reach-out rhythm. Presets +
 * Never + a Custom day count (via `InputDialog`). Writes through the repository
 * (`setCadenceDaysForCircle`), which updates the reactive circle registry.
 */
export function RhythmPicker({ visible, circleKey, label, color, currentDays, onClose }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const [customOpen, setCustomOpen] = useState(false);
  const accent = color ?? c.accent;

  const openManageCircles = () => {
    onClose();
    router.push('/manage-circles');
  };

  const choose = (days: number) => {
    if (circleKey) void setCadenceDaysForCircle(circleKey, days);
    onClose();
  };

  const submitCustom = (value: string) => {
    setCustomOpen(false);
    const days = Math.round(Number(value));
    if (circleKey && Number.isFinite(days) && days > 0) {
      void setCadenceDaysForCircle(circleKey, days);
    }
    onClose();
  };

  const isNever = currentDays === 0;
  const isPreset = (RHYTHM_PRESETS as readonly number[]).includes(currentDays);
  const isCustom = !isNever && !isPreset;

  // Shared inner content — identical on native and web. Native wraps it in the
  // bottom-sheet chrome; web (desktop) renders it in a Popover near the trigger.
  const body = (
    <>
      <Title style={styles.heading}>{label ? `Rhythm · ${label}` : 'Reach-out rhythm'}</Title>
      <Muted style={styles.sub}>How often you want to reach out.</Muted>

      <View style={styles.chips}>
        <Pressable
          onPress={() => choose(0)}
          style={[styles.chip, isNever && { backgroundColor: accent, borderColor: accent }]}
          accessibilityRole="button"
          accessibilityLabel="Never">
          <Body style={[styles.chipText, isNever && { color: c.white }]}>Never</Body>
        </Pressable>
        {RHYTHM_PRESETS.map((days) => {
          const active = currentDays === days;
          return (
            <Pressable
              key={days}
              onPress={() => choose(days)}
              style={[styles.chip, active && { backgroundColor: accent, borderColor: accent }]}
              accessibilityRole="button"
              accessibilityLabel={`Every ${days} days`}>
              <Body style={[styles.chipText, active && { color: c.white }]}>{days}d</Body>
            </Pressable>
          );
        })}
        <Pressable
          onPress={() => setCustomOpen(true)}
          style={[styles.chip, isCustom && { backgroundColor: accent, borderColor: accent }]}
          accessibilityRole="button"
          accessibilityLabel="Custom number of days">
          <Body style={[styles.chipText, isCustom && { color: c.white }]}>
            {isCustom ? `${currentDays}d` : 'Custom'}
          </Body>
        </Pressable>
      </View>

      <Pressable
        onPress={openManageCircles}
        style={styles.manageLink}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel="Manage circles">
        <Body style={styles.manageLinkText}>Manage circles  ›</Body>
      </Pressable>

      <Pressable onPress={onClose} style={styles.cancel} hitSlop={6}>
        <Body style={styles.cancelText}>Done</Body>
      </Pressable>
    </>
  );

  return (
    <>
      {/* Desktop web: a themed popover near the trigger instead of a bottom sheet. */}
      {Platform.OS === 'web' ? (
        <Popover visible={visible && !customOpen} onClose={onClose}>
          <View style={styles.webBody}>{body}</View>
        </Popover>
      ) : (
        // Only one modal at a time — hide the sheet while the custom dialog is up
        // so we never stack two native modals.
        <Modal
          visible={visible && !customOpen}
          transparent
          animationType="fade"
          onRequestClose={onClose}>
          <Pressable style={styles.backdrop} onPress={onClose}>
            <View style={styles.sheetWrap}>
              <Pressable style={styles.sheet} onPress={() => {}}>
                {body}
              </Pressable>
            </View>
          </Pressable>
        </Modal>
      )}

      <InputDialog
        visible={customOpen}
        title="Custom rhythm"
        message={label ? `Days between reach-outs for ${label}.` : undefined}
        placeholder="Days, e.g. 21"
        initialValue={currentDays > 0 ? String(currentDays) : ''}
        submitLabel="Save"
        keyboardType="number-pad"
        onCancel={() => setCustomOpen(false)}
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
      justifyContent: 'flex-end',
    },
    sheetWrap: {
      padding: Spacing.md,
    },
    sheet: {
      backgroundColor: c.surface,
      borderRadius: Radius.lg,
      padding: Spacing.lg,
      gap: 6,
    },
    // Web (Popover) body — the Popover supplies card chrome + padding; keep only
    // the inter-row spacing the sheet provided.
    webBody: {
      gap: 6,
    },
    heading: {
      fontSize: 16,
      paddingHorizontal: 2,
    },
    sub: {
      fontSize: 12.5,
      paddingHorizontal: 2,
      marginBottom: 6,
    },
    chips: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    chip: {
      paddingHorizontal: 14,
      paddingVertical: 9,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
    },
    chipText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.ink,
    },
    manageLink: {
      alignItems: 'center',
      paddingVertical: 10,
      marginTop: 8,
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    manageLinkText: {
      color: c.accent,
      fontWeight: '600',
      fontSize: 13.5,
    },
    cancel: {
      alignItems: 'center',
      paddingVertical: 12,
      marginTop: 2,
    },
    cancelText: {
      color: c.muted,
      fontWeight: '700',
    },
  });
