#!/usr/bin/env node
/**
 * Safe production OTA publisher — `npm run publish:ota`.
 *
 * WHY THIS EXISTS
 * ---------------
 * `expo export` and `eas update` bundle the *working tree*, not the committed
 * HEAD. Running `eas update` directly has twice produced production incidents in
 * this repo: once by nearly shipping unrelated uncommitted WIP, and once by
 * silently reverting a fix that was committed but not present in the tree that
 * got bundled.
 *
 * This script removes that failure mode: it never bundles the working tree.
 * It creates a throwaway detached git worktree at HEAD in a temp dir, installs
 * from the lockfile there, and publishes from *that* directory. Whatever state
 * your working tree is in is irrelevant to the published bytes.
 *
 * Run `node scripts/publish-ota.mjs --help` for usage.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';

import { checkBundle } from './lib/native-safety.mjs';
import { CHECKOUT_DIRNAME, createScratch, findStaleScratch, removeScratch } from './lib/ota-scratch.mjs';
import { collectBundleGroups, debugIdFromBundle, debugIdFromSourceMap } from './upload-sourcemaps.mjs';

/**
 * Production OTA parameters, hardcoded rather than exposed as flags. Every value
 * below is justified against how production updates were ACTUALLY published
 * (`eas update:list --branch production`), not against what seems reasonable:
 *
 *   - `branch: production` — the branch mapped to the `production` channel in
 *     eas.json, and the branch every real production update group sits on.
 *   - `platform: all` — `eas update --platform` is a strict enum accepting only
 *     `android | ios | all`, where `all` means "Android and iOS". Every recent
 *     production update group reports `platforms: "android, ios"`. Publishing
 *     `ios` here would silently strand Android users on a stale update.
 *   - `environment: production` — REQUIRED. `app.config.js` reads
 *     `process.env.MINT_API_SECRET` at config-resolve time; EAS only injects it
 *     for the production environment. Publishing without it silently ships an
 *     empty `extra.mintApiSecret`, which disables the friend-update round-trip
 *     with no error.
 *
 * The runtime version is NOT set here: `eas update` resolves it from
 * `expo.runtimeVersion` in app.json at publish time. That field is currently a
 * pinned string (decoupled from `expo.version`), but may also be a policy object
 * (e.g. `{ "policy": "appVersion" }`), in which case the runtime derives from the
 * policy-appropriate value (`expo.version` for `appVersion`). It is reported
 * before publishing so the operator can see what it will be.
 */
const OTA = {
  branch: 'production',
  platform: 'all',
  environment: 'production',
  /** Platforms exported locally for pre-flight verification — must cover `platform: all`. */
  verifyPlatforms: ['ios', 'android'],
};

/** Strings that must appear in a genuine Dunbar bundle built from HEAD. */
const REQUIRED_BUNDLE_MARKERS = ['in-rhythm', 'Dunbar'];

/** A real iOS bundle for this app is several MB; anything tiny means a bad export. */
const MIN_BUNDLE_BYTES = 500_000;

class GuardError extends Error {
  constructor(message, hint) {
    super(message);
    this.hint = hint;
  }
}

