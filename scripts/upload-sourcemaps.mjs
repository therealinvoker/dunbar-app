#!/usr/bin/env node
/**
 * Upload an export's source maps to Sentry — `node scripts/upload-sourcemaps.mjs <dist-dir>`.
 *
 * WHY THIS EXISTS
 * ---------------
 * A released bundle is minified Hermes bytecode. Sentry can only turn a frame
 * back into a file and line if it holds the matching source map, and the two are
 * paired by a DEBUG ID — a UUID that Expo's serializer derives from the bundle's
 * content hash, writes into the `.map` as `debugId`, and (via the Sentry plugin
 * wired up in `metro.config.js`) registers at runtime as `sentry-dbid-<uuid>`
 * inside the bundle itself. The SDK reports that ID with every event.
 *
 * Native builds get this for free: the `@sentry/react-native` Expo plugin adds an
 * Xcode build phase that uploads the maps. THAT PHASE DOES NOT RUN FOR AN OTA —
 * `eas update` re-bundles with Metro and never touches Xcode — so without this
 * script an OTA ships a bundle whose debug ID Sentry has never seen, and every
 * crash report from it arrives minified. That is the gap that left build 36
 * unreadable; see docs/diagnostics.md ▸ "Source maps".
 *
 * WHAT IT UPLOADS
 * ---------------
 * Every bundle in `<dist-dir>` that has a sibling `.map`, paired and handed to
 * `sentry-cli sourcemaps upload --debug-id-reference`. `--debug-id-reference` is
 * required for Hermes: the `.hbc` is a binary blob, so the CLI cannot verify a
 * debug ID inside it and takes the one from the linked source map instead.
 *
 * The upload is keyed by debug ID ALONE — no `--release`, no `--dist`. That is
 * deliberate and it is what makes this robust: symbolication matches on the debug
 * ID independently of release names, so it does not matter that the app reports
 * `dunbar-app@1.5.0` while the native build filed its maps under
 * `com.dunbarapp.mobile@1.5.0+36`. It also means this creates no Sentry release
 * to clean up later — the upload lands as a standalone artifact bundle.
 *
 * CREDENTIALS
 * -----------
 * Needs `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_PROJECT`. They live in the
 * EAS `production` environment, not on any developer machine, so the normal way
 * to run this is through EAS rather than directly:
 *
 *     npx eas env:exec production "node scripts/upload-sourcemaps.mjs dist"
 *
 * which is exactly what `scripts/publish-ota.mjs` does after a publish.
 *
 * Do NOT set `SENTRY_URL`. This org is on EU data residency, and the auth token
 * embeds its own `region_url` (`https://de.sentry.io`) that `sentry-cli` routes
 * by itself; a manually-set `SENTRY_URL` is overridden with a warning.
 *
 * The token is scoped `org:ci`, which can create releases and upload artifacts
 * but cannot read or delete them. Uploads work; verification has to happen in the
 * Sentry UI.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The marker the Sentry serialization plugin injects into the bundle. Note the
 * spelling: older Sentry bundler plugins used `__sentry_debug_ids__`, and
 * grepping a bundle for THAT name reports a false negative on this SDK —
 * @sentry/react-native 7.x emits `_sentryDebugIds` plus this `sentry-dbid-`
 * string, and the latter is the one the tooling actually reads.
 */
const BUNDLE_DEBUG_ID = /sentry-dbid-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

/** Extensions Metro/Expo emit a bundle as: plain JS, or Hermes bytecode. */
const BUNDLE_EXTENSIONS = ['.js', '.hbc'];

const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const yellow = (s) => `\x1b[33m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;

/** Every file under `dir`, recursively. */
function walk(dir, found = []) {
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, found);
    else found.push(full);
  }
  return found;
}

/**
 * Bundles in `dir` that have a source map next to them, as `{ bundle, sourceMap }`.
 *
 * A bundle without a sibling `.map` is skipped rather than uploaded: on its own it
 * tells Sentry nothing, and its absence is worth reporting because it usually
 * means the export ran without `--dump-sourcemap`.
 */
export function collectBundleGroups(dir) {
  const files = new Set(walk(dir));
  const groups = [];
  for (const file of files) {
    if (!BUNDLE_EXTENSIONS.includes(file.slice(file.lastIndexOf('.')))) continue;
    const sourceMap = `${file}.map`;
    groups.push({ bundle: file, sourceMap: files.has(sourceMap) ? sourceMap : null });
  }
  return groups.sort((a, b) => a.bundle.localeCompare(b.bundle));
}

/**
 * The debug ID registered inside a bundle, or null.
 *
 * Read as bytes (`latin1`), not as text: a release iOS bundle is Hermes bytecode,
 * where the marker survives only as an entry in the string table.
 */
export function debugIdFromBundle(file) {
  return readFileSync(file, 'latin1').match(BUNDLE_DEBUG_ID)?.[1]?.toLowerCase() ?? null;
}

/**
 * The debug ID a source map declares, or null.
 *
 * Both spellings are accepted because both are in circulation: Expo writes
 * `debugId`, while the wider Sentry ecosystem is standardising on `debug_id`.
 * `sentry-cli` reads either, so no rewriting of the map is needed here.
 */
export function debugIdFromSourceMap(file) {
  try {
    const map = JSON.parse(readFileSync(file, 'utf8'));
    const id = map.debugId ?? map.debug_id;
    return typeof id === 'string' ? id.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Absolute path to the `sentry-cli` entry point shipped with `@sentry/cli`. */
export function resolveSentryCli(from = import.meta.url) {
  return createRequire(from).resolve('@sentry/cli/bin/sentry-cli');
}

/**
 * The credentials `sentry-cli` needs, or a description of what is missing.
 * Returned rather than thrown so the caller can phrase the failure in its own terms.
 */
export function readCredentials(env) {
  const missing = ['SENTRY_AUTH_TOKEN', 'SENTRY_ORG', 'SENTRY_PROJECT'].filter((name) => !env[name]);
  return missing.length > 0 ? { missing } : { missing: [], org: env.SENTRY_ORG, project: env.SENTRY_PROJECT };
}

function main(argv, env) {
  const dir = argv[0];
  if (!dir || argv.includes('--help') || argv.includes('-h')) {
    console.log(`
