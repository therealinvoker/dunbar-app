/**
 * Unit tests for the OTA native-module safety check. Run with `npm run test:scripts`.
 *
 * These cover the pure decisions — how a call site is read, how a package is named, what
 * `Podfile.lock` counts as linked, and which names get reported. The `expo-store-review` case is
 * pinned explicitly: it is the one that shipped a fatal to real users, so it is the regression this
 * file exists to prevent.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, describe } from 'node:test';

import {
  bundleFiles,
  checkBundle,
  COMMENTED_CALL_FORMS,
  linkedPackagesFromPodfileLock,
  namesInBundle,
  nativeModuleUniverse,
  packageOfPath,
  parseNativeModuleName,
  unlinkedNames,
} from './native-safety.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

const temps = [];
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'dunbar-native-safety-'));
  temps.push(dir);
  return dir;
}
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

describe('parseNativeModuleName', () => {
  test('reads every call form that resolves a native module', () => {
    assert.equal(parseNativeModuleName(`requireNativeModule('ExpoStoreReview')`), 'ExpoStoreReview');
    assert.equal(parseNativeModuleName(`requireOptionalNativeModule("ExpoGo")`), 'ExpoGo');
    assert.equal(parseNativeModuleName(`requireNativeViewManager('ExpoImage')`), 'ExpoImage');
    assert.equal(parseNativeModuleName(`TurboModuleRegistry.getEnforcing('Appearance')`), 'Appearance');
    assert.equal(parseNativeModuleName(`TurboModuleRegistry.get<Spec>('DevSettings')`), 'DevSettings');
  });

  test('ignores lines that only mention a native module', () => {
    assert.equal(parseNativeModuleName(`// see requireNativeModule for details`), null);
    assert.equal(parseNativeModuleName(`const x = requireNativeModule(name)`), null);
  });

  test('reads a GENERIC type argument on the require forms', () => {
    // ~80 sites in node_modules use this shape, `expo-image-manipulator`'s binding among them. The
    // generic used to be allowed only on TurboModuleRegistry, so every one of them was invisible —
    // and a call form this pattern cannot see is a module the gate cannot protect.
    assert.equal(
      parseNativeModuleName(`requireNativeModule<ImageManipulator>('ExpoImageManipulator')`),
      'ExpoImageManipulator',
    );
    assert.equal(
      parseNativeModuleName(`requireOptionalNativeModule<Spec>("ExpoContactsNext")`),
      'ExpoContactsNext',
    );
  });

  test('reads the transpiled CJS call shape', () => {
    assert.equal(
      parseNativeModuleName(`(0, _expoModulesCore.requireNativeModule)('ExpoDevice')`),
      'ExpoDevice',
    );
  });

  test('reads getEnforcing when downlevelling has aliased the receiver', () => {
    // TypeScript compiles `TurboModuleRegistry?.getEnforcing(x)` to this. Anchoring on the receiver
    // missed it, and getEnforcing is the form that THROWS, so a miss here is the dangerous direction.
    assert.equal(
      parseNativeModuleName(`(_a = RN.TurboModuleRegistry) === void 0 ? void 0 : _a.getEnforcing('RNSentry')`),
      'RNSentry',
    );
  });

  test('does not confuse getEnforcing with the shorter get form', () => {
    assert.equal(parseNativeModuleName(`TurboModuleRegistry.getEnforcing('Appearance')`), 'Appearance');
    assert.equal(parseNativeModuleName(`TurboModuleRegistry.get('DevSettings')`), 'DevSettings');
  });

  test('does not read an import of the helper, or an unrelated .get call, as a call site', () => {
    // A literal `(` is required before the quoted name, which is what keeps these out.
    assert.equal(parseNativeModuleName(`import { requireNativeModule } from 'expo'`), null);
    assert.equal(parseNativeModuleName(`export { requireOptionalNativeModule } from './x'`), null);
    // `.get(` stays receiver-anchored precisely so ordinary map/cache lookups do not match.
    assert.equal(parseNativeModuleName(`cache.get('ExpoDevice')`), null);
    assert.equal(parseNativeModuleName(`new Map().get('some-key')`), null);
  });
});

describe('COMMENTED_CALL_FORMS', () => {
  const isComment = (line) => new RegExp(COMMENTED_CALL_FORMS, 'm').test(line);

  test('matches a call form written in a comment', () => {
    // The real line from jest-expo that broke a clean publish once generics were accepted.
    assert.equal(isComment(`    // Matches requireNativeModule<OptionalGeneric>("ModuleName")`), true);
    // JSDoc and block-comment continuations, and Swift comments in a package's ios/ sources —
    // expo-router documents `requireNativeModule('ExpoHead')` in exactly that way.
    assert.equal(isComment(` * export default requireNativeModule('ExpoFoo');`), true);
    assert.equal(isComment(`    // accessible from \`requireNativeModule('ExpoHead')\` in JavaScript.`), true);
  });

  test('does NOT match real code, including a minified line containing a URL', () => {
    assert.equal(isComment(`export default requireNativeModule('ExpoStoreReview');`), false);
    // The reason this is anchored at line start. A "contains // before the match" test would treat
    // any minified line carrying an https:// URL as a comment and silently drop a real call site.
    assert.equal(
      isComment(`var e="https://x.dev/api";var m=requireNativeModule('ExpoStoreReview');`),
      false,
    );
  });
});

describe('nativeModuleUniverse', () => {
  // Runs against this repo's real node_modules: the point is the interaction between the widened
  // pattern and the comment filter, which fixtures cannot represent honestly.
  const universe = nativeModuleUniverse(REPO_ROOT);

  test('gains the generic-form bindings the old pattern could not see', () => {
    assert.equal(universe.has('ExpoImageManipulator'), true);
    assert.deepEqual([...universe.get('ExpoImageManipulator')], ['expo-image-manipulator']);
  });

  test('does not admit a name that only ever appears in a comment', () => {
    // `ModuleName` is jest-expo's documentation placeholder. It is owned by a devDependency that is
    // never bundled, yet the string does occur in a release bundle's table — so admitting it failed
    // the publish outright. `ExpoHead` is the same story from a Swift comment in expo-router.
    assert.equal(universe.has('ModuleName'), false);
    assert.equal(universe.has('ExpoHead'), false);
  });

  test('still knows the ordinary bindings', () => {
    assert.equal(universe.has('ExpoStoreReview'), true);
    assert.equal(universe.has('ExpoDevice'), true);
  });
});

describe('packageOfPath', () => {
  test('names plain and scoped packages', () => {
    assert.equal(packageOfPath('node_modules/expo-store-review/build/X.js'), 'expo-store-review');
    assert.equal(packageOfPath('node_modules/@sentry/react-native/dist/x.js'), '@sentry/react-native');
  });

  test('uses the LAST node_modules, so a nested copy is attributed to the inner package', () => {
    assert.equal(packageOfPath('node_modules/a/node_modules/b/x.js'), 'b');
  });
});

describe('linkedPackagesFromPodfileLock', () => {
  // React Native pods use `:path:` and Expo modules use `:podspec:`. Reading only `:path:`
  // reports most of the Expo SDK as unlinked, which is how a check like this gets ignored.
  test('accepts both :path: and :podspec: spellings', () => {
    const linked = linkedPackagesFromPodfileLock(`
EXTERNAL SOURCES:
  RNSVG:
    :path: "../node_modules/react-native-svg"
  ExpoMaps:
    :podspec: "../node_modules/expo-maps/ios/ExpoMaps.podspec"
  EASClient:
    :path: "../node_modules/expo-eas-client/ios"
`);
    assert.deepEqual([...linked].sort(), ['expo-eas-client', 'expo-maps', 'react-native-svg']);
  });

  test('does not invent linkage for a package that is absent', () => {
    const linked = linkedPackagesFromPodfileLock(`
EXTERNAL SOURCES:
  RNSVG:
    :path: "../node_modules/react-native-svg"
`);
    assert.equal(linked.has('expo-store-review'), false);
  });
});

describe('namesInBundle', () => {
  test('finds a name in Hermes bytecode, where only the string table survives', () => {
    const dir = scratch();
    // A name flanked by NULs, as it sits in a real .hbc string table.
    writeFileSync(join(dir, 'entry.hbc'), '\u0000ExpoStoreReview\u0000RNSVGSvgView\u0000');
    const universe = new Map([
      ['ExpoStoreReview', new Set(['expo-store-review'])],
      ['RNSVGSvgView', new Set(['react-native-svg'])],
      ['ExpoMaps', new Set(['expo-maps'])],
    ]);
    assert.deepEqual([...namesInBundle(dir, universe)].sort(), ['ExpoStoreReview', 'RNSVGSvgView']);
  });

  test('finds a name butted against a neighbouring string-table entry', () => {
    // The reason this matcher is a plain substring: a word-boundary match misses this, and a miss
    // is the failure that ships a crash.
    const dir = scratch();
    writeFileSync(join(dir, 'entry.hbc'), 'xxExpoStoreReviewyy');
    const universe = new Map([['ExpoStoreReview', new Set(['expo-store-review'])]]);
    assert.deepEqual([...namesInBundle(dir, universe)], ['ExpoStoreReview']);
  });

  test('walks nested export directories and ignores non-bundle files', () => {
    const dir = scratch();
    mkdirSync(join(dir, '_expo/static/js/ios'), { recursive: true });
    writeFileSync(join(dir, '_expo/static/js/ios/entry.hbc'), 'ExpoMaps');
    writeFileSync(join(dir, 'metadata.json'), 'ExpoStoreReview');
    assert.equal(bundleFiles(dir).length, 1);
    const universe = new Map([
      ['ExpoMaps', new Set(['expo-maps'])],
      ['ExpoStoreReview', new Set(['expo-store-review'])],
    ]);
    assert.deepEqual([...namesInBundle(dir, universe)], ['ExpoMaps']);
  });
});

describe('unlinkedNames', () => {
  const universe = new Map([
    ['ExpoStoreReview', new Set(['expo-store-review'])],
    ['RNSVGSvgView', new Set(['react-native-svg'])],
  ]);

  test('flags a bundled module whose package is not in the binary', () => {
    const offenders = unlinkedNames({
      names: new Set(['ExpoStoreReview', 'RNSVGSvgView']),
      universe,
      linked: new Set(['react-native-svg']),
    });
    assert.deepEqual(offenders, [{ name: 'ExpoStoreReview', owners: ['expo-store-review'] }]);
  });

  test('passes a bundle whose every module is linked', () => {
    const offenders = unlinkedNames({
      names: new Set(['RNSVGSvgView']),
      universe,
      linked: new Set(['react-native-svg', 'expo-store-review']),
    });
    assert.deepEqual(offenders, []);
  });

  test('a name several packages request is safe when ANY owner is linked', () => {
    const shared = new Map([['Shared', new Set(['pkg-a', 'pkg-b'])]]);
    assert.deepEqual(
      unlinkedNames({ names: new Set(['Shared']), universe: shared, linked: new Set(['pkg-b']) }),
      [],
    );
  });
});

describe('checkBundle', () => {
  test('skips honestly when there is no Podfile.lock to check against', () => {
    const repoRoot = scratch();
    const result = checkBundle({ repoRoot, bundleDir: scratch() });
    assert.match(result.skipped, /Podfile\.lock/);
  });
});
