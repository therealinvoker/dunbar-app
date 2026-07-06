import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';

import { importSharedContactFile } from '@/lib/incoming-contact';
import { isVCardUrl } from '@/lib/vcard';

/**
 * Receive a contact shared into Dunbar from the iOS Contacts app ("Share
 * Contact" → "Copy to Dunbar"). iOS hands us the incoming `.vcf` file URL both
 * on a cold launch (`Linking.getInitialURL`) and while the app is foregrounded
 * (the `url` event). We import it through the normal Contacts pipeline (so
 * normalization / dedupe / suppression all apply) and, on success, open the
 * imported person's detail so the result is visible.
 *
 * Non-vCard URLs — the app's own `dunbar://` deep links — are ignored so this
 * never intercepts normal navigation. A re-entrancy guard prevents a launch
 * URL and its `url` event (iOS can deliver both) from importing twice.
 */
export function useIncomingContact(): void {
  const router = useRouter();
  const handling = useRef(false);

  useEffect(() => {
    let active = true;

    const handle = async (url: string | null | undefined) => {
      if (!url || !isVCardUrl(url) || handling.current) return;
      handling.current = true;
      try {
        const result = await importSharedContactFile(url);
        if (active && result.personId) {
          router.push(`/person/${result.personId}`);
        }
      } catch {
        // Best-effort: a malformed/unreadable share never crashes the app.
      } finally {
        handling.current = false;
      }
    };

    void Linking.getInitialURL().then((url) => {
      if (active) void handle(url);
    });
    const subscription = Linking.addEventListener('url', ({ url }) => void handle(url));

    return () => {
      active = false;
      subscription.remove();
    };
  }, [router]);
}
