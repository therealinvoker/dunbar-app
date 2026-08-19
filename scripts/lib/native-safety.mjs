/**
 * OTA native-module safety: does an exported bundle ask the installed binary for a native module
 * the binary does not contain?
 *
 * WHY THIS EXISTS
 * ---------------
 * An OTA ships JavaScript only. The native side is frozen at whatever the installed build was
 * compiled with, which is what `expo.runtimeVersion` pins. Adding a package that ships native code
 * and publishing it by OTA therefore ships JS that reaches for a module that is not there.
 *
 * That is not a soft failure. An Expo module's binding is evaluated at MODULE SCOPE:
 *
 *     export default requireNativeModule('ExpoStoreReview');   // throws if absent
 *
 * and Metro's own loader turns a module-evaluation throw into a FATAL, not a catchable error:
 *
 *     function guardedLoadModule(moduleId, module) {           // metro-runtime/polyfills/require.js
 *       if (!inGuard && global.ErrorUtils) {
 *         try { return loadModuleImplementation(moduleId, module); }
 *         catch (e) { global.ErrorUtils.reportFatalError(e); }  // ← swallowed, NOT rethrown
 *       }
 *     }
 *
 * `reportFatalError` runs the global handler with `isFatal: true`, which in a release build hands
 * the exception to `NativeExceptionsManager` and terminates the app. Note what this means: the
 * calling code's own `try`/`catch` never sees it. Defensive JS around the `require` does not help,
 * which is exactly how a carefully-guarded review-prompt module still crashed the Today tab on the
 * 1.3.1 OTA. Catching this has to happen BEFORE publishing; it cannot be handled at runtime.
 *
 * HOW IT CHECKS
 * -------------
 * 1. Build the universe of native-module names any installed package can ask for, by scanning
 *    `node_modules` for the call forms that resolve one, and attribute each name to its package.
 * 2. Read which packages are actually linked into the iOS binary from `ios/Podfile.lock`.
 * 3. Report every name the exported bundle mentions whose owning package is NOT linked.
 *
 * Step 3 scans the bundle as bytes rather than parsing it, because a release iOS bundle is Hermes
 * bytecode: the call syntax is gone but the module NAME survives in the string table.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The four ways JS names a native module. Two capture groups because a single alternation cannot
 * reuse one group number; callers read whichever matched.
 */
export const NATIVE_MODULE_CALL_FORMS =
  String.raw`(?:requireNativeModule|requireOptionalNativeModule|requireNativeViewManager)\(\s*['"]([\w.]+)['"]` +
  String.raw`|TurboModuleRegistry\.(?:getEnforcing|get)(?:<[^>]*>)?\(\s*['"]([\w.]+)['"]`;

/** Pull the module name out of one matching line. */
export function parseNativeModuleName(text) {
  const m = text.match(new RegExp(NATIVE_MODULE_CALL_FORMS));
  return m?.[1] ?? m?.[2] ?? null;
}

/** `node_modules/@scope/pkg/build/x.js` → `@scope/pkg`; `node_modules/pkg/...` → `pkg`. */
export function packageOfPath(relPath) {
  const parts = relPath.split('/');
  const i = parts.lastIndexOf('node_modules');
  const head = parts[i + 1];
  if (!head) return null;
  return head.startsWith('@') ? `${head}/${parts[i + 2]}` : head;
}

/**
 * Every package `ios/Podfile.lock` links from `node_modules`. Both spellings matter: React Native
 * pods are declared with `:path:` and Expo modules with `:podspec:`, and missing the latter reports
 * most of the Expo SDK as unlinked.
 */
export function linkedPackagesFromPodfileLock(lockText) {
  const linked = new Set();
  for (const m of lockText.matchAll(/:(?:path|podspec):\s*"?\.\.\/node_modules\/([^"\s]+)"?/g)) {
    const pkg = packageOfPath(`node_modules/${m[1]}`);
    if (pkg) linked.add(pkg);
  }
  return linked;
}

/** Map of native-module name → Set of packages that request it, across all of `node_modules`. */
export function nativeModuleUniverse(repoRoot) {
  let raw;
  try {
    raw = execFileSync(
      'rg',
      ['--no-heading', '--no-line-number', '-o', '-r', '$0', '-e', NATIVE_MODULE_CALL_FORMS, 'node_modules'],
      { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 28 },
    );
  } catch (error) {
    // rg exits 1 on "no matches", which for this query means node_modules is missing or empty.
    if (error.status === 1) return new Map();
    throw error;
  }

  const owners = new Map();
  for (const line of raw.split('\n')) {
    if (!line) continue;
    const sep = line.indexOf(':');
    if (sep < 0) continue;
    const name = parseNativeModuleName(line.slice(sep + 1));
    const pkg = packageOfPath(line.slice(0, sep));
    if (!name || !pkg) continue;
    if (!owners.has(name)) owners.set(name, new Set());
    owners.get(name).add(pkg);
  }
  return owners;
}

/** Every JS / Hermes artifact under an export directory. */
export function bundleFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) bundleFiles(full, out);
    else if (/\.(js|hbc)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/**
 * Which universe names the bundle mentions.
 *
 * Plain substring, deliberately. A word-boundary match is tighter but can MISS a name when the
 * Hermes string table happens to butt it against another entry, and a miss here is the one failure
 * mode that matters — it would let an unlinked module through. Over-reporting a name that is
 * present but unused is harmless, because such a name is linked anyway and never reaches the
 * unlinked list.
 */
export function namesInBundle(dir, universe) {
  const blobs = bundleFiles(dir).map((f) => readFileSync(f, 'latin1'));
  const present = new Set();
  for (const name of universe.keys()) {
    if (blobs.some((b) => b.includes(name))) present.add(name);
  }
  return present;
}

/**
 * Names in the bundle whose every owning package is absent from the binary. A name owned by
 * several packages is safe if ANY of them is linked — that is the one that will answer for it.
 */
export function unlinkedNames({ names, universe, linked }) {
  const offenders = [];
  for (const name of names) {
    const owners = [...(universe.get(name) ?? [])];
    if (owners.length > 0 && !owners.some((pkg) => linked.has(pkg))) {
      offenders.push({ name, owners });
    }
  }
  return offenders.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Full check for one exported bundle.
 *
 * Returns `{ skipped }` when linkage cannot be established — `ios/Podfile.lock` is a prebuild
 * artifact and is not committed, so a machine that has never run `expo prebuild` genuinely cannot
 * answer the question. Reporting that honestly beats a green tick that checked nothing.
 */
export function checkBundle({ repoRoot, bundleDir, podfileLockPath = join(repoRoot, 'ios/Podfile.lock') }) {
  if (!existsSync(podfileLockPath)) {
    return { skipped: 'no ios/Podfile.lock — run `npx expo prebuild -p ios` to enable this check' };
  }
  const universe = nativeModuleUniverse(repoRoot);
  const linked = linkedPackagesFromPodfileLock(readFileSync(podfileLockPath, 'utf8'));
  const names = namesInBundle(bundleDir, universe);
  return { skipped: null, universe, linked, names, offenders: unlinkedNames({ names, universe, linked }) };
}
