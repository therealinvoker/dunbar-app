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
 * to "Not now" so the user is never trapped. "Not now" is genuinely recoverable and
 * the copy now says so: it returns BEFORE `requestForegroundPermissionsAsync`, so the
 * one-shot system prompt is still unspent, and Settings ▸ Privacy ▸ Location clears
 * the decline and asks for real (see `useLocationSetting`). The copy mirrors the
 * `NSLocationWhenInUseUsageDescription` reason in app.json — but only from the
 * next native build onward: this sheet is JS and ships by OTA, while that reason
 * is baked into the installed binary, so between builds the two can diverge and
 * this one is the corrected side.
 *
 * Two claims are deliberately absent and must not come back. A stamp puts nobody on
 * the MAP: `searchDisplayMarkers` in `(tabs)/where.tsx` builds its markers from the
 * meet-up places plus the searched pin and never reads `locationResults.people`, so
 * a stamped person reaches the avatar strip and nothing else. And the stamp is not
 * where you MET them — it is where you were standing when you typed their name, which
 * is only the same place if you add them on the spot. The copy says so, because a
 * user who does not know that cannot use the feature correctly.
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
          <Eyebrow style={styles.eyebrow}>Where you added them</Eyebrow>
          <Title style={styles.title}>Remember where you add people</Title>
          <Body style={styles.body}>
            Dunbar can note where you are the moment you add someone by hand. Search that place
            on the Where tab later and they’ll be listed with anyone you met there.
          </Body>
          <Body style={styles.body}>
            It records where you were standing, not where you met — so it only tells you
            something if you add people on the spot. One reading at that moment, accurate to
            about a hundred metres, and it never tracks you in the background.
          </Body>
          <Body style={styles.body}>
            That reading is never sent to a mapping or search service. It stays here, and syncs
            to your Mac if you’ve paired one.
          </Body>
          <Body style={styles.body}>
            If you’d rather not, that’s fine — you can turn this on later in Settings.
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