${bold('node scripts/upload-sourcemaps.mjs <dist-dir>')} — upload an export's source maps to Sentry.

Pairs every bundle in <dist-dir> with its sibling .map and uploads them keyed by
debug ID. Needs SENTRY_AUTH_TOKEN / SENTRY_ORG / SENTRY_PROJECT, which live in the
EAS production environment, so run it through EAS:

  npx eas env:exec production "node scripts/upload-sourcemaps.mjs dist"

\`scripts/publish-ota.mjs\` does this for you after a publish. Run it by hand only to
re-do an upload that failed — re-uploading the same debug ID is harmless.
`);
    return dir ? 0 : 1;
  }

  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    console.error(red(`✖ ${dir} is not a directory.`));
    return 1;
  }

  const { missing, org, project } = readCredentials(env);
  if (missing.length > 0) {
    console.error(red(`✖ Missing ${missing.join(', ')}.`));
    console.error(`  These live in the EAS production environment, not on this machine. Run:\n`);
    console.error(`    npx eas env:exec production "node scripts/upload-sourcemaps.mjs ${dir}"\n`);
    return 1;
  }

  const groups = collectBundleGroups(dir);
  if (groups.length === 0) {
    console.error(red(`✖ No bundles found under ${dir}.`));
    return 1;
  }

  const mapped = groups.filter((group) => group.sourceMap);
  for (const group of groups.filter((g) => !g.sourceMap)) {
    console.log(
      `  ${yellow('!')} ${yellow(`no source map beside ${relative(dir, group.bundle)} — skipping`)}`,
    );
  }
  if (mapped.length === 0) {
    console.error(red(`✖ No source maps found under ${dir}.`));
    console.error('  Export with `--dump-sourcemap`, or there is nothing to upload.');
    return 1;
  }

  const sentryCli = resolveSentryCli();
  let failures = 0;

  for (const { bundle, sourceMap } of mapped) {
    // The platform is the directory Expo exports into (`_expo/static/js/ios/…`),
    // which is the only thing distinguishing two otherwise identical filenames.
    const label = `${basename(dirname(bundle))}/${basename(bundle)}`;
    const inBundle = debugIdFromBundle(bundle);
    const inMap = debugIdFromSourceMap(sourceMap);

    if (!inBundle) {
      // Not fatal: the upload is keyed off the map's ID and will still land. But
      // the app cannot report an ID it does not carry, so nothing will match it.
      console.log(
        `  ${yellow('!')} ${yellow(`${label} carries no debug ID — is withSentryConfig/getSentryExpoConfig wired into metro.config.js?`)}`,
      );
    } else if (inMap && inBundle !== inMap) {
      console.log(`  ${yellow('!')} ${yellow(`${label} debug ID ${inBundle} ≠ source map ${inMap}`)}`);
    }

    console.log(`  ${dim(`↑ ${label}  debug id ${inBundle ?? inMap ?? 'unknown'}`)}`);
    try {
      execFileSync(
        process.execPath,
        [sentryCli, 'sourcemaps', 'upload', '--debug-id-reference', bundle, sourceMap],
        { env: { ...env, SENTRY_ORG: org, SENTRY_PROJECT: project }, stdio: 'inherit' },
      );
    } catch (error) {
      failures += 1;
      console.error(red(`  ✖ upload failed for ${label} (exit ${error.status ?? '?'})`));
    }
  }

  const uploaded = mapped.length - failures;
  if (failures > 0) {
    console.error(red(`✖ Uploaded ${uploaded} of ${mapped.length} source map(s) to ${org}/${project}.`));
    return 1;
  }
  console.log(`  ${green('✓')} uploaded ${uploaded} source map(s) to ${org}/${project}`);
  return 0;
}

// Importable for tests; only runs the CLI when invoked as one.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2), process.env);
}
