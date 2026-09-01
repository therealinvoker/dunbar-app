import { Modal, Pressable, StyleSheet, View } from 'react-native';

import { Body, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';

type Props = {
  visible: boolean;
  /**
   * Proceed. The caller resets our stuck Automation state (so macOS re-prompts) and re-attempts the
   * action — macOS then shows its own "…wants to control Messages" prompt. May be async (the caller's
   * reset + re-attempt), so `onPress` awaits it.
   */
  onNext: () => void | Promise<void>;
  /** Dismiss without sending; the typed message / pending reaction is left intact. */
  onCancel: () => void;
  /** True while the reset + send is in flight — disables the buttons and shows a working label. */
  busy?: boolean;
  /** What the user is about to do, e.g. "send this message" / "send the reaction". */
  actionLabel?: string;
};

/**
 * Pre-permission PRIMER for macOS Automation (Apple Events) control of Messages.
 *
 * WHY THIS EXISTS: the true background send drives Messages via AppleScript, which macOS gates behind a
 * one-time "…wants to control Messages" prompt. If the user ever clicks "Don't Allow", macOS records a
 * DENY and never asks again — every send then silently fails and the app looks broken. This modal is
 * shown BEFORE we trigger that system prompt (and again whenever a grant isn't confirmed working): it
 * explains, in plain language, why the permission is needed and exactly what the user is about to see,
 * so they arrive at the OS prompt primed to choose "Allow" rather than dismissing an unexplained dialog.
 *
 * On "Continue" the caller resets our own Automation entry (`tccutil reset AppleEvents <bundle>`, which
 * re-arms the OS prompt even after a prior deny) and re-attempts the send — so a stuck deny is always
 * recoverable from here, no System-Settings spelunking required.
 *
 * Rendered as a centered dialog on every platform (a decision is required before the send proceeds), so
 * unlike the app's tap-anywhere pickers it uses a plain centered `Modal` rather than the `Popover`/sheet.
 */
export function AutomationPermissionModal({
  visible,
  onNext,
  onCancel,
  busy = false,
  actionLabel = 'send this message',
}: Props) {
  const styles = useThemedStyles(makeStyles);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable
        style={styles.backdrop}
        onPress={busy ? undefined : onCancel}
        accessibilityLabel="Dismiss">
        {/* Stop taps inside the card from dismissing it. */}
        <Pressable style={styles.card} onPress={() => {}}>
          <View style={styles.iconTile}>
            <Body style={styles.icon}>💬</Body>
          </View>
          <Title style={styles.title}>Let Dunbar send in Messages</Title>
          <Body style={styles.body}>
            To {actionLabel} straight from Dunbar, macOS needs your OK for Dunbar to control Messages.
            When you continue, macOS shows its own “Dunbar wants to control Messages” prompt — choose{' '}
            <Body style={styles.bodyStrong}>Allow</Body> and it goes right out.
          </Body>
          <Muted style={styles.note}>
            Dunbar only uses this to send the messages and reactions you write — nothing is read or sent
            without you. You can change it any time in System Settings ▸ Privacy &amp; Security ▸
            Automation.
          </Muted>

          <View style={styles.actions}>
            <Pressable
              onPress={busy ? undefined : onCancel}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="Not now"
              style={({ pressed }) => [styles.btn, styles.btnGhost, pressed && styles.btnPressed]}>
              <Body style={styles.btnGhostText}>Not now</Body>
            </Pressable>
            <Pressable
              onPress={busy ? undefined : onNext}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="Continue and show the macOS permission prompt"
              style={({ pressed }) => [
                styles.btn,
                styles.btnPrimary,
                pressed && styles.btnPressed,
                busy && styles.btnDisabled,
              ]}>
              <Body style={styles.btnPrimaryText}>{busy ? 'Requesting…' : 'Continue'}</Body>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.45)',
      alignItems: 'center',
      justifyContent: 'center',
      padding: Spacing.lg,
    },
    card: {
      width: '100%',
      maxWidth: 380,
      backgroundColor: c.surface,
      borderRadius: Radius.lg,
      padding: Spacing.lg,
      gap: Spacing.sm,
    },
    iconTile: {
      width: 44,
      height: 44,
      borderRadius: Radius.md,
      backgroundColor: c.surfaceAlt,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: Spacing.xs,
    },
    icon: {
      fontSize: 22,
    },
    title: {
      fontSize: 18,
      fontWeight: '700',
    },
    body: {
      lineHeight: 20,
    },
    bodyStrong: {
      fontWeight: '700',
    },
    note: {
      fontSize: 12,
      lineHeight: 17,
    },
    actions: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      gap: Spacing.sm,
      marginTop: Spacing.sm,
    },
    btn: {
      paddingVertical: Spacing.sm,
      paddingHorizontal: Spacing.md,
      borderRadius: Radius.md,
      minWidth: 96,
      alignItems: 'center',
    },
    btnPressed: {
      opacity: 0.8,
    },
    btnDisabled: {
      opacity: 0.6,
    },
    btnGhost: {
      backgroundColor: c.surfaceAlt,
    },
    btnGhostText: {
      fontWeight: '600',
    },
    btnPrimary: {
      backgroundColor: c.accent,
    },
    btnPrimaryText: {
      color: c.white,
      fontWeight: '700',
    },
  });
