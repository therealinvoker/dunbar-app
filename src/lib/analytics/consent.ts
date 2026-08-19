/**
 * The user's product-analytics choice — the gate every `captureEvent` must pass.
 *
 * SHAPE OF THE FLAG (deliberately the same inversion the diagnostics gate uses,
 * see `lib/diagnostics/consent.ts`): the stored value records the OPT-OUT, not the
 * opt-in, so the absent/unset state means analytics are ON. That is what "on by
 * default" has to mean for an existing install — a stored default would only ever
 * reach devices that happened to write it.
 *
 *   Analytics ON  (default)    = no row, or stored value !== '1'
 *   Analytics OFF (opted out)  = stored value === '1'
 *
 * WHERE IT LIVES: the `settings` table, which SYNCS between the phone and the Mac.
 * A privacy preference is a decision about the person, not one device, so turning
 * analytics off on the phone must also turn them off on the paired Mac — the same
 * rationale as diagnostics. Do NOT add this key to the device-local list.
 *
 * WHY A SYNCHRONOUS MIRROR: {@link captureEvent} is fire-and-forget and runs from
 * hot paths (screen changes, import edges) where awaiting a settings read is not
 * worth it, so the gate has to be readable without a promise.
 * {@link isAnalyticsEnabled} reads a module-level mirror that
 * {@link loadAnalyticsConsent} primes at startup and {@link setAnalyticsConsent}
 * updates on every toggle.
 *
 * WHY THE MIRROR STARTS OPEN (unlike diagnostics, which starts CLOSED): diagnostics
 * carries crash payloads that can include names, so the safe answer while consent
 * is still unknown is "do not transmit". These analytics events are non-PII by
 * construction (route templates, counts, platform, an anonymous id) and the model
 * is opt-out, so the honest default while unknown is ON — and it keeps the very
 * first cold-start funnel events from being silently dropped in the tick before the
 * async settings read resolves. An opted-out user is switched OFF the moment
 * {@link loadAnalyticsConsent} resolves at startup.
 */

import { getSetting, getSettingSync, setSetting } from '@/data/repository';

/** Stored setting key backing the Analytics toggle. Records the OPT-OUT. */
export const ANALYTICS_OPT_OUT_SETTING = 'analytics_opt_out';

/** Stored value that means "the user turned analytics off". */
const OPTED_OUT = '1';

/**
 * Analytics are ON unless the stored opt-out flag is explicitly '1'.
 * Pure, so the default-on semantics are unit-testable without a database.
 */
export function isAnalyticsOn(storedRaw: string | undefined | null): boolean {
  return storedRaw !== OPTED_OUT;
}

/** Map an Analytics on/off choice back to the stored opt-out flag ('0' | '1'). */
export function optOutValueForAnalytics(on: boolean): string {
  return on ? '0' : OPTED_OUT;
}

/**
 * Synchronous mirror of the stored choice. Starts OPEN — see the module note on
 * why analytics defaults ON while consent is unknown (opt-out, non-PII).
 */
let enabled = true;

/** Whether capture is permitted RIGHT NOW. The gate `captureEvent` consults. */
export function isAnalyticsEnabled(): boolean {
  return enabled;
}

/**
 * Prime the synchronous mirror from the database. Called once at startup, after
 * the database is open. Never throws — an analytics gate that crashes the app it
 * is meant to observe would be worse than no analytics — and any failure leaves
 * the gate in its default-ON state (opt-out semantics).
 */
export async function loadAnalyticsConsent(): Promise<boolean> {
  try {
    enabled = isAnalyticsOn(await getSetting(ANALYTICS_OPT_OUT_SETTING));
  } catch {
    enabled = true;
  }
  return enabled;
}

/**
 * Prime the mirror synchronously, for callers already past database init that
 * cannot await (the same need `getSettingSync` exists for). Never throws.
 */
export function loadAnalyticsConsentSync(): boolean {
  try {
    enabled = isAnalyticsOn(getSettingSync(ANALYTICS_OPT_OUT_SETTING));
  } catch {
    enabled = true;
  }
  return enabled;
}

/**
 * Persist a new choice AND apply it immediately.
 *
 * The mirror is updated BEFORE the awaited write so that turning analytics off
 * stops capture on the very next line rather than after a round-trip to SQLite —
 * the user tapped the switch, so nothing more may be sent, whatever the write does.
 */
export async function setAnalyticsConsent(on: boolean): Promise<void> {
  enabled = on;
  await setSetting(ANALYTICS_OPT_OUT_SETTING, optOutValueForAnalytics(on));
}

/** TEST-ONLY: force the mirror without touching the database. */
export function __setAnalyticsEnabledForTests(next: boolean): void {
  enabled = next;
}
