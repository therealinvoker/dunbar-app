// Learn more: https://docs.expo.dev/guides/customizing-metro/
const path = require('path');

const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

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

module.exports = config;
