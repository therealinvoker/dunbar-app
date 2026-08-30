import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, Linking } from 'react-native';

import { InputDialog } from '@/components/InputDialog';
import { TextClientPicker } from '@/components/TextClientPicker';
import { addTouchpoint, setContactDetail, setPreferredTextChannel } from '@/data/repository';
import type { Person } from '@/data/types';
import { useAssistant } from '@/hooks/use-assistant';
import { useEmailComposer } from '@/hooks/use-email-composer';
import { emailOutcomeCountsAsSent } from '@/lib/email-client';
import { buildImessageUrl } from '@/lib/imessage';
import {
  type DefaultTextChannel,
  displayTextChannel,
  getDefaultTextChannelSync,
  lastTextMediumFromTouchpoints,
  openText,
  resolveTextChannelWithDefault,
  type TextChannel,
} from '@/lib/text-client';

/** Channels that hand off to a native composer (Messages / dialer / Mail). */
export type ReachChannel = 'text' | 'call' | 'email';

/** The two channels that open the in-app compose sheet on a long-press. */
type ComposeChannel = 'text' | 'email';

/**
 * How a reach-out was invoked. `native` hands off to the OS composer (Messages /
 * dialer / the chosen email app) using the person's saved detail; `compose`
 * opens the in-app compose sheet (`/message-person`) instead, where the user can
 * edit the message, pick a conversation starter, add an invite, and (text/email)
 * pre-attach a photo. Call is always `native`; text + email support both.
 */
type ReachMode = 'native' | 'compose';

/** Native URL scheme for the direct (non-email) hand-off channels. Email is
 * routed through the chosen email app instead (see `openEmail`). */
const urlFor = (channel: 'text' | 'call', value: string) =>
  channel === 'text' ? `sms:${value}` : `tel:${value}`;

/**
 * Shared reach-out behavior used by both the person detail view and the Today
 * `PersonCard`. Opens the right native composer using the person's saved
 * contact detail, prompts to add one on the fly (and persists it) when missing,
 * and logs the touchpoint **only when the native app actually launches**.
 *
 * `onSuccess` fires with the same "log only on success" guard so callers (e.g.
 * the Today list) can mark a card as reached out without duplicating the logic.
 *
 * The returned `dialog` element holds prompt state local to this hook instance,
 * so rendering it from within a list card only opens the tapped card's dialog.
 */
