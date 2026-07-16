import Constants from 'expo-constants';

/**
 * Backend configuration for the "information assistant" (friend-update) flow,
 * read from the OTA-safe `expo.extra` block in app.json (via expo-constants) so
 * it can ship and be toggled without a native rebuild.
 *
 * The web round-trip (mint / poll / purge) is DORMANT until `MINT_API_SECRET` is
 * a non-empty string. While it's empty the app still composes + sends the
 * friend-update link and tracks the request locally — it simply never calls the
 * server. In production the value now flows from the EAS environment variable
 * `MINT_API_SECRET`, which `app.config.js` injects into `expo.extra.mintApiSecret`
 * at update time; ship an OTA update (with `--environment production`) to activate
 * the round-trip. (If the host ever changes, set `expo.extra.friendUpdateBaseUrl`.)
 */
const extra = (Constants.expoConfig?.extra ?? {}) as Record<string, unknown>;

/** Base URL for the friend-update site + API. Defaults to the production host. */
export const FRIEND_UPDATE_BASE_URL =
  typeof extra.friendUpdateBaseUrl === 'string' && extra.friendUpdateBaseUrl.trim()
    ? extra.friendUpdateBaseUrl.trim()
    : 'https://thedunbar.app';

/**
 * Shared secret for the authenticated backend calls (`X-Dunbar-Secret`). Empty
 * by default so the networked half of the feature stays dormant until the human
 * completes the Cloudflare setup and sets this via `expo.extra.mintApiSecret`.
 */
export const MINT_API_SECRET =
  typeof extra.mintApiSecret === 'string' ? extra.mintApiSecret.trim() : '';

/**
 * Whether the backend round-trip is active. When false, every networked call
 * (mint, poll, purge) must silently no-op so the feature ships safely before the
 * backend is live.
 */
export function isFriendUpdateBackendConfigured(): boolean {
  return MINT_API_SECRET.length > 0;
}
