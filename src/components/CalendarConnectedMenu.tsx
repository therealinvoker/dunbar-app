import { Modal, Platform, Pressable, StyleSheet, View } from 'react-native';

import { Popover } from '@/components/Popover';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import { Body, Muted, Title } from '@/components/Text';

type Props = {
  visible: boolean;
  /** Run the OAuth chooser to connect an additional Google account. */
  onAddAnother: () => void;
  /** Re-run OAuth + import to pull new meetings and backfill locations. */
  onRefresh: () => void;
  /** Open the existing disconnect flow (disconnects ALL Google calendar). */
  onDisconnect: () => void;
  onCancel: () => void;
};

/**
 * Action menu shown when the Google Calendar row is already connected. Mirrors
 * `DisconnectCalendarDialog`'s look with stacked actions: add another account,
 * refresh (re-sync now), or disconnect everything.
 */
export function CalendarConnectedMenu({
  visible,
  onAddAnother,
  onRefresh,
  onDisconnect,
  onCancel,
}: Props) {
  const styles = useThemedStyles(makeStyles);

  // Shared inner content — identical on native and web.
  const body = (
    <>
      <Title style={styles.title}>Google Calendar</Title>
      <Body style={styles.message}>
        Add another Google account, refresh to pull new meetings, or disconnect.
      </Body>

      <View style={styles.actions}>
        <Pressable
          onPress={onAddAnother}
          style={[styles.btn, styles.primary]}
          accessibilityRole="button"
          accessibilityLabel="Add another Google account"
          hitSlop={6}>
          <Body style={styles.primaryText}>Add another Google account</Body>
        </Pressable>
        <Pressable
          onPress={onRefresh}
          style={[styles.btn, styles.secondary]}
          accessibilityRole="button"
          accessibilityLabel="Refresh, re-sync now"
          hitSlop={6}>
          <Body style={styles.secondaryText}>Refresh (re-sync now)</Body>
        </Pressable>
        <Pressable
          onPress={onDisconnect}
          style={[styles.btn, styles.secondary]}
          accessibilityRole="button"
          accessibilityLabel="Disconnect Google Calendar"
          hitSlop={6}>
          <Body style={styles.secondaryText}>Disconnect</Body>
        </Pressable>
        <Pressable
          onPress={onCancel}
          style={[styles.btn, styles.cancel]}
          accessibilityRole="button"
          accessibilityLabel="Cancel"
          hitSlop={6}>
          <Muted style={styles.cancelText}>Cancel</Muted>
        </Pressable>
      </View>
    </>
  );

  // Desktop web: a themed popover near the trigger instead of a centered modal.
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
    // Web (Popover) body — the Popover supplies card chrome + padding.
    webBody: {
      gap: 10,
    },
    title: {
      fontSize: 17,
    },
    message: {
      fontSize: 14,
      lineHeight: 20,
    },
    actions: {
      gap: 8,
      marginTop: 6,
    },
    btn: {
      paddingVertical: 11,
      paddingHorizontal: 16,
      borderRadius: Radius.md,
      alignItems: 'center',
    },
    primary: {
      backgroundColor: c.accent,
    },
    primaryText: {
      color: c.white,
      fontWeight: '600',
    },
    secondary: {
      backgroundColor: 'transparent',
      borderWidth: 1,
      borderColor: c.borderStrong,
    },
    secondaryText: {
      color: c.ink,
      fontWeight: '600',
    },
    cancel: {
      backgroundColor: 'transparent',
    },
    cancelText: {
      color: c.muted,
      fontWeight: '600',
    },
  });
