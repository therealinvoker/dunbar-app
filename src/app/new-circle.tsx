import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Keyboard, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { ShareCircleView } from '@/app/share-circle';
import { Dialog } from '@/components/Dialog';
import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { Body, Display, DisplayEm, Eyebrow, Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { addCircle } from '@/data/repository';
import { trackCircleCreated } from '@/lib/analytics';
import { showSuccessToast } from '@/hooks/use-success-toast';
import { useCircles, useColors, useThemedStyles } from '@/hooks/use-theme';
import { CIRCLE_COLOR_PRESETS } from '@/lib/circles';

/** Day-count presets offered for the new circle's reach-out rhythm. */
const CADENCE_PRESETS = [7, 14, 30, 60, 90, 180, 365] as const;

/**
 * Desktop width cap for the new-circle Dialog. Wider than the default fullHeight
 * card (520) so the 8 reach-out rhythm chips (Never + 7 day presets) sit on a
 * SINGLE row on desktop-web. Still floored by `94vw` in the Dialog, so narrow /
 * mobile-web viewports stay usable (the chips may wrap there, which is fine).
 */
export const NEW_CIRCLE_DIALOG_MAX_WIDTH = 640;

export default function NewCircle() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const circles = useCircles();

  const [name, setName] = useState('');
  const [colorIndex, setColorIndex] = useState(0);
  const [cadenceDays, setCadenceDays] = useState<number>(30);
  const [saving, setSaving] = useState(false);
  // Two-step flow: step 1 is the name/color/position/rhythm form; step 2 is the
  // embedded share flow, reached only via "Create shared circle". Once the circle
  // is created for sharing we hold its key + label so step 2 can share it.
  const [shared, setShared] = useState<{ key: string; label: string } | null>(null);

  // Non-terminal (ring) circles the new one can sit relative to, closest first.
  const rings = useMemo(() => circles.filter((v) => !v.isTerminal), [circles]);
  // Insertion slots: innermost, then "after <ring>" for each existing ring.
  const slots = useMemo(
    () => [
      { label: 'Innermost', afterKey: null as string | null },
      ...rings.map((v) => ({ label: `After ${v.label}`, afterKey: v.key })),
    ],
    [rings],
  );
  // Default: the most-distant ring slot (a new circle usually goes on the edge).
  const [slotIndex, setSlotIndex] = useState(() => Math.max(0, slots.length - 1));

  const trimmed = name.trim();
  const canSave = trimmed.length > 0 && !saving;

  const dismiss = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/circles');
  };

  // Create the circle from the current form values. Returns its new key (or null
  // on failure), leaving navigation / next-step decisions to the callers.
  const createCircle = async (): Promise<string | null> => {
    Keyboard.dismiss();
    setSaving(true);
    const preset = CIRCLE_COLOR_PRESETS[colorIndex] ?? CIRCLE_COLOR_PRESETS[0]!;
    const slot = slots[Math.min(slotIndex, slots.length - 1)] ?? slots[0]!;
    const key = await addCircle({
      label: trimmed,
      color: preset.color,
      tint: preset.tint,
      cadenceDays,
      afterKey: slot.afterKey,
    });
    setSaving(false);
    if (key) trackCircleCreated(cadenceDays);
    return key ?? null;
  };

  // "Create circle" — personal circle, single-step: create then dismiss.
  const save = async () => {
    if (!canSave) return;
    const key = await createCircle();
    if (key) {
      showSuccessToast(`Added ${trimmed}`);
      dismiss();
    }
  };

  // "Create shared circle" — create the circle, then advance the SAME modal to
  // step 2 (the embedded share flow) instead of dismissing.
  const saveAndShare = async () => {
    if (!canSave) return;
    const key = await createCircle();
    if (key) {
      showSuccessToast(`Added ${trimmed}`);
      setShared({ key, label: trimmed });
    }
  };

  const content = (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Grabber />
        <Eyebrow>New circle</Eyebrow>
        <Display style={styles.headline}>
          Add a <DisplayEm>circle</DisplayEm>.
        </Display>

        <View style={[styles.field, styles.firstField]}>
          <Eyebrow style={styles.label}>Name</Eyebrow>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder="e.g. Work, Family, Gym"
            placeholderTextColor={styles.placeholder.color}
            autoCapitalize="words"
            autoCorrect={false}
            returnKeyType="done"
            style={styles.input}
          />
        </View>

        <View style={styles.field}>
          <Eyebrow style={styles.label}>Color</Eyebrow>
          <View style={styles.swatches}>
            {CIRCLE_COLOR_PRESETS.map((preset, i) => {
              const active = i === colorIndex;
              return (
                <Pressable
                  key={preset.color}
                  onPress={() => setColorIndex(i)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={`Color ${i + 1}`}
                  style={[
                    styles.swatch,
                    { backgroundColor: preset.color },
                    active && styles.swatchActive,
                  ]}>
                  {active ? <Body style={styles.swatchCheck}>✓</Body> : null}
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.field}>
          <Eyebrow style={styles.label}>Where does it sit?</Eyebrow>
          <View style={styles.chips}>
            {slots.map((slot, i) => {
              const active = i === slotIndex;
              return (
                <Pressable
                  key={slot.label}
                  onPress={() => setSlotIndex(i)}
                  style={[styles.chip, active && styles.chipActive]}>
                  <Body style={[styles.chipText, active && styles.chipTextActive]}>
                    {slot.label}
                  </Body>
                </Pressable>
              );
            })}
          </View>
          <Muted style={styles.hint}>Closer to the center means a tighter circle.</Muted>
        </View>

        <View style={styles.field}>
          <Eyebrow style={styles.label}>Reach-out rhythm</Eyebrow>
          <View style={styles.chips}>
            <Pressable
              onPress={() => setCadenceDays(0)}
              style={[styles.chip, cadenceDays === 0 && styles.chipActive]}>
              <Body style={[styles.chipText, cadenceDays === 0 && styles.chipTextActive]}>
                Never
              </Body>
            </Pressable>
            {CADENCE_PRESETS.map((days) => {
              const active = cadenceDays === days;
              return (
                <Pressable
                  key={days}
                  onPress={() => setCadenceDays(days)}
                  style={[styles.chip, active && styles.chipActive]}>
                  <Body style={[styles.chipText, active && styles.chipTextActive]}>{days}d</Body>
                </Pressable>
              );
            })}
          </View>
        </View>

        <Pressable
          onPress={save}
          disabled={!canSave}
          accessibilityRole="button"
          accessibilityLabel="Create circle"
          accessibilityState={{ disabled: !canSave }}
          style={[styles.save, !canSave && styles.saveDisabled]}>
          <Body style={styles.saveText}>Create circle</Body>
        </Pressable>
        <Pressable
          onPress={saveAndShare}
          disabled={!canSave}
          accessibilityRole="button"
          accessibilityLabel="Create shared circle"
          accessibilityState={{ disabled: !canSave }}
          style={[styles.saveSecondary, !canSave && styles.saveDisabled]}>
          <Body style={styles.saveSecondaryText}>Create shared circle</Body>
        </Pressable>
        <Pressable onPress={() => router.back()} style={styles.cancel} hitSlop={8}>
          <Body style={[styles.cancelText, { color: c.muted }]}>Cancel</Body>
        </Pressable>
      </Screen>
    </View>
  );

  // Step 2: the embedded share flow for the just-created circle. Reuses the same
  // ShareCircleView the board / native surfaces use (registry creation + invite
  // mint), rendered WITHOUT its web SidePanel chrome so it lives inside this same
  // modal. Closing it dismisses the whole modal.
  const step = shared
    ? (
        <ShareCircleView embedded circle={shared.key} label={shared.label} onClose={dismiss} />
      )
    : content;

  // Desktop web: a centered, bounded dialog card (the route is presented as a
  // transparent overlay in `_layout`); native keeps the bottom-sheet content.
  // Step 1 uses a wider card so the rhythm chips fit one row; step 2 (share) is a
  // single-column form, so it keeps the default width.
  if (Platform.OS === 'web') {
    return (
      <Dialog
        visible
        onClose={() => router.back()}
        fullHeight
        maxWidth={shared ? undefined : NEW_CIRCLE_DIALOG_MAX_WIDTH}
        label={shared ? 'Share circle' : 'Add a circle'}>
        {step}
      </Dialog>
    );
  }

  return step;
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
    },
    content: {
      gap: 0,
      paddingTop: Spacing.sm,
    },
    headline: {
      marginTop: 4,
    },
    field: {
      marginTop: Spacing.lg,
      gap: 8,
    },
    // The first field follows the headline directly (the intro copy was removed),
    // so it gets extra top spacing to stand in for the old subtitle's margin.
    firstField: {
      marginTop: Spacing.xl,
    },
    label: {
      marginBottom: 2,
    },
    placeholder: {
      color: c.faintest,
    },
    input: {
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
      borderRadius: Radius.md,
      paddingHorizontal: 14,
      paddingVertical: 12,
      fontSize: 15,
      color: c.ink,
    },
    swatches: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 10,
    },
    swatch: {
      width: 34,
      height: 34,
      borderRadius: Radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    swatchActive: {
      borderWidth: 2,
      borderColor: c.ink,
    },
    swatchCheck: {
      color: c.white,
      fontSize: 14,
      fontWeight: '700',
    },
    chips: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    chip: {
      paddingVertical: 8,
      paddingHorizontal: 13,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    chipActive: {
      backgroundColor: c.accent,
      borderColor: c.accent,
    },
    chipText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.inkSecondary,
    },
    chipTextActive: {
      color: c.white,
    },
    hint: {
      fontSize: 12,
      color: c.faint,
    },
    save: {
      marginTop: Spacing.xxl,
      borderRadius: Radius.md,
      backgroundColor: c.accent,
      alignItems: 'center',
      paddingVertical: 15,
    },
    saveSecondary: {
      marginTop: Spacing.sm,
      borderRadius: Radius.md,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.accent,
      alignItems: 'center',
      paddingVertical: 15,
    },
    saveDisabled: {
      opacity: 0.45,
    },
    saveText: {
      color: c.white,
      fontSize: 15,
      fontWeight: '700',
    },
    saveSecondaryText: {
      color: c.accent,
      fontSize: 15,
      fontWeight: '700',
    },
    cancel: {
      alignItems: 'center',
      paddingVertical: 14,
      marginTop: 4,
    },
    cancelText: {
      fontWeight: '600',
    },
  });
