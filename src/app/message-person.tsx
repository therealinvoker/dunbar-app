import * as ImagePicker from 'expo-image-picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as SMS from 'expo-sms';
import { useState } from 'react';
import { Alert, Image, Linking, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { addTouchpoint } from '@/data/repository';
import { usePerson } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { getOrCreateAnonId } from '@/lib/analytics';
import { prepareImageAttachment, resolveAttachmentNaming, toSmsAttachments } from '@/lib/attachment';
import { SMS_ATTACHMENTS_SUPPORTED, smsResultCountsAsSent } from '@/lib/composer-result';
import { buildInviteUrl, inviteMessage } from '@/lib/invite';

/**
 * A photo chosen for the message, already prepared for the SMS attachment API:
 * `uri` is a stable, readable `file://` copy and `mimeType` / `filename` are
 * guaranteed consistent. `displayName` is the original picker name, kept only
 * for the on-screen label. Mirrors the "Message all" composer's PhotoAsset.
 */
type PhotoAsset = { uri: string; mimeType: string; filename: string; displayName?: string | null };

/**
 * Single-contact "pre-text" compose sheet: write a message and optionally
 * PRE-attach a photo, then hand off to the native iOS Messages sheet already
 * filled with that body + attachment. This exists because the native SMS sheet
 * disables the "+" button, so an attachment can only be pre-filled by the app.
 * Reached from the "Text" reach-out action once a phone number is on file.
 */
export default function MessagePerson() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const displayName = useDisplayName();
  const { id } = useLocalSearchParams<{ id: string }>();
  const person = usePerson(id);

  const [message, setMessage] = useState('');
  const [image, setImage] = useState<PhotoAsset | null>(null);
  // Guards against double-taps while the availability probe / composer resolves.
  const [sending, setSending] = useState(false);

  // Drop the referral-tagged invite link + blurb into the message, ready to
  // send (append if they've already typed something).
  const insertInvite = async () => {
    const ref = await getOrCreateAnonId();
    const invite = inviteMessage(buildInviteUrl(ref));
    setMessage((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${invite}` : invite));
  };

  if (!person) {
    return (
      <Screen scroll={false}>
        <Body>Person not found.</Body>
      </Screen>
    );
  }

  const pickPhoto = async () => {
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 0.8,
    }).catch(() => null);
    if (res && !res.canceled && res.assets?.[0]) {
      const a = res.assets[0];
      const picked = { uri: a.uri, mimeType: a.mimeType, fileName: a.fileName };
      // Copy the picked image into the persistent document dir so the native
      // composer can still read it at send time. If the copy fails (e.g. web),
      // fall back to the raw asset with consistent naming.
      const prepared = await prepareImageAttachment(picked).catch(() => null);
      if (prepared) {
        setImage({ ...prepared, displayName: a.fileName });
      } else {
        const { mimeType, filename } = resolveAttachmentNaming(picked);
        setImage({ uri: a.uri, mimeType, filename, displayName: a.fileName });
      }
    }
  };

  // A real Send logs the touchpoint (matching the reach-out hook) and dismisses.
  const finishSent = () => {
    void addTouchpoint(person.id, 'text');
    router.back();
  };

  const send = async () => {
    if (!person.phone || sending) return;
    setSending(true);

    const available = await SMS.isAvailableAsync().catch(() => false);
    // Where the composer isn't available (e.g. the iOS Simulator), degrade
    // gracefully to the sms: URL scheme, mirroring the reach-out hook. The URL
    // scheme can't carry the attachment, but at least the hand-off still works.
    if (!available) {
      const url = `sms:${person.phone}`;
      const ok = await Linking.canOpenURL(url).catch(() => false);
      if (!ok) {
        Alert.alert("Texting isn't available here", 'Try this on a real device.');
        setSending(false);
        return;
      }
      const opened = await Linking.openURL(url).then(() => true).catch(() => false);
      if (opened) finishSent();
      else setSending(false);
      return;
    }

    const { result } = await SMS.sendSMSAsync(
      [person.phone],
      message,
      SMS_ATTACHMENTS_SUPPORTED ? toSmsAttachments(image) : undefined,
    ).catch(() => ({ result: 'error' as const }));
    // iOS: only a real Send logs; Android: the composer can't report an
    // outcome, so returning from it is presumed sent (see composer-result.ts).
    if (smsResultCountsAsSent(result)) finishSent();
    else setSending(false);
  };

  const canSend = !!person.phone && !sending;

  return (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Grabber />

        <View style={styles.header}>
          <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={44} />
          <View style={styles.headerText}>
            <Eyebrow>Message</Eyebrow>
            <Title style={styles.name} numberOfLines={1}>
              {displayName(person.name)}
            </Title>
          </View>
        </View>

        <View style={styles.field}>
          <View style={styles.labelRow}>
            <Eyebrow style={styles.label}>Message</Eyebrow>
            <Pressable
              onPress={insertInvite}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Insert an invite to Dunbar">
              <Body style={styles.inviteLink}>＋ Invite</Body>
            </Pressable>
          </View>
          <TextInput
            value={message}
            onChangeText={setMessage}
            placeholder="Write a message…"
            placeholderTextColor={c.faintest}
            multiline
            autoCapitalize="sentences"
            style={[styles.input, styles.messageInput]}
          />
        </View>

        {/* SMS attachments are iOS-only (see composer-result.ts); omit the
            field entirely rather than offer a photo that can't be sent. */}
        {SMS_ATTACHMENTS_SUPPORTED && (
        <View style={styles.field}>
          <Eyebrow style={styles.label}>Photo</Eyebrow>
          {image ? (
            <View style={styles.photoRow}>
              <Image source={{ uri: image.uri }} style={styles.thumb} />
              <Muted style={styles.photoName} numberOfLines={1}>
                {image.displayName ?? image.filename}
              </Muted>
              <Pressable
                onPress={() => setImage(null)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Remove photo"
                style={styles.removePhoto}>
                <Body style={styles.removePhotoText}>✕</Body>
              </Pressable>
            </View>
          ) : (
            <Pressable onPress={pickPhoto} style={styles.photoBtn} accessibilityRole="button">
              <Body style={styles.photoBtnText}>Add photo</Body>
            </Pressable>
          )}
        </View>
        )}

        <Pressable
          onPress={send}
          disabled={!canSend}
          accessibilityRole="button"
          style={[styles.sendBtn, !canSend && styles.sendBtnDisabled]}>
          <Body style={styles.sendBtnText}>Send</Body>
        </Pressable>
      </Screen>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
    },
    content: {
      gap: 0,
      paddingTop: Spacing.sm,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      marginTop: 4,
    },
    headerText: {
      flex: 1,
      gap: 3,
    },
    name: {
      fontSize: 20,
    },
    field: {
      gap: 8,
      marginTop: Spacing.xl,
    },
    labelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    label: {
      fontSize: 11,
    },
    inviteLink: {
      fontSize: 12.5,
      fontWeight: '700',
      color: c.accent,
    },
    input: {
      borderWidth: 1,
      borderColor: c.borderStrong,
      borderRadius: Radius.md,
      paddingHorizontal: 13,
      paddingVertical: 12,
      fontSize: 16,
      color: c.ink,
      backgroundColor: c.surface,
    },
    messageInput: {
      minHeight: 108,
      textAlignVertical: 'top',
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
    photoName: {
      flex: 1,
      fontSize: 13,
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
    photoBtn: {
      alignItems: 'center',
      paddingVertical: 11,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      borderStyle: 'dashed',
      backgroundColor: c.surface,
    },
    photoBtnText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.ink,
    },
    sendBtn: {
      alignItems: 'center',
      marginTop: Spacing.xxl,
      paddingVertical: 14,
      borderRadius: Radius.sm,
      backgroundColor: c.accent,
    },
    sendBtnDisabled: {
      opacity: 0.45,
    },
    sendBtnText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.white,
    },
  });
