import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { Avatar } from '@/components/Avatar';
import { Body, Eyebrow, Muted, Title } from '@/components/Text';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { addTouchpoint, createOrRestoreManualPerson } from '@/data/repository';
import type { Person } from '@/data/types';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useDisplayName } from '@/hooks/use-name-order';
import { useColors, useThemedStyles } from '@/hooks/use-theme';
import { getThread, isMessagesThreadAvailable } from '@/lib/messages-bridge';
import {
  filterComposeContacts,
  looksLikePhoneQuery,
  numberIsKnown,
} from '@/lib/today-stream/compose-recipients';
import {
  resolveQuickReplySendPath,
  runQuickReplySend,
} from '@/lib/today-stream/quick-reply';
import { openDesktopTextComposer, sendDesktopMessage } from '@/lib/desktop-text';
import {
  getDefaultTextChannelSync,
  openText,
  resolveTextChannelWithDefault,
  type TextChannel,
  whatsappDigits,
} from '@/lib/text-client';
import { isWhatsappAutoSendAvailable, sendWhatsappAuto } from '@/lib/whatsapp-send';

/** A resolved compose recipient: an existing person, or a raw number not yet in the app. */
type Recipient = { kind: 'person'; person: Person } | { kind: 'number'; number: string };

/** Pencil-in-a-square — the universal "compose / new message" glyph (see the header button). */
export function ComposeGlyph({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M15.5 4.5 19.5 8.5 9 19H5v-4L15.5 4.5Z"
        stroke={color}
        strokeWidth={1.8}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <Path d="M13.6 6.4 17.6 10.4" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
    </Svg>
  );
}

/** The circular compose button that sits in the inbox header and opens {@link ComposeOverlay}. */
export function ComposeButton({ onPress }: { onPress: () => void }) {
  const styles = useThemedStyles(makeButtonStyles);
  const c = useColors();
  return (
    <Pressable
      testID="compose-button"
      accessibilityRole="button"
      accessibilityLabel="New message"
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}>
      <ComposeGlyph size={20} color={c.ink} />
    </Pressable>
  );
}

type Props = {
  onClose: () => void;
};

/**
 * PURE: the channel a compose send should DEFAULT to, given the recipient's phone
 * and (for an existing contact) their per-friend override, without the desktop
 * "last message medium" refinement (which is layered on asynchronously). Mirrors
 * {@link resolveTextChannelWithDefault} but collapses its "ask/unset" `null` to
 * Messages so a send always has a concrete channel; a phone-less recipient is
 * Messages-only.
 */
function initialComposeChannel(
  phone: string | undefined,
  preferredTextChannel: TextChannel | undefined,
): TextChannel {
  if (!phone) return 'messages';
  const resolved = resolveTextChannelWithDefault(
    { phone, preferredTextChannel },
    getDefaultTextChannelSync(),
  );
  return resolved ?? 'messages';
}

/**
 * "New message" compose window (launched from the inbox header's {@link ComposeButton}).
 * Mounted only while open (the parent conditionally renders it), so every open
 * starts from a clean slate with no reset bookkeeping.
 *
 * Flow:
 *  1. Search the app's people by name / email / phone, OR type a raw number that
 *     isn't in the app yet ("Message <number>").
 *  2. Channel DEFAULTS by precedence (see {@link resolveTextChannelWithDefault}): a
 *     per-friend override → the medium of their LAST message (read live from the
 *     desktop bridge) → the user's global default → Messages. Toggleable when the
 *     recipient has a phone (WhatsApp needs digits).
 *  3. Send reuses the exact Today quick-reply path ({@link runQuickReplySend}).
 *
 * A brand-new number: after the send launches, we create the contact (seeded with
 * the number as its name so the drawer is editable) and open their detail drawer
 * with the number populated, so the user can name/file them.
 */
