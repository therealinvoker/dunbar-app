import { getSetting, setSetting } from '@/data/repository';

/**
 * Lightweight "waitlist interest" tracking for sources that aren't built yet
 * (Gmail, Instagram). Each tap bumps an on-device counter (visible in
 * Settings → Developer) and fires a best-effort PostHog event so clicks can be
 * counted across all users from the PostHog dashboard.
 *
 * We use PostHog's plain HTTP capture API via `fetch` rather than the full RN
 * SDK — no native modules, works on every platform, and is all we need to count
 * an event. Swap in `posthog-react-native` later if you want autocapture.
 */

export type InterestSource = 'gmail' | 'instagram' | 'microsoft' | 'x' | 'messenger' | 'whatsapp';

/**
 * Your PostHog project. Fill in the Project API key from
 * PostHog → Settings → Project → "Project API Key" (starts with `phc_`).
 * Leave the key empty to keep tracking local-only.
 */
const POSTHOG_HOST = 'https://us.i.posthog.com';
const POSTHOG_API_KEY = 'phc_rnEgWsueGRSG7xEEMUm2wNeTKZu52a47vr79JxZJCfaT';

const EVENT_NAME = 'connection_interest';

/** Stable anonymous id so repeat taps from one device group under one user. */
async function getOrCreateAnonId(): Promise<string> {
  const existing = await getSetting('anon_id');
  if (existing) return existing;
  const id = `dev_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  await setSetting('anon_id', id);
  return id;
}

/** Read the on-device tap count for a source (for the Developer settings view). */
export async function getInterestCount(source: InterestSource): Promise<number> {
  return Number((await getSetting(`interest_${source}`)) ?? '0');
}

/** Best-effort PostHog event. Silent no-op without a key or on network failure. */
async function reportInterest(source: InterestSource): Promise<void> {
  if (!POSTHOG_API_KEY) return;
  try {
    const distinctId = await getOrCreateAnonId();
    await fetch(`${POSTHOG_HOST}/i/v0/e/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: POSTHOG_API_KEY,
        event: EVENT_NAME,
        distinct_id: distinctId,
        properties: { source, $lib: 'dunbar-app' },
        timestamp: new Date().toISOString(),
      }),
    });
  } catch {
    // Analytics are best-effort; never block or surface errors to the user.
  }
}

/**
 * Record that the user expressed interest in a not-yet-built source. Bumps the
 * local counter and fires the remote event. Returns the new local count.
 */
export async function recordInterest(source: InterestSource): Promise<number> {
  const key = `interest_${source}`;
  const next = Number((await getSetting(key)) ?? '0') + 1;
  await setSetting(key, String(next));
  void reportInterest(source);
  return next;
}