const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const yellow = (s) => `\x1b[33m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;

const warnings = [];

function step(msg) {
  console.log(`\n${bold(`▶ ${msg}`)}`);
}

function ok(msg) {
  console.log(`  ${green('✓')} ${msg}`);
}

function warn(msg) {
  warnings.push(msg);
  console.log(`  ${yellow('!')} ${yellow(msg)}`);
}

/**
 * The scratch worktree currently on disk. Module-level rather than a local in
 * `main` because a signal handler has to be able to reach it: Ctrl-C during
 * `npm ci` kills the process before any `finally` can run, which is exactly how
 * ~1 GB checkouts were being stranded in the temp dir.
 */
const scratch = { repoRoot: null, dir: null, cleaned: false };

/** Scratch dirs cleanup could not remove, re-surfaced at exit with the command to finish the job. */
const leaked = [];

/**
 * Remove the scratch worktree. Idempotent — `finally` and a signal handler both
 * call it — and it never throws, because a cleanup problem must not replace the
 * publish error the operator came for. It is reported as a warning instead.
 */
function cleanupScratch() {
  if (scratch.cleaned || !scratch.dir) return;
  scratch.cleaned = true;

  step('Cleaning up');
  const { removed, error } = removeScratch({ repoRoot: scratch.repoRoot, scratchDir: scratch.dir });
  if (error) {
    leaked.push(scratch.dir);
    warn(`could not remove the scratch worktree: ${error.message}`);
  } else if (removed) {
    ok(`removed scratch worktree ${scratch.dir}`);
  }
}

function reportLeaks() {
  if (leaked.length === 0) return;
  console.error(`\n${yellow(bold('Scratch worktree left on disk. Remove it with:'))}`);
  for (const dir of leaked) {
    console.error(`  git worktree remove --force ${join(dir, CHECKOUT_DIRNAME)} && rm -rf ${dir}`);
  }
  console.error('');
}

// A `try/finally` cannot cover an interrupt, so clean up on the way out and then
// re-raise. `process.once` has already detached this listener by the time it
// runs, so re-raising reaches node's default disposition and exits 128+signo.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    console.log(`\n  ${yellow(`${signal} received — cleaning up before exiting.`)}`);
    cleanupScratch();
    reportLeaks();
    process.kill(process.pid, signal);
  });
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

/** Quote an argument so the printed dry-run command is safe to copy and paste. */
function shellQuote(arg) {
  return /^[\w./=:-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;
}

/** Run a command with inherited stdio so the user sees live progress. */
function run(command, args, cwd, { what }) {
  console.log(dim(`  $ ${command} ${args.join(' ')}`));
  try {
    execFileSync(command, args, { cwd, stdio: 'inherit' });
  } catch (error) {
    throw new GuardError(
      `${what} failed (exit ${error.status ?? '?'}).`,
      `The command above was run inside the pristine worktree, so this is a\n` +
        `genuine failure at HEAD — not a side effect of your local WIP.\n` +
        `Fix it on a branch, commit, then re-run this script.`,
    );
  }
}

function parseArgs(argv) {
  const opts = { dryRun: false, yes: false, skipVerify: false, message: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--yes' || arg === '-y') opts.yes = true;
    else if (arg === '--skip-verify') opts.skipVerify = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '-m' || arg === '--message') {
      opts.message = argv[i + 1];
      i += 1;
      if (!opts.message) throw new GuardError('--message requires a value.');
    } else {
      throw new GuardError(`Unknown argument: ${arg}`, 'Run with --help to see supported flags.');
    }
  }
  return opts;
}

function usage() {
  console.log(`
${bold('npm run publish:ota')} — publish a production OTA from committed HEAD.

Bundles from a throwaway detached worktree at HEAD, so your uncommitted working
tree can never reach production.

${bold('Flags')} (pass after \`--\`, e.g. \`npm run publish:ota -- --dry-run\`)
  --dry-run       Do everything except publish. Prints the exact eas command.
  -m, --message   Update message. Defaults to HEAD's sha + subject.
  --skip-verify   Skip the local export/bundle verification (faster, less safe).
  -y, --yes       Skip the interactive confirmation.
  -h, --help      Show this help.

${bold('Publishes with')}
  eas update --branch ${OTA.branch} --platform ${OTA.platform} --environment ${OTA.environment} --non-interactive

  \`--platform ${OTA.platform}\` means Android and iOS, matching every recent
  production update group. These values are hardcoded on purpose — see the
  comment on \`OTA\` in this file for why each one is what it is.

${bold('Then')}
  Uploads the published bundles' source maps to Sentry, so crash reports from the
  update symbolicate. This never blocks or fails a publish: if it does not work the
  update is still live and healthy, and re-running the upload later is enough.
`);
}

