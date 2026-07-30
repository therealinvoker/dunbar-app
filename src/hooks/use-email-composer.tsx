import { useCallback, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { EmailClientPicker } from '@/components/EmailClientPicker';
import {
  type EmailClientId,
  type EmailComposeParams,
  type EmailSendResult,
  getPreferredEmailClientSync,
  sendEmailViaPreferredClient,
  setPreferredEmailClient,
} from '@/lib/email-client';

/**
 * Shared email-send launcher used by every place that composes an email
 * (reach-out, Message-all, the assistant/info-request flows, birthday wishes,
 * the profile self-test). It centralises the ONE-TIME first-run client picker so
 * no surface duplicates it:
 *
 *  - If the user has already chosen an email app, `composeEmail` sends straight
 *    through it (resolving to an {@link EmailSendResult}).
 *  - The first time an email is sent with nothing chosen, it opens the slide-up
 *    {@link EmailClientPicker}, remembers the choice, then completes the send —
 *    and every later send goes straight through.
 *
 * Returns `composeEmail(params)` (a promise that resolves with the send result,
 * or `null` if the user dismissed the first-run picker) and a `picker` element
 * to render once from the host (mirrors `useReachOut` / `useAssistant`'s
 * `dialog`). `composeEmail` reads the stored choice synchronously at call time,
 * so it stays correct across the members of a batch send without re-rendering.
 */
export function useEmailComposer(): {
  composeEmail: (params: EmailComposeParams) => Promise<EmailSendResult | null>;
  picker: React.ReactElement;
} {
  // The params awaiting a first-run choice; null when the picker is closed.
  const [pending, setPending] = useState<EmailComposeParams | null>(null);
  // Resolver for the promise handed back to the caller while the picker is open.
  const resolverRef = useRef<((result: EmailSendResult | null) => void) | null>(null);

  const composeEmail = useCallback(
    (params: EmailComposeParams): Promise<EmailSendResult | null> => {
      // On web/desktop the first-run picker only offers iOS-only compose deep
      // links (googlegmail://, ms-outlook://, …) that mean nothing here, and the
      // desktop preload already forwards a plain `mailto:`. Skip the sheet and
      // hand off straight through the system/`mailto:` path (treated as Apple).
      if (Platform.OS === 'web') return sendEmailViaPreferredClient(params, { client: 'apple' });
      const chosen = getPreferredEmailClientSync();
      if (chosen) return sendEmailViaPreferredClient(params, { client: chosen });
      // First run: defer until the user picks a client from the sheet.
      return new Promise((resolve) => {
        resolverRef.current = resolve;
        setPending(params);
      });
    },
    [],
  );

  const handleSelect = useCallback(
    async (client: EmailClientId) => {
      const params = pending;
      const resolve = resolverRef.current;
      resolverRef.current = null;
      setPending(null);
      await setPreferredEmailClient(client);
      if (!params) {
        resolve?.(null);
        return;
      }
      const result = await sendEmailViaPreferredClient(params, { client });
      resolve?.(result);
    },
    [pending],
  );

  const handleCancel = useCallback(() => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setPending(null);
    resolve?.(null);
  }, []);

  const picker = (
    <EmailClientPicker visible={pending !== null} onSelect={handleSelect} onCancel={handleCancel} />
  );

  return { composeEmail, picker };
}
