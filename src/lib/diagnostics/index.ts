/**
 * Crash/error diagnostics for the Dunbar MOBILE app, on `@sentry/react-native`.
 *
 * ── THE FOUR GATES ──────────────────────────────────────────────────────────
 * Nothing leaves the device unless ALL of these hold, checked in this order:
 *   1. running on native      (iOS/Android — the web export stays inert, below)
 *   2. a DSN is configured    (./config.ts — dormant, and UNINITIALIZED, when unset)
 *   3. the user has not opted out (./consent.ts — on by default, persisted, synced)
 *   4. the event survives the scrubbers (./sanitize.ts over ./scrub.ts)
 *
 * Gate 2 is the one that matters for shipping this before a Sentry account
 * exists: with an empty DSN `Sentry.init` is NEVER CALLED, so there is no SDK
 * client, no integrations, no global handlers and no transport. The app behaves
 * exactly as it did before this feature existed — not "initialized but silent".
 *
 * ── WHY NATIVE ONLY ─────────────────────────────────────────────────────────
 * This same source ships as an Expo Web export that the `dunbar-desktop` Electron
 * shell embeds. `@sentry/react-native` targets native; its web story is a
 * different package with a different init. The desktop shell already has its own
 * diagnostics path (`dunbar-desktop/lib/diagnostics/redact.js`), and the brief for
 * this work is the mobile app, so `Platform.OS === 'web'` returns early and the
 * desktop bundle is byte-for-byte unaffected at runtime.
 *
 * ── WHY THE SCRUBBERS ARE NOT JUST CONFIGURATION ────────────────────────────
 * `init` below sets `sendDefaultPii: false`, drops every breadcrumb-producing and
 * screen-capturing integration, and sets `maxBreadcrumbs: 0`. ./sanitize.ts then
 * deletes the same fields BY NAME on every event anyway. That redundancy is the
 * point: a Dunbar database is a person's entire social graph, and one new
 * default-on integration in a future SDK release must not be able to widen what
 * leaves the device. See ./sanitize.ts and ./scrub.ts.
 *
 * ── A NATIVE BUILD IS REQUIRED BEFORE ARMING ────────────────────────────────
 * `@sentry/react-native` ships native code, so a DSN must not be switched on by
 * OTA alone — the JS would be looking for a native module the installed binary
 * does not have. The order is: land this, ship a native build, THEN set the DSN.
 * `docs/diagnostics.md` is the runbook; the DSN gate is what makes the interim
 * safe, since an unset DSN never touches the SDK at all.
 */

import * as Sentry from '@sentry/react-native';
import { Platform } from 'react-native';

import { getOrCreateAnonId } from '@/lib/analytics';
import { readClientIdentityFacts } from '@/lib/client-identity';

import { configuredDsn, isDiagnosticsConfigured } from './config';
import { isDiagnosticsEnabled, loadDiagnosticsConsent } from './consent';
import { sanitizeBreadcrumb, sanitizeEvent } from './sanitize';
import { setRedactionVocabulary } from './scrub';

export {
  DIAGNOSTICS_OPT_OUT_SETTING,
  isDiagnosticsOn,
  optOutValueForDiagnostics,
  setDiagnosticsConsent,
} from './consent';
export { isDiagnosticsConfigured } from './config';
export { setRedactionVocabulary } from './scrub';

/**
 * Integrations removed from the SDK defaults.
 *
 * Each one either produces breadcrumbs (the likeliest carrier of a contact name
 * or a relay URL), captures the SCREEN, or attaches request/dependency detail
 * this app has no business transmitting. Names that no longer exist in a future
 * SDK simply match nothing, so this list is safe to outlive a version bump.
 */
const DROPPED_INTEGRATIONS = new Set<string>([
  'Breadcrumbs', // console, fetch/XHR, history and DOM breadcrumbs
  'HttpContext', // request URL + headers
  'HttpClient', // failed-request capture (URLs, status, headers)
  'ModulesLoader', // the dependency list
  'Screenshot', // a picture of whatever the user had open
  'ViewHierarchy', // the rendered tree, including text content
  'MobileReplay', // session replay
  'UserInteraction', // tap/gesture breadcrumbs
  'ConsoleLogging', // console capture as structured logs
  'LogEnricher',
]);

/** Whether {@link initDiagnostics} has already run. Guards against a double install. */
let installed = false;

/** Memoized anonymous install id — the same one the existing PostHog events use. */
let installId: string | null = null;

/**
 * The `release` a report is filed under, and the `dist` that distinguishes builds
 * within it. This pair IS the source-map contract: symbolication only works when
 * the map was uploaded against the same two values, so changing the shape here
 * means changing the upload in the publish flow. See `docs/diagnostics.md`.
 *
 * `dist` is the OTA update id when running an OTA, the native build number when
 * running the embedded bundle — i.e. it identifies the exact JS that threw.
 */
function releaseAndDist(): { release: string; dist: string } {
  const facts = readClientIdentityFacts();
  const version = facts.appVersion ?? '0.0.0';
  const dist = (() => {
    if (!facts.updatesEnabled) return 'dev';
    if (facts.isEmbeddedLaunch) return facts.nativeBuild ?? 'embedded';
    return facts.updateId ?? facts.nativeBuild ?? 'embedded';
  })();
  return { release: `dunbar-app@${version}`, dist };
}

