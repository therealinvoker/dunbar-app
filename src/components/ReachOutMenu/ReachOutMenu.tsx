import { Modal, Pressable, StyleSheet, View } from 'react-native';

import { Grabber } from '@/components/Grabber';
import { Body, Eyebrow, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

/** The two channels that expose a long-press menu of reach-out options. */
export type ReachOutMenuChannel = 'text' | 'email';

type Props = {
  /** Which channel's options to show; `null` keeps the sheet closed. */
  channel: ReachOutMenuChannel | null;
  /** Display name for the sheet heading (already run through name-order). */
  name: string;
  /** Open the conversation-starter picker for this channel. */
  onStarter: () => void;
  /** Send now via the native composer (Messages / Mail) — same as a plain tap. */
  onSend: () => void;
  /**
   * Text only: open the in-app photo composer (`/message-person`). Omitted for
   * email, which has no in-app composer.
   */
  onCompose?: () => void;
  onCancel: () => void;
};

/**
 * A slide-up options sheet shown when the user long-presses an individual
 * contact's Text or Email action. Surfaces "Conversation starter" alongside the
 * direct send (and, for text, the in-app photo composer) so starters are
 * reachable without leaving the reach-out affordance. Mirrors the app's sheet
 * chrome (Grabber, tap-outside / Cancel to dismiss, slide-from-bottom) and is
 * driven entirely by the `channel` prop so the owning hook keeps all the state.
 */
export function ReachOutMenu({ channel, name, onStarter, onSend, onCompose, onCancel }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();

  const isEmail = channel === 'email';
  const verb = isEmail ? 'Email' : 'Text';
  const sendLabel = isEmail ? 'Email' : 'Text message';

  return (
    <Modal
      visible={channel !== null}
      transparent
      animationType="slide"
      onRequestClose={onCancel}>
      <Pressable style={styles.backdrop} onPress={onCancel} accessibilityLabel="Dismiss">
        {/* Stop taps inside the sheet from dismissing it. */}
        <Pressable style={styles.sheet} onPress={() => {}}>
          <Grabber />

          <Eyebrow style={styles.eyebrow}>{verb}</Eyebrow>
          <Title style={styles.heading}>How do you want to reach {name}?</Title>

          <View style={styles.actions}>
            <Pressable
              onPress={onStarter}
              accessibilityRole="button"
              accessibilityLabel="Pick a conversation starter"
              style={[styles.action, styles.primary]}
              hitSlop={4}>
              <Body style={styles.primaryText}>✦ Conversation starter</Body>
            </Pressable>

            <Pressable
              onPress={onSend}
              accessibilityRole="button"
              accessibilityLabel={`Start a new ${isEmail ? 'email' : 'message'}`}
              style={[styles.action, styles.secondary]}
              hitSlop={4}>
              <Body style={styles.secondaryText}>{sendLabel}</Body>
            </Pressable>

            {onCompose ? (
              <Pressable
                onPress={onCompose}
                accessibilityRole="button"
                accessibilityLabel="Compose with a photo"
                style={[styles.action, styles.secondary]}
                hitSlop={4}>
                <Body style={styles.secondaryText}>Compose with photo</Body>
              </Pressable>
            ) : null}
          </View>

          <Pressable
            onPress={onCancel}
            style={styles.cancel}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Cancel">
            <Body style={[styles.cancelText, { color: c.muted }]}>Cancel</Body>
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
      borderTopLeftRadius: Radius.xl,
      borderTopRightRadius: Radius.xl,
      paddingHorizontal: Spacing.lg,
      paddingTop: Spacing.sm,
      paddingBottom: Spacing.xl,
    },
    eyebrow: {
      marginTop: 4,
    },
    heading: {
      fontSize: 20,
      marginTop: 4,
      marginBottom: Spacing.md,
    },
    actions: {
      gap: 8,
    },
    action: {
      paddingVertical: 13,
      paddingHorizontal: 16,
      borderRadius: Radius.md,
      alignItems: 'center',
    },
    primary: {
      backgroundColor: c.accentWash,
      borderWidth: 1,
      borderColor: c.accentSoft,
    },
    primaryText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.accent,
    },
    secondary: {
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.borderStrong,
    },
    secondaryText: {
      fontSize: 14,
      fontWeight: '600',
      color: c.ink,
    },
    cancel: {
      alignItems: 'center',
      paddingVertical: 12,
      marginTop: Spacing.sm,
    },
    cancelText: {
      fontWeight: '600',
    },
  });
