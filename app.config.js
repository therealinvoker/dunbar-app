// Dynamic Expo config. Expo passes the static app.json in as `config`; we spread
// it through UNCHANGED and only inject the values that must come from the
// environment rather than from a committed file.
//
// Both follow the same contract: the real value comes from an EAS environment
// variable (production environment), which EAS places on process.env during
// `eas update --environment production`. When the env var is absent (local dev,
// plain `expo config`), we fall back to app.json's value and then to an empty
// string, so the feature it gates stays safely dormant.
//
//   MINT_API_SECRET — friend-update backend; empty keeps mint/poll/purge dormant.
//   SENTRY_DSN      — crash/error diagnostics; empty keeps the whole diagnostics
//                     subsystem inert (no handlers installed, no events built, no
//                     network call attempted). See src/lib/diagnostics/config.ts
//                     and docs/diagnostics.md.
//   DUNBAR_PROBE    — arms the on-device PERF/undo diagnostic for ONE publish. Absent
//                     (the normal case) means `extra.undoDebug` is false and the whole
//                     diagnostic is inert: no timers, no LAN POSTs, no string work. It
//                     exists so re-arming a capture is a single command instead of a
//                     code edit that has to be remembered and reverted — the same
//                     lesson as DEBUG_LOG_URL below. See src/lib/undo-debug.ts and
//                     docs/debug-log-capture.md.
//   DEBUG_LOG_URL   — pins the probe's LAN sink for a one-off capture. Normally unset,
//                     so the mDNS fallback in src/lib/undo-debug.ts is used (which is
//                     the point: an IP baked into a shipped bundle goes stale).
//   POSTHOG_PROJECT_TOKEN — PostHog public project token; absent keeps the SDK
//                     disabled (no events sent, no network call attempted).
//   POSTHOG_HOST    — PostHog ingest host; defaults to the US cloud when absent.
const truthy = (value) => value === '1' || value === 'true';

module.exports = ({ config }) => ({
  ...config,
  extra: {
    ...config.extra,
    mintApiSecret: process.env.MINT_API_SECRET ?? config.extra?.mintApiSecret ?? '',
    sentryDsn: process.env.SENTRY_DSN ?? config.extra?.sentryDsn ?? '',
    undoDebug: truthy(process.env.DUNBAR_PROBE) || config.extra?.undoDebug === true,
    debugLogUrl: process.env.DEBUG_LOG_URL ?? config.extra?.debugLogUrl ?? '',
    posthogProjectToken: process.env.POSTHOG_PROJECT_TOKEN ?? config.extra?.posthogProjectToken ?? '',
    posthogHost: process.env.POSTHOG_HOST ?? config.extra?.posthogHost ?? 'https://us.i.posthog.com',
  },
});
