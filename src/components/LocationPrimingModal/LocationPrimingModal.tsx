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
  /** User waved it off (button or hardware back) — the caller skips + persists it. */
  onDismiss: () => void;
};

/**
 * Pre-permission PRIMING modal (soft-ask) shown BEFORE the OS location prompt the
 * first time the add-a-contact flow wants to stamp where you are. Explains the
 * value in Dunbar's own voice so the user reaches the system prompt already
 * understanding it (the iOS/Android best-practice pattern). Only the two buttons
 * act — there's no accidental backdrop dismissal — but Android hardware-back maps
 * to "Not now" so the user is never trapped. The copy mirrors the
 * `NSLocationWhenInUseUsageDescription` reason in app.json.
 */
export function LocationPrimingModal({ visible, onAllow, onDismiss }: Props) {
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
          <Eyebrow style={styles.eyebrow}>Where you meet</Eyebrow>
          <Title style={styles.title}>Remember where you add people</Title>
          <Body style={styles.body}>
            Dunbar can note where you are when you add someone, so they show up on your Where
            map and in place searches — like finding everyone you met in Cannes.
          </Body>
          <Body style={styles.body}>
            It’s optional, only captures a spot the moment you add a contact, and never tracks
            you in the background.
          </Body>
          <View style={styles.actions}>
            <Button label="Allow location" onPress={onAllow} style={styles.action} />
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
