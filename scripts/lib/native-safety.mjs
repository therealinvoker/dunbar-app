/**
 * OTA native-module safety: will an exported bundle ask the binary it is about to land on for a
 * native module that binary does not contain?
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
 * `reportFatalError` runs the global handler with `isFatal: true`, which in a release build hands the
 * exception to `NativeExceptionsManager` and terminates the app. The calling code's own `try`/`catch`
 * never sees it, which is exactly how a carefully-guarded review-prompt module still crashed the Today
 * tab on the 1.3.1 OTA. Catching this has to happen BEFORE publishing.
 *
 * WHICH BINARY ARE WE VALIDATING AGAINST? (the thing an earlier version of this gate got wrong)
 * ---------------------------------------------------------------------------------------------
 * The obvious source for "what does the binary link" is `ios/Podfile.lock`. It is the WRONG source,
 * and wrong in the most dangerous direction.
 *
 * `ios/` is gitignored — it is a prebuild artifact of whatever the tree was last prebuilt for, which
 * is the NEWEST runtime. A fix-forward branch exists precisely to serve an OLDER binary than that.
 * On `ota/fix-forward-1.3.1-safe` the on-disk lock is the 1.5.0 prebuild and lists
 * `ExpoStoreReview`, `ExpoLocalization` and `RNSentry` as linked — so a Podfile.lock-driven gate
 * would cheerfully approve `expo-store-review` for the one population it is known to crash.
 *
 * So linkage comes from PINNED, COMMITTED data instead: `scripts/native-surface/runtime-<v>.json`,
 * keyed by the runtime resolved from committed HEAD. Pinning is sound here for a reason that does not
 * apply to most pinned data: a runtime's native surface is IMMUTABLE. `runtimeVersion` is the contract
 * that says "this JS matches this native surface", so 1.3.1's surface cannot drift. The file describes
 * a frozen artifact, not current state. `scripts/native-surface/derive.mjs --check` re-derives it from
 * auditable inputs so the pin stays reviewable.
 *
 * There is deliberately NO fallback. If the surface for the resolved runtime is missing, the answer is
 * "I cannot tell", and this module says so and fails the publish. It never guesses from the tree.
 *
 * HOW IT DECIDES (and why it does not just grep the bundle for module names)
 * -------------------------------------------------------------------------
 * A name appearing in the bundle is not the crash condition. The crash condition is a THROWING binding
 * that actually gets EVALUATED. Two things follow, and both matter:
 *
 *   1. Only throwing call forms count. `requireNativeModule` and `TurboModuleRegistry.getEnforcing`
 *      throw when the module is missing. `requireOptionalNativeModule` and `TurboModuleRegistry.get`
 *      return null by contract, and `NativeModules.X` is a plain property read. Code using those
 *      degrades instead of dying, so flagging it is a false positive.
 *   2. Only modules in the bundle's module graph count. Module scope is evaluated when the module is
 *      loaded; a file Metro never bundled is never evaluated. The graph comes from the export's
 *      sourcemap `sources`, which is Metro's own authoritative list.
 *
 * `@sentry/react-native` is the case that forces this precision, and it is not academic — it is in the
 * bundle on the fix-forward branch and is NOT in the 1.3.1 binary. Its only throwing binding lives in
 * `NativeRNSentry.js` (`TurboModuleRegistry.getEnforcing('RNSentry')`), which is reached solely through
 * a TYPE-ONLY import and therefore never enters the graph. The code that actually runs is
 * `wrapper.js`'s `getRNSentryModule()`, using the non-throwing `TurboModuleRegistry.get` /
 * `NativeModules.RNSentry`, whose result is null-checked by `_isModuleLoaded`. A name-presence gate
 * calls that a crash; this gate calls it what it is, and reports it as tolerated so it stays visible.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Where pinned per-runtime native surfaces live, relative to the repo root. */
export const SURFACE_DIR = 'scripts/native-surface';

/** Path of the pinned surface for a runtime. One file per runtime keeps branches from colliding. */
export function surfacePathFor(repoRoot, runtimeVersion) {
  return join(repoRoot, SURFACE_DIR, `runtime-${runtimeVersion}.json`);
}

