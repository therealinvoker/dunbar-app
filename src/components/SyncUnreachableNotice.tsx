import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { Body, Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import {
  dismissSyncUnreachable,
  retrySyncUnreachable,
  useSyncUnreachable,
} from '@/hooks/use-sync-unreachable';

/** Headline for a background sync that couldn't reach the paired Mac. */
const TITLE = 'Couldn’t reach your Mac';

/**
 * Sit one lane above the app-wide toast (which anchors at `insets.bottom + 72`, see `SuccessToast`).
 * This card PERSISTS until acted on, so a transient confirmation arriving underneath it would cover
 * exactly the two buttons that make it more than a notice.
 */
const TOAST_LANE_HEIGHT = 56;
const BOTTOM_OFFSET = 72 + TOAST_LANE_HEIGHT;

/**
 * The recovery guidance. Names the two causes the user can act on — a Mac that's asleep or on another
 * network, and a Mac that has moved to a new address (what happens when its sync port changes across a
 * restart) — then points at the two ways out, which are the two buttons below. No jargon: "address"
 * rather than "port", and "scan a fresh code" rather than "re-pair over the LAN".
 */
const GUIDANCE =
  'It may be asleep, on a different Wi-Fi, or at a new address. Try again, or scan a fresh code from your Mac to pair again.';

/**
 * App-wide, non-blocking "couldn't reach your Mac" notice — the actionable half of the honest status
 * the paired call-home already reported. The pill it replaces said only that a sync had failed, which
 * left the user at a dead end: the fix (the Mac moved, so retry or re-pair) was something they had to
 * be told out of band.
 *
 * Root-mounted in `_layout.tsx` so a sync that fails in the background surfaces wherever the user is,
 * and raised on the SAME throttle the pill used (see `use-sync-unreachable`), so this is no noisier
 * than before. Calm by construction: a surface-toned card rather than the dark alert pill, a polite
 * `role="status"` (never an interrupting `alert`), a `box-none` wrapper that passes surrounding touches
 * straight through, and a dismiss for a user who just wants it gone.
 */
export function SyncUnreachableNotice() {
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const notice = useSyncUnreachable();

  if (!notice) return null;

  // Take the card down and run a fresh pass. `retrySyncUnreachable` arms a one-shot bypass so a pass
  // that fails again re-raises immediately even inside the 15-day cap — a "Try again" that could
  // silently do nothing visible would be a second dead end. The bypass does NOT touch the durable
  // 15-day clock, so a user retry neither resets nor is swallowed by the passive nag cap.
  const tryAgain = () => {
    const { retry } = notice;
    retrySyncUnreachable();
    retry();
  };

  // Route to the EXISTING pairing flow (Settings ▸ Pair devices), which leads with "scan the QR on
  // your Mac" — the guidance above and this button are the same instruction.
  const pairAgain = () => {
    dismissSyncUnreachable();
    router.push('/sync-devices');
  };

  return (
    <View style={[styles.wrap, { bottom: insets.bottom + BOTTOM_OFFSET }]} pointerEvents="box-none">
      <View style={styles.card} role="status" accessibilityLiveRegion="polite">
        <View style={styles.header}>
          <Body style={styles.title}>{TITLE}</Body>
          <Pressable
            onPress={dismissSyncUnreachable}
            accessibilityRole="button"
            accessibilityLabel="Dismiss"
            hitSlop={10}>
            <Muted style={styles.dismiss}>✕</Muted>
          </Pressable>
        </View>
        <Muted style={styles.guidance}>{GUIDANCE}</Muted>
        <View style={styles.actions}>
          <Button label="Try again" variant="outline" onPress={tryAgain} style={styles.action} />
          <Button label="Pair again" variant="outline" onPress={pairAgain} style={styles.action} />
        </View>
      </View>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    wrap: {
      position: 'absolute',
      left: Spacing.lg,
      right: Spacing.lg,
      zIndex: 50,
    },
    card: {
      gap: Spacing.sm,
      paddingVertical: Spacing.md,
      paddingHorizontal: Spacing.md,
      borderRadius: Radius.lg,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
      shadowColor: '#000',
      shadowOpacity: 0.18,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 6,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: Spacing.sm,
    },
    title: {
      flexShrink: 1,
      fontSize: 15,
      fontWeight: '600',
    },
    dismiss: {
      fontSize: 15,
    },
    guidance: {
      fontSize: 13,
    },
    actions: {
      flexDirection: 'row',
      gap: Spacing.sm,
    },
    action: {
      flex: 1,
      paddingVertical: 10,
    },
  });