/** Recursively collect files under `dir` matching `predicate`. */
function collectFiles(dir, predicate, found = []) {
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, predicate, found);
    else if (predicate(entry.name)) found.push(full);
  }
  return found;
}

/**
 * Confirm the exported bundle really came from HEAD:
 *   - it exists and is a plausible size
 *   - it contains strings a genuine Dunbar bundle must contain
 *   - it does NOT reference modules that exist only in the dirty working tree
 *
 * The last check is advisory (warning, not abort): minification can rename or
 * drop identifiers, so its absence proves nothing and a coincidental match
 * should never block a legitimate publish. The hard guarantee comes from the
 * worktree being verified clean and at HEAD, which is asserted earlier.
 */
function verifyBundle(outputDir, platform, wipSymbols) {
  const bundles = collectFiles(outputDir, (name) => name.endsWith('.js') || name.endsWith('.hbc'));
  if (bundles.length === 0) {
    throw new GuardError(
      `${platform} export produced no JS bundle under ${outputDir}.`,
      'The export step reported success but emitted nothing publishable. Do not publish.',
    );
  }

  const largest = bundles
    .map((file) => ({ file, size: statSync(file).size }))
    .sort((a, b) => b.size - a.size)[0];

  if (largest.size < MIN_BUNDLE_BYTES) {
    throw new GuardError(
      `Largest ${platform} bundle is only ${largest.size} bytes (expected > ${MIN_BUNDLE_BYTES}).`,
      'That is too small to be a real app bundle. Do not publish.',
    );
  }
  ok(`${platform}: ${largest.file.replace(`${outputDir}/`, '')} — ${(largest.size / 1e6).toFixed(2)} MB`);

  const contents = readFileSync(largest.file, 'utf8');

  const missing = REQUIRED_BUNDLE_MARKERS.filter((marker) => !contents.includes(marker));
  if (missing.length > 0) {
    throw new GuardError(
      `${platform} bundle is missing expected marker string(s): ${missing.join(', ')}.`,
      'This does not look like a Dunbar bundle built from HEAD. Do not publish.',
    );
  }
  ok(`${platform}: contains expected markers: ${REQUIRED_BUNDLE_MARKERS.join(', ')}`);

  const leaked = wipSymbols.filter((symbol) => contents.includes(symbol));
  if (leaked.length > 0) {
    warn(
      `${platform} bundle mentions symbol(s) that only exist in your uncommitted tree: ` +
        `${leaked.join(', ')}. Most likely a name collision with committed code, but worth a look.`,
    );
  } else if (wipSymbols.length > 0) {
    ok(`${platform}: no WIP-only symbols found (checked ${wipSymbols.length})`);
  }
}

/**
 * Refuse to publish a bundle that reaches for a native module the installed binary does not have.
 *
 * This is the guard the 1.3.1 OTA needed and did not have. `expo-store-review` was added and shipped
 * by OTA; its binding runs `requireNativeModule('ExpoStoreReview')` at module scope, and Metro turns
 * that module-evaluation throw into `ErrorUtils.reportFatalError` WITHOUT rethrowing — so the calling
 * module's own `try`/`catch` never saw it and Today died on the caught-up card. See
 * `lib/native-safety.mjs` for the mechanism in full.
 *
 * A hard abort rather than a warning: the failure it prevents is a fatal crash for every user who
 * reaches the code path, and unlike the WIP-symbol scan above there is no minification-driven
 * false-positive story here — a name only reaches the offender list when the bundle mentions it AND
 * no package that registers it is linked into the binary.
 *
 * The universe comes from the SCRATCH worktree (that node_modules is what actually got bundled)
 * while linkage comes from the real repo, because `ios/` is a prebuild artifact and is not committed,
 * so the throwaway checkout has none.
 */