/**
 * Call forms that THROW when the native module is absent. These are the crash vector.
 *
 * `requireNativeViewManager` is classified here as a deliberate conservatism rather than a claim about
 * its internals: it forwards to `requireNativeComponent` for a view the binary does not register, and
 * its own `requireNativeModule` call is wrapped in `try`. Whether that dies at module scope or at first
 * render, the user's screen is broken either way, so a gate meant to prevent a crash should fail closed.
 *
 * Three syntactic shapes occur in practice, and all three must match — this was verified by
 * enumerating every call site in `node_modules` rather than assumed:
 *
 *     requireNativeModule('ExpoDevice')                       // plain
 *     requireNativeModule<ImageManipulator>('ExpoImage…')      // generic type argument (~80 sites)
 *     (0, _expoModulesCore.requireNativeModule)('ExpoDevice')  // transpiled CJS
 *
 * Hence the optional `<…>` and the optional `)`. Missing the generic form is not a cosmetic gap: it
 * is how `expo-image-manipulator`'s binding escapes detection, and a miss here is the one failure
 * direction that matters, because it lets an unlinked module through. The generic body excludes
 * parens so a malformed match cannot run past the argument list, and a literal `(` is required before
 * the quoted name so `import { requireNativeModule } from 'expo'` is not mistaken for a call.
 *
 * Matched WITHOUT requiring a receiver, deliberately. Downlevelled code aliases the receiver — TypeScript
 * turns `TurboModuleRegistry?.getEnforcing(x)` into `(_a = …) === null ? void 0 : _a.getEnforcing(x)` —
 * so anchoring on `TurboModuleRegistry.` would miss it. All three callee names here are distinctive
 * enough that a bare match is safe, and an over-match only ever fails a publish closed.
 */
export const FATAL_CALL_FORMS = String.raw`(?:\brequireNativeModule|\brequireNativeViewManager|\bgetEnforcing)\s*(?:<[^>()]*>)?\s*\)?\s*\(\s*['"]([\w.]+)['"]`;

/**
 * Call forms that return null/undefined when the module is absent. Present in the bundle is fine;
 * tracked only so they can be REPORTED rather than silently ignored.
 *
 * KNOWN LIMITATION, and it is a reporting one only. `TurboModuleRegistry.get` must keep its receiver
 * anchor, because a bare `.get(` would match every `Map`/cache lookup in the tree. So an optional
 * lookup whose receiver was aliased by downlevelling is not tracked — `@sentry/react-native`'s
 * compiled `_a.get('RNSentry')` is exactly that case, which is why `RNSentry` shows up in neither the
 * offender nor the tolerated list. This cannot affect a verdict: an undetected OPTIONAL call site can
 * never become an offender and can never mask a fatal one, since fatal forms are matched separately
 * and receiver-agnostically above.
 */
export const OPTIONAL_CALL_FORMS =
  String.raw`\brequireOptionalNativeModule\s*(?:<[^>()]*>)?\s*\)?\s*\(\s*['"]([\w.]+)['"]` +
  String.raw`|\bTurboModuleRegistry\s*\??\.\s*get\s*(?:<[^>()]*>)?\s*\)?\s*\(\s*['"]([\w.]+)['"]`;

/** Union used for the single ripgrep pass; classification happens in {@link classifyCallSite}. */
export const ALL_CALL_FORMS = `${FATAL_CALL_FORMS}|${OPTIONAL_CALL_FORMS}`;

/**
 * Classify one matched fragment. Returns the requested module name and whether absence is fatal.
 * Fatal is tested first: `getEnforcing` must not be mistaken for the `get` form.
 */
export function classifyCallSite(text) {
  const fatal = text.match(new RegExp(FATAL_CALL_FORMS));
  if (fatal) return { name: fatal[1] ?? fatal[2], fatal: true };
  const optional = text.match(new RegExp(OPTIONAL_CALL_FORMS));
  if (optional) return { name: optional[1] ?? optional[2], fatal: false };
  return null;
}

/** `node_modules/@scope/pkg/build/x.js` → `@scope/pkg`; `node_modules/pkg/...` → `pkg`; else null. */
export function packageOfPath(relPath) {
  const parts = relPath.split('/');
  const i = parts.lastIndexOf('node_modules');
  if (i < 0) return null;
  const head = parts[i + 1];
  if (!head) return null;
  return head.startsWith('@') ? `${head}/${parts[i + 2]}` : head;
}

