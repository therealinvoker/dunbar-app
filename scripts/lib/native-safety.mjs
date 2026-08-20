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
 *
 * THREE SYNTACTIC SHAPES, all verified by enumerating every call site in `node_modules` rather than
 * assumed. An earlier form of this pattern only matched the first, and the misses were in the one
 * direction that matters — a name this pattern does not see is a name the gate cannot protect:
 *
 *     requireNativeModule('ExpoDevice')                       // plain
 *     requireNativeModule<ImageManipulator>('ExpoImageMani…')  // generic type argument
 *     (0, _expoModulesCore.requireNativeModule)('ExpoDevice')  // transpiled CJS
 *
 * The generic was allowed only on `TurboModuleRegistry` before, so ~80 `requireNativeModule<T>(…)`
 * sites went unseen — `expo-image-manipulator`'s binding among them. Hence the optional `<…>` and the
 * optional `)` on every form. The generic body excludes parens so a malformed match cannot run past
 * the argument list, and a literal `(` is still required before the quoted name, so
 * `import { requireNativeModule } from 'expo'` is not read as a call.
 *
 * `getEnforcing` is matched WITHOUT its receiver, deliberately. Downlevelling aliases the receiver —
 * TypeScript turns `TurboModuleRegistry?.getEnforcing(x)` into
 * `(_a = …) === null || _a === void 0 ? void 0 : _a.getEnforcing(x)` — so anchoring on
 * `TurboModuleRegistry.` misses it. The name is distinctive enough for a bare match to be safe.
 *
 * `TurboModuleRegistry.get` KEEPS its receiver anchor, and that asymmetry is the point: a bare
 * `.get(` would match every `Map` and cache lookup in the tree. The cost is that an aliased `_a.get(…)`
 * goes unseen, which is acceptable only because `get` returns null instead of throwing — so a name
 * reached solely that way cannot crash a module's evaluation. Never relax `getEnforcing` to match it.
 */
export const NATIVE_MODULE_CALL_FORMS =
  String.raw`(?:\brequireNativeModule|\brequireOptionalNativeModule|\brequireNativeViewManager|\bgetEnforcing)\s*(?:<[^>()]*>)?\s*\)?\s*\(\s*['"]([\w.]+)['"]` +
  String.raw`|\bTurboModuleRegistry\s*\??\.\s*get\s*(?:<[^>()]*>)?\s*\)?\s*\(\s*['"]([\w.]+)['"]`;

/**
 * The same forms, but only where they appear on a COMMENT line.
 *
 * Widening the pattern to accept generics turned a documentation example into a reported offender:
 * `jest-expo`'s test preset carries the line
 *
 *     // Matches requireNativeModule<OptionalGeneric>("ModuleName")
 *
 * which is indistinguishable from a real call site by syntax alone. `jest-expo` is a devDependency
 * that is never bundled, but the placeholder name `ModuleName` still entered the universe with
 * `jest-expo` as its only owner — and that string does occur in a release bundle's table, so the gate
 * failed a clean publish. Packages will keep documenting these APIs, so this is filtered as a class.
 *
 * Anchored at the START of the line, which is the load-bearing detail. A looser "the line contains
 * `//` before the match" test would discard REAL call sites in minified code, where any `https://`
 * earlier on a megabyte-long line would trip it — and dropping a real call site is the one direction
 * that must never happen. A line whose first non-space characters open a comment cannot be code.
 */
export const COMMENTED_CALL_FORMS = String.raw`^\s*(?://|\*|/\*).*?(?:${NATIVE_MODULE_CALL_FORMS})`;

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

/** Every `file → name` occurrence of `pattern` under `node_modules`, one entry per match. */
function scanForCallSites(repoRoot, pattern) {
  let raw;
  try {
    raw = execFileSync(
      'rg',
      ['--no-heading', '--no-line-number', '-o', '-r', '$0', '-e', pattern, 'node_modules'],
      { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 28 },
    );
  } catch (error) {
    // rg exits 1 on "no matches", which for this query means node_modules is missing or empty.
    if (error.status === 1) return [];
    throw error;
  }

  const found = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    const sep = line.indexOf(':');
    if (sep < 0) continue;
    const name = parseNativeModuleName(line.slice(sep + 1));
    if (name) found.push({ file: line.slice(0, sep), name });
  }
  return found;
}

/**
 * Map of native-module name → Set of packages that request it, across all of `node_modules`.
 *
 * Two passes, subtracting the commented occurrences from the total per `file → name` pair. A pair is
 * kept only if it survives, i.e. it occurs at least once OUTSIDE a comment. Subtracting per pair
 * rather than per name is what keeps this safe: a package that both documents a call in a comment and
 * makes it for real still registers the name.
 */
