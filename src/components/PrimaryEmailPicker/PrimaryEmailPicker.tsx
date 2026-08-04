import { Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Grabber } from '@/components/Grabber';
import { Popover } from '@/components/Popover';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';

type Props = {
  visible: boolean;
  /** Every email the person owns, primary first (as `getContactPoints` orders them). */
  emails: string[];
  /** The email currently treated as the primary/default — shown with a check. */
  current?: string;
  onSelect: (email: string) => void;
  onCancel: () => void;
};

/**
 * A slide-up bottom-sheet (native) / popover (desktop web) that lists all of a
 * person's email addresses and lets the user pick which one is their DEFAULT
 * (primary) — the address the Mail action launches and every reader treats as
 * "the" email. Opened from the person-detail email row's selector when a friend
 * owns more than one address. Mirrors {@link TextClientPicker}'s chrome (Grabber,
 * tap-outside / Cancel to dismiss, slide-from-bottom) so the pickers feel uniform.
 */
export function PrimaryEmailPicker({ visible, emails, current, onSelect, onCancel }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();

  const body = (
    <>
      <Eyebrow style={styles.eyebrow}>Email</Eyebrow>
      <Title style={styles.heading}>Which email is primary?</Title>
      <Muted style={styles.subhead}>
        Dunbar uses this address when it emails on your behalf. You can change it anytime.
      </Muted>

      <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
        {emails.map((email) => {
          const selected = email === current;
          return (
            <Pressable
              key={email}
              onPress={() => onSelect(email)}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={`Use ${email}`}
              style={[styles.option, selected && styles.optionSelected]}>
              <Body style={[styles.optionText, selected && { color: c.accent }]} numberOfLines={1}>
                {email}
              </Body>
              {selected ? <Body style={[styles.check, { color: c.accent }]}>✓</Body> : null}
            </Pressable>
          );
        })}
      </ScrollView>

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
      marginTop: Spacing.sm,
      maxHeight: 320,
    },
    option: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingHorizontal: 14,
      paddingVertical: 13,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surfaceAlt,
      marginBottom: 8,
    },
    optionSelected: {
      borderColor: c.accent,
      backgroundColor: c.accentWash,
    },
    optionText: {
      flex: 1,
      fontSize: 15,
      color: c.ink,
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
