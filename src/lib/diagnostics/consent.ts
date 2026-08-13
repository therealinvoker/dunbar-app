/**
 * The user's diagnostics choice — the ONE gate every report must pass.
 *
 * SHAPE OF THE FLAG (deliberately the same inversion `lib/rhythm-nudge.ts` uses):
 * the stored value records the OPT-OUT, not the opt-in, so the absent/unset state
 * means diagnostics are ON. That is what "on by default" has to mean for an
 * existing install — a stored default would only reach devices that happened to
 * write it.
 *
 *   Diagnostics ON  (default) = no row, or stored value !== '1'
 *   Diagnostics OFF (opted out) = stored value === '1'
 *
 * WHERE IT LIVES: the `settings` table, which SYNCS between the phone and the Mac
 * (see `data/device-local-settings.ts` for the keys that deliberately do not).
 * A privacy preference is a decision about the person, not about one device, so
 * turning diagnostics off on the phone must also turn them off on the paired Mac.
 * Do NOT add this key to the device-local list.
 *
 * WHY A SYNCHRONOUS MIRROR: `sendEvent` runs on error paths, including inside a
 * global handler where awaiting is not safe, so the gate has to be readable
 * without a promise. {@link isDiagnosticsEnabled} reads a module-level mirror that
 * {@link loadDiagnosticsConsent} primes at startup and {@link setDiagnosticsConsent}
 * updates on every toggle. The mirror starts as `false`, not `true`: until the
 * database has actually been read we do not know the user's choice, and the safe
 * answer to "may I transmit?" while unknown is no.
 */

import { getSetting, getSettingSync, setSetting } from '@/data/repository';

import { clearRedactionVocabulary } from './scrub';

/** Stored setting key backing the Diagnostics toggle. Records the OPT-OUT. */
export const DIAGNOSTICS_OPT_OUT_SETTING = 'diagnostics_opt_out';

/** Stored value that means "the user turned diagnostics off". */
const OPTED_OUT = '1';

/**
 * Diagnostics are ON unless the stored opt-out flag is explicitly '1'.
 * Pure, so the default-on semantics are unit-testable without a database.
 */
export function isDiagnosticsOn(storedRaw: string | undefined | null): boolean {
  return storedRaw !== OPTED_OUT;
}

/** Map a Diagnostics on/off choice back to the stored opt-out flag ('0' | '1'). */
export function optOutValueForDiagnostics(on: boolean): string {
  return on ? '0' : OPTED_OUT;
}

/**
 * Synchronous mirror of the stored choice. Starts CLOSED (see the module note):
 * an unprimed gate must not transmit.
 */
let enabled = false;

/** Whether transmission is permitted RIGHT NOW. The only gate `sendEvent` consults. */
export function isDiagnosticsEnabled(): boolean {
  return enabled;
}

/**
 * Prime the synchronous mirror from the database. Called once at startup, after
 * the database is open. Never throws — a diagnostics gate that crashes the app it
 * is meant to observe would be worse than no diagnostics at all — and any failure
 * leaves the gate CLOSED.
 */
export async function loadDiagnosticsConsent(): Promise<boolean> {
  try {
    enabled = isDiagnosticsOn(await getSetting(DIAGNOSTICS_OPT_OUT_SETTING));
  } catch {
    enabled = false;
  }
  return enabled;
}

/**
 * Prime the mirror synchronously, for callers already past database init that
 * cannot await (the same need `getSettingSync` exists for). Never throws.
 */
export function loadDiagnosticsConsentSync(): boolean {
  try {
    enabled = isDiagnosticsOn(getSettingSync(DIAGNOSTICS_OPT_OUT_SETTING));
  } catch {
    enabled = false;
  }
  return enabled;
}

/**
 * Persist a new choice AND apply it immediately.
 *
 * The mirror is updated BEFORE the awaited write so that turning diagnostics off
 * stops transmission on the very next line rather than after a round-trip to
 * SQLite — the user tapped the switch, so nothing more may be sent, whatever the
 * write does. Turning it off also drops the redaction vocabulary, so the person
 * names it held are not kept in memory for a subsystem that is no longer allowed
 * to run.
 */
export async function setDiagnosticsConsent(on: boolean): Promise<void> {
  enabled = on;
  if (!on) clearRedactionVocabulary();
  await setSetting(DIAGNOSTICS_OPT_OUT_SETTING, optOutValueForDiagnostics(on));
}

/** TEST-ONLY: force the mirror without touching the database. */
export function __setDiagnosticsEnabledForTests(next: boolean): void {
  enabled = next;
}
