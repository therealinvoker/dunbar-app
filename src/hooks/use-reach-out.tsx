import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, Linking } from 'react-native';

import { InputDialog } from '@/components/InputDialog';
import { addTouchpoint, setContactDetail } from '@/data/repository';
import type { Person } from '@/data/types';
import { useAssistant } from '@/hooks/use-assistant';

/** Channels that hand off to a native composer (Messages / dialer / Mail). */
export type ReachChannel = 'text' | 'call' | 'email';

/**
 * How a reach-out was invoked. `native` hands text off to the OS Messages app
 * (like call/email); `compose` opens the in-app text+image composer instead.
 * Only `text` distinguishes the two — call/email are always `native`.
 */
type ReachMode = 'native' | 'compose';

const urlFor = (channel: ReachChannel, value: string) =>
  channel === 'text' ? `sms:${value}` : channel === 'call' ? `tel:${value}` : `mailto:${value}`;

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
) {
  const router = useRouter();
  // The Assistant launcher, so the "Add phone/email" prompt can offer a Request
  // button that asks the friend to share that specific missing field instead.
  const { startAssistant, dialog: assistantDialog } = useAssistant();
  // When a reach-out is missing the needed detail, we open this dialog to
  // capture it (works on iOS + Android, unlike Alert.prompt). We remember the
  // requested `mode` so saving resumes to the same path (native vs composer).
  const [prompt, setPrompt] = useState<{ channel: ReachChannel; mode: ReachMode } | null>(null);

  const logTouchpoint = (channel: ReachChannel) => {
    if (!person) return;
    void addTouchpoint(person.id, channel);
    onSuccess?.(channel);
  };

  // Call / email still hand off via the OS URL scheme.
  const openViaLinking = async (channel: ReachChannel, value: string) => {
    if (!person) return;
    const url = urlFor(channel, value);
    const ok = await Linking.canOpenURL(url).catch(() => false);
    // Only log the touchpoint if we can actually hand off to the native app.
    // On the iOS Simulator there's no Phone/Messages/Mail app, so we surface a
    // clear message instead of silently logging a reach-out that never happened.
    if (!ok) {
      const verb = channel === 'call' ? 'Calling' : channel === 'text' ? 'Texting' : 'Email';
      Alert.alert(`${verb} isn't available here`, 'Try this on a real device.');
      return;
    }
    const opened = await Linking.openURL(url).then(() => true).catch(() => false);
    if (opened) logTouchpoint(channel);
  };

  // The `compose` path opens the in-app "pre-text" compose sheet
  // (`/message-person`) instead of the empty native SMS composer, so the user
  // can write a message and PRE-attach a photo before iOS presents the Messages
  // sheet. That screen owns the send + touchpoint logging; we only route to it
  // here (the caller has already ensured a phone number exists).
  const openTextComposer = () => {
    if (!person) return;
    router.push({ pathname: '/message-person', params: { id: person.id } });
  };

  const openAndLog = (channel: ReachChannel, value: string, mode: ReachMode) =>
    channel === 'text' && mode === 'compose'
      ? openTextComposer()
      : void openViaLinking(channel, value);

  // Hand off using the person's saved contact detail (native SMS/dialer/Mail,
  // or the in-app composer for `compose`), logging the touchpoint on a
  // successful launch. If we don't have a number/email on file, prompt the user
  // to add it and resume the same mode once saved.
  const reach = (channel: ReachChannel, mode: ReachMode) => {
    if (!person) return;
    const existing = channel === 'email' ? person.email : person.phone;
    if (existing) {
      void openAndLog(channel, existing, mode);
      return;
    }
    setPrompt({ channel, mode });
  };

  // Tap: text goes straight to the native Messages app, matching call/email.
  const reachOut = (channel: ReachChannel) => reach(channel, 'native');
  // Long-press: text opens the in-app text+image composer instead.
  const reachOutCompose = (channel: ReachChannel) => reach(channel, 'compose');

  const savePromptValue = (value: string) => {
    if (!prompt || !person) return;
    const { channel, mode } = prompt;
    const field = channel === 'email' ? 'email' : 'phone';
    setPrompt(null);
    void setContactDetail(person.id, field, value).then(() => openAndLog(channel, value, mode));
  };

  const promptIsEmail = prompt?.channel === 'email';
  const promptWhat = promptIsEmail ? 'email address' : 'phone number';

  // "Request" hands off to the Assistant to ask the friend for the exact field
  // that's missing (email vs phone) instead of typing it in ourselves. This
  // context is about the ONE missing field, so lock the picker to it.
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
        title={`Add ${promptWhat}`}
        message={`We don't have ${promptIsEmail ? 'an' : 'a'} ${promptWhat} for ${person?.name ?? 'them'}. Add one to reach out — we'll save it for next time.`}
        placeholder={promptIsEmail ? 'name@example.com' : 'Phone number'}
        submitLabel="Save & open"
        keyboardType={promptIsEmail ? 'email-address' : 'phone-pad'}
        secondaryLabel="Request"
        onSecondary={requestMissingField}
        onCancel={() => setPrompt(null)}
        onSubmit={savePromptValue}
      />
      {assistantDialog}
    </>
  );

  return { reachOut, reachOutCompose, dialog };
}
