// Learn more: https://docs.expo.dev/guides/customizing-metro/
const path = require('path');

const { getSentryExpoConfig } = require('@sentry/react-native/metro');

/**
 * Give every bundle a Sentry DEBUG ID (SYMBOLICATION FIX).
 *
 * A released bundle is minified Hermes bytecode, so a crash arrives as
 * `index.android.bundle:1:452710` unless Sentry can pair it with the matching
 * source map. The pairing is done by a debug ID: Expo's serializer already
 * derives one per output chunk from the chunk's content hash and writes it into
 * the `.map` as `debugId`. What was missing is the runtime half — this plugin
 * prepends a module that registers the same ID as `_sentryDebugIds` (findable in
 * the built bundle as the string `sentry-dbid-<uuid>`), which is how the SDK
 * knows to report it with every event. Maps upload against that ID, so
 * symbolication stops depending on `release`/`dist` agreeing.
 *
 * Build 36 shipped without this: source maps uploaded fine, but the bundle
 * announced no debug ID, so nothing ever resolved against them.
 *
 * Do not grep a bundle for `__sentry_debug_ids__` — that is the older Sentry
 * bundler-plugin spelling and reports a false negative here.
 *
 * WHY `getSentryExpoConfig` AND NOT `withSentryConfig`. The wrapper form
 * (`module.exports = withSentryConfig(config)`) is the one in Sentry's generic
 * React Native docs, and it does NOT work on this Expo version — it replaces
 * `serializer.customSerializer` with one that expects the classic
 * `{ code, map }` return, while Expo SDK 56 serializes to a multi-artifact
 * result. Every export dies before writing anything:
 *
 *     TypeError: Cannot read properties of undefined (reading 'match')
 *       at determineDebugIdFromBundleSource (…/tools/utils.js:37:24)
 *
 * `getSentryExpoConfig` is the Expo-specific entry point for exactly this
 * reason: it calls Expo's own `getDefaultConfig` with an extra
 * `unstable_beforeAssetSerializationPlugins` hook, so Expo keeps its serializer
 * and Sentry contributes one premodule. Do not "simplify" this back to the
 * wrapper form.
 *
 * It is a drop-in for `getDefaultConfig(__dirname)` and returns a plain Metro
 * config, so the two customisations below still apply on top of it and are
 * still the last word.
 */
const config = getSentryExpoConfig(__dirname);

/**
 * Keep co-located `*.test.*` / `*.spec.*` files OUT OF THE APP BUNDLE.
 *
 * Expo Router builds the route tree from `require.context('./src/app', …)`, so
 * EVERY module under `src/app` becomes a route — which turned the co-located
 * guard test `src/app/(tabs)/circles.test.tsx` into a phantom `circles.test`
 * route (and, being under the tabs group, a 6th "circles.test" tab that shipped
 * to production). Any other co-located test file under `src/app` would do the
 * same (e.g. `person/[id].test.tsx`, `new-contact.test.tsx`).
 *
 * Blocking these files from Metro's module resolution removes them from the
 * bundle entirely, so `require.context` never sees them and no test route is
 * emitted. Jest is unaffected — it uses the `jest-expo` transformer/haste map,
 * not Metro's `blockList` — so the tests still run and stay co-located per repo
 * convention.
 *
 * The pattern is anchored to THIS repo's `src/` tree (via `__dirname`) so it can
 * never match a `*.test.*` file inside `node_modules` that a dependency might
 * require at runtime.
 */
const escapeForRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const projectSrc = escapeForRegExp(path.join(__dirname, 'src'));
const projectTestFiles = new RegExp(`^${projectSrc}[/\\\\].*\\.(test|spec)\\.[jt]sx?$`);

// Merge with any existing blockList (RegExp or array) rather than overwriting,
// so Expo's defaults / worktree exclusions are preserved.
const existingBlockList = config.resolver.blockList;
config.resolver.blockList = existingBlockList
  ? [...(Array.isArray(existingBlockList) ? existingBlockList : [existingBlockList]), projectTestFiles]
  : projectTestFiles;

/**
 * Let Metro resolve `.wasm` as an asset (WEB EXPORT FIX).
 *
 * `expo-sqlite`'s web build (`web/worker.ts`) statically imports
 * `./wa-sqlite/wa-sqlite.wasm`. That file ships inside the package, but `.wasm`
 * is not in Metro's default `assetExts` (nor `sourceExts`), so `expo export
 * --platform web` fails with "Unable to resolve module ./wa-sqlite/wa-sqlite.wasm"
 * and the Electron desktop build (which loads `dunbar-app/dist`) can't be produced.
 *
 * Registering `wasm` as an asset extension lets the resolver find it and the web
 * bundle completes. This is inert for native (iOS/Android): expo-sqlite uses its
 * native module there and nothing in the native graph imports a `.wasm`, so the
 * mobile bundle output is unchanged.
 */
if (!config.resolver.assetExts.includes('wasm')) {
  config.resolver.assetExts.push('wasm');
}

module.exports = config;
