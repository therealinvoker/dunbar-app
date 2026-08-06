import { useLocalSearchParams, useRouter } from 'expo-router';
import * as SMS from 'expo-sms';
import { useEffect, useRef, useState } from 'react';
import { Alert, Linking, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { AttachmentField } from '@/components/AttachmentField';
import { Avatar } from '@/components/Avatar';
import { ConversationStarterPicker } from '@/components/ConversationStarterPicker';
import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { SidePanel } from '@/components/SidePanel';
import { Body, Eyebrow, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { addTouchpoint, setPreferredTextChannel } from '@/data/repository';
import { useContactPoints, usePerson, useSetting } from '@/hooks/use-dunbar-data';
import { useEmailComposer } from '@/hooks/use-email-composer';
import { useDisplayName } from '@/hooks/use-name-order';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { getOrCreateAnonId } from '@/lib/analytics';
import {
  type AttachmentAsset,
  describeAttachmentSizeWarning,
  prepareMediaAttachment,
  resolveAttachmentNaming,
  toSmsAttachments,
} from '@/lib/attachment';
import {
  isDesktopMessagesAttachAvailable,
  SMS_ATTACHMENTS_SUPPORTED,
  smsResultCountsAsSent,
  textAttachmentsSupported,
} from '@/lib/composer-result';
import { personalizeStarter } from '@/lib/conversation-starters';
import { sendDesktopMessage } from '@/lib/desktop-text';
import { emailOutcomeCountsAsSent } from '@/lib/email-client';
import { buildInviteUrl, inviteMessage } from '@/lib/invite';
import { defaultReachOutMessage } from '@/lib/reach-out-message';
import { firstParam } from '@/lib/share-intent';
import {
  DEFAULT_TEXT_CHANNEL_SETTING_KEY,
  openText,
  parseDefaultTextChannel,
  resolveTextChannelWithDefault,
  type TextChannel,
} from '@/lib/text-client';

/** The channels this single-recipient composer can send through. */
type ComposeChannel = 'text' | 'email';

/** The per-friend text targets, in segmented-toggle order (Messages default). */
const TEXT_CHANNEL_OPTIONS: { key: TextChannel; label: string }[] = [
  { key: 'messages', label: 'Messages' },
  { key: 'whatsapp', label: 'WhatsApp' },
];

/**
 * Single-contact in-app compose sheet — the individual mirror of the "Message
 * all" composer. Opened from a Text OR Email reach-out long-press (and the Today
 * card compose), it pre-fills the standard reach-out message (editable), offers
 * an inline conversation-starter chip and an Invite chip, and optionally
 * PRE-attaches a photo, video, or (iOS) audio file before handing off to the
 * native composer.
 *
 * Text sends through the iOS Messages sheet (via expo-sms, which can carry a
 * pre-attached photo the native sheet's disabled "+" can't). Email routes
 * through the user's chosen email app (`composeEmail`), preserving the shared
 * first-run email-client picker. This screen owns the send + touchpoint logging.
 */
export default function MessagePerson() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const displayName = useDisplayName();
  const {
    id,
    channel: channelParam,
    body: bodyParam,
    imageUri: imageUriParam,
  } = useLocalSearchParams<{
    id: string;
    channel?: string;
    body?: string;
    imageUri?: string;
  }>();
  const person = usePerson(id);
  // Extra contact points (numbers/emails off the person row). Used to resolve a
  // reachable email when the primary `person.email` is empty — e.g. a
  // social/Messenger import whose only address is a SECONDARY email.
  const contactPoints = useContactPoints(id);
  // Content shared into Dunbar via the iOS share sheet (see `/share`): the
  // text/url seeds the body and the image becomes the compose photo, exactly
  // mirroring the Message-all composer. Both are undefined when the sheet is
  // opened normally, so the existing behavior — an empty draft, no photo — is
  // unchanged.
  const sharedBody = firstParam(bodyParam);
  const sharedImageUri = firstParam(imageUriParam);
  // Routes email sends through the user's chosen email app (first-run picker
  // fires on the first send), with a system/mailto: fallback.
  const { composeEmail, picker: emailClientPicker } = useEmailComposer();

  // Default to text (matches the Today-card compose, which passes no channel).
  const requestedChannel: ComposeChannel = channelParam === 'email' ? 'email' : 'text';
  // The best reachable email: the primary (`person.email`) when set, otherwise
  // the first contact-point email — so the email fallback + composer target work
  // even when the address only lives in `contact_points`.
  const resolvedEmail = person?.email ?? contactPoints.find((cp) => cp.kind === 'email')?.value;
  // Email fallback: a text compose opened for a friend with no phone but a
  // known email (e.g. a social/Messenger import) resolves to email so the sheet
  // can't dead-end with a permanently disabled Send. Mirrors the reach-out
  // hook's fallback, and guards on `person` since it may not be loaded yet.
  const channel: ComposeChannel =
    requestedChannel === 'text' && person && !person.phone && resolvedEmail
      ? 'email'
      : requestedChannel;
  const isEmail = channel === 'email';

  // Starts empty unless content was shared in: the standard reach-out greeting
  // is otherwise shown only as a placeholder tip (see the message TextInput), so
  // a plain send carries exactly what the user typed rather than the boilerplate
  // greeting. A shared text/url seeds the body once at mount (kept editable).
  const [message, setMessage] = useState(() => sharedBody ?? '');
  const [subject, setSubject] = useState('');
  const [image, setImage] = useState<AttachmentAsset | null>(null);
  const [starterVisible, setStarterVisible] = useState(false);
  // Guards against double-taps while the availability probe / composer resolves.
  const [sending, setSending] = useState(false);
  // The global default messaging app (Settings ▸ Messaging app), read reactively
  // so a change there re-seeds the toggle live. `'ask'`/unset resolves to null,
  // which the composer treats as its own default of Messages (the segmented
  // toggle is the explicit choice here — there's no popup on this screen).
  const globalTextDefault = parseDefaultTextChannel(useSetting(DEFAULT_TEXT_CHANNEL_SETTING_KEY));
  // The per-friend text target for this send, seeded via the shared precedence
  // resolver (per-friend override wins, else the global default, else Messages);
  // switching it here also persists the new per-friend choice. Only meaningful
  // for the text channel — email ignores it.
  const [textChannel, setTextChannel] = useState<TextChannel>(
    () => resolveTextChannelWithDefault(person, globalTextDefault) ?? 'messages',
  );
  useEffect(() => {
    const resolved = resolveTextChannelWithDefault(person, globalTextDefault);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- re-seed the toggle when the friend's remembered channel or the global default changes externally
    if (resolved) setTextChannel(resolved);
    // `person` is read only for its phone/channel, already in the deps below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [person?.preferredTextChannel, person?.phone, globalTextDefault]);

  // Attach a shared image (iOS share sheet → `/share`) as the compose photo,
  // once on mount. Copy it into the persistent attachment dir so the native
  // composer can read it at send time, falling back to the raw uri if the copy
  // fails — exactly mirroring the shared attachment field's pick.
  const sharedImageLoaded = useRef(false);
  useEffect(() => {
    if (!sharedImageUri || sharedImageLoaded.current) return;
    sharedImageLoaded.current = true;
    const picked = { uri: sharedImageUri, kind: 'image' as const };
    void prepareMediaAttachment(picked)
      .then((prepared) => setImage({ ...prepared, displayName: null }))
      .catch(() => {
        const { mimeType, filename, kind } = resolveAttachmentNaming(picked);
        setImage({ uri: sharedImageUri, mimeType, filename, kind, displayName: null });
      });
  }, [sharedImageUri]);

  // Drop the referral-tagged invite link + blurb into the message, ready to
  // send (append if they've already typed something).
  const insertInvite = async () => {
    const ref = await getOrCreateAnonId();
    const invite = inviteMessage(buildInviteUrl(ref));
    setMessage((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${invite}` : invite));
  };

  // A picked starter becomes the message body (personalized to this person's
  // first name). The compose sheet is for a single recipient, so we resolve the
  // token up front rather than keeping it for per-recipient send like Message-all.
  const applyStarter = (template: string) => {
    setStarterVisible(false);
    if (person) setMessage(personalizeStarter(template, person.name));
  };

  // Switching the segmented toggle changes the send target AND persists it as
  // this friend's per-friend choice, so the detail-card action + a later reopen
  // agree with what was picked here.
  const switchTextChannel = (next: TextChannel) => {
    setTextChannel(next);
    if (person) void setPreferredTextChannel(person.id, next);
  };

  if (!person) {
    return (
      <Screen scroll={false}>
        <Grabber />
        <Body>Person not found.</Body>
      </Screen>
    );
  }

  // A real Send / launched hand-off logs the touchpoint (matching the reach-out
  // hook) and dismisses.
  const finishSent = () => {
    void addTouchpoint(person.id, channel);
    router.back();
  };

  const sendEmail = async () => {
    if (!resolvedEmail) return;
    // The chosen email app opens (Apple Mail via the composer, others via their
    // compose deep link). A launched deep link can't report a real send, so a
    // successful hand-off ('opened') counts as a reach-out. Attachments ride
    // along only on the Apple/system composer path.
    const result = await composeEmail({
      to: resolvedEmail,
      subject: subject.trim() || undefined,
      body: message,
      attachments: image ? [image.uri] : undefined,
    });
    // A dismissed first-run picker resolves null — leave the sheet open.
    if (!result) {
      setSending(false);
      return;
    }
    if (result.outcome === 'unavailable') {
      Alert.alert("Email isn't available here", 'Try this on a real device.');
      setSending(false);
      return;
    }
    if (emailOutcomeCountsAsSent(result.outcome)) finishSent();
    else setSending(false);
  };

  const sendText = async () => {
    if (!person.phone) return;
    // WhatsApp has no in-app compose sheet — hand off to its deep link with the
    // typed body prefilled (a launched hand-off counts as sent, mirroring the
    // reach-out path). A pre-attached photo, video, or audio file can't ride the
    // deep link, so it's dropped here; the message text still goes through (the
    // attachment field shows a caveat up front when WhatsApp is selected).
    if (textChannel === 'whatsapp') {
      const launched = await openText('whatsapp', person.phone, message);
      if (launched) finishSent();
      else {
        Alert.alert("WhatsApp isn't available here", 'Try this on a real device.');
        setSending(false);
      }
      return;
    }
    // Desktop (Expo web inside Electron): a TRUE background send through macOS
    // Messages via the shell's AppleScript bridge — the ONLY desktop text path
    // that can actually carry a photo/video (expo-sms is iOS-only, and the
    // `sms:` hand-off drops even the body). Gated on the shell reporting the
    // attachment-capable bridge, so an older desktop build (or standalone web)
    // falls through to the `sms:` hand-off below and never offers the attach
    // control in the first place. Failures are surfaced honestly — a send that
    // Messages didn't take is never reported as sent, and the file is never
    // silently dropped.
    if (isDesktopMessagesAttachAvailable()) {
      const res = await sendDesktopMessage(
        person.phone,
        message,
        image ? { uri: image.uri, filename: image.filename, mimeType: image.mimeType } : null,
      );
      if (res.ok) {
        finishSent();
        return;
      }
      if (res.needsAutomationPermission || res.code === 'denied') {
        Alert.alert(
          'Let Dunbar send through Messages',
          'macOS needs your permission for Dunbar to control Messages. Open System Settings ▸ Privacy & Security ▸ Automation, turn on Messages under Dunbar, then try Send again.',
        );
      } else {
        Alert.alert(
          "Couldn't send through Messages",
          image
            ? "Dunbar couldn't hand your message and attachment to macOS Messages. Please try again."
            : "Dunbar couldn't hand your message to macOS Messages. Please try again.",
        );
      }
      setSending(false);
      return;
    }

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

  // WhatsApp deep links carry no file and Android can't attach to texts, so the
  // Messages text leg is the only one that actually rides an SMS attachment.
  // This also suppresses the (now-irrelevant) MMS size warning + confirm when
  // WhatsApp is the chosen target.
  const isWhatsapp = !isEmail && textChannel === 'whatsapp';
  // The Messages text leg rides an attachment on iOS (expo-sms) OR on desktop
  // web (the macOS Messages bridge); WhatsApp deep links never carry a file.
  const attachmentsRideText = textAttachmentsSupported() && !isWhatsapp;
  // The desktop Messages bridge delivers the file through macOS Messages, so the
  // delivery note names that path accurately rather than the iOS Messages sheet.
  const isDesktopMessages = !isEmail && !isWhatsapp && isDesktopMessagesAttachAvailable();
  // The MMS size caveat for the Messages leg — also gates the send (below).
  const sizeWarning = describeAttachmentSizeWarning(image?.size, channel, attachmentsRideText);

  /**
   * Last chance to back out when the attachment is too big for MMS. Only
   * reachable on the Messages text leg with a large file (the warning is null
   * for email, WhatsApp, and small files), so the web build never hits
   * react-native-web's Alert stub.
   */
  const confirmLargeAttachment = (warning: string) =>
    new Promise<boolean>((resolve) => {
      Alert.alert('Large attachment', warning, [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Send anyway', onPress: () => resolve(true) },
      ]);
    });

  const send = async () => {
    if (sending) return;
    if (isEmail ? !resolvedEmail : !person.phone) return;
    if (sizeWarning && !(await confirmLargeAttachment(sizeWarning))) return;
    setSending(true);
    if (isEmail) await sendEmail();
    else await sendText();
  };

  // Mail attachments work on every platform; the text leg carries a file on iOS
  // (expo-sms) or on desktop web (the macOS Messages bridge). Offer the
  // attachment field whenever the active channel can actually deliver it — and
  // keep it hidden on a text leg that would only drop the file (Android,
  // standalone web, an older desktop build).
  const showPhoto = isEmail || textAttachmentsSupported();
  // When WhatsApp is the chosen target, replace the field's delivery note with
  // an honest "won't ride along" caveat rather than the misleading "each text
  // carries the …" line.
  const attachmentNoun =
    image?.kind === 'video' ? 'video' : image?.kind === 'audio' ? 'audio file' : 'photo';
  const whatsappCaveat =
    isWhatsapp && image
      ? `WhatsApp sends your message only — the ${attachmentNoun} won't ride along.`
      : undefined;
  const hasDetail = isEmail ? !!resolvedEmail : !!person.phone;
  const canSend = hasDetail && message.trim().length > 0 && !sending;

  const content = (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Grabber />

        <View style={styles.header}>
          <Avatar id={person.id} initials={person.initials} photoUri={person.photoUri} size={44} />
          <View style={styles.headerText}>
            <Eyebrow>{isEmail ? 'Email' : 'Message'}</Eyebrow>
            <Title style={styles.name} numberOfLines={1}>
              {displayName(person.name)}
            </Title>
          </View>
        </View>

        {!isEmail ? (
          <View style={styles.field}>
            <Eyebrow style={styles.label}>Send by</Eyebrow>
            <View style={styles.segments}>
              {TEXT_CHANNEL_OPTIONS.map((opt) => {
                const active = textChannel === opt.key;
                return (
                  <Pressable
                    key={opt.key}
                    onPress={() => switchTextChannel(opt.key)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={`Send by ${opt.label}`}
                    style={[styles.segment, active && styles.segmentActive]}>
                    <Body
                      numberOfLines={1}
                      style={[styles.segmentText, active && styles.segmentTextActive]}>
                      {opt.label}
                    </Body>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}

        <View style={styles.field}>
          <View style={styles.labelRow}>
            <Eyebrow style={styles.label}>{isEmail ? 'Email' : 'Message'}</Eyebrow>
            <View style={styles.chipRow}>
              <Pressable
                onPress={() => setStarterVisible(true)}
                accessibilityRole="button"
                accessibilityLabel="Pick a conversation starter"
                style={styles.chip}>
                <Body style={styles.chipText}>✦ Starter</Body>
              </Pressable>
              <Pressable
                onPress={insertInvite}
                accessibilityRole="button"
                accessibilityLabel="Insert an invite to Dunbar"
                style={styles.chip}>
                <Body style={styles.chipText}>＋ Invite</Body>
              </Pressable>
            </View>
          </View>
          <TextInput
            value={message}
            onChangeText={setMessage}
            placeholder={defaultReachOutMessage(person.name)}
            placeholderTextColor={c.faintest}
            multiline
            autoCapitalize="sentences"
            style={[styles.input, styles.messageInput]}
          />
        </View>

        {isEmail ? (
          <View style={styles.field}>
            <Eyebrow style={styles.label}>Subject</Eyebrow>
            <TextInput
              value={subject}
              onChangeText={setSubject}
              placeholder="Optional email subject"
              placeholderTextColor={c.faintest}
              style={styles.input}
            />
          </View>
        ) : null}

        {showPhoto ? (
          <AttachmentField
            value={image}
            onChange={setImage}
            mode={channel}
            smsAttachmentsSupported={attachmentsRideText}
            desktopMessages={isDesktopMessages}
            note={whatsappCaveat}
            style={styles.field}
          />
        ) : null}

        <Pressable
          onPress={send}
          disabled={!canSend}
          accessibilityRole="button"
          accessibilityLabel={isEmail ? 'Preview email' : 'Preview message'}
          accessibilityState={{ disabled: !canSend }}
          style={[styles.sendBtn, !canSend && styles.sendBtnDisabled]}>
          <Body style={styles.sendBtnText}>Preview</Body>
        </Pressable>
      </Screen>

      <ConversationStarterPicker
        visible={starterVisible}
        previewName={person.name}
        onSelect={applyStarter}
        onCancel={() => setStarterVisible(false)}
      />

      {emailClientPicker}
    </View>
  );

  // Desktop web: present as a right-hand side panel instead of a bottom sheet.
  if (Platform.OS === 'web') {
    return (
      <SidePanel visible onClose={() => router.back()} label="Message">
        {content}
      </SidePanel>
    );
  }

  return content;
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
    chipRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    chip: {
      paddingHorizontal: 11,
      paddingVertical: 5,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    chipText: {
      fontSize: 12,
      fontWeight: '600',
      color: c.accent,
    },
    segments: {
      flexDirection: 'row',
      gap: 6,
    },
    segment: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: 9,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    segmentActive: {
      backgroundColor: c.accent,
      borderColor: c.accent,
    },
    segmentText: {
      fontSize: 12.5,
      fontWeight: '600',
      color: c.muted,
    },
    segmentTextActive: {
      color: c.white,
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
