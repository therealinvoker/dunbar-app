import { useLocalSearchParams, useRouter } from 'expo-router';
import * as SMS from 'expo-sms';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { AttachmentField } from '@/components/AttachmentField';
import { ConversationStarterPicker } from '@/components/ConversationStarterPicker';
import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { SidePanel } from '@/components/SidePanel';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import {
  type CircleKey,
  type Palette,
  Radius,
  Spacing,
} from '@/constants/theme';
import { addTouchpoint } from '@/data/repository';
import { bumpVersion } from '@/data/store';
import type { Person } from '@/data/types';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useGroupCircles } from '@/hooks/use-group-circles';
import { useSharedCircleRosters } from '@/hooks/use-shared-circle-rosters';
import { useEmailComposer } from '@/hooks/use-email-composer';
import { useDisplayName } from '@/hooks/use-name-order';
import { useCircles, useColors, useThemedStyles } from '@/hooks/use-theme';
import { emailOutcomeCountsAsSent } from '@/lib/email-client';
import { getOrCreateAnonId } from '@/lib/analytics';
import {
  type AttachmentAsset,
  describeAttachmentDelivery,
  describeAttachmentSizeWarning,
  prepareMediaAttachment,
  resolveAttachmentNaming,
  toSmsAttachments,
} from '@/lib/attachment';
import { SMS_ATTACHMENTS_SUPPORTED, smsResultCountsAsSent } from '@/lib/composer-result';
import {
  describeReach,
  dedupeRecipients,
  FIRST_NAME_TOKEN,
  personalize,
  resolveChannel,
  type SendMode,
  summarizeReach,
} from '@/lib/broadcast';
import { buildInviteUrl, inviteMessage } from '@/lib/invite';
import { buildPooledDisplayPerson, isPooledCardId } from '@/lib/shared-circles/pooled-display';
import { firstParam } from '@/lib/share-intent';

/** The three send modes, in segmented-control order. */
const MODE_OPTIONS: { key: SendMode; label: string }[] = [
  { key: 'text', label: 'Text' },
  { key: 'email', label: 'Email' },
  { key: 'both', label: 'Text + Email' },
];

/** Where the screen is in the broadcast lifecycle. */
type Phase = 'compose' | 'running' | 'done';

/** Tally of what actually happened once the cycle finishes. */
type RunResult = { textSent: number; emailSent: number; skipped: number; cancelled: boolean };