/**
 * Normalise one sourcemap `sources` entry to a repo-relative path.
 *
 * Metro emits project-root-relative paths with a leading slash (`/src/data/db.ts`,
 * `/node_modules/expo-device/build/ExpoDevice.js`) plus virtual entries that are not files at all
 * (` polyfill:external-require`) and router context modules carrying a query
 * (`/src/app?ctx=3ab07f…`). Returns null for anything that is not a real repo path.
 */
export function normalizeGraphSource(source) {
  if (typeof source !== 'string' || !source.startsWith('/')) return null;
  const withoutQuery = source.split('?')[0];
  const rel = withoutQuery.replace(/^\/+/, '');
  return rel === '' ? null : rel;
}

/**
 * Load the pinned native surface for a runtime.
 *
 * Returns `{ ok: false, reason }` rather than throwing, and NEVER returns a "skipped" state: the
 * caller has exactly two cases to handle, and neither of them reads as success. The earlier version of
 * this gate returned `{ skipped }` when it could not establish linkage, which in casual reading looked
 * like a pass — that shape is deliberately not reproduced.
 */
export function loadNativeSurface({ repoRoot, runtimeVersion }) {
  if (!runtimeVersion || typeof runtimeVersion !== 'string') {
    return { ok: false, reason: `no runtime version to validate against (got ${JSON.stringify(runtimeVersion)}).` };
  }

  const file = surfacePathFor(repoRoot, runtimeVersion);
  if (!existsSync(file)) {
    const known = knownRuntimes(repoRoot);
    return {
      ok: false,
      reason:
        `no pinned native surface for runtime ${runtimeVersion} at ${SURFACE_DIR}/runtime-${runtimeVersion}.json.\n` +
        `    Pinned surfaces present: ${known.length ? known.join(', ') : '(none)'}`,
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    return { ok: false, reason: `pinned native surface ${file} is not valid JSON: ${error.message}` };
  }

  if (!Array.isArray(parsed.packages) || parsed.packages.length === 0) {
    return { ok: false, reason: `pinned native surface ${file} has no non-empty "packages" array.` };
  }
  if (parsed.runtimeVersion !== runtimeVersion) {
    return {
      ok: false,
      reason:
        `pinned native surface ${file} declares runtimeVersion ${JSON.stringify(parsed.runtimeVersion)} ` +
        `but was loaded for ${runtimeVersion}.`,
    };
  }

  // `deliberatelyAbsent` is documentation, so make it load-bearing: if a package is listed as absent
  // AND allowlisted, the file contradicts itself and must not be trusted to gate a publish.
  const absent = Object.keys(parsed.deliberatelyAbsent ?? {});
  const contradictory = absent.filter((p) => parsed.packages.includes(p));
  if (contradictory.length > 0) {
    return {
      ok: false,
      reason:
        `pinned native surface ${file} contradicts itself — listed as both linked and ` +
        `deliberatelyAbsent: ${contradictory.join(', ')}`,
    };
  }

  return {
    ok: true,
    runtimeVersion,
    file,
    packages: new Set(parsed.packages),
    deliberatelyAbsent: parsed.deliberatelyAbsent ?? {},
    describes: parsed.describes ?? null,
  };
}

/** Runtimes that have a pinned surface, for error messages. */
export function knownRuntimes(repoRoot) {
  const dir = join(repoRoot, SURFACE_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((name) => /^runtime-(.+)\.json$/.exec(name)?.[1])
    .filter(Boolean)
    .sort();
}

/**
 * Every native-module call site under `scanRoots`, as `relPath → [{ name, fatal }]`.
 *
 * One ripgrep pass. `.map` and `.d.ts` files are excluded: sourcemaps embed `sourcesContent`, so they
 * repeat every call site in their own package, and neither is ever a bundle graph member.
 */
export function callSitesByFile({ repoRoot, scanRoots = ['node_modules', 'src'] }) {
  const roots = scanRoots.filter((root) => existsSync(join(repoRoot, root)));
  if (roots.length === 0) return new Map();

  let raw;
  try {
    raw = execFileSync(
      'rg',
      [
        '--no-heading',
        '--no-line-number',
        '-o',
        '-r',
        '$0',
        '--glob',
        '!*.map',
        '--glob',
        '!*.d.ts',
        '-e',
        ALL_CALL_FORMS,
        ...roots,
      ],
      { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 28 },
    );
  } catch (error) {
    // rg exits 1 on "no matches at all", which for this query means the roots are empty.
    if (error.status === 1) return new Map();
    throw error;
  }

  const byFile = new Map();
  for (const line of raw.split('\n')) {
    if (!line) continue;
    const sep = line.indexOf(':');
    if (sep < 0) continue;
    const file = line.slice(0, sep);
    const site = classifyCallSite(line.slice(sep + 1));
    if (!site?.name) continue;
    if (!byFile.has(file)) byFile.set(file, []);
    const sites = byFile.get(file);
    if (!sites.some((s) => s.name === site.name && s.fatal === site.fatal)) sites.push(site);
  }
  return byFile;
}

/**
 * The bundle's module graph, read from the export's sourcemaps.
 *
 * Hard-fails when no sourcemap is present. That is a real possibility — `expo export` only emits them
 * with `--dump-sourcemap` — and without one the graph is unknowable. Guessing from bundle bytes
 * instead is what produces the `RNSentry` false positive, so this refuses.
 */
export function bundleModuleGraph(bundleDir) {
  if (!existsSync(bundleDir)) {
    return { ok: false, reason: `bundle directory ${bundleDir} does not exist.` };
  }

  const maps = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.map')) maps.push(full);
    }
  };
  walk(bundleDir);

  if (maps.length === 0) {
    return {
      ok: false,
      reason:
        `no sourcemaps under ${bundleDir}, so the bundle's module graph cannot be established.\n` +
        `    Re-export with \`--dump-sourcemap\`. (This gate will not fall back to scanning bundle\n` +
        `    bytes: name presence is not the crash condition and misreads safe optional lookups.)`,
    };
  }

  const files = new Set();
  for (const map of maps) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(map, 'utf8'));
    } catch (error) {
      return { ok: false, reason: `sourcemap ${map} is not valid JSON: ${error.message}` };
    }
    if (!Array.isArray(parsed.sources) || parsed.sources.length === 0) {
      return { ok: false, reason: `sourcemap ${map} lists no sources.` };
    }
    for (const source of parsed.sources) {
      const rel = normalizeGraphSource(source);
      if (rel) files.add(rel);
    }
  }
  return { ok: true, files, sourceMaps: maps.length };
}