/**
 * Install diagnostics and prime the consent gate.
 *
 * Call once, from the root layout, AFTER the database is open — the consent gate
 * is a `settings` read, and an opted-out user must get no SDK client at all.
 * Safe to call again; the second call is a no-op. Returns whether diagnostics
 * ended up active.
 *
 * TOTAL: every failure path is swallowed and reported as "not active". A
 * diagnostics subsystem that can throw during startup is a bug generator, not a
 * bug finder — which is also why a malformed DSN degrades to off (see
 * `parseDsn` in ./config.ts) rather than reaching `Sentry.init`.
 */
export async function initDiagnostics(): Promise<boolean> {
  if (installed) return isDiagnosticsEnabled();
  installed = true;
  try {
    // The web export shares this bundle; see the note at the top of this file.
    if (Platform.OS === 'web') return false;
    // Gate before anything else, so an opted-out user mints no identifiers and
    // gets no client. Consent is read first because it is the user's decision.
    const consented = await loadDiagnosticsConsent();
    if (!consented) return false;
    const dsn = configuredDsn();
    if (!dsn) return false;

    installId = await getOrCreateAnonId().catch(() => null);
    const { release, dist } = releaseAndDist();

    Sentry.init({
      dsn: dsn.href,
      release,
      dist,
      environment: __DEV__ ? 'development' : 'production',

      // ── privacy ──────────────────────────────────────────────────────────
      /** Never attach IP, cookies, headers or user identity inferred by the SDK. */
      sendDefaultPii: false,
      /** No breadcrumb may even be recorded, let alone sent. */
      maxBreadcrumbs: 0,
      /** Both of these capture the SCREEN; the screen is the user's data. */
      attachScreenshot: false,
      attachViewHierarchy: false,
      /** Failed-request capture would carry relay URLs and payloads. */
      enableCaptureFailedRequests: false,
      /** No sessions: release health would add a second stream we don't need. */
      enableAutoSessionTracking: false,

      // ── scope: errors only, no performance/profiling data ────────────────
      tracesSampleRate: 0,
      enableAutoPerformanceTracing: false,

      integrations: (defaults) =>
        defaults.filter((integration) => !DROPPED_INTEGRATIONS.has(integration.name)),

      /**
       * The last gate. Re-checks consent on EVERY event rather than trusting the
       * client to have been shut down, so the instant the user flips the toggle
       * off nothing more is transmitted — even an event already queued inside the
       * SDK. Then the whole payload goes through the scrubbers.
       */
      beforeSend: (event) => {
        try {
          if (!isDiagnosticsEnabled()) return null;
          return sanitizeEvent(event, installId);
        } catch {
          // A scrubber that throws must drop the event, never ship it raw.
          return null;
        }
      },

      /**
       * Belt to `maxBreadcrumbs: 0`'s braces. Anything that still reaches here is
       * dropped outright when its category is a content/network carrier, and
       * scrubbed to category + scrubbed message otherwise.
       */
      beforeBreadcrumb: (breadcrumb) => {
        try {
          return sanitizeBreadcrumb(breadcrumb);
        } catch {
          return null;
        }
      },
    });

    return true;
  } catch {
    // Includes the case where the native module is missing because the DSN was
    // armed by OTA ahead of a native build — degrade to off, never crash launch.
    return false;
  }
}

/**
 * Report a handled error on purpose, from a `catch` that would otherwise swallow
 * it. Fire-and-forget and TOTAL: with diagnostics unconfigured, opted out, or the
 * SDK uninitialized, this is a no-op.
 *
 * The `origin` is a FIXED string naming the call site, never interpolated data —
 * it becomes a tag, and tags are scrubbed but not meant to need it.
 */
export function reportError(error: unknown, options: { origin: string } = { origin: 'manual' }): void {
  try {
    if (Platform.OS === 'web') return;
    if (!isDiagnosticsConfigured() || !isDiagnosticsEnabled()) return;
    Sentry.captureException(error, { tags: { origin: options.origin } });
  } catch {
    // Never let the reporter become the failure.
  }
}

/**
 * Prime the scrubber's exact-match vocabulary from the local database.
 *
 * This is the scrubber's strongest rule, because it does not guess: the app knows
 * the real names in this database, so it can redact them however they were
 * interpolated or capitalized. Wired separately from {@link initDiagnostics}
 * because it needs the people table, which loads later than the settings row the
 * consent gate reads.
 *
 * Names never leave the device as a result of this call — they are used only to
 * RECOGNIZE and delete themselves from outgoing strings. Best-effort: a failure
 * leaves the mechanical rules in place, which is the design.
 */
export async function primeRedactionVocabulary(
  loadNames: () => Promise<readonly string[]>,
): Promise<void> {
  try {
    if (!isDiagnosticsConfigured() || !isDiagnosticsEnabled()) return;
    setRedactionVocabulary(await loadNames());
  } catch {
    // Mechanical rules only — acceptable, and better than a failed startup.
  }
}

/** TEST-ONLY: allow a fresh `initDiagnostics` in the same module registry. */
export function __resetDiagnosticsForTests(): void {
  installed = false;
  installId = null;
}
