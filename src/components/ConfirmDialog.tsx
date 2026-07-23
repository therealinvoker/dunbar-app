import { Modal, Platform, Pressable, StyleSheet, View } from 'react-native';

import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import { Body, Title } from '@/components/Text';
import { Dialog } from '@/components/Dialog';

type Props = {
  visible: boolean;
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Render the confirm button in a destructive (warm) tone. */
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

/**
 * A small, theme-aware confirmation dialog. Works on iOS + Android (unlike a
 * styled `Alert`) and matches the app's editorial palette.
 */
export function ConfirmDialog({
  visible,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  onConfirm,
  onCancel,
}: Props) {
  const styles = useThemedStyles(makeStyles);

  // Shared card content — identical on native and web.
  const body = (
    <>
      <Title style={styles.title}>{title}</Title>
      {message ? <Body style={styles.message}>{message}</Body> : null}

      <View style={styles.actions}>
        <Pressable onPress={onCancel} style={[styles.btn, styles.cancel]} hitSlop={6}>
          <Body style={styles.cancelText}>{cancelLabel}</Body>
        </Pressable>
        <Pressable
          onPress={onConfirm}
          style={[styles.btn, destructive ? styles.confirmDestructive : styles.confirm]}
          hitSlop={6}>
          <Body style={styles.confirmText}>{confirmLabel}</Body>
        </Pressable>
      </View>
    </>
  );

  // Desktop web: a centered themed dialog instead of a native Modal.
  if (Platform.OS === 'web') {
    return (
      <Dialog visible={visible} onClose={onCancel} label={title}>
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
    cancel: {
      backgroundColor: 'transparent',
    },
    cancelText: {
      color: c.muted,
      fontWeight: '600',
    },
    confirm: {
      backgroundColor: c.accent,
    },
    confirmDestructive: {
      backgroundColor: c.accent,
    },
    confirmText: {
      color: c.white,
      fontWeight: '600',
    },
  });
