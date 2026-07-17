import { getShareExtensionKey } from 'expo-share-intent';

/**
 * Expo Router's deep-link interception hook. It runs BEFORE the router tries to
 * match an incoming URL against the file-based routes, so it's the only place
 * that can catch the iOS share-extension deep link
 * (`dunbarapp://dataUrl=dunbarappShareKey?nonce=...`) before it falls through to
 * `+not-found` ("Unmatched Route").
 *
 * When the URL carries the share-intent key we redirect to the app root (`/`)
 * rather than `/share`. The shared payload is NOT read from this URL — it lives
 * in the native module and is delivered to `/share` by `useShareIntentRouting`
 * (`useShareIntent`), which handles BOTH a warm share and a cold launch and is
 * the SOLE navigator to the `/share` modal (carrying the image/text/url as
 * params). Redirecting the deep link here to `/share` too would stack a SECOND,
 * param-less modal on cold launch, so we only need to steer the raw share URL
 * away from `+not-found` ("Unmatched Route") by resolving it to the app root —
 * the hook then opens `/share` exactly once with the payload.
 *
 * The detection follows the library's documented check:
 * `path.includes(`dataUrl=${getShareExtensionKey()}`)`. `getShareExtensionKey()`
 * derives the key from the app scheme (`dunbarapp` → `dunbarappShareKey`).
 *
 * Everything is wrapped in try/catch and any non-share path is returned
 * unchanged, so ordinary deep links keep working and a lookup failure can never
 * break normal routing.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    if (path.includes(`dataUrl=${getShareExtensionKey()}`)) {
      return '/';
    }
    return path;
  } catch {
    return path;
  }
}