export function ComposeOverlay({ onClose }: Props) {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const displayName = useDisplayName();
  const people = usePeople();

  const [query, setQuery] = useState('');
  const [recipient, setRecipient] = useState<Recipient | null>(null);
  const [channel, setChannel] = useState<TextChannel>('messages');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const matches = useMemo(
    () => (recipient ? [] : filterComposeContacts(people, query)),
    [people, query, recipient],
  );
  // Offer a raw-number recipient only when the query is phone-shaped and no exact
  // contact already owns that number (a match dropdown covers the known case).
  const rawNumberOffer = useMemo(() => {
    if (recipient || !looksLikePhoneQuery(query)) return null;
    return numberIsKnown(people, query) ? null : query.trim();
  }, [people, query, recipient]);

  // Recipient details → send viability + the resolved channel default.
  const recipientPhone =
    recipient?.kind === 'person'
      ? recipient.person.phone
      : recipient?.kind === 'number'
        ? recipient.number
        : undefined;
  const recipientHandle =
    recipient?.kind === 'person'
      ? (recipient.person.phone ?? recipient.person.email ?? '')
      : (recipientPhone ?? '');
  const waDigits = recipientPhone ? whatsappDigits(recipientPhone) : '';
  const messagesViable = recipientHandle.trim().length > 0;
  const whatsappViable = waDigits.length > 0;

  const sendPath = resolveQuickReplySendPath({
    resolvedChannel: channel,
    messagesViable,
    whatsappViable,
    whatsappAutoSendAvailable: isWhatsappAutoSendAvailable(),
  });
  const canSend = !!recipient && body.trim().length > 0 && !sending && sendPath !== 'none';

  const pickPerson = (person: Person) => {
    setRecipient({ kind: 'person', person });
    setQuery(displayName(person.name));
    setError(null);
    // DEFAULT the channel: per-friend override → global default → Messages…
    setChannel(initialComposeChannel(person.phone, person.preferredTextChannel));
    // …then (desktop, no override) REFINE to the medium of their LAST message, so
    // "reply on the app we last used" holds. A late resolve is fine: the overlay is
    // short-lived and this only nudges the default the user can still toggle.
    if (person.phone && !person.preferredTextChannel && isMessagesThreadAvailable()) {
      void getThread({ personId: person.id, limit: 1 }).then((res) => {
        if (!res.available || res.items.length === 0) return;
        const last = res.items[res.items.length - 1];
        setChannel(last.source === 'whatsapp' ? 'whatsapp' : 'messages');
      });
    }
  };
  const pickNumber = (number: string) => {
    setRecipient({ kind: 'number', number });
    setQuery(number);
    setError(null);
    // A brand-new number has no history → the user's global default (Messages when unset).
    setChannel(initialComposeChannel(number, undefined));
  };
  const clearRecipient = () => {
    setRecipient(null);
    setQuery('');
    setBody('');
    setChannel('messages');
    setError(null);
    setNote(null);
  };

  const handleSend = async () => {
    const text = body.trim();
    if (!recipient || !text || sending || sendPath === 'none') return;
    setSending(true);
    setError(null);
    setNote(null);
    try {
      const outcome = await runQuickReplySend(
        { path: sendPath, handle: recipientHandle.trim(), phone: recipientPhone ?? '', body: text },
        {
          sendWhatsappAuto,
          openWhatsAppPrefill: (p, b) => openText('whatsapp', p, b),
          sendMessage: sendDesktopMessage,
          openComposer: openDesktopTextComposer,
        },
      );
      if (outcome.status === 'error') {
        setError(outcome.message);
        return;
      }
      // A launch counts as sent (same convention as the row quick-reply).
      if (recipient.kind === 'person') {
        addTouchpoint(recipient.person.id, 'text');
        onClose();
        return;
      }
      // Brand-new number: create the contact (seeded with the number as an editable
      // name) and open their drawer with the number populated so the user can file it.
      const number = recipient.number.trim();
      const { id } = await createOrRestoreManualPerson({ name: number, phone: number });
      if (id) {
        addTouchpoint(id, 'text');
        onClose();
        router.push(`/person/${id}`);
      } else {
        onClose();
      }
    } catch {
      setError("Couldn't send. Try again.");
    } finally {
      setSending(false);
    }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close compose">
        {/* Stop backdrop taps from closing when they land on the card. */}
        <Pressable style={styles.card} onPress={() => {}} accessibilityLabel="New message">
          <View style={styles.headerRow}>
            <Title style={styles.title}>New message</Title>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Close"
              hitSlop={8}
              style={styles.closeBtn}>
              <Body style={styles.closeText}>Done</Body>
            </Pressable>
          </View>

          {/* To: field */}
          <View style={styles.field}>
            <Eyebrow style={styles.label}>To</Eyebrow>
            <View style={styles.toRow}>
              <TextInput
                testID="compose-to-input"
                value={query}
                onChangeText={(t) => {
                  setQuery(t);
                  if (recipient) setRecipient(null);
                }}
                placeholder="Name or phone number"
                placeholderTextColor={c.faintest}
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus
                style={styles.input}
              />
              {recipient ? (
                <Pressable
                  onPress={clearRecipient}
                  accessibilityRole="button"
                  accessibilityLabel="Clear recipient"
                  hitSlop={8}
                  style={styles.clearChip}>
                  <Body style={styles.clearChipText}>✕</Body>
                </Pressable>
              ) : null}
            </View>
          </View>

          {/* Suggestions / raw-number affordance (only before a recipient is chosen). */}
          {!recipient && (matches.length > 0 || rawNumberOffer) ? (
            <ScrollView style={styles.matchList} keyboardShouldPersistTaps="handled">
              {matches.map((p) => (
                <Pressable
                  key={p.id}
                  testID={`compose-match-${p.id}`}
                  onPress={() => pickPerson(p)}
                  style={({ pressed }) => [styles.matchRow, pressed && styles.rowPressed]}>
                  <Avatar id={p.id} initials={p.initials} photoUri={p.photoUri} size={32} />
                  <View style={styles.matchBody}>
                    <Body style={styles.matchName} numberOfLines={1}>
                      {displayName(p.name)}
                    </Body>
                    {p.phone || p.email ? (
                      <Muted style={styles.matchSub} numberOfLines={1}>
                        {p.phone ?? p.email}
                      </Muted>
                    ) : null}
                  </View>
                </Pressable>
              ))}
              {rawNumberOffer ? (
                <Pressable
                  testID="compose-raw-number"
                  onPress={() => pickNumber(rawNumberOffer)}
                  style={({ pressed }) => [styles.matchRow, pressed && styles.rowPressed]}>
                  <View style={styles.rawNumberIcon}>
                    <ComposeGlyph size={16} color={c.accent} />
                  </View>
                  <View style={styles.matchBody}>
                    <Body style={styles.matchName} numberOfLines={1}>
                      Message {rawNumberOffer}
                    </Body>
                    <Muted style={styles.matchSub} numberOfLines={1}>
                      Not in Dunbar yet — we&apos;ll add them after you send
                    </Muted>
                  </View>
                </Pressable>
              ) : null}
            </ScrollView>
          ) : null}

          {/* Channel + message (only once a recipient is chosen). */}
          {recipient ? (
            <>
              {whatsappViable ? (
                <View style={styles.channelRow}>
                  <ChannelPill
                    label="Messages"
                    active={channel === 'messages'}
                    onPress={() => setChannel('messages')}
                    styles={styles}
                  />
                  <ChannelPill
                    label="WhatsApp"
                    active={channel === 'whatsapp'}
                    onPress={() => setChannel('whatsapp')}
                    styles={styles}
                  />
                </View>
              ) : (
                <Muted style={styles.channelHint}>Sending via Messages</Muted>
              )}

              <TextInput
                testID="compose-body-input"
                value={body}
                onChangeText={(t) => {
                  setBody(t);
                  if (error) setError(null);
                }}
                placeholder="Message"
                placeholderTextColor={c.faintest}
                multiline
                style={[styles.input, styles.bodyInput]}
              />

              {error ? <Muted style={styles.error}>{error}</Muted> : null}
              {note ? <Muted style={styles.note}>{note}</Muted> : null}

              <Pressable
                testID="compose-send"
                onPress={handleSend}
                disabled={!canSend}
                accessibilityRole="button"
                accessibilityLabel="Send message"
                style={[styles.sendBtn, !canSend && styles.sendBtnDisabled]}>
                <Body style={styles.sendText}>{sending ? 'Sending…' : 'Send'}</Body>
              </Pressable>
            </>
          ) : null}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function ChannelPill({
  label,
  active,
  onPress,
  styles,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      accessibilityLabel={`Send via ${label}`}
      onPress={onPress}
      style={[styles.channelPill, active && styles.channelPillActive]}>
      <Body style={[styles.channelPillText, active && styles.channelPillTextActive]}>{label}</Body>
    </Pressable>
  );
}

const makeButtonStyles = (c: Palette) =>
  StyleSheet.create({
    button: {
      width: 40,
      height: 40,
      borderRadius: 20,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    buttonPressed: {
      backgroundColor: c.accentWash,
    },
  });

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.35)',
      alignItems: 'center',
      // Web: anchor the card near the top so the suggestion list (and, later, the
      // channel/message fields) FILL DOWNWARD — the header and "To" input keep a
      // fixed position instead of re-centering as the card grows. Native keeps the
      // bottom-sheet convention.
      justifyContent: Platform.OS === 'web' ? 'flex-start' : 'flex-end',
      paddingHorizontal: Platform.OS === 'web' ? Spacing.xl : 0,
      paddingTop: Platform.OS === 'web' ? 96 : 0,
      paddingBottom: Platform.OS === 'web' ? Spacing.xl : 0,
    },
    card: {
      width: '100%',
      maxWidth: 460,
      backgroundColor: c.bg,
      borderRadius: Platform.OS === 'web' ? Radius.lg : 0,
      borderTopLeftRadius: Radius.lg,
      borderTopRightRadius: Radius.lg,
      borderWidth: Platform.OS === 'web' ? 1 : 0,
      borderColor: c.borderStrong,
      padding: Spacing.xl,
      gap: Spacing.md,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    title: {
      fontSize: 18,
    },
    closeBtn: {
      paddingHorizontal: Spacing.sm,
      paddingVertical: 4,
    },
    closeText: {
      fontSize: 15,
      fontWeight: '700',
      color: c.accent,
    },
    field: {
      gap: 6,
    },
    label: {
      fontSize: 11,
    },
    toRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    input: {
      flex: 1,
      borderWidth: 1,
      borderColor: c.borderStrong,
      borderRadius: Radius.md,
      paddingHorizontal: 13,
      paddingVertical: 12,
      fontSize: 16,
      color: c.ink,
      backgroundColor: c.surface,
    },
    clearChip: {
      width: 32,
      height: 32,
      borderRadius: 16,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.borderStrong,
    },
    clearChipText: {
      fontSize: 13,
      color: c.inkSecondary,
    },
    matchList: {
      maxHeight: 220,
      borderWidth: 1,
      borderColor: c.borderStrong,
      borderRadius: Radius.md,
      backgroundColor: c.surface,
    },
    matchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    rowPressed: {
      backgroundColor: c.accentWash,
    },
    matchBody: {
      flex: 1,
      gap: 2,
    },
    matchName: {
      fontSize: 15,
      fontWeight: '600',
      color: c.ink,
    },
    matchSub: {
      fontSize: 12,
      color: c.inkSecondary,
    },
    rawNumberIcon: {
      width: 32,
      height: 32,
      borderRadius: 16,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.accentWash,
    },
    channelRow: {
      flexDirection: 'row',
      gap: Spacing.sm,
    },
    channelHint: {
      fontSize: 12,
      color: c.inkSecondary,
    },
    channelPill: {
      paddingHorizontal: Spacing.md,
      paddingVertical: 7,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    channelPillActive: {
      backgroundColor: c.accentWash,
      borderColor: c.accentSoft,
    },
    channelPillText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.inkSecondary,
    },
    channelPillTextActive: {
      color: c.accent,
    },
    bodyInput: {
      minHeight: 88,
      textAlignVertical: 'top',
    },
    error: {
      fontSize: 13,
      color: c.danger,
    },
    note: {
      fontSize: 13,
      color: c.inkSecondary,
    },
    sendBtn: {
      alignItems: 'center',
      paddingVertical: 14,
      borderRadius: Radius.sm,
      backgroundColor: c.accent,
    },
    sendBtnDisabled: {
      opacity: 0.45,
    },
    sendText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.white,
    },
  });