export default function MessageCircle() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const displayName = useDisplayName();
  const people = usePeople();

  const circles = useCircles();
  // Routes email sends through the user's chosen email app (first-run picker
  // fires on the first email in the run), with a system/mailto: fallback.
  const { composeEmail, picker: emailClientPicker } = useEmailComposer();
  const params = useLocalSearchParams<{
    circle?: string;
    group?: string;
    shared?: string;
    label?: string;
    body?: string;
    imageUri?: string;
  }>();
  // Content shared into Dunbar via the iOS share sheet (see `/share`): the
  // text/url seeds the body and the image becomes the compose photo. Both are
  // undefined when the composer is opened normally, so existing behavior — an
  // empty draft and no photo — is unchanged.
  const sharedBody = firstParam(params.body);
  const sharedImageUri = firstParam(params.imageUri);
  // GROUP-circle broadcast: when opened from a Where-created group column's
  // "Message all", the `group` param carries the group id. Its members live in
  // the group-membership table (not `people.circle`), so resolve them via
  // `useGroupCircles` and use the group's name as the header label. Only enabled
  // when a group id is present (otherwise this stays an inert empty result).
  const groupKey = firstParam(params.group);
  const groupColumns = useGroupCircles(people, !!groupKey);
  const group = groupKey ? groupColumns.find((g) => g.key === groupKey) : undefined;
  // SHARED-circle broadcast: when opened from a shared circle's "Message all",
  // the `shared` param carries the shared-circle id and `label` its display name.
  // Its recipients are the POOLED roster (every member's live contributions —
  // yours AND peers'), not local `people`, so resolve them via the same
  // db-guarded roster hook the board uses. Inert (empty map, no async) when no
  // shared id is present or there's no database.
  const sharedKey = firstParam(params.shared);
  const sharedLabel = firstParam(params.label);
  const sharedRosters = useSharedCircleRosters(sharedKey ? [sharedKey] : []);
  // Fall back to the unsorted Network group if an unknown key ever arrives.
  const circleKey: CircleKey = circles.some((cir) => cir.key === params.circle)
    ? (params.circle as CircleKey)
    : 'network';
  const circleMeta = circles.find((cir) => cir.key === circleKey) ?? { label: 'Network' };
  const meta = sharedKey
    ? { label: sharedLabel ?? 'Shared circle' }
    : groupKey
      ? { label: group?.label ?? 'Group' }
      : circleMeta;

  // Ad-hoc recipients built from a shared circle's pooled contributions: each
  // carries a name + phone/email (no local `Person`), turned into a synthetic
  // read-only Person so it flows through the SAME send loop as a real member.
  // De-duped so a contact two members both contributed is messaged once; a
  // no-handle contribution is kept and simply falls into the "skipped" tally.
  const sharedMembers = useMemo(() => {
    if (!sharedKey) return [];
    const roster = sharedRosters[sharedKey] ?? [];
    return dedupeRecipients(
      roster.map((contribution) => buildPooledDisplayPerson(contribution, circleKey)),
    );
  }, [sharedKey, sharedRosters, circleKey]);

  // Members of just this circle/group/shared pool (hidden people are already
  // filtered by usePeople; group members are resolved against the same people
  // array). When a group or shared circle is requested we NEVER fall back to a
  // closeness bucket — an unresolved id simply yields an empty roster, not the
  // Network default.
  const members = useMemo(
    () =>
      sharedKey
        ? sharedMembers
        : groupKey
          ? (group?.members ?? [])
          : people.filter((p) => p.circle === circleKey),
    [sharedKey, sharedMembers, groupKey, group, people, circleKey],
  );

  const [mode, setMode] = useState<SendMode>('text');
  // Seed the body from a shared text/url once at mount (kept editable after).
  const [message, setMessage] = useState(() => sharedBody ?? '');
  const [subject, setSubject] = useState('');
  const [media, setMedia] = useState<AttachmentAsset | null>(null);
  const [starterVisible, setStarterVisible] = useState(false);

  const [phase, setPhase] = useState<Phase>('compose');
  const [progress, setProgress] = useState(0);
  const [currentPerson, setCurrentPerson] = useState<Person | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  // A ref (not state) so the running loop reads the latest cancel intent
  // synchronously between members without waiting for a re-render.
  const cancelRef = useRef(false);

  // Attach a shared image (iOS share sheet → `/share`) as the compose
  // attachment, once on mount. Copy it into the persistent attachment dir so
  // the native composer can read it on every member of the run, falling back to
  // the raw uri if the copy fails — exactly mirroring the shared field's pick.
  const sharedImageLoaded = useRef(false);
  useEffect(() => {
    if (!sharedImageUri || sharedImageLoaded.current) return;
    sharedImageLoaded.current = true;
    const picked = { uri: sharedImageUri, kind: 'image' as const };
    void prepareMediaAttachment(picked)
      .then((prepared) => setMedia({ ...prepared, displayName: null }))
      .catch(() => {
        const { mimeType, filename, kind } = resolveAttachmentNaming(picked);
        setMedia({ uri: sharedImageUri, mimeType, filename, kind, displayName: null });
      });
  }, [sharedImageUri]);

  const showSubject = mode !== 'text';
  const summary = useMemo(() => summarizeReach(members, mode), [members, mode]);
  const canStart = message.trim().length > 0 && summary.reachable > 0 && phase === 'compose';

  // What actually happens to the attachment on this mode (and whether it's too
  // big for the text leg). Both are pure over `mode` + the picked file, so the
  // note the user reads is the same rule the send loop applies.
  const deliveryNote = describeAttachmentDelivery(mode, media?.kind, SMS_ATTACHMENTS_SUPPORTED);
  const sizeWarning = describeAttachmentSizeWarning(media?.size, mode, SMS_ATTACHMENTS_SUPPORTED);
  // The one case where the attachment changes who receives WHAT, so it earns a
  // line in the footer tally next to the reach summary rather than only sitting
  // under the attachment.
  const attachmentDroppedOnText = !!media && mode !== 'email' && !SMS_ATTACHMENTS_SUPPORTED;

  const insertFirstName = () => {
    // Append the literal token; personalize() swaps every occurrence per member.
    setMessage((m) => (m.length === 0 || m.endsWith(' ') ? m : `${m} `) + FIRST_NAME_TOKEN);
  };

  // A picked starter becomes the message body. The RAW template is kept (its
  // `{firstname}` token intact) so each member is personalized at send time via
  // personalize(), exactly like a hand-typed token. Appends when the user has
  // already started typing rather than clobbering their draft.
  const applyStarter = (template: string) => {
    setStarterVisible(false);
    setMessage((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${template}` : template));
  };

  // Append the referral-tagged invite link + blurb (shared across every member;
  // personalize() leaves it untouched since it has no {firstname} token).
  const insertInvite = async () => {
    const ref = await getOrCreateAnonId();
    const invite = inviteMessage(buildInviteUrl(ref));
    setMessage((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${invite}` : invite));
  };

  /**
   * Last chance to back out of a run whose attachment is too big for MMS. Only
   * reachable on a platform that actually attaches to texts (the warning is
   * null otherwise), so the web build never hits react-native-web's Alert stub.
   */
  const confirmLargeAttachment = (warning: string) =>
    new Promise<boolean>((resolve) => {
      Alert.alert('Large attachment', warning, [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Send anyway', onPress: () => resolve(true) },
      ]);
    });

  const start = async () => {
    if (!canStart) return;
    if (sizeWarning && !(await confirmLargeAttachment(sizeWarning))) return;
    cancelRef.current = false;
    setResult(null);
    setPhase('running');

    // Probe the SMS composer once up front; on the Simulator it's false and
    // every text is treated as skipped rather than silently logged. Email
    // availability is handled per-send by the chosen-client helper.
    const smsAvailable = await SMS.isAvailableAsync().catch(() => false);

    let textSent = 0;
    let emailSent = 0;
    let skipped = 0;

    for (let i = 0; i < members.length; i += 1) {
      if (cancelRef.current) break;
      const person = members[i];
      setProgress(i + 1);
      setCurrentPerson(person);

      const channel = resolveChannel(person, mode);
      if (!channel) {
        skipped += 1;
        continue;
      }

      const body = personalize(message, person.name);

      if (channel === 'text') {
        if (!smsAvailable || !person.phone) {
          skipped += 1;
          continue;
        }
        const { result: smsResult } = await SMS.sendSMSAsync(
          [person.phone],
          body,
          // SMS attachments are iOS-only (see composer-result.ts), where the
          // Messages composer takes photos AND videos by mime type; the same
          // file still rides along on the mail branch below on both platforms.
          SMS_ATTACHMENTS_SUPPORTED ? toSmsAttachments(media) : undefined,
        ).catch(() => ({ result: 'error' as const }));
        // iOS: only a real Send logs; Android: the composer can't report an
        // outcome, so returning from it is presumed sent (see composer-result.ts).
        if (smsResultCountsAsSent(smsResult)) {
          // Pooled shared-circle recipients are ad-hoc (a synthetic id, often a
          // peer's contact with no local person) — there's nothing local to log
          // a touchpoint against, so only real members record one.
          if (!isPooledCardId(person.id)) await addTouchpoint(person.id, 'text');
          textSent += 1;
        }
      } else {
        if (!person.email) {
          skipped += 1;
          continue;
        }
        // The chosen email app opens per person (Apple Mail via the composer,
        // others via their compose deep link). A launched deep link can't report
        // a real send, so a successful hand-off ('opened') counts as a reach-out
        // — the same bias the SMS branch applies. Attachments ride along only on
        // the Apple/system composer path (deep links can't carry them).
        const result = await composeEmail({
          to: person.email,
          subject: subject.trim() || undefined,
          body,
          attachments: media ? [media.uri] : undefined,
        });
        if (result && emailOutcomeCountsAsSent(result.outcome)) {
          // See the SMS branch: skip the touchpoint for ad-hoc pooled recipients.
          if (!isPooledCardId(person.id)) await addTouchpoint(person.id, 'email');
          emailSent += 1;
        } else if (!result || result.outcome === 'unavailable') {
          skipped += 1;
        }
      }
    }

    // Nudge every reactive screen so rhythm / last-contact reflect the new
    // touchpoints immediately (addTouchpoint also fires the DB listener, but a
    // manual bump guarantees a refresh even if none landed).
    bumpVersion();
    setResult({ textSent, emailSent, skipped, cancelled: cancelRef.current });
    setPhase('done');
  };

  const cancel = () => {
    // Stops the loop before the next member; the composer already open for the
    // current person still resolves normally.
    cancelRef.current = true;
  };

  const content = (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Grabber />

        <Eyebrow>Message all</Eyebrow>
        <Display style={styles.headline}>
          Message <DisplayEm>{meta.label}</DisplayEm>.
        </Display>
        <Muted style={styles.subhead}>
          {members.length} {members.length === 1 ? 'person' : 'people'} · one message at a time, each
          personalized. A messenger tab opens a per person message and you tap send.
        </Muted>

        {phase === 'compose' ? (
          <>
            <View style={styles.field}>
              <Eyebrow style={styles.label}>Send by</Eyebrow>
              <View style={styles.segments}>
                {MODE_OPTIONS.map((opt) => {
                  const active = mode === opt.key;
                  return (
                    <Pressable
                      key={opt.key}
                      onPress={() => setMode(opt.key)}
                      accessibilityRole="button"
                      accessibilityLabel={`Send by ${opt.label}`}
                      accessibilityState={{ selected: active }}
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

            <View style={styles.field}>
              <View style={styles.labelRow}>
                <Eyebrow style={styles.label}>Message</Eyebrow>
                <View style={styles.chipRow}>
                  <Pressable
                    onPress={() => setStarterVisible(true)}
                    accessibilityRole="button"
                    accessibilityLabel="Pick a conversation starter"
                    style={styles.chip}>
                    <Body style={styles.chipText}>✦ Starter</Body>
                  </Pressable>
                  <Pressable
                    onPress={insertFirstName}
                    accessibilityRole="button"
                    accessibilityLabel="Insert first name token"
                    style={styles.chip}>
                    <Body style={styles.chipText}>Insert {FIRST_NAME_TOKEN}</Body>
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
                placeholder="Hi {firstname}, thinking of you…"
                placeholderTextColor={c.faintest}
                multiline
                autoCapitalize="sentences"
                style={[styles.input, styles.messageInput]}
              />
              <Muted style={styles.hint}>
                {FIRST_NAME_TOKEN} is replaced with each person&apos;s first name.
              </Muted>
            </View>

            {showSubject ? (
              <View style={styles.field}>
                <Eyebrow style={styles.label}>Subject (email)</Eyebrow>
                <TextInput
                  value={subject}
                  onChangeText={setSubject}
                  placeholder="Optional email subject"
                  placeholderTextColor={c.faintest}
                  style={styles.input}
                />
              </View>
            ) : null}

            <AttachmentField value={media} onChange={setMedia} mode={mode} />

            <View style={styles.summaryCard}>
              <Muted style={styles.summaryText}>{describeReach(summary, mode)}</Muted>
              {attachmentDroppedOnText ? (
                <Muted style={styles.summaryText}>{deliveryNote}</Muted>
              ) : null}
            </View>

            <Pressable
              onPress={start}
              disabled={!canStart}
              accessibilityRole="button"
              accessibilityLabel="Preview messages"
              accessibilityState={{ disabled: !canStart }}
              style={[styles.startBtn, !canStart && styles.startBtnDisabled]}>
              <Body style={styles.startBtnText}>Preview</Body>
            </Pressable>
          </>
        ) : phase === 'running' ? (
          <View style={styles.runningCard}>
            <ActivityIndicator color={c.accent} />
            <Title style={styles.runningCount}>
              {progress} of {members.length}
            </Title>
            <Muted style={styles.runningName}>
              {currentPerson ? displayName(currentPerson.name) : ''}
            </Muted>
            <Pressable onPress={cancel} accessibilityRole="button" style={styles.cancelBtn}>
              <Body style={styles.cancelBtnText}>Cancel</Body>
            </Pressable>
          </View>
        ) : result ? (
          <>
            <View style={styles.summaryCard}>
              <Title style={styles.doneTitle}>
                {result.cancelled ? 'Stopped early' : 'All done'}
              </Title>
              <Muted style={styles.summaryText}>
                {result.textSent > 0 ? `${result.textSent} texted` : null}
                {result.textSent > 0 && result.emailSent > 0 ? ' · ' : ''}
                {result.emailSent > 0 ? `${result.emailSent} emailed` : null}
                {result.textSent === 0 && result.emailSent === 0 ? 'Nothing sent' : ''}
                {result.skipped > 0 ? ` · ${result.skipped} skipped` : ''}
              </Muted>
            </View>
            <Pressable
              onPress={() => router.back()}
              accessibilityRole="button"
              style={styles.startBtn}>
              <Body style={styles.startBtnText}>Done</Body>
            </Pressable>
          </>
        ) : null}
      </Screen>

      <ConversationStarterPicker
        visible={starterVisible}
        onSelect={applyStarter}
        onCancel={() => setStarterVisible(false)}
      />

      {emailClientPicker}
    </View>
  );

  // Desktop web: present as a right-hand side panel instead of a bottom sheet.
  if (Platform.OS === 'web') {
    return (
      <SidePanel visible onClose={() => router.back()} label="Message all">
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
    headline: {
      marginTop: 4,
    },
    subhead: {
      marginTop: 10,
      marginBottom: Spacing.lg,
    },
    field: {
      gap: 8,
      marginTop: Spacing.lg,
    },
    label: {
      fontSize: 11,
    },
    labelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    chipRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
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
    hint: {
      fontSize: 12,
      color: c.faint,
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
    summaryCard: {
      marginTop: Spacing.xl,
      padding: 14,
      borderRadius: Radius.md,
      backgroundColor: c.surfaceAlt,
      gap: 6,
    },
    summaryText: {
      fontSize: 13.5,
      lineHeight: 20,
    },
    startBtn: {
      alignItems: 'center',
      marginTop: Spacing.lg,
      paddingVertical: 14,
      borderRadius: Radius.sm,
      backgroundColor: c.accent,
    },
    startBtnDisabled: {
      opacity: 0.45,
    },
    startBtnText: {
      fontSize: 14,
      fontWeight: '700',
      color: c.white,
    },
    runningCard: {
      marginTop: Spacing.xxl,
      alignItems: 'center',
      gap: Spacing.md,
      padding: Spacing.xl,
    },
    runningCount: {
      fontSize: 20,
    },
    runningName: {
      fontSize: 15,
      color: c.inkSecondary,
    },
    cancelBtn: {
      marginTop: Spacing.md,
      paddingVertical: 11,
      paddingHorizontal: 28,
      borderRadius: Radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    cancelBtnText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.ink,
    },
    doneTitle: {
      fontSize: 16,
    },
  });
