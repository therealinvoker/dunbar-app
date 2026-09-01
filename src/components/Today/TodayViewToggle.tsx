import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';

import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

/**
 * Settings key holding the user's Today layout choice. A plain (synced) setting,
 * mirroring `default_text_channel` in `text-client.ts`: `setSetting`'s
 * identical-value guard keeps re-asserting the same value from churning the sync
 * digest, so it needs no device-local treatment.
 */
export const TODAY_VIEW_SETTING = 'today_view';

/** The two Today layouts the tab can render. */
export type TodayView = 'cards' | 'stream';

/**
 * Narrow a stored/raw setting string to a {@link TodayView}. Anything other than
 * the explicit `'cards'` opt-out — including `undefined` on a fresh install —
 * resolves to `'stream'`, so the unified inbox is the default view.
 */
export function parseTodayView(value: string | undefined | null): TodayView {
  return value === 'cards' ? 'cards' : 'stream';
}

/** Stacked rows — the "unified inbox / feed" idiom for the Stream view. */
function StreamIcon({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Rect x={3} y={5} width={18} height={3.2} rx={1.6} fill={color} />
      <Rect x={3} y={10.4} width={18} height={3.2} rx={1.6} fill={color} />
      <Rect x={3} y={15.8} width={18} height={3.2} rx={1.6} fill={color} />
    </Svg>
  );
}

/**
 * Two overlapping cards — the swipeable "deck" idiom for the Cards view. The front
 * card is filled with the segment's own background so it punches cleanly over the
 * back card's outline.
 */
function CardsIcon({ size, color, background }: { size: number; color: string; background: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Rect x={8} y={4} width={12} height={16} rx={2.6} fill="none" stroke={color} strokeWidth={1.8} />
      <Rect
        x={4}
        y={7}
        width={12}
        height={13}
        rx={2.6}
        fill={background}
        stroke={color}
        strokeWidth={1.8}
      />
    </Svg>
  );
}

const OPTIONS: readonly { view: TodayView; label: string }[] = [
  { view: 'stream', label: 'Stream' },
  { view: 'cards', label: 'Cards' },
];

const ICON_SIZE = 18;

type Props = {
  /** The currently active view (drives which segment reads as selected). */
  value: TodayView;
  /** Called with the tapped view; the caller persists it and re-renders. Not called for the active one. */
  onChange: (view: TodayView) => void;
  testID?: string;
};

/**
 * Compact two-segment icon control (Stream | Cards) that sits under the Today
 * header, beside the rhythm-editor chip: stacked rows for the unified inbox, a
 * card deck for the classic view. Quiet by design — a bordered surface pill with
 * the active segment washed in the accent — so it reads as a mode switch, not the
 * screen's primary action. The tab wrapper (`today.tsx`) owns the value (from
 * `useSetting(TODAY_VIEW_SETTING)`) and persists changes via `setSetting`.
 */
export function TodayViewToggle({ value, onChange, testID }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  return (
    <View style={styles.container} testID={testID}>
      {OPTIONS.map((opt) => {
        const selected = opt.view === value;
        const iconColor = selected ? c.accent : c.inkSecondary;
        const iconBg = selected ? c.accentWash : c.surface;
        return (
          <Pressable
            key={opt.view}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={`Show ${opt.label} view`}
            hitSlop={6}
            onPress={() => {
              if (!selected) onChange(opt.view);
            }}
            style={[styles.segment, selected && styles.segmentSelected]}>
            {opt.view === 'stream' ? (
              <StreamIcon size={ICON_SIZE} color={iconColor} />
            ) : (
              <CardsIcon size={ICON_SIZE} color={iconColor} background={iconBg} />
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    container: {
      flexDirection: 'row',
      alignSelf: 'flex-start',
      marginTop: Spacing.sm,
      padding: 3,
      gap: 4,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    segment: {
      paddingHorizontal: Spacing.lg,
      paddingVertical: 8,
      borderRadius: Radius.sm,
    },
    segmentSelected: {
      backgroundColor: c.accentWash,
    },
  });
