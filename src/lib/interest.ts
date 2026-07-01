import { getSetting, setSetting } from '@/data/repository';
import { captureEvent } from '@/lib/analytics';

/**
 * Lightweight "waitlist interest" tracking for sources that aren't built yet
 * (Gmail, Instagram). Each tap bumps an on-device counter (visible in
 * Settings → Developer) and fires a best-effort PostHog event so clicks can be
 * counted across all users from the PostHog dashboard.
 *
 * The actual PostHog HTTP call lives in `@/lib/analytics`; this module just
 * decides when to fire the `connection_interest` event.
 */

export type InterestSource = 'gmail' | 'instagram' | 'microsoft' | 'x' | 'messenger' | 'whatsapp';

const EVENT_NAME = 'connection_interest';

/** Read the on-device tap count for a source (for the Developer settings view). */
export async function getInterestCount(source: InterestSource): Promise<number> {
  return Number((await getSetting(`interest_${source}`)) ?? '0');
}

/**
 * Record that the user expressed interest in a not-yet-built source. Bumps the
 * local counter and fires the remote event. Returns the new local count.
 */
export async function recordInterest(source: InterestSource): Promise<number> {
  const key = `interest_${source}`;
  const next = Number((await getSetting(key)) ?? '0') + 1;
  await setSetting(key, String(next));
  void captureEvent(EVENT_NAME, { source });
  return next;
}
