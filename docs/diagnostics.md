# Crash/error diagnostics

Opt-out-able crash and error reporting for the **mobile app**, on
[`@sentry/react-native`](https://docs.sentry.io/platforms/react-native/).

**Status: dormant.** No DSN is configured, so the subsystem is completely inert — `Sentry.init` is
never called. Nothing needs to be done to keep it that way; this document is the runbook for the day
someone decides to switch it on.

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

This step is also where the **Expo config plugin** comes in. `npx expo install @sentry/react-native`
asks you to add:

```json
{ "plugins": ["@sentry/react-native"] }
```

**It is deliberately NOT in `app.json` today.** With no Sentry account and no `SENTRY_ORG` /
`SENTRY_PROJECT` / auth token, adding it changes the native build and installs a source-map upload
build phase that has nothing to authenticate to — risking EAS build failures to buy nothing while
the feature is dormant. Add it as part of *this* step, together with the org/project/auth-token
configuration, because it is what wires native crash capture and automatic source-map upload for
**native builds**. (OTA updates need the separate upload described below.)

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

Released JS is minified, so a stack trace arrives as `index.android.bundle:1:452710` unless Sentry
has the matching source map. **This is not automated — it is the one manual step an OTA publish
needs, and without it a crash report is close to unreadable.**

Every event reports a `release`/`dist` pair — Sentry's legacy matching scheme, and still what this app
identifies itself by. (It is *not* what the implemented uploader keys on; see the assessment below.)
`src/lib/diagnostics/index.ts` sets:

- `release` = `dunbar-app@<expo.version>`
- `dist` = the OTA `updateId` when running an OTA, else the native build number, else `dev`

**A source map must be uploaded against exactly those two values.** Changing that shape means
changing the upload, which is why the pair is asserted in `sanitize.test.ts`.

### Where this hooks into `scripts/publish-ota.mjs`

The script builds from a throwaway detached worktree at `HEAD` and, unless `--skip-verify` is passed,
already runs a full `expo export` per platform to verify the bundle:

```js
const outputDir = join(worktree, `dist-${platform}`);
run('npx', ['expo', 'export', '--platform', platform, '--output-dir', outputDir], worktree, { … });
verifyBundle(outputDir, platform, wipSymbols);
// ← source maps for this export exist HERE, and are deleted on the next line
rmSync(outputDir, { recursive: true, force: true });
```

That export writes `.map` files alongside the bundles, so the hook point is **between
`verifyBundle()` and `rmSync()`** — the only moment in the flow where maps for HEAD exist on disk.

### Assessed for this branch: NOT portable, deliberately not wired

Checked while adding the native-safety gate. Two corrections to the premise above, and a verdict.

**Symbolication here matches on a DEBUG ID, not on `release`/`dist`.** The app does still report the
`release`/`dist` pair described above, and Sentry's legacy scheme can still match on it — but the
mechanism `release/1.5.0` actually implements (`scripts/upload-sourcemaps.mjs`) uploads with
`sentry-cli sourcemaps upload --debug-id-reference` and no `--release`/`--dist` at all. That ID is
injected by Sentry's Metro serializer, which `release/1.5.0` gets from
`getSentryExpoConfig()` in `metro.config.js`.

**This branch has no debug IDs in its bundles.** `metro.config.js` here builds with Expo's plain
`getDefaultConfig`. Verified on a real export from this branch: the map carries a `debugId` (Expo
emits one unaided) but the bundle contains **zero** occurrences of `sentry-dbid`. An app cannot
report an ID it does not carry, so maps uploaded from here would key to an ID no crash event
references. `release/1.5.0` says the same thing in its own code — *"the app cannot report an ID it
does not carry, so nothing will match it"* — and its `app.json` note records the precedent: build 36
shipped without the serializer and **its crash reports are permanently minified.**

So porting `scripts/upload-sourcemaps.mjs` (242 lines plus its test, neither of which exists here)
would produce a step that logs `✓ uploaded N source map(s)` and accomplishes nothing.

**This is a real gap, not a moot one.** `SENTRY_DSN` *is* set in the EAS production environment, so
published updates arm diagnostics — confirmed in the served 1.3.1 manifest, which carries a live
`sentryDsn`. `Sentry.init` runs JS-only, because the 1.3.1 binary has no Sentry native module (the
lookup is non-throwing and degrades to null). Reports from this population arrive, and arrive
minified.

**What a real fix needs**, as its own change rather than a ride-along on a gate:

1. Switch `metro.config.js` to `getSentryExpoConfig()`. This **changes the shipping bundle** — Sentry
   contributes a premodule registering `_sentryDebugIds` — for the most fragile population we have,
   and it cannot be validated from here without a native build.
2. Port `scripts/upload-sourcemaps.mjs` and its test, and run it after publish under
   `eas env:exec production`. Credentials are already in place: `SENTRY_ORG=loi-27`,
   `SENTRY_PROJECT=dunbar-mobile`, `SENTRY_AUTH_TOKEN`.
3. Keep the upload non-fatal — a failed upload must never abort a publish that has already shipped.

Sequence it deliberately with its own verification. Half-wiring it is worse than leaving it off,
because a successful-looking upload stops anyone from asking why reports are unreadable.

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
