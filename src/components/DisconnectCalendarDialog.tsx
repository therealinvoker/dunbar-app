import { Modal, Platform, Pressable, StyleSheet, View } from 'react-native';

import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import { Body, Muted, Title } from '@/components/Text';
import { Dialog } from '@/components/Dialog';

type Props = {
  visible: boolean;
  /** Called with whether the imported meetings should also be removed. */
  onDisconnect: (removeMeetings: boolean) => void;
  onCancel: () => void;
};

/**
 * Disconnect-Google-Calendar confirmation. Mirrors `ConfirmDialog`'s look but
 * offers the meeting-data choice at disconnect time as two stacked actions —
 * keep the imported meetings, or also remove them — plus Cancel.
 */
export function DisconnectCalendarDialog({ visible, onDisconnect, onCancel }: Props) {
  const styles = useThemedStyles(makeStyles);

  // Shared card content — identical on native and web.
  const body = (
    <>
      <Title style={styles.title}>Disconnect Google Calendar?</Title>
      <Body style={styles.message}>
        You can reconnect any time. Choose whether to also remove the meetings already imported from
        your calendar.
      </Body>

      <View style={styles.actions}>
        <Pressable
          onPress={() => onDisconnect(false)}
          style={[styles.btn, styles.keep]}
          accessibilityRole="button"
          accessibilityLabel="Disconnect, keep imported meetings"
          hitSlop={6}>
          <Body style={styles.keepText}>Disconnect</Body>
          <Muted style={styles.keepHint}>Keep imported meetings</Muted>
        </Pressable>
        <Pressable
          onPress={() => onDisconnect(true)}
          style={[styles.btn, styles.remove]}
          accessibilityRole="button"
          accessibilityLabel="Disconnect and remove imported meetings"
          hitSlop={6}>
          <Body style={styles.removeText}>Disconnect &amp; remove meetings</Body>
        </Pressable>
        <Pressable
          onPress={onCancel}
          style={[styles.btn, styles.cancel]}
          accessibilityRole="button"
          accessibilityLabel="Cancel"
          hitSlop={6}>
          <Body style={styles.cancelText}>Cancel</Body>
        </Pressable>
      </View>
    </>
  );

  // Desktop web: a centered themed dialog instead of a native Modal.
  if (Platform.OS === 'web') {
    return (
      <Dialog visible={visible} onClose={onCancel} label="Disconnect Google Calendar">
        <View style={styles.card}>{body}</View>
      </Dialog>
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
    keep: {
      backgroundColor: c.accent,
    },
    keepText: {
      color: c.white,
      fontWeight: '600',
    },
    keepHint: {
      color: c.white,
      opacity: 0.85,
      fontSize: 12,
    },
    remove: {
      backgroundColor: 'transparent',
      borderWidth: 1,
      borderColor: c.borderStrong,
    },
    removeText: {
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
