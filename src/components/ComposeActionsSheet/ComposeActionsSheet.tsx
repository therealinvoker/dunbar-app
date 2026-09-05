import { Modal, Platform, Pressable, StyleSheet, View } from 'react-native';

import { Grabber } from '@/components/Grabber';
import { Popover } from '@/components/Popover';
import { Body, Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';

type Props = {
  visible: boolean;
  /** Open the conversation-starter picker (the caller drops the pick into the draft). */
  onStarter: () => void;
  /** Append the referral-tagged Dunbar invite link + blurb to the draft. */
  onInvite: () => void;
  /** Pick a photo/video to ride along with the send. */
  onAttach: () => void;
  /**
   * Disable the attachment row — true when the send routes through WhatsApp, whose deep-link hand-off
   * carries no file. The row stays VISIBLE (so the capability isn't a mystery) with `attachNote` saying
   * why it's unavailable.
   */
  attachDisabled?: boolean;
  /** Honest one-liner under the attachment row (why it's unavailable, or what it will do). */
  attachNote?: string | null;
  onCancel: () => void;
};

/**
 * The compose bar's `+` menu: the three things you can add to a message before sending it — a
 * conversation starter, your Dunbar invite, or a photo/video.
 *
 * These actions already existed on the full-screen single-friend composer (`message-person`) as the
 * `✦ Starter` / `＋ Invite` chips plus the shared `AttachmentField`. The inline conversation compose bar
 * had none of them, so replying in place meant losing the openers and the invite. This sheet brings the
 * SAME three affordances (identical labels, so the two surfaces read as one feature) to the inline bar
 * without crowding it — one `+` instead of three chips competing with the text field.
 *
 * Presentation mirrors the app's other value-returning pickers (`ConversationStarterPicker`,
 * `CirclePicker`): a web `Popover`, a native slide-up sheet with a `Grabber`, tap-outside to dismiss.
 */
export function ComposeActionsSheet({
  visible,
  onStarter,
  onInvite,
  onAttach,
  attachDisabled = false,
  attachNote,
  onCancel,
}: Props) {
  const styles = useThemedStyles(makeStyles);

  const menu = (
    <View style={styles.menu}>
      <Pressable
        onPress={onStarter}
        accessibilityRole="button"
        accessibilityLabel="Pick a conversation starter"
        style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
        <View style={styles.glyphTile}>
          <Body style={styles.glyph}>✦</Body>
        </View>
        <Body style={styles.rowLabel}>Starter</Body>
      </Pressable>

      <Pressable
        onPress={onInvite}
        accessibilityRole="button"
        accessibilityLabel="Insert an invite to Dunbar"
        style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
        <View style={styles.glyphTile}>
          <Body style={styles.glyph}>＋</Body>
        </View>
        <Body style={styles.rowLabel}>Invite</Body>
      </Pressable>

      <Pressable
        onPress={onAttach}
        disabled={attachDisabled}
        accessibilityRole="button"
        accessibilityLabel="Attach a photo or video"
        accessibilityState={{ disabled: attachDisabled }}
        style={({ pressed }) => [
          styles.row,
          pressed && styles.rowPressed,
          attachDisabled && styles.rowDisabled,
        ]}>
        <View style={styles.glyphTile}>
          <Body style={styles.glyph}>🖼</Body>
        </View>
        <View style={styles.rowText}>
          <Body style={styles.rowLabel}>Photo or video</Body>
          {attachDisabled && attachNote ? (
            <Muted style={styles.rowNote}>{attachNote}</Muted>
          ) : null}
        </View>
      </Pressable>
    </View>
  );

  if (Platform.OS === 'web') {
    return (
      <Popover visible={visible} onClose={onCancel}>
        <View style={styles.webBody}>{menu}</View>
      </Popover>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel}>
      <Pressable style={styles.backdrop} onPress={onCancel} accessibilityLabel="Dismiss">
        {/* Stop taps inside the sheet from dismissing it. */}
        <Pressable style={styles.sheet} onPress={() => {}}>
          <Grabber />
          {menu}
          <Pressable
            onPress={onCancel}
            style={styles.cancel}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Cancel">
            <Muted style={styles.cancelText}>Cancel</Muted>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.4)',
      justifyContent: 'flex-end',
    },
    sheet: {
      backgroundColor: c.surface,
      borderTopLeftRadius: Radius.lg,
      borderTopRightRadius: Radius.lg,
      paddingBottom: Spacing.lg,
    },
    // Web: a tight menu card that hugs its rows, like the native Messages/WhatsApp "+" popover.
    webBody: {
      minWidth: 200,
    },
    menu: {
      // No inner padding of our own: on web the Popover card already insets by Spacing.md, and on the
      // native sheet the Grabber + sheet padding handle it — the extra xs here just made the card taller.
      paddingHorizontal: 0,
      paddingVertical: 0,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
      paddingVertical: Spacing.xs,
      paddingHorizontal: Spacing.sm,
      borderRadius: Radius.sm,
      minHeight: 34,
    },
    rowPressed: {
      backgroundColor: c.surfaceAlt,
    },
    rowDisabled: {
      opacity: 0.45,
    },
    glyphTile: {
      width: 26,
      height: 26,
      borderRadius: Radius.sm,
      backgroundColor: c.surfaceAlt,
      alignItems: 'center',
      justifyContent: 'center',
    },
    glyph: {
      fontSize: 14,
    },
    rowText: {
      flex: 1,
    },
    rowLabel: {
      // Regular weight — the bold read heavier than the rest of the compose chrome.
      fontWeight: '400',
    },
    rowNote: {
      fontSize: 11,
      marginTop: 1,
    },
    cancel: {
      alignItems: 'center',
      paddingVertical: Spacing.sm,
      marginTop: Spacing.xs,
    },
    cancelText: {
      fontWeight: '600',
    },
  });
