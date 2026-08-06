import { useLocalSearchParams, useRouter } from 'expo-router';
import * as SMS from 'expo-sms';
import { useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { Grabber } from '@/components/Grabber';
import { Screen } from '@/components/Screen';
import { SidePanel } from '@/components/SidePanel';
import { Body, Display, DisplayEm, Eyebrow, Muted, Title } from '@/components/Text';
import { TextClientPicker } from '@/components/TextClientPicker';
import { type Palette, Radius, Spacing } from '@/constants/theme';
import { createInfoRequest, markInfoRequestSent, setPreferredTextChannel } from '@/data/repository';
import type { InfoField, Person } from '@/data/types';
import { usePeople } from '@/hooks/use-dunbar-data';
import { useEmailComposer } from '@/hooks/use-email-composer';
import { useDisplayName } from '@/hooks/use-name-order';
import { useCircles, useColors, useThemedStyles } from '@/hooks/use-theme';
import { useUserDisplayName } from '@/hooks/use-user-display-name';
import { getOrCreateAnonId } from '@/lib/analytics';
import { emailOutcomeCountsAsSent } from '@/lib/email-client';
import {
  describeReach,
  firstNameOf,
  personalize,
  resolveChannel,
  type SendMode,
  summarizeReach,
} from '@/lib/broadcast';
import { smsResultCountsAsSent } from '@/lib/composer-result';
import { isDesktopShell } from '@/lib/desktop-shell';
import { openDesktopTextComposer, sendDesktopMessage } from '@/lib/desktop-text';
import {
  buildFriendUpdateUrl,
  buildInfoRequestMessage,
  FIELD_CHIP_LABELS,
  generateFriendUpdateToken,
  INFO_FIELD_ORDER,
  INFO_REQUEST_TTL_MS,
  infoRequestSubject,
  isMissingAnyField,
  parseLockParam,
  parsePresetFields,
} from '@/lib/info-request';
import { mintInfoRequest } from '@/lib/info-request-sync';
import {
  type DefaultTextChannel,
  getDefaultTextChannelSync,
  openText,
  resolveTextChannelWithDefault,
  type TextChannel,
} from '@/lib/text-client';

/**
 * The handle Dunbar TEXTS a friend on: their phone when present, else their email.
 * macOS/iOS Messages accepts an email address as a participant (iMessage), so a
 * phone-less friend can still be reached through Messages via their email.
 * `undefined` → nothing to text on.
 */
function textHandleOf(p: { phone?: string; email?: string }): string | undefined {
  return p.phone || p.email;
}

/**
 * Sentinel circle selection meaning "everyone" (all circles). Deliberately NOT a
 * real `CircleKey` — when it's active the member pool is all people rather than a
 * single circle. Hidden people are already excluded upstream by `usePeople`.
 */
const ALL_CIRCLES_KEY = 'all';

/** The fields the assistant can ask a friend to share, in chip order. */
const FIELD_OPTIONS: InfoField[] = INFO_FIELD_ORDER;

/** Default fields pre-selected when no focused entry point supplies its own. */
const DEFAULT_FIELDS: InfoField[] = ['mailing_address', 'birthday'];

/** Where the screen is in the send lifecycle. */
type Phase = 'compose' | 'running' | 'done';

/** Tally of what actually happened once the run finishes. */
type RunResult = { sent: number; skipped: number; cancelled: boolean; textCopied: boolean };

export default function RequestInfo() {
  const styles = useThemedStyles(makeStyles);
  const c = useColors();
  const router = useRouter();
  const displayName = useDisplayName();
  const people = usePeople();
  const circles = useCircles();
  const { name: userName, setName: setUserName } = useUserDisplayName();
  // Routes each info-request email through the user's chosen email app (first-run
  // picker fires on the first email in the run), with a system/mailto: fallback.
  const { composeEmail, picker: emailClientPicker } = useEmailComposer();

  // Optional route params (expo-router) select the mode:
  //  - `personId`     → single-contact mode: the pool is exactly that person,
  //                     and the circle picker is hidden.
  //  - `presetFields` → those fields start pre-selected. On its own the FULL
  //                     field picker stays editable (seed-but-editable); paired
  //                     with a truthy `lockFields` it collapses to a read-only
  //                     "Requesting" summary locked to exactly those fields.
  // No params → the default circle-scoped Assistant (Settings entry point).
  const params = useLocalSearchParams<{
    personId?: string;
    presetFields?: string;
    lockFields?: string;
    seededMissing?: string;
  }>();
  const personId = typeof params.personId === 'string' ? params.personId : undefined;
  const presetFields = useMemo(() => parsePresetFields(params.presetFields), [params.presetFields]);
  const singleMode = personId !== undefined;
  // The preset fields were seeded from what we're MISSING (drives the eyebrow).
  const seededFromMissing = parseLockParam(params.seededMissing);
  // `locked` is the old collapse-to-read-only behavior: only when preset fields
  // are supplied AND the caller asked to lock them. Preset fields without a lock
  // seed the selection but leave the full picker editable.
  const locked = presetFields.length > 0 && parseLockParam(params.lockFields);

  // A real `CircleKey`, or the `ALL_CIRCLES_KEY` sentinel for "everyone".
  // Default to "All" so a fresh bulk request targets everyone rather than the
  // first circle in the list.
  const [circleKey, setCircleKey] = useState<string>(ALL_CIRCLES_KEY);
  const [fields, setFields] = useState<InfoField[]>(() =>
    presetFields.length > 0 ? presetFields : DEFAULT_FIELDS,
  );
  // Default to Text everywhere. In single-contact mode the Text channel covers a
  // phone OR an email-only friend (Messages accepts an email participant), so it's
  // always a valid default when the friend is reachable at all.
  const [medium, setMedium] = useState<SendMode>('text');
  const [nameDraft, setNameDraft] = useState('');
  // The editable preview text (single-contact mode). `null` means "follow the
  // freshly-composed default"; once the user types we hold their exact edit and
  // send THAT verbatim. See `previewValue` below.
  const [bodyDraft, setBodyDraft] = useState<string | null>(null);

  // The single contact in `personId` mode (looked up in the live people list).
  const singlePerson = useMemo(
    () => (singleMode ? people.find((p) => p.id === personId) : undefined),
    [singleMode, people, personId],
  );

  const [phase, setPhase] = useState<Phase>('compose');
  const [progress, setProgress] = useState(0);
  const [currentPerson, setCurrentPerson] = useState<Person | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  // A ref (not state) so the running loop reads the latest cancel intent
  // synchronously between members without waiting for a re-render.
  const cancelRef = useRef(false);
  // Per-compose-session token cache, keyed by person id. The token is MINTED
  // (backend + local "Waiting on…" row) the first time a person's link is
  // previewed, so a copied-but-never-sent link resolves immediately. Re-previews
  // (or a later confirmed send) reuse the same token — we never mint a fresh
  // token per keystroke/re-open, avoiding orphaned/duplicate rows. Abandoned
  // previews are swept by the existing 60-day TTL + purge.
  const mintedRef = useRef<Map<string, { token: string; expiresAt: number }>>(new Map());
  // A single, stable friend-update token minted once at mount, so the editable
  // preview can show the REAL link BEFORE any DB/backend write. The single-contact
  // send loop's `ensureMinted` consumes this same token, so the previewed link is
  // exactly the one that gets minted + sent (no drift between what the user reads
  // and what resolves). Generated in the `useState` initializer (once) so it never
  // regenerates across renders and stays pure to the render pass.
  const [previewToken] = useState<{ token: string; expiresAt: number }>(() => ({
    token: generateFriendUpdateToken(),
    expiresAt: Date.now() + INFO_REQUEST_TTL_MS,
  }));

  // The friend the "Text via …" chooser is currently open for (null = closed).
  // Mirrors `useReachOut`'s picker: single-contact previews open it once when the
  // friend has no remembered channel, then remember the pick on that friend.
  const [textPickerPerson, setTextPickerPerson] = useState<Person | null>(null);
  // Resolver for the promise the running loop parks on while the chooser is open,
  // so the async send loop can `await` the user's pick (or cancel) inline.
  const textPickerResolve = useRef<((channel: TextChannel | null) => void) | null>(null);

  // Resolve which text app to open for a friend, reusing the canonical
  // reach-out logic: a remembered `preferredTextChannel` wins outright. In
  // single-contact mode (the primary Preview case) an unset channel opens the
  // one-time chooser and we AWAIT the pick, persisting it like `useReachOut`
  // does. A cancelled chooser resolves to `null` so the caller skips the person
  // WITHOUT minting. Bulk/circle runs never interrupt with a per-person modal —
  // they fall back to the remembered channel or default to Messages.
  const resolveTextChannel = async (person: Person): Promise<TextChannel | null> => {
    // Per-friend override wins, then the global default (Settings ▸ Messaging
    // app), read synchronously so a multi-member run can't go stale. A phone-less
    // (email-only) friend resolves to Messages inside the resolver — WhatsApp
    // keys chats on a number — so the WhatsApp sub-option / chooser is skipped.
    const resolved = resolveTextChannelWithDefault(person, getDefaultTextChannelSync());
    if (resolved) return resolved;
    // Resolver returned null → the global default is 'ask'/unset. Bulk/circle
    // runs never interrupt with a per-person modal — default them to Messages;
    // single-contact previews open the one-time chooser and AWAIT the pick,
    // persisting it like `useReachOut`. A cancelled chooser resolves to null so
    // the caller skips the person WITHOUT minting.
    if (!singleMode) return 'messages';
    const picked = await new Promise<TextChannel | null>((resolve) => {
      textPickerResolve.current = resolve;
      setTextPickerPerson(person);
    });
    if (picked) await setPreferredTextChannel(person.id, picked);
    return picked;
  };

  const handleTextChannelPick = (channel: DefaultTextChannel) => {
    setTextPickerPerson(null);
    const resolve = textPickerResolve.current;
    textPickerResolve.current = null;
    // The per-friend chooser never offers "Ask me" (global-default only); treat
    // any such value as a cancel so the run skips the person WITHOUT minting.
    resolve?.(channel === 'ask' ? null : channel);
  };

  const handleTextPickerCancel = () => {
    setTextPickerPerson(null);
    const resolve = textPickerResolve.current;
    textPickerResolve.current = null;
    resolve?.(null);
  };

  // Everyone in scope: just the one contact in single mode; otherwise all people
  // for the "All" sentinel, else the chosen circle.
  const scopeMembers = useMemo(
    () =>
      singleMode
        ? people.filter((p) => p.id === personId)
        : circleKey === ALL_CIRCLES_KEY
          ? people
          : people.filter((p) => p.circle === circleKey),
    [singleMode, people, personId, circleKey],
  );
  // The candidate pool. Circle-scoped runs keep only friends MISSING at least
  // one requested field, so a bulk send never asks for info we already have.
  // Single-contact mode is different: the user explicitly opened the assistant
  // for one person, so previewing the request is always allowed — we keep them
  // in the pool even when we already have every requested field, so the Preview
  // button stays pressable and the composer opens. The reach summary + send loop
  // both run over this pool, so the count can never disagree with what sends.
  const members = useMemo(
    () =>
      singleMode ? scopeMembers : scopeMembers.filter((p) => isMissingAnyField(p, fields)),
    [singleMode, scopeMembers, fields],
  );
  const summary = useMemo(() => summarizeReach(members, medium), [members, medium]);

  // The "Send by" channels offered for THIS request. Circle/bulk mode always
  // offers both Text and Email (the pool spans friends with different contact
  // info). Single-contact mode is tailored to the one friend: Text shows only
  // when we can text them (a phone, OR an email we can use as a Messages handle),
  // and Email shows only when they have an email. A friend with neither offers
  // nothing to send by (the send button stays disabled).
  const mediumOptions = useMemo<{ key: SendMode; label: string }[]>(() => {
    if (!singleMode) {
      return [
        { key: 'text', label: 'Text' },
        { key: 'email', label: 'Email' },
      ];
    }
    if (!singlePerson) return [];
    const opts: { key: SendMode; label: string }[] = [];
    if (textHandleOf(singlePerson)) opts.push({ key: 'text', label: 'Text' });
    if (singlePerson.email) opts.push({ key: 'email', label: 'Email' });
    return opts;
  }, [singleMode, singlePerson]);

  // Single-contact reachability: Text needs a phone OR an email (Messages
  // handle); Email needs an email. Bulk mode keeps the phone-gated broadcast
  // reach so the live "X will get a text" count matches what actually sends.
  const reachableOk = singleMode
    ? singlePerson
      ? medium === 'email'
        ? !!singlePerson.email
        : !!textHandleOf(singlePerson)
      : false
    : summary.reachable > 0;

  // Single-contact mode: compose the exact message the send will use — the real
  // (stable-linked) copy the user reviews and can edit. Recomputes as the
  // requested fields / user name change so an unedited preview always mirrors the
  // current selection. Bulk/circle mode has one message per friend, so it has no
  // single editable preview.
  const defaultPreviewBody = useMemo(() => {
    if (!singleMode || !singlePerson) return '';
    const orderedFields = FIELD_OPTIONS.filter((f) => fields.includes(f));
    if (orderedFields.length === 0) return '';
    return personalize(
      buildInfoRequestMessage({
        userName,
        fields: orderedFields,
        link: buildFriendUpdateUrl(previewToken.token),
      }),
      singlePerson.name,
    );
  }, [singleMode, singlePerson, fields, userName, previewToken]);

  // The editable preview value: the user's edits win once they type; until then
  // it tracks the freshly-composed default. Whatever this holds is exactly what
  // gets sent / handed off for the single contact.
  const previewValue = bodyDraft ?? defaultPreviewBody;

  const hasName = userName.trim().length > 0;
  const canStart =
    hasName &&
    fields.length > 0 &&
    reachableOk &&
    phase === 'compose' &&
    (!singleMode || previewValue.trim().length > 0);

  const toggleField = (field: InfoField) => {
    setFields((prev) =>
      prev.includes(field) ? prev.filter((f) => f !== field) : [...prev, field],
    );
  };

  const saveName = () => {
    const trimmed = nameDraft.trim();
    if (trimmed) setUserName(trimmed);
  };

  const start = async () => {
    if (!canStart) return;
    cancelRef.current = false;
    setResult(null);
    setPhase('running');

    // On the Electron desktop shell `expo-sms` is unavailable, so the text
    // channel routes through macOS Messages instead (clipboard + open the
    // conversation — see `openDesktopTextComposer`). Native keeps `expo-sms`.
    const desktop = isDesktopShell();
    // Probe the SMS composer once up front (native only); on the Simulator it's
    // false and every text is treated as skipped rather than silently recorded.
    // Email availability is handled per-send by the chosen-client helper.
    const smsAvailable = desktop ? false : await SMS.isAvailableAsync().catch(() => false);
    const ownerRef = await getOrCreateAnonId().catch(() => '');

    // Order the requested fields consistently for the message body.
    const orderedFields = FIELD_OPTIONS.filter((f) => fields.includes(f));

    let sent = 0;
    let skipped = 0;
    // Set once a desktop text hand-off copies the body to the clipboard, so the
    // done screen can hint the user to paste it into Messages.
    let textCopied = false;

    // Mint + locally track a person's token the FIRST time their link is
    // prepared this session, then reuse it on every re-preview (and on the
    // eventual confirmed send) so we never mint a fresh, orphaned token per
    // re-open. The row is created NOT-sent: it's polled for answers like any
    // pending request, but withheld from the "Waiting on…" badge until a real
    // send flips it via `markInfoRequestSent`. Abandoned previews are swept by
    // the existing 60-day TTL + purge. Best-effort mint never blocks the
    // composer. The `info_requests.medium` column is 'text' | 'email' only, so
    // persist the RESOLVED per-person channel — never the 'both' mode.
    const ensureMinted = async (
      person: Person,
      channel: 'text' | 'email',
    ): Promise<{ token: string; expiresAt: number }> => {
      const existing = mintedRef.current.get(person.id);
      if (existing) return existing;
      // Single-contact mode reuses the token the editable preview already showed
      // (so the minted link matches what the user reviewed); bulk/circle sends
      // mint a fresh per-friend token.
      const reusePreview = singleMode && person.id === singlePerson?.id;
      const token = reusePreview ? previewToken.token : generateFriendUpdateToken();
      const expiresAt = reusePreview ? previewToken.expiresAt : Date.now() + INFO_REQUEST_TTL_MS;
      const entry = { token, expiresAt };
      mintedRef.current.set(person.id, entry);
      await createInfoRequest({
        personId: person.id,
        token,
        fields: orderedFields,
        medium: channel,
        expiresAt,
        sent: false,
      });
      await mintInfoRequest({
        token,
        ownerRef,
        requesterName: userName,
        firstName: firstNameOf(person.name),
        knownName: person.name,
        fields: orderedFields,
        expiresAt,
      });
      return entry;
    };

    for (let i = 0; i < members.length; i += 1) {
      if (cancelRef.current) break;
      const person = members[i];
      setProgress(i + 1);
      setCurrentPerson(person);

      let channel = resolveChannel(person, medium);
      // Single-contact Text fallback: Apple Messages accepts an email participant,
      // so a phone-less friend can still be TEXTED via their email. Bulk runs keep
      // the phone-gated reach above so the live "X will get a text" count stays
      // exact.
      if (!channel && singleMode && medium === 'text' && person.email) channel = 'text';
      if (!channel) {
        skipped += 1;
        continue;
      }

      // The token is minted at preview (once the composer is about to open); a
      // CONFIRMED send then flips the tracking row to `sent` so the "Waiting
      // on…" badge appears. A cancelled/failed composer leaves the already-minted
      // row un-sent — its copied link still resolves, but it shows no pending
      // badge.
      if (channel === 'text') {
        // The handle we open Messages on: the phone when present, else (single
        // mode) the friend's email as an iMessage participant. Skip (and never
        // mint) anyone with no handle at all, or — native only — when the SMS
        // composer is unavailable (the Simulator). Desktop has no `expo-sms`, so
        // it gates on the handle alone and routes through macOS Messages below.
        const textHandle = singleMode ? textHandleOf(person) : person.phone;
        if (!textHandle || (!desktop && !smsAvailable)) {
          skipped += 1;
          continue;
        }
        // Resolve WHICH text app to open (Apple Messages vs WhatsApp) the same
        // way `useReachOut` does — the remembered channel, or the one-time
        // chooser in single-contact mode. A cancelled chooser skips the person
        // WITHOUT minting (nothing was handed off), mirroring the phone/SMS gate
        // above.
        const textChannel = await resolveTextChannel(person);
        if (!textChannel) {
          skipped += 1;
          continue;
        }
        const { token } = await ensureMinted(person, 'text');
        // Single-contact mode sends the EXACT text shown in the editable preview
        // (the user's edits win). Bulk/circle runs compose per-friend so each
        // gets their own first name + private link.
        const body = singleMode
          ? previewValue
          : personalize(
              buildInfoRequestMessage({
                userName,
                fields: orderedFields,
                link: buildFriendUpdateUrl(token),
              }),
              person.name,
            );
        if (textChannel === 'whatsapp' && person.phone) {
          // WhatsApp keys chats on a phone number (`resolveTextChannel` only
          // returns 'whatsapp' when a phone exists) and prefills the body from the
          // deep link on EVERY platform (unlike macOS Messages, which drops sms:
          // body params), so the same `openText` hand-off works on desktop web and
          // native. A successful launch is the hand-off, so — like the email
          // `'opened'` convention — it counts as sent; a failed launch leaves the
          // minted row un-sent.
          const launched = await openText('whatsapp', person.phone, body);
          if (launched) {
            sent += 1;
            await markInfoRequestSent(token);
          }
        } else if (desktop) {
          // Desktop Messages: TRY a TRUE background send first (macOS Messages via
          // AppleScript — no compose window, no paste). The Preview step the user
          // already passed IS the human confirm, so we send straight away. The
          // handle is the phone or (email-only friend) the email address, which
          // Messages accepts as an iMessage participant. A successful background
          // send counts as sent WITHOUT copying to the clipboard.
          const bgSend = await sendDesktopMessage(textHandle, body);
          if (bgSend.ok) {
            sent += 1;
            await markInfoRequestSent(token);
          } else {
            // Background send unavailable / denied / failed → FALL BACK to today's
            // behavior: copy the body (macOS Messages ignores sms: body params) and
            // open the conversation for the user to paste + send. A successful open
            // is the hand-off, so — like the email `'opened'` convention — it counts
            // as sent, and we hint the user to paste.
            const opened = await openDesktopTextComposer(textHandle, body);
            if (opened) {
              textCopied = true;
              sent += 1;
              await markInfoRequestSent(token);
            }
          }
        } else {
          const { result: smsResult } = await SMS.sendSMSAsync([textHandle], body).catch(() => ({
            result: 'error' as const,
          }));
          if (smsResultCountsAsSent(smsResult)) {
            sent += 1;
            await markInfoRequestSent(token);
          }
        }
      } else {
        if (!person.email) {
          skipped += 1;
          continue;
        }
        const { token } = await ensureMinted(person, 'email');
        const body = singleMode
          ? previewValue
          : personalize(
              buildInfoRequestMessage({ userName, fields: orderedFields, link: buildFriendUpdateUrl(token) }),
              person.name,
            );
        // The chosen email app opens per person (Apple Mail via the composer,
        // others via their compose deep link). A launched deep link can't report
        // a real send, so a successful hand-off ('opened') counts as sent.
        const result = await composeEmail({
          to: person.email,
          subject: infoRequestSubject(userName),
          body,
        });
        if (result && emailOutcomeCountsAsSent(result.outcome)) {
          sent += 1;
          await markInfoRequestSent(token);
        } else if (!result || result.outcome === 'unavailable') {
          skipped += 1;
        }
      }
    }

    setResult({ sent, skipped, cancelled: cancelRef.current, textCopied });
    setPhase('done');
  };

  const cancel = () => {
    // Stops the loop before the next member; the composer already open for the
    // current person still resolves normally.
    cancelRef.current = true;
  };

  const scopeLabel = singleMode
    ? singlePerson
      ? displayName(singlePerson.name)
      : 'Contact'
    : circleKey === ALL_CIRCLES_KEY
      ? 'All'
      : (circles.find((cir) => cir.key === circleKey)?.label ?? 'Circle');

  const content = (
    <View style={styles.root}>
      <Screen contentStyle={styles.content}>
        <Grabber />

        <Eyebrow>Information assistant</Eyebrow>
        <Display style={styles.headline}>
          {singleMode ? (
            <>
              Ask <DisplayEm>{scopeLabel}</DisplayEm> for details.
            </>
          ) : (
            <>
              Ask a <DisplayEm>circle</DisplayEm> for details.
            </>
          )}
        </Display>
        <Muted style={styles.subhead}>
          Dunbar opens a message {singleMode ? 'to this friend' : 'per friend'}, prefilled and
          signed from you, with a private link they can use to fill in what you ask for. You tap
          send{singleMode ? '' : ' on each'}.
        </Muted>

        {phase === 'compose' ? (
          <>
            {!hasName ? (
              <View style={styles.field}>
                <Eyebrow style={styles.label}>Your name</Eyebrow>
                <Muted style={styles.hint}>
                  Add your name so friends know who the assistant is reaching out for.
                </Muted>
                <View style={styles.nameRow}>
                  <TextInput
                    value={nameDraft}
                    onChangeText={setNameDraft}
                    placeholder="Your first name"
                    placeholderTextColor={c.faintest}
                    autoCapitalize="words"
                    style={[styles.input, styles.nameInput]}
                  />
                  <Pressable
                    onPress={saveName}
                    disabled={!nameDraft.trim()}
                    accessibilityRole="button"
                    style={[styles.saveNameBtn, !nameDraft.trim() && styles.startBtnDisabled]}>
                    <Body style={styles.saveNameText}>Save</Body>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {singleMode ? (
              <View style={styles.field}>
                <Eyebrow style={styles.label}>Contact</Eyebrow>
                <View style={styles.summaryCard}>
                  <Muted style={styles.summaryText}>{scopeLabel}</Muted>
                </View>
              </View>
            ) : (
              <View style={styles.field}>
                <Eyebrow style={styles.label}>Circle</Eyebrow>
                <View style={styles.chipWrap}>
                  {[{ key: ALL_CIRCLES_KEY, label: 'All' }, ...circles].map((cir) => {
                    const active = cir.key === circleKey;
                    return (
                      <Pressable
                        key={cir.key}
                        onPress={() => setCircleKey(cir.key)}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={[styles.chip, active && styles.chipActive]}>
                        <Body style={[styles.chipText, active && styles.chipTextActive]}>
                          {cir.label}
                        </Body>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            )}

            <View style={styles.field}>
              <Eyebrow style={styles.label}>
                {locked ? 'Requesting' : seededFromMissing ? 'We’re missing' : 'Ask for'}
              </Eyebrow>
              <View style={styles.chipWrap}>
                {(locked ? fields : FIELD_OPTIONS).map((field) => {
                  const active = fields.includes(field);
                  // When locked the fields are fixed (read-only summary); otherwise
                  // every field is a toggle — even if some started pre-selected.
                  return (
                    <Pressable
                      key={field}
                      onPress={locked ? undefined : () => toggleField(field)}
                      disabled={locked}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active, disabled: locked }}
                      style={[styles.chip, active && styles.chipActive]}>
                      <Body style={[styles.chipText, active && styles.chipTextActive]}>
                        {FIELD_CHIP_LABELS[field]}
                      </Body>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {mediumOptions.length > 0 ? (
              <View style={styles.field}>
                <Eyebrow style={styles.label}>Send by</Eyebrow>
                <View style={styles.segments}>
                  {mediumOptions.map((opt) => {
                    const active = medium === opt.key;
                    return (
                      <Pressable
                        key={opt.key}
                        onPress={() => setMedium(opt.key)}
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
            ) : null}

            {/* The reach summary ("<scope> · N will get a text, M skipped")
                only makes sense for a circle/bulk run; single-contact mode
                speaks for itself via the editable preview below, so it's
                omitted there. */}
            {!singleMode ? (
              <View style={styles.summaryCard}>
                <Muted style={styles.summaryText}>
                  {scopeLabel} · {describeReach(summary, medium)}
                </Muted>
              </View>
            ) : null}

            {singleMode ? (
              <View style={styles.field}>
                <Eyebrow style={styles.label}>Message</Eyebrow>
                <Muted style={styles.hint}>
                  Review and edit this before sending — it&apos;s exactly what
                  {singleMode && singlePerson ? ` ${firstNameOf(singlePerson.name)}` : ' your friend'}{' '}
                  receives.
                </Muted>
                <TextInput
                  value={previewValue}
                  onChangeText={setBodyDraft}
                  multiline
                  textAlignVertical="top"
                  placeholder="Your message"
                  placeholderTextColor={c.faintest}
                  accessibilityLabel="Message preview"
                  style={[styles.input, styles.messageInput]}
                />
              </View>
            ) : null}

            <Pressable
              onPress={start}
              disabled={!canStart}
              accessibilityRole="button"
              style={[styles.startBtn, !canStart && styles.startBtnDisabled]}>
              <Body style={styles.startBtnText}>Send</Body>
            </Pressable>
            {fields.length === 0 ? (
              <Muted style={styles.hint}>Pick at least one thing to ask for.</Muted>
            ) : null}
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
                {result.sent > 0 ? `${result.sent} asked` : 'Nothing sent'}
                {result.skipped > 0 ? ` · ${result.skipped} skipped` : ''}
              </Muted>
              {result.textCopied ? (
                <Muted style={styles.hint}>Message copied — paste it into Messages to send.</Muted>
              ) : null}
              <Muted style={styles.hint}>
                Answers land back here automatically once the backend is live; until then, update
                anyone who replies from their profile.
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
      {emailClientPicker}
      {/* The per-friend "Text via …" chooser — mirrors `useReachOut`'s `dialog`
          return so it actually appears (bottom sheet on native, Popover on web).
          Opened only when a single-contact Preview has no remembered channel. */}
      <TextClientPicker
        visible={textPickerPerson !== null}
        onSelect={handleTextChannelPick}
        onCancel={handleTextPickerCancel}
      />
    </View>
  );

  // Desktop web: a right-hand SidePanel (the route is presented as a transparent
  // overlay in `_layout`); native keeps the bottom-sheet content.
  if (Platform.OS === 'web') {
    return (
      <SidePanel visible onClose={() => router.back()} label="Information assistant">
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
    hint: {
      fontSize: 12,
      color: c.faint,
      marginTop: 6,
    },
    nameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    nameInput: {
      flex: 1,
    },
    saveNameBtn: {
      paddingHorizontal: 18,
      paddingVertical: 12,
      borderRadius: Radius.sm,
      backgroundColor: c.accent,
    },
    saveNameText: {
      fontSize: 13,
      fontWeight: '700',
      color: c.white,
    },
    chipWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    chip: {
      paddingHorizontal: 13,
      paddingVertical: 8,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.surface,
    },
    chipActive: {
      backgroundColor: c.accent,
      borderColor: c.accent,
    },
    chipText: {
      fontSize: 13,
      fontWeight: '600',
      color: c.muted,
    },
    chipTextActive: {
      color: c.white,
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
      minHeight: 180,
      lineHeight: 21,
      fontSize: 14.5,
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
