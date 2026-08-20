#!/usr/bin/env node
/**
 * Derive (or re-check) the pinned native surface for a runtime version.
 *
 * WHY THIS EXISTS
 * ---------------
 * `scripts/native-surface/runtime-<v>.json` pins which packages a FROZEN native binary links. Pinned
 * data is the only correct input for a fix-forward publish — see the header of
 * `scripts/lib/native-safety.mjs` for why the working tree's `ios/Podfile.lock` is the wrong answer.
 *
 * But a hand-maintained list is exactly the kind of file that rots silently, so this script exists to
 * make it REPRODUCIBLE: it regenerates the list from two auditable inputs and can diff its result
 * against what is committed.
 *
 *   node scripts/native-surface/derive.mjs --runtime 1.3.1 --built-at c85c3cd            # print
 *   node scripts/native-surface/derive.mjs --runtime 1.3.1 --built-at c85c3cd --check    # verify
 *
 * HOW IT DERIVES
 * --------------
 * 1. `ios/Podfile.lock` says which packages ship native code and get linked. That prebuild is
 *    authoritative for "is this package native at all" but NOT for "was it in the old binary".
 * 2. `package-lock.json` AT THE COMMIT THAT BUILT THE BINARY says which packages existed then.
 * 3. The intersection is the old binary's native surface.
 *
 * Note the asymmetry: this maintenance tool reads `ios/Podfile.lock`, and the GATE never does. A
 * machine with no prebuild cannot run this script, which is fine — it can still publish, because the
 * gate reads only the committed manifest.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SURFACE_DIR, packageOfPath, surfacePathFor } from '../lib/native-safety.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');

/** Packages `ios/Podfile.lock` links from node_modules. Both spellings: RN uses `:path:`, Expo `:podspec:`. */
export function linkedPackagesFromPodfileLock(lockText) {
  const linked = new Set();
  for (const m of lockText.matchAll(/:(?:path|podspec):\s*"?\.\.\/node_modules\/([^"\s]+)"?/g)) {
    const pkg = packageOfPath(`node_modules/${m[1]}`);
    if (pkg) linked.add(pkg);
  }
  return linked;
}

/** Every package name appearing in a `package-lock.json` tree. */
export function packagesInLockfile(lockText) {
  const lock = JSON.parse(lockText);
  const names = new Set();
  for (const key of Object.keys(lock.packages ?? {})) {
    const i = key.lastIndexOf('node_modules/');
    if (i < 0) continue;
    const pkg = packageOfPath(key.slice(i));
    if (pkg) names.add(pkg);
  }
  return names;
}

function parseArgs(argv) {
  const opts = { runtime: null, builtAt: null, check: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--runtime') opts.runtime = argv[++i];
    else if (argv[i] === '--built-at') opts.builtAt = argv[++i];
    else if (argv[i] === '--check') opts.check = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  if (!opts.runtime || !opts.builtAt) {
    throw new Error('Usage: derive.mjs --runtime <version> --built-at <commit> [--check]');
  }
  return opts;
}

function main() {
  const { runtime, builtAt, check } = parseArgs(process.argv.slice(2));

  const podfileLock = join(repoRoot, 'ios/Podfile.lock');
  if (!existsSync(podfileLock)) {
    console.error(
      `ios/Podfile.lock is missing, so the native-code package set cannot be established.\n` +
        `Run \`npx expo prebuild -p ios\` first. (Only this maintenance script needs it — the\n` +
        `publish gate reads ${SURFACE_DIR}/ and never touches the prebuild.)`,
    );
    process.exitCode = 1;
    return;
  }

  const linked = linkedPackagesFromPodfileLock(readFileSync(podfileLock, 'utf8'));
  const thenLock = execFileSync('git', ['show', `${builtAt}:package-lock.json`], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  const existedThen = packagesInLockfile(thenLock);

  const derived = [...linked].filter((p) => existedThen.has(p)).sort();
  const addedSince = [...linked].filter((p) => !existedThen.has(p)).sort();

  console.log(`runtime ${runtime}, binary built at ${builtAt}`);
  console.log(`  linked by current prebuild : ${linked.size}`);
  console.log(`  present when built         : ${derived.length}`);
  console.log(`  added since (NOT in binary): ${addedSince.length}${addedSince.length ? ` — ${addedSince.join(', ')}` : ''}`);

  if (!check) {
    console.log(`\n${JSON.stringify(derived, null, 2)}`);
    return;
  }

  const surfaceFile = surfacePathFor(repoRoot, runtime);
  if (!existsSync(surfaceFile)) {
    console.error(`\n✖ no pinned surface at ${surfaceFile} to check against.`);
    process.exitCode = 1;
    return;
  }
  const pinned = JSON.parse(readFileSync(surfaceFile, 'utf8')).packages ?? [];
  const missing = derived.filter((p) => !pinned.includes(p));
  const extra = pinned.filter((p) => !derived.includes(p));

  if (missing.length === 0 && extra.length === 0) {
    console.log(`\n✓ pinned surface matches the derivation (${pinned.length} packages).`);
    return;
  }
  console.error(`\n✖ pinned surface DIFFERS from the derivation:`);
  for (const p of missing) console.error(`    derived but not pinned: ${p}`);
  for (const p of extra) console.error(`    pinned but not derived: ${p}`);
  console.error(
    `\n  Reconcile deliberately. "Pinned but not derived" can be legitimate — a package removed\n` +
      `  from the tree since the build is still IN the old binary — so do not blindly copy the\n` +
      `  derivation over the pin. Record the reason in the manifest if you keep a difference.`,
  );
  process.exitCode = 1;
}

main();
