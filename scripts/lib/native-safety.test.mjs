/**
 * Unit tests for the OTA native-module safety gate. Run with `npm run test:scripts`.
 *
 * The two tests that matter most are at the bottom, and they are deliberately built the same way:
 * REAL call-site data scanned from this repo's `node_modules`, paired with a SYNTHETIC bundle graph.
 * That combination is what lets them assert the thing the gate actually claims — that a verdict turns
 * on whether a throwing binding is in the graph — without needing a 10 MB export per case.
 *
 *   - `expo-store-review` is the historical crash. Put its module in the graph and the gate must
 *     reject; that regression shipped once and killed the Today tab on runtime 1.3.1.
 *   - `@sentry/react-native` is the false positive to avoid. Its JS is legitimately in the bundle on
 *     this branch and it is NOT in the 1.3.1 binary, so a name-presence gate condemns it. Both
 *     directions are pinned here: absent from the graph it must pass, present it must fail.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, describe } from 'node:test';

import {
  bundleModuleGraph,
  checkBundle,
  classifyCallSite,
  knownRuntimes,
  loadNativeSurface,
  normalizeGraphSource,
  packageOfPath,
  surfacePathFor,
} from './native-safety.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

/** The runtime this branch publishes at, and the one with a pinned surface. */
const RUNTIME = '1.3.1';

/** Real files (verified present in node_modules) carrying the bindings the proofs turn on. */
const STORE_REVIEW_MODULE = 'node_modules/expo-store-review/build/ExpoStoreReview.native.js';
const SENTRY_FATAL_MODULE = 'node_modules/@sentry/react-native/src/js/NativeRNSentry.ts';
const SENTRY_SAFE_MODULE = 'node_modules/@sentry/react-native/dist/js/wrapper.js';

const scratchDirs = [];

/** A bundle directory whose only content is a sourcemap listing exactly `sources`. */
function fakeBundle(sources) {
  const dir = mkdtempSync(join(tmpdir(), 'dunbar-ns-test-'));
  scratchDirs.push(dir);
  const inner = join(dir, '_expo/static/js/ios');
  mkdirSync(inner, { recursive: true });
  writeFileSync(join(inner, 'entry.hbc'), 'not-a-real-bundle');
  writeFileSync(
    join(inner, 'entry.hbc.map'),
    JSON.stringify({ version: 3, sources: sources.map((s) => `/${s}`), mappings: '' }),
  );
  return dir;
}

after(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});

describe('classifyCallSite', () => {
  test('treats the throwing forms as fatal, in every shape that occurs in node_modules', () => {
    // Plain, generic type argument, and transpiled CJS. All three are real shapes in the tree.
    assert.deepEqual(classifyCallSite(`requireNativeModule('ExpoStoreReview')`), {
      name: 'ExpoStoreReview',
      fatal: true,
    });
    assert.deepEqual(classifyCallSite(`requireNativeModule<ImageManipulator>('ExpoImageManipulator')`), {
      name: 'ExpoImageManipulator',
      fatal: true,
    });
    assert.deepEqual(classifyCallSite(`(0, _expoModulesCore.requireNativeModule)('ExpoDevice')`), {
      name: 'ExpoDevice',
      fatal: true,
    });
    assert.deepEqual(classifyCallSite(`TurboModuleRegistry.getEnforcing('RNSentry')`), {
      name: 'RNSentry',
      fatal: true,
    });
    assert.deepEqual(classifyCallSite(`requireNativeViewManager('ExpoImage')`), {
      name: 'ExpoImage',
      fatal: true,
    });
  });

  test('still finds getEnforcing when downlevelling has aliased the receiver', () => {
    // TypeScript compiles `TurboModuleRegistry?.getEnforcing(x)` to a `_a.getEnforcing(x)` form.
    // Anchoring on the receiver would miss it, and missing a fatal form is the one unsafe direction.
    assert.deepEqual(classifyCallSite(`_a === void 0 ? void 0 : _a.getEnforcing('RNSentry')`), {
      name: 'RNSentry',
      fatal: true,
    });
  });

  test('treats the null-returning forms as non-fatal', () => {
    assert.deepEqual(classifyCallSite(`requireOptionalNativeModule('ExpoImageManipulator')`), {
      name: 'ExpoImageManipulator',
      fatal: false,
    });
    assert.deepEqual(classifyCallSite(`TurboModuleRegistry.get('RNSentry')`), {
      name: 'RNSentry',
      fatal: false,
    });
  });

  test('does not mistake getEnforcing for the optional get form', () => {
    // `get` is a prefix of `getEnforcing`; classifying the wrong way round would silently downgrade
    // a throwing binding to "tolerated" and let it ship.
    assert.equal(classifyCallSite(`TurboModuleRegistry.getEnforcing('X')`).fatal, true);
    assert.equal(classifyCallSite(`TurboModuleRegistry.get('X')`).fatal, false);
  });

  test('is not fooled by an import of the helper, or by unrelated .get calls', () => {
    assert.equal(classifyCallSite(`import { requireNativeModule } from 'expo'`), null);
    assert.equal(classifyCallSite(`export { requireOptionalNativeModule } from './x'`), null);
    assert.equal(classifyCallSite(`cache.get('some-key')`), null);
    assert.equal(classifyCallSite(`new Map().get('ExpoDevice')`), null);
  });
});

