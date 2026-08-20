# Crash/error diagnostics

Opt-out-able crash and error reporting for the **mobile app**, on
[`@sentry/react-native`](https://docs.sentry.io/platforms/react-native/).

**Status: dormant, but no longer blocked.** No DSN is configured, so the subsystem is still
completely inert — `Sentry.init` is never called. What changed with the **1.5.0 native build** is
that the two things which could only be done by a binary are now done: `@sentry/react-native` is
linked into the app (`RNSentry` in `ios/Podfile.lock`) and its Expo config plugin is in `app.json`.
Arming is therefore now a pure configuration step — set `SENTRY_DSN` (and the upload credentials, see
step 2) in the EAS `production` environment — with no further native build required.

Code lives in [`src/lib/diagnostics/`](../src/lib/diagnostics/):

| File | Role |
| --- | --- |
| `config.ts` | Reads + validates the DSN from `expo.extra.sentryDsn`. Malformed ⇒ off, not an error. |
| `consent.ts` | The user's choice. On by default, persisted, and the synchronous runtime gate. |
| `scrub.ts` | The string scrubber — names, emails, phones, paths, URLs, ids. Pure. |
| `sanitize.ts` | The event/breadcrumb denylist used by `beforeSend` / `beforeBreadcrumb`. Pure. |
| `index.ts` | `Sentry.init` and the four gates. |

## The promise, and how it is enforced

Dunbar's user-facing promise is that message and contact content never leaves the device, and a
Dunbar database *is* a person's entire social graph. Diagnostics therefore carry **shapes, types,
code locations and counts — never data**.

Four gates, all of which must hold before anything is transmitted:

1. **Native only.** `Platform.OS === 'web'` returns early, so the Expo Web export that
   `dunbar-desktop` embeds is unaffected. (The desktop shell has its own redaction path in
   `dunbar-desktop/lib/diagnostics/redact.js`.)
2. **A DSN is configured.** Unset ⇒ `Sentry.init` is never called: no client, no integrations, no
   global handlers, no transport.
3. **The user has not opted out.** Re-checked inside `beforeSend` on *every* event, so flipping the
   toggle off stops transmission immediately — including events already queued in the SDK.
4. **The scrubbers pass.** Every free-form string is rewritten; the forbidden fields are deleted.

### What the SDK is configured not to do

`Sentry.init` sets `sendDefaultPii: false`, `maxBreadcrumbs: 0`, `attachScreenshot: false`,
`attachViewHierarchy: false`, `enableCaptureFailedRequests: false`, `enableAutoSessionTracking:
false`, `tracesSampleRate: 0`, and drops these default integrations: `Breadcrumbs`, `HttpContext`,
`HttpClient`, `ModulesLoader`, `Screenshot`, `ViewHierarchy`, `MobileReplay`, `UserInteraction`,
`ConsoleLogging`, `LogEnricher`.

**`sanitize.ts` then deletes the same fields by name anyway.** That redundancy is deliberate: a
future SDK release that adds a default-on integration, or renames an option so it is silently
ignored, must not be able to widen what leaves the device. Configuration is the first layer; code is
the layer that holds.

### The scrubbing rules

Applied by `scrub.ts` in a load-bearing order (ids before phones, URLs before everything, so each
rule only sees text no earlier rule claimed):

| Input | Becomes |
| --- | --- |
| `jane.smith@example.com` | `[email]` |
| `+14155550123`, `(415) 555-0123`, `4155550123` | `[phone]` |
| `Jane Smith` (two capitalized words) | `[name]` |
| `failed for Jane` (capitalized word after a preposition) | `for [name]` |
| Any known name from the local database, however capitalized | `[name]` |
| `/Users/jane.smith/…`, `/home/jane/…`, `C:\Users\jane\…` | `/Users/[user]/…` |
| `https://host/api/circle/<id>/members?token=…` | `https://host/api/circle/[id]/members?[redacted]` |
| `/api/circle/<id>/members` (schemeless) | `/api/circle/[id]/members` |
| UUIDs, 16+ hex runs, 24+ char tokens, 5+ digit runs | `[id]` / `[token]` / `[num]` |
| `data:image/png;base64,…` | `[data-uri]` |
| Any quoted span that is not a code identifier | `'[redacted]'` |
| A thrown object | `(Object keys=4)` — never walked |
| `device.name` (iOS default: "Jane's iPhone") | deleted |
| `breadcrumbs`, `request`, `server_name`, `extra`, `modules`, `threads`, `user_report` | deleted |
| Frame `vars`, `pre_context`, `context_line`, `post_context` | deleted |
| Any SDK-collected identity | `{ id: <anonymous install id>, ip_address: null }` |

Two things are kept on purpose because they are the diagnostic signal and are not user data: the
**host** of a failed request, and our own **filenames + line/column positions** (that is what a
source map is matched against — see below).

The scrubber is tuned to destroy data at the cost of some fidelity, never the reverse: it is always
better to ship `failed for [name]` than to name a real person. Rules are unit-tested against
realistic dirty payloads in `scrub.test.ts` and `sanitize.test.ts`.

## Turning it on

Diagnostics need **three** things, in this order. The order matters.

### 1. Create a Sentry project and get a DSN

Create a project (platform: *React Native*) and copy its DSN. It looks like
`https://<publicKey>@o<org>.ingest.sentry.io/<projectId>`. A DSN is a **public, write-only**
credential — it ships in every client by design — but it is deliberately **not committed** here, so
the repo carries no account binding.

### 2. Ship a native build first

> [!IMPORTANT]
> `@sentry/react-native` ships **native code**. Do not arm the DSN by OTA alone — the JS would look
> for a native module the installed binary does not have. Ship a native build (EAS `production`
> profile) at the version that includes this package, *then* set the DSN.

The DSN gate is what makes the interim safe: until a DSN is set, `Sentry.init` is never called, so an
OTA published before the native build never touches the SDK.

This step is also where the **Expo config plugin** comes in:

```json
{ "plugins": ["@sentry/react-native"] }
```

**✅ DONE as of the 1.5.0 native build** — it is now in `app.json`, and `expo-store-review` /
`expo-localization` landed in the same build. `ios/Podfile.lock` links `RNSentry`, so the JS is no
longer looking for a native module the binary lacks.

> [!WARNING]
> **The plugin's upload phase fails builds when it has no credentials.** It adds Xcode build phases
> that run `sentry-cli` to upload source maps and debug symbols, and those scripts emit `error:`
> (not a warning) when the upload fails — see `scripts/sentry-xcode.sh` and
> `scripts/sentry-xcode-debug-files.sh` in the package. With no `SENTRY_ORG` / `SENTRY_PROJECT` /
> `SENTRY_AUTH_TOKEN` there is nothing to authenticate to, so a build without them must set
> `SENTRY_DISABLE_AUTO_UPLOAD=true` in its environment, which makes both phases skip with a notice.
> The 1.5.0 *verification* build was made that way.

**✅ The EAS `production` environment now has all three**, so `SENTRY_DISABLE_AUTO_UPLOAD` is **not**
set for production builds and the upload phases run for real:

| Variable | Value | Visibility |
| --- | --- | --- |
| `SENTRY_ORG` | `loi-27` | plaintext |
| `SENTRY_PROJECT` | `dunbar-mobile` | plaintext |
| `SENTRY_AUTH_TOKEN` | organization auth token, `org:ci` scope | sensitive |

`org:ci` is the right scope and deliberately narrow: it can create releases and upload artifacts, but
**cannot read or delete them**. `sentry-cli projects list`, `releases delete` and the project `keys/`
endpoint all return 403 with it — that is expected, not a misconfiguration. Verify uploads through the
Sentry UI or with a broader token.

> [!IMPORTANT]
> **This org has EU data residency** (note the `ingest.de.sentry.io` host in the DSN). Do **not** set
> `SENTRY_URL` to work around it. The organization auth token embeds its own `region_url`
> (`https://de.sentry.io`), `sentry-cli` routes there automatically, and a manually-set `SENTRY_URL`
> is *overridden* with a warning. The generated `ios/sentry.properties` says
> `defaults.url=https://sentry.io/`, which looks wrong but is harmless for the same reason.

Builds that are **not** run against the `production` environment — a local `expo run:ios --configuration
Release`, or the `development` / `preview` EAS profiles — still have no credentials, and so still need
`SENTRY_DISABLE_AUTO_UPLOAD=true` in the environment to keep the Xcode phase from failing the build.

Note what the plugin is and is not responsible for. Native crash capture works from autolinking plus
the `Sentry.init` this repo already calls; the plugin's job is the source-map and debug-symbol
upload that makes those reports *readable*. (OTA updates need the separate upload described below.)

### 3. Set `SENTRY_DSN` and publish

Set `SENTRY_DSN` in the EAS **production** environment. `app.config.js` injects it into
`expo.extra.sentryDsn` at config-resolve time, mirroring how `MINT_API_SECRET` already works, so it
is never committed:

```js
sentryDsn: process.env.SENTRY_DSN ?? config.extra?.sentryDsn ?? '',
```

Then `npm run publish:ota`. Verify with a deliberate throw in a dev build and confirm the event
arrives with `[name]` / `[email]` placeholders rather than real values.

To turn it back off: unset `SENTRY_DSN` and publish. The whole subsystem goes inert again.

## Source maps (required to read any report)

Released JS is minified Hermes bytecode, so a stack trace arrives as
`index.android.bundle:1:452710` unless Sentry has the matching source map. **This is automated on
both paths now** — the Xcode build phase for native builds, `scripts/publish-ota.mjs` for OTAs.

### What actually does the matching: the debug ID

Symbolication pairs a bundle with its map by **debug ID** — a UUID that Expo's Metro serializer
derives from the bundle's content hash and writes into the `.map` as `debugId`. It only becomes
usable if the *bundle* also announces the same ID at runtime, which is what the Sentry serialization
plugin adds:

```js
// metro.config.js
const { getSentryExpoConfig } = require('@sentry/react-native/metro');
const config = getSentryExpoConfig(__dirname);
```

> [!WARNING]
> **Use `getSentryExpoConfig`, not the `withSentryConfig(config)` wrapper** from Sentry's generic
> React Native docs. The wrapper replaces `serializer.customSerializer` with one that expects a
> classic `{ code, map }` return; Expo SDK 56 serializes to a multi-artifact result, so every export
> dies with `TypeError: Cannot read properties of undefined (reading 'match')` before writing
> anything. `getSentryExpoConfig` is a drop-in for `getDefaultConfig` that registers Sentry through
> Expo's own `unstable_beforeAssetSerializationPlugins` hook instead.

Grep the shipped bundle for `sentry-dbid-` to confirm it is there. Note the spelling: older Sentry
bundler plugins used `__sentry_debug_ids__`, and searching a bundle for *that* name reports a false
negative — @sentry/react-native 7.x emits `_sentryDebugIds` and `sentry-dbid-<uuid>`.

**This is what build 36 was missing.** Its maps uploaded correctly (a 23.2 MB `main.jsbundle.map`
under debug ID `c061553a-…`), but `metro.config.js` was not wired up, so the shipped bundle
announced no ID and nothing ever resolved against them. Its *embedded* bundle stays that way
permanently — it cannot be fixed without a new binary. A device that takes an OTA runs the OTA
bundle, which is symbolicated.

### `release` / `dist` no longer gate symbolication

`src/lib/diagnostics/index.ts` still sets them, and they are still worth having for grouping:

- `release` = `dunbar-app@<expo.version>`
- `dist` = the OTA `updateId` when running an OTA, else the native build number, else `dev`

They are asserted in `sanitize.test.ts`. Note that they **do not agree with what the native build
uploads**: sentry-cli's Xcode phase files maps under its own convention,
`com.dunbarapp.mobile@1.5.0+36`. That discrepancy is cosmetic now that debug IDs do the matching, and
it is deliberately left alone — renaming the runtime release would fragment the Sentry release
history and change shipped behaviour for no functional gain. If you want them to line up, set
`SENTRY_RELEASE` (and `SENTRY_DIST`) in the EAS build environment so the *upload* adopts the app's
name; that takes effect on the next native build, not by OTA.

### How an OTA uploads its maps

The Xcode phase only runs for native builds. `eas update` re-bundles with Metro and never touches
Xcode, so an OTA needs its own upload — `scripts/upload-sourcemaps.mjs`, which
`scripts/publish-ota.mjs` runs automatically after a successful publish:

```
npx eas env:exec production "node scripts/upload-sourcemaps.mjs <worktree>/dist"
```

Three details make that work:

- **It uploads what actually shipped.** `eas update` leaves its export in `--input-dir` (default
  `dist`) inside the same scratch worktree, so those are the published bytes and their maps carry the
  debug IDs devices will report. No inference required. (The old objection here — that a local
  verification export has a different `dist` from the published update — dissolved with debug IDs,
  and in any case `extra.*` values like `MINT_API_SECRET` travel in the update manifest rather than
  the bundle, so they do not change the bundle hash at all.)
- **Credentials come from EAS, not the machine.** `SENTRY_AUTH_TOKEN` / `SENTRY_ORG` /
  `SENTRY_PROJECT` live in the EAS `production` environment, so the upload runs under
  `eas env:exec production`.
- **It is never fatal.** By the time it runs the update is live; a failed upload costs readable
  stack traces and nothing else, so it warns through the script's `warnings` channel and the operator
  can re-run the command by hand.

The upload is keyed by debug ID alone — no `--release`, no `--dist` — so it creates **no Sentry
release**. `--debug-id-reference` is required because a Hermes `.hbc` is a binary blob that
`sentry-cli` cannot scan for an ID; it takes the one from the linked map.

`publish-ota.mjs` also checks each verification export for a debug ID before publishing and warns if
one is missing, so a future regression in `metro.config.js` shows up at publish time rather than the
next time someone tries to read a crash.

## The Settings toggle

**Settings ▸ Privacy ▸ Diagnostics**, on by default.

The stored value records the **opt-out**, not the opt-in (the same inversion `lib/rhythm-nudge.ts`
uses), so an absent row means ON — which is what "on by default" has to mean for an install that
predates the setting. Key: `diagnostics_opt_out` in the `settings` table.

That row **syncs** between phone and paired Mac, and is deliberately *not* on the device-local list
in `data/device-local-settings.ts`: a privacy preference is a decision about the person, not about
one device, so turning diagnostics off on the phone turns them off on the Mac too.

Turning it off updates the in-memory gate *before* the SQLite write resolves, so transmission stops
on the next line rather than after a round-trip, and drops the redaction vocabulary so the names it
held are not kept in memory for a subsystem that is no longer allowed to run.

## What this does and does not capture

Captured: JS exceptions, unhandled promise rejections, and — once a native build ships with the SDK
— native crashes.

**Not** captured, by choice: breadcrumbs of any kind, console output, network requests, performance
and tracing data, sessions/release health, screenshots, view hierarchies, session replay, and local
variables at the throw site. Each is either pure user content on this product or a screen capture.

Per-session budget and de-duplication are handled by the SDK's `Dedupe` integration plus
`maxBreadcrumbs: 0`; there is no separate rate limiter.
