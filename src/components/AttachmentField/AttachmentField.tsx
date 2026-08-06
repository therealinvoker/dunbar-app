import {
  Image,
  Platform,
  Pressable,
  StyleSheet,
  type StyleProp,
  View,
  type ViewStyle,
} from 'react-native';

import { Body, Eyebrow, Muted } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { useThemedStyles } from '@/hooks/use-theme';
import type { SendMode } from '@/lib/broadcast';
import {
  type AttachmentAsset,
  describeAttachmentDelivery,
  describeAttachmentSizeWarning,
  formatAttachmentSize,
} from '@/lib/attachment';
import { SMS_ATTACHMENTS_SUPPORTED } from '@/lib/composer-result';

import { useMediaAttachment } from './use-media-attachment';

type Props = {
  /** The current attachment, or `null` when nothing is picked. */
  value: AttachmentAsset | null;
  /** Called with the newly-picked asset, or `null` when the user removes it. */
  onChange: (next: AttachmentAsset | null) => void;
  /**
   * The active send mode, used to compute the honest delivery note + MMS size
   * warning shown under the field. The single-friend composer passes its
   * `'text' | 'email'` channel (both valid modes).
   */
  mode: SendMode;
  /** Field label above the control. */
  label?: string;
  /**
   * Whether the text leg can actually carry attachments (iOS only). Defaults to
   * {@link SMS_ATTACHMENTS_SUPPORTED}; the single composer passes `false` when
   * WhatsApp is the chosen text target, since deep links carry no file — which
   * also suppresses the (now irrelevant) MMS size warning.
   */
  smsAttachmentsSupported?: boolean;
  /**
   * Offer the iOS-only "Add audio" file pick. Defaults to `Platform.OS === 'ios'`
   * — audio only survives the Apple composers, so it's hidden everywhere else.
   */
  allowAudio?: boolean;
  /**
   * Override the computed delivery note. Omit to let the field derive it from
   * `mode` + the picked kind; pass a string (or `null` for none) to replace it —
   * used by the single composer for the WhatsApp "won't ride along" caveat.
   */
  note?: string | null;
  /**
   * When the text leg is the desktop macOS Messages bridge (not the iOS Messages
   * sheet), the computed delivery note names it accurately. Defaults to `false`;
   * the single composer sets it for a desktop Messages send.
   */
  desktopMessages?: boolean;
  /** Optional style merged onto the outer field container (e.g. screen spacing). */
  style?: StyleProp<ViewStyle>;
};

/**
 * The shared media-attachment field for the compose screens: the picker
 * trigger(s) + a preview (image thumbnail, or a glyph tile for video/audio)
 * with the file name, size, and a remove ✕, plus the honesty-first delivery
 * note and MMS size warning. Fully controlled — it owns picking + display but
 * NOT sending, so each screen keeps its own send flow (single SMS vs the bulk
 * per-member loop, the WhatsApp deep-link branch, the large-attachment confirm).
 *
 * Extracted from `message-circle` / `message-person`, which had duplicated (and
 * drifted) copies of this exact markup + styles.
 */
export function AttachmentField({
  value,
  onChange,
  mode,
  label = 'Attachment',
  smsAttachmentsSupported = SMS_ATTACHMENTS_SUPPORTED,
  allowAudio = Platform.OS === 'ios',
  note,
  desktopMessages = false,
  style,
}: Props) {
  const styles = useThemedStyles(makeStyles);
  const { pickMedia, pickAudio } = useMediaAttachment(onChange);

  const deliveryNote =
    note !== undefined
      ? note
      : describeAttachmentDelivery(mode, value?.kind, smsAttachmentsSupported, { desktopMessages });
  const sizeWarning = describeAttachmentSizeWarning(value?.size, mode, smsAttachmentsSupported);
  const sizeLabel = formatAttachmentSize(value?.size);

  return (
    <View style={[styles.field, style]}>
      <Eyebrow style={styles.label}>{label}</Eyebrow>
      {value ? (
        <View style={styles.photoRow}>
          {value.kind === 'video' ? (
            <View
              style={[styles.thumb, styles.glyphThumb]}
              accessible
              accessibilityLabel="Video attachment">
              <Body style={styles.glyph}>▶</Body>
            </View>
          ) : value.kind === 'audio' ? (
            <View
              style={[styles.thumb, styles.glyphThumb]}
              accessible
              accessibilityLabel="Audio attachment">
              <Body style={styles.glyph}>♪</Body>
            </View>
          ) : (
            <Image
              source={{ uri: value.uri }}
              style={styles.thumb}
              accessible
              accessibilityLabel="Photo attachment"
            />
          )}
          <View style={styles.attachmentMeta}>
            <Muted style={styles.photoName} numberOfLines={1}>
              {value.displayName ?? value.filename}
            </Muted>
            {sizeLabel ? <Muted style={styles.attachmentSize}>{sizeLabel}</Muted> : null}
          </View>
          <Pressable
            onPress={() => onChange(null)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Remove attachment"
            style={styles.removePhoto}>
            <Body style={styles.removePhotoText}>✕</Body>
          </Pressable>
        </View>
      ) : (
        <View style={styles.addRow}>
          <Pressable
            onPress={pickMedia}
            style={[styles.photoBtn, styles.photoBtnFlex]}
            accessibilityRole="button"
            accessibilityLabel="Add photo or video">
            <Body style={styles.photoBtnText}>Add photo or video</Body>
          </Pressable>
          {allowAudio ? (
            <Pressable
              onPress={pickAudio}
              style={[styles.photoBtn, styles.photoBtnFlex]}
              accessibilityRole="button"
              accessibilityLabel="Add audio file">
              <Body style={styles.photoBtnText}>Add audio</Body>
            </Pressable>
          ) : null}
        </View>
      )}
      {deliveryNote ? <Muted style={styles.hint}>{deliveryNote}</Muted> : null}
      {sizeWarning ? <Muted style={styles.warning}>{sizeWarning}</Muted> : null}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    field: {
      gap: 8,
      marginTop: Spacing.lg,
    },
    label: {
      fontSize: 11,
    },
    photoRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    thumb: {
      width: 48,
      height: 48,
      borderRadius: Radius.sm,
      backgroundColor: c.surfaceAlt,
    },
    glyphThumb: {
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: c.borderStrong,
    },
    glyph: {
      fontSize: 16,
      color: c.muted,
    },
    attachmentMeta: {
      flex: 1,
      gap: 2,
    },
    photoName: {
      fontSize: 13,
    },
    attachmentSize: {
      fontSize: 12,
      color: c.faint,
    },
    removePhoto: {
      width: 28,
      height: 28,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: Radius.pill,
      backgroundColor: c.surfaceAlt,
    },
    removePhotoText: {
      fontSize: 13,
      fontWeight: '700',
      color: c.muted,
    },
    addRow: {
      flexDirection: 'row',
      gap: 8,
    },
    photoBtn: {
      alignItems: 'center',
      paddingVertical: 11,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      borderStyle: 'dashed',
      backgroundColor: c.surface,
    },
    photoBtnFlex: {
      flex: 1,
    },
    photoBtnText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.ink,
    },
    hint: {
      fontSize: 12,
      color: c.faint,
    },
    warning: {
      fontSize: 12,
      lineHeight: 17,
      color: c.inkSecondary,
    },
  });
