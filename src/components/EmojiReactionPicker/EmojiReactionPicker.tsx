import { Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Grabber } from '@/components/Grabber';
import { Popover } from '@/components/Popover';
import { Body, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import { TAPBACK_EMOJI } from '@/lib/message-reactions';

/**
 * A broader set for when none of the six tapbacks fit. Curated rather than a full emoji keyboard: RN
 * Web has no built-in picker and pulling in an emoji-data dependency to react to a text isn't worth the
 * bundle. These are the ones people actually reach for in a reply.
 */
export const MORE_REACTION_EMOJI: readonly string[] = [
  '🔥', '🎉', '🙏', '👏', '💯', '😍', '🥹', '😅',
  '😭', '🤣', '😮', '🤔', '😬', '🙌', '💪', '✅',
  '🤝', '☺️', '🥳', '😎', '🫡', '👀', '💛', '🫶',
];

type Props = {
  visible: boolean;
  /** Called with the chosen emoji. */
  onSelect: (emoji: string) => void;
  onCancel: () => void;
  /**
   * A short excerpt of the message being reacted to, so the picker names its target — the hover button
   * that opened it is no longer visible behind the sheet.
   */
  targetPreview?: string;
  /**
   * How the reaction will actually be delivered, e.g. "Sends as a message in Messages". Rendered
   * verbatim as the sheet's footnote — see the component doc for why this is never omitted.
   */
  deliveryNote: string;
};

/**
 * The emoji picker for reacting to a message: the six iMessage tapbacks up top, a wider curated grid
 * below.
 *
 * HONESTY, deliberately on screen: macOS Messages' whole scripting surface is `send` / `login` /
 * `logout` — there is no tapback command, and WhatsApp isn't scriptable at all. So picking an emoji here
 * SENDS IT AS A MESSAGE; Dunbar then displays it folded onto the bubble the way a real tapback looks
 * (see `@/lib/message-reactions`). That's a real difference from the native reaction the UI resembles —
 * the friend sees a small emoji message, not a tapback on their bubble — so `deliveryNote` states it
 * plainly instead of letting the tapback-shaped affordance imply something untrue.
 */
export function EmojiReactionPicker({
  visible,
  onSelect,
  onCancel,
  targetPreview,
  deliveryNote,
}: Props) {
  const styles = useThemedStyles(makeStyles);

  const preview = (targetPreview ?? '').trim();

  const emojiButton = (emoji: string, big: boolean) => (
    <Pressable
      key={emoji}
      onPress={() => onSelect(emoji)}
      accessibilityRole="button"
      accessibilityLabel={`React with ${emoji}`}
      style={({ pressed }) => [
        big ? styles.tapback : styles.gridEmoji,
        pressed && styles.emojiPressed,
      ]}>
      <Body style={big ? styles.tapbackGlyph : styles.gridGlyph}>{emoji}</Body>
    </Pressable>
  );

  const body = (
    <View style={styles.body}>
      <Title style={styles.title}>React</Title>
      {preview ? (
        <Muted style={styles.preview} numberOfLines={1}>
          {preview}
        </Muted>
      ) : null}

      <View style={styles.tapbackRow}>
        {TAPBACK_EMOJI.map((emoji) => emojiButton(emoji, true))}
      </View>

      <ScrollView style={styles.grid} contentContainerStyle={styles.gridContent}>
        <View style={styles.gridRows}>
          {MORE_REACTION_EMOJI.map((emoji) => emojiButton(emoji, false))}
        </View>
      </ScrollView>

      <Muted style={styles.note}>{deliveryNote}</Muted>

      <Pressable
        onPress={onCancel}
        style={styles.cancel}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel="Cancel">
        <Muted style={styles.cancelText}>Cancel</Muted>
      </Pressable>
    </View>
  );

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
      borderTopLeftRadius: Radius.lg,
      borderTopRightRadius: Radius.lg,
      paddingBottom: Spacing.xl,
    },
    webBody: {
      width: 320,
    },
    body: {
      paddingHorizontal: Spacing.lg,
      paddingTop: Spacing.sm,
    },
    title: {
      marginBottom: 2,
    },
    preview: {
      fontSize: 12,
      marginBottom: Spacing.md,
    },
    tapbackRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      paddingVertical: Spacing.sm,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
      marginBottom: Spacing.sm,
    },
    tapback: {
      width: 40,
      height: 40,
      borderRadius: Radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.surfaceAlt,
    },
    tapbackGlyph: {
      fontSize: 20,
    },
    emojiPressed: {
      opacity: 0.6,
    },
    grid: {
      maxHeight: 132,
    },
    gridContent: {
      paddingBottom: Spacing.xs,
    },
    gridRows: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.xs,
    },
    gridEmoji: {
      width: 34,
      height: 34,
      borderRadius: Radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    gridGlyph: {
      fontSize: 18,
    },
    note: {
      fontSize: 11,
      marginTop: Spacing.sm,
    },
    cancel: {
      alignItems: 'center',
      paddingVertical: Spacing.md,
      marginTop: Spacing.xs,
    },
    cancelText: {
      fontWeight: '600',
    },
  });
