import { Modal, Platform, Pressable, StyleSheet, View } from 'react-native';

import { Grabber } from '@/components/Grabber';
import { Popover } from '@/components/Popover';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { emailClientsForPlatform, type EmailClientId } from '@/lib/email-client';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

type Props = {
  visible: boolean;
  /**
   * The currently-chosen client, shown with a check. Set from Settings (change
   * your default later); omitted on the first-run prompt where nothing is chosen.
   */
  selectedId?: EmailClientId;
  onSelect: (id: EmailClientId) => void;
  onCancel: () => void;
};

/**
 * A slide-up bottom-sheet that lets the user pick which email app Dunbar opens
 * when it sends an email. Shown once the very first time an email send is
 * triggered (then remembered), and reopened from Settings ▸ Connections ▸ Email
 * to change the default. Mirrors the app's sheet chrome (`Grabber`, tap-outside
 * / Cancel to dismiss, slide-from-bottom) exactly like `ConversationStarterPicker`.
 *
 * The list is platform-aware ({@link emailClientsForPlatform}): native shows the
 * full curated iOS list (none of those schemes are declared in
 * `LSApplicationQueriesSchemes`, so we can't detect which are installed — the send
 * path handles a not-installed client with a `mailto:` fallback), while web/desktop
 * shows just Apple Mail + Gmail/Outlook web-compose.
 */
export function EmailClientPicker({ visible, selectedId, onSelect, onCancel }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();

  // Shared inner content — identical on native and web. The Grabber is a
  // bottom-sheet drag affordance and stays native-only.
  const body = (
    <>
      <Eyebrow style={styles.eyebrow}>Email</Eyebrow>
      <Title style={styles.heading}>Choose your email app</Title>
      <Muted style={styles.subhead}>
        Dunbar will open this app whenever it sends an email. You can change it later in Settings.
      </Muted>

      <View style={styles.list}>
        {emailClientsForPlatform().map((client) => {
          const selected = client.id === selectedId;
          return (
            <Pressable
              key={client.id}
              onPress={() => onSelect(client.id)}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={`Use ${client.name}`}
              style={[styles.client, selected && styles.clientSelected]}>
              <View style={styles.clientText}>
                <Body style={styles.clientName}>{client.name}</Body>
                <Muted style={styles.clientHint}>{client.hint}</Muted>
              </View>
              {selected ? <Body style={[styles.check, { color: c.accent }]}>✓</Body> : null}
            </Pressable>
          );
        })}
      </View>

      <Pressable
        onPress={onCancel}
        style={styles.cancel}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel="Cancel">
        <Body style={[styles.cancelText, { color: c.muted }]}>Cancel</Body>
      </Pressable>
    </>
  );

  // Desktop web: a themed popover near the trigger instead of a bottom sheet.
  if (Platform.OS === 'web') {
    return (
      <Popover visible={visible} onClose={onCancel}>
        <View style={styles.webBody}>{body}</View>
      </Popover>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel}>
      <Pressable style={styles.backdrop} onPress={onCancel} accessibilityLabel="Dismiss">
        {/* Stop taps inside the sheet from dismissing it. */}
        <Pressable style={styles.sheet} onPress={() => {}}>
          <Grabber />
          {body}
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
      maxHeight: '85%',
    },
    // Web (Popover) body — the Popover supplies the card chrome + padding.
    webBody: {
      paddingTop: 2,
    },
    eyebrow: {
      marginTop: 4,
    },
    heading: {
      fontSize: 20,
      marginTop: 4,
    },
    subhead: {
      fontSize: 13,
      marginTop: 6,
      marginBottom: Spacing.md,
    },
    list: {
      gap: 8,
      marginTop: Spacing.sm,
    },
    client: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 14,
      paddingVertical: 13,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surfaceAlt,
    },
    clientSelected: {
      borderColor: c.accent,
      backgroundColor: c.accentWash,
    },
    clientText: {
      flex: 1,
      gap: 2,
    },
    clientName: {
      fontSize: 15,
      fontWeight: '600',
      color: c.ink,
    },
    clientHint: {
      fontSize: 12.5,
    },
    check: {
      fontSize: 16,
      fontWeight: '700',
    },
    cancel: {
      alignItems: 'center',
      paddingVertical: 12,
      marginTop: Spacing.md,
    },
    cancelText: {
      fontWeight: '600',
    },
  });
