/**
 * Diagnostics configuration, read from the OTA-safe `expo.extra` block in
 * app.json (via expo-constants) so it can be armed without a native rebuild —
 * exactly the pattern `lib/config.ts` uses for the friend-update backend and the
 * shared-circle relay.
 *
 * DORMANT UNTIL CONFIGURED. `sentryDsn` is an EMPTY STRING in app.json. While it
 * is empty {@link isDiagnosticsConfigured} is false and the entire subsystem is
 * inert: no global handlers are installed, no events are built, no network call
 * is attempted. That is the same "ships safely before the backend exists" contract
 * as `isFriendUpdateBackendConfigured`, and it is why this change can land, be
 * tested and be reviewed before anyone creates a Sentry project.
 *
 * TO ARM IT: set the `SENTRY_DSN` environment variable in the EAS `production`
 * environment (app.config.js injects it into `expo.extra.sentryDsn` at resolve
 * time, mirroring `MINT_API_SECRET`) and ship an OTA update. A DSN is a PUBLIC,
 * write-only credential — it is embedded in every shipped client by design — but
 * it is still not committed here, so the repository carries no account binding.
 */

import Constants from 'expo-constants';

const extra = (Constants.expoConfig?.extra ?? {}) as Record<string, unknown>;

/**
 * The Sentry DSN. Empty by default so the subsystem stays dormant until the human
 * completes the Sentry setup and sets `expo.extra.sentryDsn` (via `SENTRY_DSN`).
 */
export const SENTRY_DSN = typeof extra.sentryDsn === 'string' ? extra.sentryDsn.trim() : '';

/** A validated DSN, normalized into the form handed to `Sentry.init`. */
export type ParsedDsn = {
  /**
   * The DSN as the SDK should receive it: scheme, public key, host, optional path
   * prefix and project id — and NOTHING else. Notably rebuilt rather than passed
   * through, so a DSN pasted with the deprecated `:secret` half does not carry
   * that secret into the SDK, into a log line, or into this object.
   */
  href: string;
  /** The public key half of the DSN. */
  publicKey: string;
  /** The numeric project id the DSN path carries. */
  projectId: string;
};

/**
 * Validate and normalize a Sentry DSN (`https://<publicKey>@<host>/<projectId>`).
 *
 * The SDK does its own parsing, so this exists to decide ONE thing before we call
 * `Sentry.init`: is this DSN usable? Pure and total — it returns null for anything
 * malformed rather than throwing, which is what turns a typo'd DSN in a shipped
 * bundle into "diagnostics quietly off" instead of an exception during startup.
 * Requirement: an unset or broken DSN must produce no init errors.
 *
 * Hand-rolled rather than delegating to `new URL()` because URL parsing differs
 * subtly between Hermes, JSC and the browser this same bundle runs in.
 */
export function parseDsn(dsn: string): ParsedDsn | null {
  if (typeof dsn !== 'string' || dsn.trim() === '') return null;
  const match = /^(https?):\/\/([^:@/]+)(?::[^@/]*)?@([^/]+)\/(.+)$/.exec(dsn.trim());
  if (!match) return null;
  const [, scheme, publicKey, host, path] = match;
  // The project id is the LAST path segment; anything before it is a path prefix
  // (self-hosted Sentry and GlitchTip both support being mounted under a subpath).
  const segments = path.split('/').filter(Boolean);
  const projectId = segments.pop();
  if (!projectId || !/^\d+$/.test(projectId)) return null;
  const prefix = segments.length > 0 ? `/${segments.join('/')}` : '';
  return {
    href: `${scheme}://${publicKey}@${host}${prefix}/${projectId}`,
    publicKey,
    projectId,
  };
}

/** Memoized parse of {@link SENTRY_DSN} — fixed for the life of the JS runtime. */
let parsed: ParsedDsn | null | undefined;

/** The parsed configured DSN, or null when unset/malformed. */
export function configuredDsn(): ParsedDsn | null {
  if (parsed === undefined) parsed = parseDsn(SENTRY_DSN);
  return parsed;
}

/**
 * Whether diagnostics have anywhere to send to. When false EVERY code path in
 * this subsystem must silently no-op, so the app behaves exactly as it did before
 * this feature existed.
 */
export function isDiagnosticsConfigured(): boolean {
  return configuredDsn() !== null;
}

/** Drop the memo so a test can re-parse under a different DSN. */
export function resetDsnCacheForTests(): void {
  parsed = undefined;
}