describe('packageOfPath / normalizeGraphSource', () => {
  test('attributes scoped, unscoped and nested packages', () => {
    assert.equal(packageOfPath('node_modules/expo-device/build/ExpoDevice.js'), 'expo-device');
    assert.equal(packageOfPath('node_modules/@sentry/react-native/dist/js/wrapper.js'), '@sentry/react-native');
    // Nested installs must attribute to the INNER package, which is the one that owns the call.
    assert.equal(packageOfPath('node_modules/expo/node_modules/@expo/cli/build/x.js'), '@expo/cli');
    assert.equal(packageOfPath('src/lib/avatar-thumbnail.ts'), null);
  });

  test('normalises the metro source shapes and rejects virtual entries', () => {
    assert.equal(normalizeGraphSource('/src/data/db.ts'), 'src/data/db.ts');
    // expo-router context modules carry a query string that is not part of the path.
    assert.equal(normalizeGraphSource('/src/app?ctx=3ab07f30'), 'src/app');
    assert.equal(normalizeGraphSource(' polyfill:external-require'), null);
    assert.equal(normalizeGraphSource(''), null);
  });
});

describe('loadNativeSurface', () => {
  test('loads the pinned surface for the runtime this branch publishes at', () => {
    const surface = loadNativeSurface({ repoRoot: REPO_ROOT, runtimeVersion: RUNTIME });
    assert.equal(surface.ok, true);
    assert.equal(surface.runtimeVersion, RUNTIME);
    assert.ok(surface.packages.size > 0);
    // The three modules the 1.5.0 native build added must never be allowlisted for 1.3.1.
    for (const pkg of ['expo-store-review', 'expo-localization', '@sentry/react-native']) {
      assert.equal(surface.packages.has(pkg), false, `${pkg} must not be in the 1.3.1 surface`);
    }
  });

  test('fails — never "skips" — when no surface is pinned for the runtime', () => {
    const surface = loadNativeSurface({ repoRoot: REPO_ROOT, runtimeVersion: '9.9.9-nonexistent' });
    assert.equal(surface.ok, false);
    assert.match(surface.reason, /no pinned native surface for runtime 9\.9\.9/);
    // The shape must not offer anything a caller could mistake for a pass.
    assert.equal(surface.skipped, undefined);
    assert.equal(surface.packages, undefined);
  });

  test('fails when the runtime is missing entirely', () => {
    assert.equal(loadNativeSurface({ repoRoot: REPO_ROOT, runtimeVersion: null }).ok, false);
    assert.equal(loadNativeSurface({ repoRoot: REPO_ROOT, runtimeVersion: '' }).ok, false);
  });

  test('rejects a surface that contradicts itself', () => {
    // `deliberatelyAbsent` is documentation, so it is cross-checked: if a package is recorded as
    // absent AND allowlisted, the file cannot be trusted to gate a publish.
    const dir = mkdtempSync(join(tmpdir(), 'dunbar-ns-surface-'));
    scratchDirs.push(dir);
    mkdirSync(join(dir, 'scripts/native-surface'), { recursive: true });
    writeFileSync(
      surfacePathFor(dir, '2.0.0'),
      JSON.stringify({
        runtimeVersion: '2.0.0',
        packages: ['expo', 'expo-store-review'],
        deliberatelyAbsent: { 'expo-store-review': 'not in this binary' },
      }),
    );
    const surface = loadNativeSurface({ repoRoot: dir, runtimeVersion: '2.0.0' });
    assert.equal(surface.ok, false);
    assert.match(surface.reason, /contradicts itself/);
    assert.match(surface.reason, /expo-store-review/);
  });

  test('rejects a surface whose declared runtime does not match the one requested', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dunbar-ns-surface-'));
    scratchDirs.push(dir);
    mkdirSync(join(dir, 'scripts/native-surface'), { recursive: true });
    writeFileSync(surfacePathFor(dir, '3.0.0'), JSON.stringify({ runtimeVersion: 'oops', packages: ['expo'] }));
    const surface = loadNativeSurface({ repoRoot: dir, runtimeVersion: '3.0.0' });
    assert.equal(surface.ok, false);
    assert.match(surface.reason, /declares runtimeVersion/);
  });

  test('knownRuntimes reports what is pinned, for the failure message', () => {
    assert.ok(knownRuntimes(REPO_ROOT).includes(RUNTIME));
  });
});

