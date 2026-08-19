/**
 * The PostHog client — created LAZILY, and only ever as a consequence of the
 * user's analytics consent resolving to ON.
 *
 * ── WHY LAZY IS THE WHOLE POINT ─────────────────────────────────────────────
 * The obvious shape for this module is `export const posthog = new PostHog(...)`
 * at module scope. That shape cannot be made privacy-safe, because the SDK does
 * real work in its CONSTRUCTOR: `captureAppLifecycleEvents` DEFAULTS TO TRUE, so
 * `Application Installed` / `Application Opened` are queued the moment the module
 * is imported. Module scope runs on import, and `loadAnalyticsConsent()` is an
 * async `settings` read that resolves several ticks later — so an opted-out user
 * would emit events on every launch, and nothing downstream (`optOut()` after the
 * fact, a gate inside `captureEvent`) can un-send them.
 *
 * Calling `optOut()` once consent resolves is therefore not a fix; it is a race
 * that the opted-out user loses. The fix is that THE CLIENT DOES NOT EXIST until
 * consent says it may. {@link startPostHog} is the only way to create one, and
 * `lib/analytics/consent.ts` is the only caller — so "capture before consent has
 * resolved" is not a bug to be avoided, it is unrepresentable.
 *
 * ── NO PROVIDER, SO NO AUTOCAPTURE ──────────────────────────────────────────
 * `PostHogProvider` is deliberately NOT used anywhere in this app. Touch
 * autocapture (`captureTouches`) is implemented ENTIRELY inside that provider —
 * it is the component that wraps the tree and reads `accessibilityLabel` off
 * every tapped ancestor. Dunbar's labels are deliberately specific for VoiceOver
 * ("Edit email jane@example.com", "Remove Jane Smith from Dunbar"), so that
 * feature would ship contact names and email addresses to PostHog with no
 * scrubbing, contradicting both the Settings copy ("Never your messages,
 * contacts, notes or names") and section 9 of the public privacy page.
 *
 * Not rendering the provider is strictly stronger than setting
 * `captureTouches: false`: with no provider mounted there is no touch handler to
 * configure, so no future edit to a flag can turn it back on. Screen views are
 * captured by hand in `trackScreen()`, which records the route TEMPLATE only.
 *
 * ── SESSION REPLAY IS NEVER ENABLED ─────────────────────────────────────────
 * `enableSessionReplay` defaults to false and MUST STAY UNSET. On a contacts app
 * a session recording is a recording of the user's social graph. Do not set it,
 * and do not accept a suggestion to set it.
 *
 * @see https://posthog.com/docs/libraries/react-native
 */

import Constants from 'expo-constants';
import PostHog from 'posthog-react-native';

const extra = (Constants.expoConfig?.extra ?? {}) as Record<string, unknown>;

/**
 * PostHog public project token. Sourced from `expo.extra.posthogProjectToken`,
 * which `app.config.js` fills from the `POSTHOG_PROJECT_TOKEN` environment
 * variable, falling back to the committed value in app.json. Empty keeps the
 * whole subsystem inert — no client, no network call.
 */
export const POSTHOG_PROJECT_TOKEN =
  typeof extra.posthogProjectToken === 'string' ? extra.posthogProjectToken.trim() : '';

/** PostHog ingest host, same resolution path as the token. */
export const POSTHOG_HOST =
  typeof extra.posthogHost === 'string' && extra.posthogHost.trim() !== ''
    ? extra.posthogHost.trim()
    : 'https://us.i.posthog.com';

/** Whether a project token is configured at all. */
export function isPostHogConfigured(): boolean {
  return POSTHOG_PROJECT_TOKEN !== '';
}

/** The live client, or null when consent has not opened or nothing is configured. */
let client: PostHog | null = null;

/**
 * Create the client, if it does not exist and a token is configured.
 *
 * CALL ONLY FROM THE CONSENT MODULE, and only on the consented path — that
 * restriction is the guarantee described at the top of this file. Idempotent, so
 * a re-primed consent gate reuses the existing client rather than building a
 * second one with its own queue.
 *
 * TOTAL: analytics must never be able to fail the app they observe, so a
 * constructor that throws (no storage available, a malformed host) degrades to
 * "no client" rather than propagating.
 */
export function startPostHog(): PostHog | null {
  if (client) return client;
  if (!isPostHogConfigured()) return null;
  try {
    client = new PostHog(POSTHOG_PROJECT_TOKEN, {
      host: POSTHOG_HOST,

      /**
       * OFF, and load-bearing. This is the option that captures in the
       * constructor (it defaults to TRUE), and it is what made the module-scope
       * shape unsafe. It is also redundant here: the app already records its own
       * `app_opened` with a `cold_start` flag via `trackAppOpened()`, so leaving
       * this on would double-count every launch across two event names.
       */
      captureAppLifecycleEvents: false,

      /** Queue and flush in batches — the reliability win over the old `fetch` path. */
      flushAt: 20,
      flushInterval: 10_000,
    });
    if (__DEV__) client.debug(true);
  } catch {
    client = null;
  }
  return client;
}

/**
 * The live client, or null. Callers must treat null as "analytics are off" and
 * carry on silently; it is the normal state before consent resolves and the
 * permanent state for an opted-out user or an unconfigured build.
 */
export function getPostHog(): PostHog | null {
  return client;
}

/**
 * Stop capturing, because the user opted out.
 *
 * Deliberately does NOT flush first. A flush here would transmit exactly the
 * events the user just withdrew permission for, which is the opposite of what
 * the toggle means. `optOut()` marks the SDK's own persisted state so anything
 * still holding a reference is silenced, and dropping ours means nothing new can
 * be queued.
 */
export async function stopPostHog(): Promise<void> {
  const stopping = client;
  client = null;
  if (!stopping) return;
  try {
    await stopping.optOut();
  } catch {
    // Best-effort: the reference is already dropped, which is the part that matters.
  }
}

/** TEST-ONLY: drop the client so a test can exercise a fresh start. */
export function __resetPostHogForTests(): void {
  client = null;
}
