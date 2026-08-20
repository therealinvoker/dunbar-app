/**
 * Unit + exit-path tests for `upload-sourcemaps.mjs`. Run with `npm run test:scripts`.
 *
 * The upload itself is not exercised — that needs real Sentry credentials, which
 * live only in the EAS production environment. What is covered is everything that
 * decides WHAT gets uploaded and WHETHER the run is allowed to proceed, because
 * those are the parts that fail silently: a bundle paired with the wrong map, or
 * a missing debug ID, produces a "successful" upload that symbolicates nothing.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after, describe } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  collectBundleGroups,
  debugIdFromBundle,
  debugIdFromSourceMap,
  readCredentials,
  resolveSentryCli,
} from './upload-sourcemaps.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'upload-sourcemaps.mjs');
const TMP_ROOT = realpathSync(tmpdir());
const disposable = [];

after(() => {
  for (const path of disposable) rmSync(path, { recursive: true, force: true });
});

const DEBUG_ID = 'c061553a-906a-4fc6-8ae8-b2f8aacc6f24';

/** An export tree shaped the way `expo export --dump-sourcemap` lays one out. */
function makeDist({ withMap = true, debugId = DEBUG_ID } = {}) {
  const dir = realpathSync(mkdtempSync(join(TMP_ROOT, 'upload-sm-')));
  disposable.push(dir);
  const jsDir = join(dir, '_expo/static/js/ios');
  mkdirSync(jsDir, { recursive: true });

  const bundle = join(jsDir, 'entry-abc123.hbc');
  // A byte or two of non-UTF8 up front, because the real thing is Hermes bytecode
  // and the marker has to be found by scanning bytes rather than parsing text.
  writeFileSync(bundle, Buffer.concat([Buffer.from([0xc6, 0x1f, 0xbc, 0x03]), Buffer.from(debugId ? `x sentry-dbid-${debugId} y` : 'no marker here')]));
  if (withMap) writeFileSync(`${bundle}.map`, JSON.stringify({ version: 3, debugId }));

  writeFileSync(join(dir, 'metadata.json'), '{}');
  return { dir, bundle };
}

function run(args, env = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...process.env, SENTRY_AUTH_TOKEN: '', SENTRY_ORG: '', SENTRY_PROJECT: '', ...env },
  });
}

describe('collectBundleGroups', () => {
  test('pairs a bundle with the source map beside it', () => {
    const { dir, bundle } = makeDist();
    assert.deepEqual(collectBundleGroups(dir), [{ bundle, sourceMap: `${bundle}.map` }]);
  });

  test('reports a bundle with no source map rather than silently dropping it', () => {
    const { dir, bundle } = makeDist({ withMap: false });
    assert.deepEqual(collectBundleGroups(dir), [{ bundle, sourceMap: null }]);
  });

  test('ignores files that are not bundles', () => {
    const { dir } = makeDist();
    writeFileSync(join(dir, 'assetmap.json'), '{}');
    writeFileSync(join(dir, 'notes.txt'), 'hello');
    assert.equal(collectBundleGroups(dir).length, 1);
  });

  test('is empty for a directory that does not exist', () => {
    assert.deepEqual(collectBundleGroups(join(TMP_ROOT, 'upload-sm-nope-does-not-exist')), []);
  });
});

describe('debug ID extraction', () => {
  test('finds the marker in a binary bundle', () => {
    const { bundle } = makeDist();
    assert.equal(debugIdFromBundle(bundle), DEBUG_ID);
  });

  test('returns null when the bundle carries no marker — the build-36 failure', () => {
    const { bundle } = makeDist({ debugId: null });
    assert.equal(debugIdFromBundle(bundle), null);
  });

  test('reads `debugId` as Expo writes it', () => {
    const { bundle } = makeDist();
    assert.equal(debugIdFromSourceMap(`${bundle}.map`), DEBUG_ID);
  });

  test('reads `debug_id` as the rest of the Sentry ecosystem writes it', () => {
    const { dir } = makeDist();
    const map = join(dir, 'other.map');
    writeFileSync(map, JSON.stringify({ version: 3, debug_id: DEBUG_ID }));
    assert.equal(debugIdFromSourceMap(map), DEBUG_ID);
  });

  test('degrades to null on an unreadable source map instead of throwing', () => {
    const { dir } = makeDist();
    const map = join(dir, 'broken.map');
    writeFileSync(map, '{ not json');
    assert.equal(debugIdFromSourceMap(map), null);
  });
});

describe('credentials', () => {
  test('names every missing variable', () => {
    assert.deepEqual(readCredentials({}).missing, ['SENTRY_AUTH_TOKEN', 'SENTRY_ORG', 'SENTRY_PROJECT']);
  });

  test('passes org and project through when all are present', () => {
    const creds = readCredentials({ SENTRY_AUTH_TOKEN: 't', SENTRY_ORG: 'loi-27', SENTRY_PROJECT: 'dunbar-mobile' });
    assert.deepEqual(creds, { missing: [], org: 'loi-27', project: 'dunbar-mobile' });
  });

  test('the bundled sentry-cli is resolvable', () => {
    assert.match(resolveSentryCli(), /@sentry\/cli\/bin\/sentry-cli$/);
  });
});

describe('exit paths', () => {
  test('refuses to run without credentials, and says where they live', () => {
    const { dir } = makeDist();
    const result = run([dir]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Missing SENTRY_AUTH_TOKEN, SENTRY_ORG, SENTRY_PROJECT/);
    assert.match(result.stderr, /eas env:exec production/);
  });

  test('refuses a directory that does not exist', () => {
    const result = run([join(TMP_ROOT, 'upload-sm-absent')]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /is not a directory/);
  });

  test('refuses an export that has no source maps, pointing at --dump-sourcemap', () => {
    const { dir } = makeDist({ withMap: false });
    const result = run([dir], { SENTRY_AUTH_TOKEN: 't', SENTRY_ORG: 'o', SENTRY_PROJECT: 'p' });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /no source map beside/);
    assert.match(result.stderr, /--dump-sourcemap/);
  });

  test('prints usage when given no directory', () => {
    const result = run([]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /upload an export's source maps to Sentry/);
  });
});