/**
 * Native-module names the target binary can answer for: every name requested by an allowlisted
 * package, in any call form. A linked package's native half is what registers the name.
 *
 * A name wanted by several packages is available if ANY of them is linked — that one answers for it.
 */
export function providedNames({ sites, surfacePackages }) {
  const provided = new Set();
  for (const [file, calls] of sites) {
    const pkg = packageOfPath(file);
    if (!pkg || !surfacePackages.has(pkg)) continue;
    for (const call of calls) provided.add(call.name);
  }
  return provided;
}

/**
 * Full check for one exported bundle.
 *
 * Result is `{ ok: true, ... }` or `{ ok: false, reason, offenders? }`. There is no third state.
 */
export function checkBundle({ repoRoot, bundleDir, runtimeVersion, scanRoots }) {
  const surface = loadNativeSurface({ repoRoot, runtimeVersion });
  if (!surface.ok) return surface;

  const graph = bundleModuleGraph(bundleDir);
  if (!graph.ok) return graph;

  const sites = callSitesByFile({ repoRoot, scanRoots });
  const provided = providedNames({ sites, surfacePackages: surface.packages });

  const offenders = [];
  const tolerated = [];
  let graphFilesWithCalls = 0;

  for (const [file, calls] of sites) {
    if (!graph.files.has(file)) continue;
    graphFilesWithCalls += 1;
    const pkg = packageOfPath(file);
    for (const call of calls) {
      if (provided.has(call.name)) continue;
      const entry = { name: call.name, file, package: pkg ?? '(first-party)' };
      if (call.fatal) offenders.push(entry);
      else tolerated.push(entry);
    }
  }

  const sortByName = (a, b) => a.name.localeCompare(b.name) || a.file.localeCompare(b.file);
  offenders.sort(sortByName);
  tolerated.sort(sortByName);

  return {
    ok: offenders.length === 0,
    reason: offenders.length === 0 ? null : 'bundle evaluates a throwing native binding the target binary cannot answer',
    runtimeVersion,
    surfaceFile: surface.file,
    surfacePackages: surface.packages.size,
    graphFiles: graph.files.size,
    graphFilesWithCalls,
    providedNames: provided.size,
    offenders,
    tolerated,
  };
}
