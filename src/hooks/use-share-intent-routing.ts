import { type Href, useRouter } from 'expo-router';
import { useShareIntent } from 'expo-share-intent';
import { useEffect, useRef } from 'react';

import { extractSharePayload, hasSharePayload } from '@/lib/share-intent';

/**
 * Route content shared INTO Dunbar from the iOS system share sheet to the
 * `/share` modal (circle picker), carrying the shared image / text / url as
 * params. `expo-share-intent`'s `useShareIntent` handles BOTH a cold launch
 * (the extension opens the app via its universal link) and a warm share (the
 * app is already foregrounded), so a single effect covers both.
 *
 * Gated on `ready` so the router is mounted before we navigate (mirrors
 * `useNotificationRouting`). A `routed` ref makes each share open the modal
 * exactly once — `hasShareIntent` stays true across renders until the reset
 * lands — and we `resetShareIntent()` right after routing so returning to the
 * app normally (or a second share) never replays a stale modal. Disabled on web
 * by the module default (there is no share sheet there).
 */
export function useShareIntentRouting(ready: boolean): void {
  const router = useRouter();
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntent();
  const routed = useRef(false);

  useEffect(() => {
    if (!ready) return;
    if (!hasShareIntent) {
      // The intent cleared (reset / consumed) — re-arm for the next share.
      routed.current = false;
      return;
    }
    if (routed.current) return;

    const payload = extractSharePayload(shareIntent);
    if (!hasSharePayload(payload)) return;

    routed.current = true;
    // Only forward the keys we actually have so the composer's param parsing
    // never sees empty strings. Cast to `Href`: `/share` is a static in-app
    // route resolved at runtime (same pattern as `useNotificationRouting`).
    const params: Record<string, string> = {};
    if (payload.imageUri) params.imageUri = payload.imageUri;
    if (payload.text) params.text = payload.text;
    if (payload.webUrl) params.webUrl = payload.webUrl;
    // `/share` is a static route resolved at runtime; its typed-routes literal
    // isn't in the generated union here, so cast through `unknown` (same intent
    // as `useNotificationRouting`'s dynamic-route cast).
    router.push({ pathname: '/share', params } as unknown as Href);

    resetShareIntent();
  }, [ready, hasShareIntent, shareIntent, resetShareIntent, router]);
}
