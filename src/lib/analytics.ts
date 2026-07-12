import { getSetting, setSetting } from '@/data/repository';
import { fetchWithTimeout } from '@/lib/fetch-timeout';

/**
 * Minimal PostHog analytics over the plain HTTP capture API via `fetch` — no
 * native modules, works on every platform. This is the single place the app
 * talks to PostHog; both the "connection interest" waitlist events and the
 * "request a feature" event flow through {@link captureEvent}.
 *
 * Leave the key empty to keep everything local-only. Swap in
 * `posthog-react-native` later if you want autocapture.
 */
const POSTHOG_HOST = 'https://us.i.posthog.com';
const POSTHOG_API_KEY = 'phc_rnEgWsueGRSG7xEEMUm2wNeTKZu52a47vr79JxZJCfaT';

/** Stable anonymous id so repeat events from one device group under one user. */
export async function getOrCreateAnonId(): Promise<string> {
  const existing = await getSetting('anon_id');
  if (existing) return existing;
  const id = `dev_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  await setSetting('anon_id', id);
  return id;
}

/**
 * Best-effort PostHog capture. Silent no-op without a key or on network
 * failure — analytics never block or surface errors to the user.
 */
export async function captureEvent(
  event: string,
  properties: Record<string, unknown> = {},
): Promise<void> {
  if (!POSTHOG_API_KEY) return;
  try {
    const distinctId = await getOrCreateAnonId();
    await fetchWithTimeout(`${POSTHOG_HOST}/i/v0/e/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: POSTHOG_API_KEY,
        event,
        distinct_id: distinctId,
        properties: { $lib: 'dunbar-app', ...properties },
        timestamp: new Date().toISOString(),
      }),
    });
  } catch {
    // Analytics are best-effort; never block or surface errors to the user.
  }
}