function verifyNativeSafety(repoRoot, worktree, outputDir, platform, targetRuntimeVersion) {
  const result = checkBundle({
    repoRoot: worktree,
    bundleDir: outputDir,
    podfileLockPath: join(repoRoot, 'ios/Podfile.lock'),
    iosDir: join(repoRoot, 'ios'),
    targetRuntimeVersion,
  });

  if (result.skipped) {
    warn(`${platform}: native-module safety NOT checked — ${result.skipped}`);
    return;
  }

  if (result.mismatch) {
    // Not "unknown" — known to be answering about the wrong binary, so it aborts rather than warns.
    // `ios/` is gitignored, so the lock is only ever as current as the last `expo prebuild` on this
    // machine. Publishing 1.5.0 against a lock prebuilt for a runtime with more native modules would
    // approve exactly the modules the target binary lacks, which is the failure this gate exists for.
    throw new GuardError(
      `${platform}: the local prebuild describes runtime ${result.mismatch.prebuilt}, but this update ` +
        `targets runtime ${result.mismatch.target}.`,
      `Linkage is read from ios/Podfile.lock, and ios/ is a gitignored prebuild artifact — it\n` +
        `describes whatever runtime you last prebuilt, not necessarily the one you are publishing.\n` +
        `Validating against the wrong one is worse than not checking: if the prebuilt runtime has\n` +
        `native modules the target binary lacks, the gate would approve precisely those.\n\n` +
        `Re-prebuild for the runtime you are publishing, then re-run:\n` +
        `  npx expo prebuild -p ios\n` +
        `Do not publish until these agree.`,
    );
  }

  if (result.offenders.length > 0) {
    const lines = result.offenders.map((o) => `    ${o.name}  (from ${o.owners.join(', ')})`);
    throw new GuardError(
      `${platform} bundle asks for native module(s) the installed binary does not contain:\n` +
        `${lines.join('\n')}`,
      `An OTA ships JavaScript only — it cannot add native code. On a device this is a\n` +
        `FATAL crash, not a caught error: Metro reports a module-evaluation throw through\n` +
        `ErrorUtils.reportFatalError, so no try/catch in your code can save it.\n\n` +
        `Ship a native build (runtimeVersion moves with it) before publishing this by OTA,\n` +
        `or remove the dependency. Do not publish.`,
    );
  }
  ok(`${platform}: all ${result.names.size} native module(s) referenced are linked in the binary`);
}

/**
 * Confirm the bundle carries a Sentry DEBUG ID, and that its source map declares
 * the same one.
 *
 * This is the half that was missing when build 36 shipped. Source maps uploaded
 * during that build just fine, but `metro.config.js` did not run the bundle
 * through Sentry's serialization plugin, so the shipped JS registered no ID at
 * runtime and every uploaded map sat there unmatched. Symbolication pairs on this
 * ID and nothing else, which is also why it does not matter that the app reports
 * `dunbar-app@<version>` while the native build filed its maps under
 * `com.dunbarapp.mobile@<version>+<build>`.
 *
 * A warning, not an abort. A bundle without a debug ID is perfectly good code —
 * the only casualty is the readability of a crash report that may never happen,
 * and blocking a publish over it would be a worse outcome than shipping it.
 */
function verifyDebugIds(outputDir, platform) {
  const groups = collectBundleGroups(outputDir).filter((group) => group.sourceMap);
  if (groups.length === 0) {
    warn(`${platform}: no source maps in the export — cannot check debug IDs`);
    return;
  }

  for (const { bundle, sourceMap } of groups) {
    const name = bundle.replace(`${outputDir}/`, '');
    const inBundle = debugIdFromBundle(bundle);
    const inMap = debugIdFromSourceMap(sourceMap);

    if (!inBundle) {
      warn(
        `${platform}: ${name} carries NO Sentry debug ID — crash reports from this update will ` +
          `arrive minified. Check that metro.config.js still builds its config with ` +
          `getSentryExpoConfig().`,
      );
    } else if (inBundle !== inMap) {
      warn(`${platform}: ${name} debug ID ${inBundle} does not match its source map (${inMap}).`);
    } else {
      ok(`${platform}: debug ID ${inBundle} present in bundle and source map`);
    }
  }
}

