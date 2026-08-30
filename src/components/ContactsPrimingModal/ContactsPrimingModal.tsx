import { Modal, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Body, Eyebrow, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import { withAlpha } from '@/lib/circles';

type Props = {
  /** Show the soft-ask. Kept mounted; toggling this drives the Modal. */
  visible: boolean;
  /** User accepted the soft-ask — the caller then triggers the real OS prompt. */
  onAllow: () => void;
  /** User waved it off (button or hardware back) — the caller skips the import. */
  onDismiss: () => void;
};

/**
 * Pre-permission PRIMING modal (soft-ask) shown BEFORE the OS Contacts prompt the
 * first time the user taps to connect their address book. The Connect-screen funnel
 * loses more people here than anywhere else, and the drop is silent — they reach the
 * source menu, tap Contacts, and the bare OS dialog gives them no reason to say yes.
 * This sheet explains the value in Dunbar's own voice first, the iOS/Android
 * best-practice pattern, so the user reaches the system prompt already understanding
 * it.
 *
 * Only the two buttons act — there's no accidental backdrop dismissal — but Android
 * hardware-back maps to "Not now" so the user is never trapped. "Not now" is genuinely
 * recoverable: it returns BEFORE `Contacts.requestPermissionsAsync`, so the one-shot
 * system prompt is still unspent and the user can tap Sync again whenever they like.
 *
 * The copy mirrors the `NSContactsUsageDescription` reason in app.json ("uses your
 * contacts to map the people in your circles … never leave your device") — but only
 * from the next native build onward: this sheet is JS and ships by OTA, while that
 * reason is baked into the installed binary, so between builds the two can diverge and
 * this one is the corrected side. Two things must stay true in it: Dunbar reads names
 * and how you're connected (phone/email) to find people you know, never message
 * CONTENT, and the address book stays on the device (syncing only to a paired Mac).
 */
export function ContactsPrimingModal({ visible, onAllow, onDismiss }: Props) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onDismiss}
      accessibilityViewIsModal>
      <View style={styles.backdrop}>
        <View style={styles.card} accessibilityViewIsModal>
          <Eyebrow style={styles.eyebrow}>The people you already know</Eyebrow>
          <Title style={styles.title}>Find your people from Contacts</Title>
          <Body style={styles.body}>
            Dunbar reads your address book to place the people you already know into your circles —
            just their names and how you reach them, so you don’t have to add everyone by hand.
          </Body>
          <Body style={styles.body}>
            It never reads your messages or their content — only who’s in your contacts. Your
            address book stays on your device, and syncs to your Mac only if you’ve paired one.
          </Body>
          <Body style={styles.body}>
            If you’d rather not, that’s fine — you can tap Sync again anytime.
          </Body>
          <View style={styles.actions}>
            <Button label="Allow contacts" onPress={onAllow} style={styles.action} />
            <Button label="Not now" variant="ghost" onPress={onDismiss} style={styles.action} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: withAlpha('#000000', 0.45),
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: Spacing.xl,
    },
    card: {
      width: '100%',
      maxWidth: 420,
      backgroundColor: c.surface,
      borderRadius: Radius.xl,
      padding: Spacing.xl,
      gap: Spacing.sm,
      shadowColor: '#000',
      shadowOpacity: 0.2,
      shadowRadius: 16,
      shadowOffset: { width: 0, height: 6 },
      elevation: 12,
    },
    eyebrow: {
      color: c.accent,
    },
    title: {
      fontSize: 20,
      marginTop: 2,
    },
    body: {
      marginTop: 4,
    },
    actions: {
      marginTop: Spacing.md,
      gap: Spacing.xs,
    },
    action: {
      width: '100%',
    },
  });