describe('bundleModuleGraph', () => {
  test('reads the graph from the sourcemap sources', () => {
    const graph = bundleModuleGraph(fakeBundle(['src/data/db.ts', STORE_REVIEW_MODULE]));
    assert.equal(graph.ok, true);
    assert.equal(graph.sourceMaps, 1);
    assert.equal(graph.files.has('src/data/db.ts'), true);
    assert.equal(graph.files.has(STORE_REVIEW_MODULE), true);
  });

  test('fails when there is no sourcemap, rather than falling back to bundle bytes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dunbar-ns-nomap-'));
    scratchDirs.push(dir);
    mkdirSync(join(dir, '_expo'), { recursive: true });
    writeFileSync(join(dir, '_expo/entry.hbc'), 'bytes');
    const graph = bundleModuleGraph(dir);
    assert.equal(graph.ok, false);
    assert.match(graph.reason, /no sourcemaps/);
  });

  test('fails when the bundle directory is absent', () => {
    const graph = bundleModuleGraph(join(tmpdir(), 'definitely-not-here-9f3a'));
    assert.equal(graph.ok, false);
    assert.match(graph.reason, /does not exist/);
  });
});

describe('checkBundle — the expo-store-review regression', () => {
  test('REJECTS a bundle whose graph evaluates expo-store-review on runtime 1.3.1', () => {
    // The actual historical incident: `requireNativeModule('ExpoStoreReview')` at module scope, in a
    // binary that never linked it. Metro turns that throw into a fatal, so it must never publish.
    const result = checkBundle({
      repoRoot: REPO_ROOT,
      bundleDir: fakeBundle(['src/data/db.ts', STORE_REVIEW_MODULE]),
      runtimeVersion: RUNTIME,
    });
    assert.equal(result.ok, false);
    const names = result.offenders.map((o) => o.name);
    assert.ok(names.includes('ExpoStoreReview'), `expected ExpoStoreReview offender, got ${names.join(', ')}`);
    const offender = result.offenders.find((o) => o.name === 'ExpoStoreReview');
    assert.equal(offender.package, 'expo-store-review');
    assert.equal(offender.file, STORE_REVIEW_MODULE);
  });

  test('the same bundle without that module in the graph passes', () => {
    // Proves the verdict turns on graph membership, not on the package merely being installed.
    const result = checkBundle({
      repoRoot: REPO_ROOT,
      bundleDir: fakeBundle(['src/data/db.ts']),
      runtimeVersion: RUNTIME,
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.offenders, []);
  });
});

describe('checkBundle — the @sentry/react-native false positive', () => {
  test('does NOT flag RNSentry for the sentry code that is really in the bundle', () => {
    // `wrapper.js` is what actually runs, and it resolves RNSentry through non-throwing lookups.
    // @sentry/react-native is absent from the 1.3.1 surface, so a name-presence gate condemns this.
    const result = checkBundle({
      repoRoot: REPO_ROOT,
      bundleDir: fakeBundle(['src/data/db.ts', SENTRY_SAFE_MODULE]),
      runtimeVersion: RUNTIME,
    });
    assert.equal(result.ok, true);
    assert.equal(
      result.offenders.some((o) => o.name === 'RNSentry'),
      false,
      'RNSentry must not be an offender when only the non-throwing lookup is bundled',
    );
  });

  test('but DOES flag it if the throwing binding ever enters the graph', () => {
    // The counterpart, and the reason the test above is not just vacuously passing: the fatal call
    // site in NativeRNSentry.ts IS found by the scanner and IS attributed to an unlinked package. The
    // only thing keeping it out of the offender list is that a type-only import keeps it out of the
    // graph. If a future refactor turns that into a value import, this must start failing.
    const result = checkBundle({
      repoRoot: REPO_ROOT,
      bundleDir: fakeBundle(['src/data/db.ts', SENTRY_FATAL_MODULE]),
      runtimeVersion: RUNTIME,
    });
    assert.equal(result.ok, false);
    const offender = result.offenders.find((o) => o.name === 'RNSentry');
    assert.ok(offender, 'RNSentry must be an offender once its getEnforcing binding is bundled');
    assert.equal(offender.package, '@sentry/react-native');
  });
});

describe('checkBundle — refuses to guess', () => {
  test('reports failure, with no offender list, when the surface cannot be resolved', () => {
    // The caller distinguishes "cannot tell" from "found problems" by `offenders === undefined`, so
    // that distinction is part of the contract.
    const result = checkBundle({
      repoRoot: REPO_ROOT,
      bundleDir: fakeBundle(['src/data/db.ts']),
      runtimeVersion: '9.9.9-nonexistent',
    });
    assert.equal(result.ok, false);
    assert.equal(result.offenders, undefined);
    assert.match(result.reason, /no pinned native surface/);
  });

  test('reports failure when the graph cannot be established', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dunbar-ns-nomap-'));
    scratchDirs.push(dir);
    writeFileSync(join(dir, 'entry.hbc'), 'bytes');
    const result = checkBundle({ repoRoot: REPO_ROOT, bundleDir: dir, runtimeVersion: RUNTIME });
    assert.equal(result.ok, false);
    assert.equal(result.offenders, undefined);
    assert.match(result.reason, /no sourcemaps/);
  });
});
