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

/**
 * Base URL for the SHARED (pooled) circles relay (the Cloudflare Worker built in
 * parallel). Defaults to the production host and can be overridden via
 * `expo.extra.sharedCircleRelayBaseUrl` (e.g. to point at a staging worker)
 * without a native rebuild.
 */
export const SHARED_CIRCLE_RELAY_BASE_URL =
  typeof extra.sharedCircleRelayBaseUrl === 'string' && extra.sharedCircleRelayBaseUrl.trim()
    ? extra.sharedCircleRelayBaseUrl.trim()
    : 'https://thedunbar.app';

/**
 * OTA flag that arms the shared-circle relay. Unlike the friend-update flow,
 * shared circles authenticate every request with per-member ed25519 signatures
 * rather than a single app-wide secret, so there is no secret to gate on —
 * instead an explicit `expo.extra.sharedCircleRelayEnabled` boolean keeps the
 * ENTIRE network path dormant (every relay call silently no-ops) until the
 * backend is live and the feature is switched on via an OTA update.
 */
export const SHARED_CIRCLE_RELAY_ENABLED = extra.sharedCircleRelayEnabled === true;

/**
 * Whether the shared-circle relay round-trip is active. When false, every
 * networked call must silently no-op so the feature ships safely before the
 * backend is configured (mirrors {@link isFriendUpdateBackendConfigured}).
 */
export function isSharedCircleRelayConfigured(): boolean {
  return SHARED_CIRCLE_RELAY_ENABLED;
}