export function useReachOut(
  person: Person | undefined,
  onSuccess?: (channel: ReachChannel) => void,
  // A reachable email that lives OFF the person row (the first `contact_points`
  // email), so a friend whose only address is a SECONDARY email — common for
  // social/Messenger imports where `people.email` stays empty — still routes to
  // email instead of dead-ending on the "add a phone" prompt. The primary
  // `person.email` always wins when set; callers that don't load contact points
  // simply omit this.
  fallbackEmail?: string,
) {
  const router = useRouter();
  // The Assistant launcher, so the "Add email address" prompt can offer a
  // Request button that asks the friend to share that missing field instead.
  const { startAssistant, dialog: assistantDialog } = useAssistant();
  // Routes every email hand-off through the user's chosen email app (prompting
  // for it on the very first email send), with a mailto:/system fallback.
  const { composeEmail, picker: emailClientPicker } = useEmailComposer();
  // When a reach-out is missing the needed detail, we open this dialog to
  // capture it (works on iOS + Android, unlike Alert.prompt). We remember the
  // requested `mode` so saving resumes to the same path (native vs composer).
  const [prompt, setPrompt] = useState<{ channel: ReachChannel; mode: ReachMode } | null>(null);
  // Drives the per-friend "Text via …" chooser. `send` is the contextual
  // first-ask (nothing chosen yet) — on pick we persist AND send to `value`.
  // `change` is the "switch it later" glyph — on pick we only persist. Null when
  // the chooser is closed.
  const [textPicker, setTextPicker] = useState<
    { mode: 'send'; value: string } | { mode: 'change' } | null
  >(null);

  const logTouchpoint = (channel: ReachChannel) => {
    if (!person) return;
    void addTouchpoint(person.id, channel);
    onSuccess?.(channel);
  };

  // The medium of this friend's most recent text (iMessage vs WhatsApp), derived
  // from their touchpoints. Feeds BOTH the send resolver and the glyph so "we
  // last talked on WhatsApp" beats a generic global default. Undefined when the
  // friend has no text history (or a lightweight Person with no touchpoints).
  const lastMedium = lastTextMediumFromTouchpoints(person?.touchpoints);

  // Which channel the detail-card glyph should SHOW: the per-friend override, else
  // the last text medium, else the global default (Settings ▸ Messaging app) —
  // read synchronously so it can't go stale. Undefined ⇒ nothing decided yet ⇒ no
  // glyph (the first "Text" tap still opens the one-time chooser). This is the
  // visible indicator of what a Text tap will open, so it tracks the send path.
  const textChannel = displayTextChannel(person, lastMedium, getDefaultTextChannelSync());

  // Text / call hand off via the OS URL scheme. (Email routes through the chosen
  // email app in `openEmail` instead.)
  const openViaLinking = async (channel: 'text' | 'call', value: string) => {
    if (!person) return;
    const url = urlFor(channel, value);
    const ok = await Linking.canOpenURL(url).catch(() => false);
    // Only log the touchpoint if we can actually hand off to the native app.
    // On the iOS Simulator there's no Phone/Messages app, so we surface a clear
    // message instead of silently logging a reach-out that never happened.
    if (!ok) {
      const verb = channel === 'call' ? 'Calling' : 'Texting';
      Alert.alert(`${verb} isn't available here`, 'Try this on a real device.');
      return;
    }
    const opened = await Linking.openURL(url).then(() => true).catch(() => false);
    if (opened) logTouchpoint(channel);
  };

  // Send a text through an ALREADY-resolved channel, logging on a real launch.
  // Messages keeps the native `sms:` hand-off (unchanged); WhatsApp deep-links
  // through `text-client.openText` with the wa.me fallback baked in.
  const sendResolvedText = async (channel: TextChannel, value: string) => {
    if (!person) return;
    if (channel === 'messages') {
      await openViaLinking('text', value);
      return;
    }
    const launched = await openText('whatsapp', value);
    if (launched) logTouchpoint('text');
    else Alert.alert("WhatsApp isn't available here", 'Try this on a real device.');
  };

  // A phone-less friend whose only identity is an email: open the Messages
  // conversation directly via `imessage:<email>` (iMessage addresses an email
  // identity), reusing the exact deep link the ConversationSection 1:1 row uses.
  // This is a "Text" reach-out — NOT email — so we log the text touchpoint on a
  // real launch. We don't gate on `canOpenURL`: `imessage:` isn't declared in
  // `LSApplicationQueriesSchemes` (so it reports false), and on desktop web the
  // preload forwards the scheme to macOS Messages — matching the conversation row.
  const openTextViaImessage = async (handle: string) => {
    if (!person) return;
    const opened = await Linking.openURL(buildImessageUrl(handle))
      .then(() => true)
      .catch(() => false);
    if (opened) logTouchpoint('text');
  };

  // Resolve the text channel for a native "Text" tap: the per-friend override
  // wins, then the last text medium, then the global default (Settings ▸
  // Messaging app), read synchronously so it can't go stale; a `null` result
  // (global 'ask'/unset) opens the one-time chooser. Precedence lives in the pure
  // resolver. `value` is the phone we're texting (freshly-added ones included), so
  // feed THAT to the resolver rather than `person.phone`, which can still read
  // empty in this closure right after the "add a number" prompt saved it.
  const openTextNative = (value: string) => {
    if (!person) return;
    const resolved = resolveTextChannelWithDefault(
      { phone: value, preferredTextChannel: person.preferredTextChannel },
      getDefaultTextChannelSync(),
      lastMedium,
    );
    if (resolved) {
      void sendResolvedText(resolved, value);
      return;
    }
    setTextPicker({ mode: 'send', value });
  };

  // Reopen the chooser to CHANGE the remembered channel (the detail-card glyph).
  const changeTextChannel = () => {
    if (!person) return;
    setTextPicker({ mode: 'change' });
  };

  const handleTextChannelPick = (channel: DefaultTextChannel) => {
    // The per-friend chooser never offers "Ask me" (that's the global default
    // only), so a friend's stored choice is always a concrete channel.
    if (channel === 'ask' || !person) {
      setTextPicker(null);
      return;
    }
    const picker = textPicker;
    setTextPicker(null);
    void setPreferredTextChannel(person.id, channel);
    // The contextual first-ask both remembers the pick and sends; the "change"
    // affordance only persists the new choice.
    if (picker?.mode === 'send') void sendResolvedText(channel, picker.value);
  };

  // Email always goes through the user's chosen email app (the first-run picker
  // fires here on the very first email send). Logs the touchpoint when the
  // client actually launches / reports a send; warns only when nothing on the
  // device can handle email at all. A dismissed first-run picker is a no-op.
  const openEmail = async (value: string) => {
    if (!person) return;
    const result = await composeEmail({ to: value });
    if (!result) return;
    if (result.outcome === 'unavailable') {
      Alert.alert("Email isn't available here", 'Try this on a real device.');
      return;
    }
    if (emailOutcomeCountsAsSent(result.outcome)) logTouchpoint('email');
  };

  // The `compose` path opens the in-app compose sheet (`/message-person`)
  // instead of the empty native composer, so the user can write a message, pick
  // a starter, add an invite, and pre-attach a photo before iOS presents the
  // Messages / Mail sheet. That screen owns the send + touchpoint logging; we
  // only route to it here (the caller has already ensured a detail exists).
  const openComposer = (channel: ComposeChannel) => {
    if (!person) return;
    router.push({ pathname: '/message-person', params: { id: person.id, channel } });
  };

  const openAndLog = (channel: ReachChannel, value: string, mode: ReachMode) => {
    if (mode === 'compose' && (channel === 'text' || channel === 'email')) {
      openComposer(channel);
      return;
    }
    if (channel === 'email') {
      void openEmail(value);
      return;
    }
    // A native "Text" tap resolves the per-friend channel (or opens the one-time
    // chooser); Call keeps the direct `tel:` hand-off.
    if (channel === 'text') {
      openTextNative(value);
      return;
    }
    void openViaLinking(channel, value);
  };

  // Hand off using the person's saved contact detail (native SMS/dialer/Mail,
  // or the in-app composer for `compose`), logging the touchpoint on a
  // successful launch. If we don't have a number/email on file, prompt the user
  // to add it and resume the same mode once saved.
  const reach = (channel: ReachChannel, mode: ReachMode) => {
    if (!person) return;
    // Prefer the canonical primary email, but fall back to a contact-point email
    // so an email reach-out (and the text→Messages OPTION below) works even when
    // the address only lives in `contact_points`.
    const email = person.email ?? fallbackEmail;
    const existing = channel === 'email' ? email : person.phone;
    if (existing) {
      void openAndLog(channel, existing, mode);
      return;
    }
    // Missing the needed detail: open the add-detail prompt. For a phone-less
    // friend who DOES have an email, that modal leads with "Email them"
    // (imessage:<email>) as a prominent alternative to adding a number — the
    // user chooses. Wired up where the dialog is rendered (see `promptEmail`).
    setPrompt({ channel, mode });
  };

  // Tap: text goes straight to the native Messages app, matching call/email.
  const reachOut = (channel: ReachChannel) => reach(channel, 'native');
  // Long-press: text / email open the in-app compose sheet instead.
  const reachOutCompose = (channel: ComposeChannel) => reach(channel, 'compose');

  const savePromptValue = (value: string) => {
    if (!prompt || !person) return;
    const { channel, mode } = prompt;
    const field = channel === 'email' ? 'email' : 'phone';
    setPrompt(null);
    void setContactDetail(person.id, field, value).then(() => openAndLog(channel, value, mode));
  };

  const promptIsEmail = prompt?.channel === 'email';
  const promptWhat = promptIsEmail ? 'email address' : 'phone number';

  // The no-phone modal uses a short "No phone number" title with a
  // personalized subtext line beneath it; the email prompt keeps the original
  // "Add …" framing with its own explanatory body.
  const promptTitle = promptIsEmail ? `Add ${promptWhat}` : 'No phone number';
  const promptMessage = promptIsEmail
    ? `We don't have an ${promptWhat} for ${person?.name ?? 'them'}. Add one to reach out — we'll save it for next time.`
    : person?.name
      ? `We don't have a phone number for ${person.name}`
      : "We don't have a phone number.";

  // For a phone-less friend who has an email (primary OR a `contact_points`
  // extra), the no-phone modal leads with a prominent "Email them" option
  // (captioned "Try their email in Messages") that texts that email through
  // Messages via `imessage:<email>` — the recommended first choice, offered
  // before the add-a-number path. Only a TEXT prompt with a known email
  // qualifies (email prompts already collect the email; a phone-less/email-less
  // friend keeps add-phone-only).
  const promptEmail = person?.email ?? fallbackEmail;
  const canTryEmailInMessages = prompt?.channel === 'text' && !!promptEmail;
  const tryEmailInMessages = () => {
    if (!promptEmail) return;
    setPrompt(null);
    void openTextViaImessage(promptEmail);
  };

  // "Request" hands off to the Assistant to ask the friend for the exact field
  // that's missing (email vs phone) instead of typing it in ourselves. This
  // context is about the ONE missing field, so lock the picker to it. Now only
  // surfaced on the email prompt — the redesigned no-phone modal drops it.
  const requestMissingField = () => {
    if (!person) return;
    const field = promptIsEmail ? 'email' : 'phone';
    setPrompt(null);
    startAssistant({ personId: person.id, presetFields: [field], lockFields: true });
  };

  const dialog = (
    <>
      <InputDialog
        visible={prompt !== null}
        title={promptTitle}
        message={promptMessage}
        placeholder={promptIsEmail ? 'name@example.com' : 'add phone…'}
        submitLabel="Save & open"
        keyboardType={promptIsEmail ? 'email-address' : 'phone-pad'}
        secondaryLabel={promptIsEmail ? 'Request' : undefined}
        onSecondary={promptIsEmail ? requestMissingField : undefined}
        topOptionCaption={canTryEmailInMessages ? 'Try their email in Messages' : undefined}
        topOptionLabel={canTryEmailInMessages ? 'Email them' : undefined}
        onTopOption={canTryEmailInMessages ? tryEmailInMessages : undefined}
        dividerLabel={canTryEmailInMessages ? 'or,' : undefined}
        onCancel={() => setPrompt(null)}
        onSubmit={savePromptValue}
      />
      {assistantDialog}
      {emailClientPicker}
      <TextClientPicker
        visible={textPicker !== null}
        selectedId={textPicker?.mode === 'change' ? person?.preferredTextChannel : undefined}
        onSelect={handleTextChannelPick}
        onCancel={() => setTextPicker(null)}
      />
    </>
  );

  return { reachOut, reachOutCompose, dialog, textChannel, changeTextChannel };
}