/**
 * Upload the published bundles' source maps to Sentry.
 *
 * WHY HERE, AND NOT FROM THE VERIFICATION EXPORT ABOVE. `eas update` re-bundles
 * rather than reusing our export, and leaves the result in its `--input-dir`
 * (default `dist`) inside this same worktree. Those are the exact bytes that just
 * shipped, so their maps are the ones guaranteed to carry the debug IDs devices
 * will report. Uploading the verification export's maps instead would be a bet
 * that both exports hash identically; uploading these is not a bet.
 *
 * Credentials are not on the operator's machine — they live in the EAS production
 * environment next to `SENTRY_DSN`, so the upload is run through `eas env:exec`
 * against the same environment the publish used.
 *
 * NEVER FATAL. By the time this runs the update is already live for real users;
 * a failed upload costs readable stack traces, and re-running it later fixes that
 * with no republish. Aborting here would achieve nothing except a scary exit code.
 */
function uploadSourceMaps(worktree, { dryRun }) {
  const distDir = join(worktree, 'dist');
  const script = join(worktree, 'scripts/upload-sourcemaps.mjs');
  const command = `node ${shellQuote(script)} ${shellQuote(distDir)}`;
  const easArgs = ['eas', 'env:exec', OTA.environment, command, '--non-interactive'];

  step('Uploading source maps to Sentry');

  if (dryRun) {
    console.log(`  ${yellow('DRY RUN')} — would run, in ${worktree}:`);
    console.log(`\n    npx ${easArgs.map(shellQuote).join(' ')}\n`);
    return;
  }

  if (!existsSync(distDir)) {
    warn(
      `eas update left no bundle at ${distDir}, so source maps were NOT uploaded. ` +
        `Crash reports from this update will arrive minified until you re-export and run: ${command}`,
    );
    return;
  }

  console.log(dim(`  $ npx ${easArgs.map(shellQuote).join(' ')}`));
  try {
    execFileSync('npx', easArgs, { cwd: worktree, stdio: 'inherit' });
    ok('source maps uploaded');
  } catch (error) {
    warn(
      `source-map upload failed (exit ${error.status ?? '?'}). The update IS published and healthy; ` +
        `only symbolication is affected. Re-run it from a fresh export with: ${command}`,
    );
  }
}

