import * as SMS from 'expo-sms';
import { useState } from 'react';
import { Alert, Linking } from 'react-native';

import { InputDialog } from '@/components/InputDialog';
import { addTouchpoint, setContactDetail } from '@/data/repository';
import type { Person } from '@/data/types';

/** Channels that hand off to a native composer (Messages / dialer / Mail). */
export type ReachChannel = 'text' | 'call' | 'email';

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
  // When a reach-out is missing the needed detail, we open this dialog to
  // capture it (works on iOS + Android, unlike Alert.prompt).
  const [prompt, setPrompt] = useState<{ channel: ReachChannel } | null>(null);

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

  // Text uses the in-app SMS composer (a native modal sheet) so the user never
  // leaves the app. `result === 'sent'` means they tapped Send in the sheet; we
  // only log the touchpoint then. If the composer isn't available (e.g. the iOS
  // Simulator), fall back to the sms: URL so behavior degrades gracefully.
  const openText = async (value: string) => {
    if (!person) return;
    const available = await SMS.isAvailableAsync().catch(() => false);
    if (!available) {
      await openViaLinking('text', value);
      return;
    }
    const { result } = await SMS.sendSMSAsync([value], '').catch(() => ({
      result: 'unknown' as const,
    }));
    if (result === 'sent') logTouchpoint('text');
  };

  const openAndLog = (channel: ReachChannel, value: string) =>
    channel === 'text' ? void openText(value) : void openViaLinking(channel, value);

  // Open the right native composer using the person's saved contact detail,
  // then log the touchpoint so the rhythm updates. If we don't have a
  // number/email on file, prompt the user to add it.
  const reachOut = (channel: ReachChannel) => {
    if (!person) return;
    const existing = channel === 'email' ? person.email : person.phone;
    if (existing) {
      void openAndLog(channel, existing);
      return;
    }
    setPrompt({ channel });
  };

  const savePromptValue = (value: string) => {
    if (!prompt || !person) return;
    const { channel } = prompt;
    const field = channel === 'email' ? 'email' : 'phone';
    setPrompt(null);
    void setContactDetail(person.id, field, value).then(() => openAndLog(channel, value));
  };

  const promptIsEmail = prompt?.channel === 'email';
  const promptWhat = promptIsEmail ? 'email address' : 'phone number';

  const dialog = (
    <InputDialog
      visible={prompt !== null}
      title={`Add ${promptWhat}`}
      message={`We don't have ${promptIsEmail ? 'an' : 'a'} ${promptWhat} for ${person?.name ?? 'them'}. Add one to reach out — we'll save it for next time.`}
      placeholder={promptIsEmail ? 'name@example.com' : 'Phone number'}
      submitLabel="Save & open"
      keyboardType={promptIsEmail ? 'email-address' : 'phone-pad'}
      onCancel={() => setPrompt(null)}
      onSubmit={savePromptValue}
    />
  );

  return { reachOut, dialog };
}