export function nativeModuleUniverse(repoRoot) {
  const tally = new Map();
  const key = (file, name) => `${file}\u0000${name}`;
  for (const { file, name } of scanForCallSites(repoRoot, NATIVE_MODULE_CALL_FORMS)) {
    tally.set(key(file, name), (tally.get(key(file, name)) ?? 0) + 1);
  }
  for (const { file, name } of scanForCallSites(repoRoot, COMMENTED_CALL_FORMS)) {
    const k = key(file, name);
    if (tally.has(k)) tally.set(k, tally.get(k) - 1);
  }

  const owners = new Map();
  for (const [k, count] of tally) {
    if (count <= 0) continue;
    const [file, name] = k.split('\u0000');
    const pkg = packageOfPath(file);
    if (!pkg) continue;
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
 * The runtime version the local prebuild was generated for, or null if it cannot be read.
 *
 * WHY THIS IS NEEDED AT ALL. Linkage comes from `ios/Podfile.lock`, and `ios/` is GITIGNORED — it is
 * whatever `expo prebuild` last produced on this machine, for whatever branch was checked out at the
 * time. The gate has always quietly assumed that prebuild corresponds to the runtime being published.
 * That assumption is true in the ordinary case and unverified, and when it breaks it breaks silently
 * in the approving direction: prebuild against a runtime with MORE native modules than the one being
 * published, and the lock reports modules the target binary does not contain as linked. This repo
 * maintains more than one runtime at a time — the 1.3.1 fix-forward branch exists precisely to serve
 * an older binary — so switching branches and prebuilding is a normal thing to do here.
 *
 * `expo prebuild` writes the runtime into `Expo.plist` via the `expo-updates` config plugin, so the
 * answer is already on disk next to the lock, produced by the same command. No new source of truth,
 * nothing to keep in sync, and it is regenerated by every prebuild.
 *
 * Searched one level deep under `ios/` rather than recursively, to stay out of `Pods/`.
 */
export function prebuildRuntimeVersion(iosDir) {
  if (!existsSync(iosDir)) return null;
  for (const entry of readdirSync(iosDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const plist = join(iosDir, entry.name, 'Supporting/Expo.plist');
    if (!existsSync(plist)) continue;
    const found = readFileSync(plist, 'utf8').match(
      /<key>EXUpdatesRuntimeVersion<\/key>\s*<string>([^<]*)<\/string>/,
    );
    if (found) return found[1].trim();
  }
  return null;
}

/**
 * Full check for one exported bundle.
 *
 * Three outcomes, and the distinction between the first two is the point:
 *
 *   - `{ skipped: <why> }` — linkage cannot be established at all. `ios/Podfile.lock` is an
 *     uncommitted prebuild artifact, so a machine that has never run `expo prebuild` genuinely cannot
 *     answer the question, and neither can one whose prebuild does not say what runtime it is for.
 *     Reporting that honestly beats a green tick that checked nothing.
 *   - `{ mismatch: … }` — linkage CAN be established and is known to describe the wrong binary. This
 *     is not the same epistemic state as "unknown" and must not be reported as one: the lock would
 *     answer questions about a binary this update will never land on.
 *   - otherwise, a real result with `offenders`.
 *
 * `targetRuntimeVersion` is optional so existing callers keep working; when it is omitted the
 * reconciliation is simply not performed.
 */
export function checkBundle({
  repoRoot,
  bundleDir,
  podfileLockPath = join(repoRoot, 'ios/Podfile.lock'),
  iosDir = join(repoRoot, 'ios'),
  targetRuntimeVersion = null,
}) {
  if (!existsSync(podfileLockPath)) {
    return { skipped: 'no ios/Podfile.lock — run `npx expo prebuild -p ios` to enable this check' };
  }

  if (targetRuntimeVersion) {
    const prebuilt = prebuildRuntimeVersion(iosDir);
    if (!prebuilt) {
      return {
        skipped:
          `ios/Podfile.lock exists but no Expo.plist records which runtime it was prebuilt for, ` +
          `so it cannot be confirmed to describe the runtime ${targetRuntimeVersion} binary`,
      };
    }
    if (prebuilt !== targetRuntimeVersion) {
      return { skipped: null, mismatch: { prebuilt, target: targetRuntimeVersion } };
    }
  }

  const universe = nativeModuleUniverse(repoRoot);
  const linked = linkedPackagesFromPodfileLock(readFileSync(podfileLockPath, 'utf8'));
  const names = namesInBundle(bundleDir, universe);
  return {
    skipped: null,
    mismatch: null,
    universe,
    linked,
    names,
    offenders: unlinkedNames({ names, universe, linked }),
  };
}