function existsAtHead(repoRoot, symbol) {
  try {
    execFileSync('git', ['grep', '--quiet', '--fixed-strings', '-e', symbol, 'HEAD', '--', 'src'], {
      cwd: repoRoot,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

/** Exported identifiers that exist only in untracked files — i.e. only in the dirty tree. */
function wipOnlySymbols(repoRoot) {
  const untracked = git(['ls-files', '--others', '--exclude-standard', '--', 'src'], repoRoot)
    .split('\n')
    .filter((file) => /\.(ts|tsx)$/.test(file) && !file.includes('.test.'));

  const candidates = new Set();
  for (const file of untracked) {
    const source = readFileSync(join(repoRoot, file), 'utf8');
    for (const match of source.matchAll(/export\s+(?:async\s+)?(?:function|const|class)\s+(\w+)/g)) {
      candidates.add(match[1]);
    }
  }

  // Drop names that also exist in committed code. New files are usually a
  // refactor extracting existing symbols, so without this filter the check
  // warns on almost every publish and trains people to ignore warnings.
  return [...candidates].filter((symbol) => !existsAtHead(repoRoot, symbol));
}

async function confirm(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  // While readline holds the tty in raw mode, Ctrl-C arrives as a keystroke on
  // the interface rather than as a process signal, so forward it by hand or the
  // scratch worktree survives an abort at the confirmation prompt.
  rl.once('SIGINT', () => {
    rl.close();
    process.kill(process.pid, 'SIGINT');
  });
  try {
    const answer = await rl.question(`${question} `);
    return answer.trim().toLowerCase() === 'yes';
  } finally {
    rl.close();
  }
}

/**
 * Reclaim scratch worktrees stranded by earlier runs, so the leak self-heals
 * instead of quietly costing a gigabyte per interrupted publish.
 *
 * Deliberately narrow: only worktrees matching this script's own temp-dir
 * naming that also link back to this repository, and never one whose lock file
 * names a live process. Other agents keep legitimate scratch worktrees against
 * this repo, and deleting one mid-run would be far worse than the leak.
 */
function sweepStaleScratch(repoRoot) {
  let found;
  try {
    found = findStaleScratch({ repoRoot });
  } catch (error) {
    warn(`could not scan for leftover scratch worktrees: ${error.message}`);
    return;
  }
  const reportable = found.skipped.filter((entry) => entry.kind !== 'foreign');
  const foreign = found.skipped.length - reportable.length;
  if (found.stale.length === 0 && reportable.length === 0) return;

  step('Reclaiming scratch worktrees from earlier runs');
  const removedByKind = new Map();
  for (const entry of found.stale) {
    const { removed, error } = removeScratch({ repoRoot, scratchDir: entry.dir });
    if (error) warn(`could not remove ${entry.dir}: ${error.message}`);
    else if (removed) removedByKind.set(entry.kind, [...(removedByKind.get(entry.kind) ?? []), entry]);
  }
  // One line per directory is right for the handful that carry real history,
  // and unreadable for the pile of empty dirs the old cleanup left behind.
  for (const entries of removedByKind.values()) {
    if (entries.length > 3) ok(`removed ${entries.length} scratch dirs — ${entries[0].reason}`);
    else for (const entry of entries) ok(`removed ${entry.dir} — ${entry.reason}`);
  }
  for (const entry of reportable) {
    console.log(`  ${dim(`kept ${entry.dir} — ${entry.reason}`)}`);
  }
  if (foreign > 0) {
    console.log(`  ${dim(`kept ${foreign} scratch dir(s) that could not be attributed to this repository`)}`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    usage();
    return;
  }

  const repoRoot = git(['rev-parse', '--show-toplevel'], process.cwd());
  scratch.repoRoot = repoRoot;
  const headSha = git(['rev-parse', 'HEAD'], repoRoot);
  const headShort = git(['rev-parse', '--short', 'HEAD'], repoRoot);
  const headSubject = git(['log', '-1', '--pretty=%s'], repoRoot);
  const message = opts.message ?? `${headShort} ${headSubject}`;

  // The runtime version an OTA targets is `eas update`'s own resolution of
  // `expo.runtimeVersion` at HEAD — currently a pinned string, decoupled from
  // `expo.version`. If it is a policy object instead (e.g. the `appVersion`
  // policy), fall back to the policy-appropriate value. Previewing the wrong
  // runtime is silent: the update publishes fine but reaches nobody, because no
  // installed build matches.
  const headExpo = JSON.parse(git(['show', 'HEAD:app.json'], repoRoot)).expo;
  const headVersion = headExpo.version;
  // The bare value, for comparing against what the local prebuild says it is for. `headRuntime`
  // below annotates the policy case for display, and that annotation must never reach a comparison.
  const headRuntimeExact =
    typeof headExpo.runtimeVersion === 'string' ? headExpo.runtimeVersion : headVersion;
  const headRuntime =
    typeof headExpo.runtimeVersion === 'string'
      ? headExpo.runtimeVersion
      : headExpo.runtimeVersion?.policy === 'appVersion'
        ? `${headVersion} (appVersion policy)`
        : `${headVersion} (policy fallback)`;

  console.log(bold('\nDunbar production OTA — publishing from committed HEAD\n'));
  console.log(`  HEAD      ${headShort}  ${headSubject}`);
  console.log(`  branch    ${OTA.branch}   platform ${OTA.platform} (Android and iOS)`);
  console.log(`  runtime   ${headRuntime}   environment ${OTA.environment}`);
  console.log(`  message   ${message}`);
  if (opts.dryRun) console.log(`\n  ${yellow('DRY RUN — nothing will be published.')}`);

  sweepStaleScratch(repoRoot);

  step('Inspecting your working tree');
  const dirty = git(['status', '--porcelain'], repoRoot);
  if (dirty) {
    const files = dirty.split('\n');
    warn(`${files.length} uncommitted change(s) in your working tree — these will NOT be published:`);
    for (const file of files) console.log(`      ${dim(file)}`);
    console.log(
      `    ${dim('This is safe: the bundle is built from a separate pristine worktree at HEAD.')}`,
    );
    console.log(`    ${dim('Your working tree is never read and never modified.')}`);
  } else {
    ok('working tree is clean');
  }

  const treeVersion = JSON.parse(readFileSync(join(repoRoot, 'app.json'), 'utf8')).expo.version;
  if (treeVersion !== headVersion) {
    warn(
      `app.json version differs: HEAD is ${headVersion}, your tree is ${treeVersion}. ` +
        `This update publishes from HEAD at runtime ${headRuntime} — your uncommitted ` +
        `version change (${treeVersion}) will NOT be included.`,
    );
  }

  const upstream = (() => {
    try {
      return git(['rev-parse', '--abbrev-ref', '@{upstream}'], repoRoot);
    } catch {
      return null;
    }
  })();
  if (upstream) {
    const ahead = git(['rev-list', '--count', `${upstream}..HEAD`], repoRoot);
    if (ahead !== '0') {
      warn(`HEAD is ${ahead} commit(s) ahead of ${upstream} — you are publishing unpushed code.`);
    } else {
      ok(`HEAD matches ${upstream}`);
    }
  }

  const wipSymbols = wipOnlySymbols(repoRoot);

  let worktree = null;
  try {
    step('Creating pristine worktree at HEAD');
    worktree = createScratch({
      repoRoot,
      headSha,
      onScratchDir: (dir) => {
        scratch.dir = dir;
      },
    }).checkout;
    ok(`worktree at ${worktree}`);

    // The hard guarantee: the bundler's input is byte-for-byte HEAD.
    const worktreeSha = git(['rev-parse', 'HEAD'], worktree);
    if (worktreeSha !== headSha) {
      throw new GuardError(
        `Worktree is at ${worktreeSha} but HEAD is ${headSha}.`,
        'Refusing to publish from a worktree that does not match HEAD.',
      );
    }
    const worktreeDirty = git(['status', '--porcelain'], worktree);
    if (worktreeDirty) {
      throw new GuardError(
        `Freshly created worktree is not clean:\n${worktreeDirty}`,
        'Refusing to publish — the build input must be exactly HEAD.',
      );
    }
    ok(`verified clean and at ${headShort}`);

    step('Installing dependencies from lockfile');
    run('npm', ['ci'], worktree, { what: 'npm ci' });
    ok('dependencies installed');

    if (opts.skipVerify) {
      warn('skipping local export verification (--skip-verify)');
    } else {
      // Export every platform we are about to publish. An Android-only bundling
      // failure would otherwise surface for the first time mid-publish.
      for (const platform of OTA.verifyPlatforms) {
        step(`Building and verifying the ${platform} bundle from HEAD`);
        const outputDir = join(worktree, `dist-${platform}`);
        // `--dump-sourcemap` matches what `eas update` passes when it bundles, and
        // is what lets `verifyDebugIds` check the bundle against its own map. The
        // maps themselves are not uploaded from here — see `uploadSourceMaps`.
        run(
          'npx',
          ['expo', 'export', '--platform', platform, '--output-dir', outputDir, '--dump-sourcemap'],
          worktree,
          { what: `expo export --platform ${platform}` },
        );
        verifyBundle(outputDir, platform, wipSymbols);
        verifyNativeSafety(repoRoot, worktree, outputDir, platform, headRuntimeExact);
        verifyDebugIds(outputDir, platform);
        // Removed so `eas update` re-bundles with the production environment
        // applied; see the note below on why we do not reuse these artifacts.
        rmSync(outputDir, { recursive: true, force: true });
      }
    }

    // NOTE: we intentionally do NOT pass `--skip-bundler --input-dir dist` to
    // reuse the bundle we just verified. `MINT_API_SECRET` is a server-side EAS
    // environment variable that only exists during `eas update --environment
    // production`; a locally exported bundle would have an empty
    // `extra.mintApiSecret` baked in. Letting `eas update` bundle costs an extra
    // build but guarantees the secret is injected. Provenance is still
    // guaranteed because eas runs in the same verified-clean worktree.
    // `--non-interactive` is deliberate. `eas update` calls its own dirty-repo
    // check, and in interactive mode that check offers to commit for you with
    // `commitAllFiles: true` — which would sweep up unrelated WIP. Our worktree
    // is clean so the check is a no-op, but non-interactive turns any prompt we
    // did not anticipate into a loud failure instead of a silent guess.
    const easArgs = [
      'eas',
      'update',
      '--branch',
      OTA.branch,
      '--platform',
      OTA.platform,
      '--environment',
      OTA.environment,
      '--message',
      message,
      '--non-interactive',
    ];

    step('Publishing');
    if (opts.dryRun) {
      console.log(`  ${yellow('DRY RUN')} — would run, in ${worktree}:`);
      console.log(`\n    npx ${easArgs.map(shellQuote).join(' ')}\n`);
      ok('dry run complete — nothing was published');
      uploadSourceMaps(worktree, { dryRun: true });
    } else {
      if (!opts.yes) {
        console.log(`\n  About to publish ${bold(headShort)} to ${bold(OTA.branch)} for real users.`);
        const confirmed = await confirm('  Type "yes" to continue:');
        if (!confirmed) {
          console.log(`\n  ${yellow('Aborted at confirmation — nothing was published.')}`);
          return;
        }
      }
      run('npx', easArgs, worktree, { what: 'eas update' });
      ok(`published ${headShort} to branch ${OTA.branch}`);
      // Must happen before the `finally` deletes the worktree: `eas update` left
      // the published bundles and their maps in `<worktree>/dist`.
      uploadSourceMaps(worktree, { dryRun: false });
    }
  } finally {
    cleanupScratch();
  }

  if (warnings.length > 0) {
    console.log(`\n${yellow(bold(`Completed with ${warnings.length} warning(s):`))}`);
    for (const warning of warnings) console.log(`  ${yellow('!')} ${warning}`);
  }

  // Release notes are written by the desktop build (gen-release-notes.mjs) and published from
  // dunbar-website — an OTA does not touch them. Nudge the operator to keep the customer-facing
  // notes for this version accurate across BOTH platforms.
  console.log(`\n${bold('Release notes reminder')}`);
  console.log(
    `  ${dim(`Notes cover iPhone + Desktop and are published from dunbar-website, not by this OTA.`)}`,
  );
  console.log(
    `  ${dim(`Make sure ${headVersion}'s notes are curated/published and platform-tagged correctly:`)}`,
  );
  console.log(`  ${dim(`→ dunbar-desktop/release-notes/README.md`)}`);
  console.log('');
}

try {
  await main();
  reportLeaks();
} catch (error) {
  reportLeaks();
  if (error instanceof GuardError) {
    console.error(`\n${red(bold('✖ PUBLISH ABORTED'))}\n`);
    console.error(`  ${red(error.message)}\n`);
    if (error.hint) {
      for (const line of error.hint.split('\n')) console.error(`  ${line}`);
      console.error('');
    }
    console.error(dim('  Nothing was published.\n'));
  } else {
    console.error(`\n${red(bold('✖ PUBLISH ABORTED — unexpected error'))}\n`);
    console.error(error);
    console.error(dim('\n  Nothing was published.\n'));
  }
  process.exitCode = 1;
}
