import { getShareExtensionKey } from 'expo-share-intent';

import { parseImportUniversalLink } from '@/lib/full-db-wire';
import { parseFriendUpdateToken } from '@/lib/info-request';
import { parseCircleInviteToken } from '@/lib/shared-circles/invite-link';

/**
 * Expo Router's deep-link interception hook. It runs BEFORE the router tries to
 * match an incoming URL against the file-based routes, so it's the only place
 * that can catch the iOS share-extension deep link
 * (`dunbarapp://dataUrl=dunbarappShareKey?nonce=...`) before it falls through to
 * `+not-found` ("Unmatched Route").
 *
 * It handles two special incoming URLs; everything else is returned unchanged:
 *
 * 1. **Share-intent deep link.** When the URL carries the share-intent key we
 *    redirect to the app root (`/`) rather than `/share`. The shared payload is
 *    NOT read from this URL — it lives in the native module and is delivered to
 *    `/share` by `useShareIntentRouting` (`useShareIntent`), which handles BOTH a
 *    warm share and a cold launch and is the SOLE navigator to the `/share` modal
 *    (carrying the image/text/url as params). Redirecting the deep link here to
 *    `/share` too would stack a SECOND, param-less modal on cold launch, so we
 *    only steer the raw share URL away from `+not-found` by resolving it to the
 *    app root — the hook then opens `/share` exactly once with the payload. The
 *    detection follows the library's documented check
 *    (`path.includes(`dataUrl=${getShareExtensionKey()}`)`);
 *    `getShareExtensionKey()` derives the key from the app scheme
 *    (`dunbarapp` → `dunbarappShareKey`).
 *
 * 2. **Friend-update universal link.** `https://thedunbar.app/friend-update/<token>`
 *    (and its custom-scheme equivalents) is normalised to the in-app route
 *    `/friend-update/<token>` so the responder screen opens with the token param —
 *    stripping the host so Expo Router matches the local route regardless of how
 *    iOS hands us the URL. Only a well-formed token routes here (see
 *    `parseFriendUpdateToken`), so unrelated deep links (and the requester's own
 *    links) pass straight through.
 *
 * The share-intent branch is checked FIRST and independently, so friend-update
 * routing can never interfere with it. Everything is wrapped in try/catch and any
 * unrelated path is returned unchanged, so ordinary deep links keep working and a
 * lookup failure can never break normal routing.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    if (path.includes(`dataUrl=${getShareExtensionKey()}`)) {
      return '/';
    }
    const friendUpdateToken = parseFriendUpdateToken(path);
    if (friendUpdateToken) {
      return `/friend-update/${friendUpdateToken}`;
    }
    // Shared (pooled) circle invite: `https://thedunbar.app/circle-invite/<token>`
    // (and the `dunbar://circle-invite?token=…` custom-scheme forms) is
    // normalised to the in-app join route so the join screen opens with the
    // token param. Only a well-formed token routes here (see
    // `parseCircleInviteToken`); unrelated links pass straight through.
    const circleInviteToken = parseCircleInviteToken(path);
    if (circleInviteToken) {
      return `/circle-invite/${circleInviteToken}`;
    }
    // Device pairing / sync / full-DB handoff: the desktop (and phone) now show an
    // `https://thedunbar.app/import?…` UNIVERSAL LINK so a no-app scan degrades gracefully. Normalise
    // it — and the legacy `dunbar://import?…` custom scheme — to the bare `/import?…` path so the
    // import screen matches and reads host/port/token/mode from the (unchanged) query. Returns null
    // for non-import links, which then pass straight through.
    const importPath = parseImportUniversalLink(path);
    if (importPath) {
      return importPath;
    }
    return path;
  } catch {
    return path;
  }
}
