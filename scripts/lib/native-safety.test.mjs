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
import { join } from 'node:path';
import test, { after, describe } from 'node:test';

import {
  bundleFiles,
  checkBundle,
  linkedPackagesFromPodfileLock,
  namesInBundle,
  packageOfPath,
  parseNativeModuleName,
  unlinkedNames,
} from './native-safety.mjs';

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
