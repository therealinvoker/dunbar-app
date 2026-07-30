import { Modal, Platform, Pressable, StyleSheet, View } from 'react-native';

import { BrandLogo } from '@/components/BrandLogo';
import type { BrandMarkName } from '@/constants/brand-logos';
import { Grabber } from '@/components/Grabber';
import { Popover } from '@/components/Popover';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import type { TextChannel } from '@/lib/text-client';

type TextChannelOption = {
  id: TextChannel;
  name: string;
  hint: string;
  /** Which vendored {@link BrandLogo} mark to render for the channel. */
  mark: BrandMarkName;
  /** Brand accent for the glyph (shared with the ConversationSection badges). */
  color: string;
};

/**
 * The two text channels, in picker order (Apple Messages first / default). The
 * ids match the stored `people.preferred_text_channel` values and the brand
 * marks used everywhere else (conversation badges, the detail-card glyph).
 */
export const TEXT_CHANNELS: readonly TextChannelOption[] = [
  {
    id: 'messages',
    name: 'Apple Messages',
    hint: 'Send by iMessage or SMS',
    mark: 'imessage',
    color: '#0A84FF',
  },
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    hint: 'Open WhatsApp to send',
    mark: 'whatsapp',
    color: '#25D366',
  },
];

type Props = {
  visible: boolean;
  /**
   * The currently-chosen channel, shown with a check. Set when reopening the
   * chooser to CHANGE the choice; omitted on the first-run contextual ask where
   * nothing is chosen yet.
   */
  selectedId?: TextChannel;
  onSelect: (id: TextChannel) => void;
  onCancel: () => void;
};

/**
 * A slide-up bottom-sheet (native) / popover (desktop web) that lets the user
 * pick which app Dunbar's "Text" action opens for a friend — Apple Messages or
 * WhatsApp. Shown the first time "Text" is tapped on a friend with no channel
 * chosen (then remembered on that friend), and reopened from the detail-card
 * glyph or the composer toggle to switch. Mirrors {@link EmailClientPicker}'s
 * chrome exactly (Grabber, tap-outside / Cancel to dismiss, slide-from-bottom).
 */
export function TextClientPicker({ visible, selectedId, onSelect, onCancel }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();

  const body = (
    <>
      <Eyebrow style={styles.eyebrow}>Text</Eyebrow>
      <Title style={styles.heading}>How do you text them?</Title>
      <Muted style={styles.subhead}>
        Dunbar will open this app when you tap Text for this friend. You can change it later.
      </Muted>

      <View style={styles.list}>
        {TEXT_CHANNELS.map((channel) => {
          const selected = channel.id === selectedId;
          return (
            <Pressable
              key={channel.id}
              onPress={() => onSelect(channel.id)}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={`Use ${channel.name}`}
              style={[styles.client, selected && styles.clientSelected]}>
              <View style={[styles.badge, { backgroundColor: channel.color }]}>
                <BrandLogo name={channel.mark} size={18} color="#fff" accessibilityLabel="" />
              </View>
              <View style={styles.clientText}>
                <Body style={styles.clientName}>{channel.name}</Body>
                <Muted style={styles.clientHint}>{channel.hint}</Muted>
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
    badge: {
      width: 34,
      height: 34,
      borderRadius: Radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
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
