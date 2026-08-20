/**
 * End-to-end exit-path tests for `publish-ota.mjs`. Run with `npm run test:scripts`.
 *
 * Each test drives the real script against a throwaway git repo, with `npm` and
 * `npx` shadowed by stubs on PATH so nothing installs, bundles, or publishes.
 * The point is to prove the scratch worktree is gone on every way out — clean
 * exit, failure, and interrupt — since the leak this guards against only ever
 * showed up on the paths a `finally` block does not reach.
 */

import { spawn, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after, describe } from 'node:test';
import { fileURLToPath } from 'node:url';

import { LOCK_FILENAME, LOCKLESS_GRACE_MS } from './lib/ota-scratch.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'publish-ota.mjs');
const TMP_ROOT = realpathSync(tmpdir());
const disposable = [];

after(() => {
  for (const path of disposable) rmSync(path, { recursive: true, force: true });
});

function track(path) {
  disposable.push(path);
  return path;
}

/** Strip the colour escapes so assertions read against what the operator sees. */
function plain(text) {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

function sh(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

/** A minimal repo with the files `publish-ota.mjs` reads, plus a deliberately dirty tree. */
function makeRepo() {
  const repo = track(realpathSync(mkdtempSync(join(TMP_ROOT, 'ota-test-repo-'))));
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'fixture', private: true }));
  writeFileSync(join(repo, 'app.json'), JSON.stringify({ expo: { version: '9.9.9', runtimeVersion: '9.9.9' } }));
  writeFileSync(join(repo, 'src', 'committed.ts'), 'export const committedMarker = 1;\n');

  sh('git', ['init', '-b', 'main'], repo);
  sh('git', ['config', 'user.email', 'test@example.com'], repo);
  sh('git', ['config', 'user.name', 'Test'], repo);
  sh('git', ['config', 'commit.gpgsign', 'false'], repo);
  sh('git', ['add', '.'], repo);
  sh('git', ['commit', '-m', 'fixture'], repo);

  // The whole reason the script exists: none of this may reach the worktree.
  writeFileSync(join(repo, 'src', 'committed.ts'), 'export const committedMarker = 2; // uncommitted edit\n');
  writeFileSync(join(repo, 'src', 'wip.ts'), 'export const wipOnlyMarker = 3;\n');

  return { repo, headSha: sh('git', ['rev-parse', 'HEAD'], repo) };
}

/**
 * `npm` / `npx` stubs. They record the directory and commit they were invoked
 * against, which is what lets a test assert the bundler input was HEAD rather
 * than the dirty tree.
 */
function makeStubBin() {
  const bin = track(mkdtempSync(join(TMP_ROOT, 'ota-test-bin-')));
  const script = [
    '#!/bin/sh',
    'if [ -n "$OTA_STUB_LOG" ]; then',
    '  dirty=$(git status --porcelain 2>/dev/null | wc -l | tr -d " ")',
    '  printf "%s|%s|%s|%s\\n" "$(basename "$0")" "$PWD" "$(git rev-parse HEAD 2>/dev/null)" "$dirty" >> "$OTA_STUB_LOG"',
    'fi',
    'case "$OTA_STUB_MODE" in',
    '  fail) echo "stub: simulated failure" >&2; exit 1 ;;',
    '  hang) echo "stub: hanging"; sleep 120 ;;',
    '  *) echo "stub: ok"; exit 0 ;;',
    'esac',
  ].join('\n');
  for (const name of ['npm', 'npx']) {
    writeFileSync(join(bin, name), `${script}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  return bin;
}

function scriptEnv({ mode = 'ok', log = null } = {}) {
  return {
    ...process.env,
    PATH: `${makeStubBin()}:${process.env.PATH}`,
    OTA_STUB_MODE: mode,
    ...(log ? { OTA_STUB_LOG: log } : {}),
  };
}

function runScript(repo, args, options) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: scriptEnv(options),
  });
}

/** Spawn the script in its own process group so a test can signal it like a terminal would. */
function spawnScript(repo, args, options) {
  const child = spawn(process.execPath, [SCRIPT, ...args], {
    cwd: repo,
    env: scriptEnv(options),
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const output = { text: '' };
  const waiters = [];
  const onChunk = (chunk) => {
    output.text += chunk;
    for (const waiter of [...waiters]) {
      if (output.text.includes(waiter.pattern)) {
        clearTimeout(waiter.timer);
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    }
  };
  child.stdout.on('data', onChunk);
  child.stderr.on('data', onChunk);

  output.waitFor = (pattern, timeoutMs = 20_000) =>
    new Promise((resolve, reject) => {
      if (output.text.includes(pattern)) return resolve();
      const waiter = { pattern, resolve };
      waiter.timer = setTimeout(() => {
        waiters.splice(waiters.indexOf(waiter), 1);
        reject(new Error(`timed out waiting for "${pattern}". Output so far:\n${output.text}`));
      }, timeoutMs);
      waiters.push(waiter);
    });
  output.exited = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));

  return { child, output };
}

/** The scratch dir the run created, read back out of its own log line. */
function scratchDirFrom(stdout) {
  const match = stdout.match(/worktree at (\S+)\/src/);
  assert.ok(match, `expected the run to report a scratch worktree. Output:\n${stdout}`);
  return match[1];
}

function worktreePaths(repo) {
  return sh('git', ['worktree', 'list', '--porcelain'], repo)
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));
}

function assertNoScratchSurvives(repo, scratchDir) {
  const leftover = worktreePaths(repo).filter((path) => path.includes('dunbar-ota-'));

  assert.deepEqual(leftover, [], 'a dunbar-ota-* worktree is still registered');
  assert.equal(existsSync(scratchDir), false, `${scratchDir} is still on disk`);
  assert.deepEqual(worktreePaths(repo), [repo], 'the main worktree should be the only one left');
}

/** Register a scratch worktree that looks exactly like one this script would leave behind. */
function plantOrphan(repo, { lock = null, ageMs = 0 } = {}) {
  const dir = track(realpathSync(mkdtempSync(join(TMP_ROOT, 'dunbar-ota-'))));
  if (lock) writeFileSync(join(dir, LOCK_FILENAME), JSON.stringify(lock));
  sh('git', ['worktree', 'add', '--detach', join(dir, 'src'), 'HEAD'], repo);
  if (ageMs > 0) {
    const when = new Date(Date.now() - ageMs);
    utimesSync(dir, when, when);
  }
  return dir;
}

const DRY = ['--dry-run', '--yes', '--skip-verify'];

describe('publish-ota exit paths', () => {
  test('cleans up after a successful run and still publishes from HEAD', () => {
    const { repo, headSha } = makeRepo();
    const log = join(repo, 'stub.log');

    const result = runScript(repo, DRY, { log });

    assert.equal(result.status, 0, result.stdout + result.stderr);
    assertNoScratchSurvives(repo, scratchDirFrom(result.stdout));

    // The pristine-worktree guarantee: npm ran inside a clean checkout of HEAD,
    // not inside the dirty tree that has an extra uncommitted edit and a WIP file.
    const [command, cwd, sha, dirty] = readFileSync(log, 'utf8').trim().split('|');

    assert.equal(command, 'npm');
    assert.match(cwd, /dunbar-ota-\w{6}\/src$/);
    assert.equal(sha, headSha);
    assert.equal(dirty, '0');
    assert.match(result.stdout, /verified clean and at/);
    assert.match(result.stdout, /2 uncommitted change\(s\)/);
  });

  test('prints the eas invocation it would run, without publishing', () => {
    const { repo } = makeRepo();

    const result = runScript(repo, DRY);

    assert.match(
      result.stdout,
      /npx eas update --branch production --platform all --environment production --message .+ --non-interactive/,
    );
    assert.match(result.stdout, /nothing was published/);
  });

  test('prints the source-map upload it would run, without uploading', () => {
    const { repo } = makeRepo();

    const result = runScript(repo, DRY);

    // Debug IDs alone do not make a crash report readable — the maps have to reach
    // Sentry too, and the Xcode phase that does it for native builds never runs on
    // this path. The credentials come from the EAS environment, not the machine.
    assert.match(
      result.stdout,
      /npx eas env:exec production 'node \S+\/scripts\/upload-sourcemaps\.mjs \S+\/dist' --non-interactive/,
    );
  });

  test('cleans up when a child process exits nonzero', () => {
    const { repo } = makeRepo();

    const result = runScript(repo, DRY, { mode: 'fail' });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /PUBLISH ABORTED/);
    assert.match(result.stderr, /npm ci failed \(exit 1\)/);
    assertNoScratchSurvives(repo, scratchDirFrom(result.stdout));
  });

  test('cleans up when the script itself throws mid-run', () => {
    const { repo } = makeRepo();

    // Without --skip-verify the stubbed `npx expo export` emits no bundle, so
    // verification throws from inside the script rather than from a child's exit code.
    const result = runScript(repo, ['--dry-run', '--yes']);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /export produced no JS bundle/);
    assertNoScratchSurvives(repo, scratchDirFrom(result.stdout));
  });

  test('surfaces the original failure last, after any cleanup output', () => {
    const { repo } = makeRepo();

    const result = runScript(repo, DRY, { mode: 'fail' });
    const combined = plain(`${result.stdout}\n${result.stderr}`);

    // Cleanup is chatter; the abort banner is what the operator came for, so it
    // must not be scrolled off by anything cleanup prints.
    assert.ok(combined.indexOf('Cleaning up') < combined.indexOf('PUBLISH ABORTED'));
    assert.match(plain(result.stderr).trimEnd(), /Nothing was published\.$/);
    assert.equal(result.status, 1);
  });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    test(`cleans up and re-raises on ${signal} while waiting at the confirmation prompt`, async () => {
      const { repo } = makeRepo();
      const { child, output } = spawnScript(repo, ['--skip-verify']);

      await output.waitFor('Type "yes" to continue');
      const scratchDir = scratchDirFrom(output.text);
      assert.equal(existsSync(scratchDir), true, 'the scratch worktree should exist before the signal');

      process.kill(-child.pid, signal);
      const { signal: exitSignal, code } = await output.exited;

      assert.equal(exitSignal, signal, `expected the interrupt to be re-raised. Output:\n${output.text}`);
      assert.equal(code, null);
      assert.match(output.text, new RegExp(`${signal} received`));
      assertNoScratchSurvives(repo, scratchDir);
    });
  }

  test('cleans up when interrupted mid-install, the way Ctrl-C during npm ci does', async () => {
    const { repo } = makeRepo();
    const { child, output } = spawnScript(repo, DRY, { mode: 'hang' });

    // The script echoes the command just before handing control to `npm ci`,
    // where it blocks; the stub's own output is at the mercy of shell buffering.
    await output.waitFor('$ npm ci');
    const scratchDir = scratchDirFrom(output.text);
    await new Promise((resolve) => setTimeout(resolve, 500));

    process.kill(-child.pid, 'SIGINT');
    await output.exited;

    assertNoScratchSurvives(repo, scratchDir);
  });

});

describe('publish-ota startup sweep', () => {
  test('removes a lock-less orphan left by an earlier version of the script', () => {
    const { repo } = makeRepo();
    const orphan = plantOrphan(repo, { ageMs: LOCKLESS_GRACE_MS * 2 });

    const result = runScript(repo, DRY);

    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, new RegExp(`removed ${orphan} — left behind by an earlier run`));
    assert.equal(existsSync(orphan), false);
    assertNoScratchSurvives(repo, scratchDirFrom(result.stdout));
  });

  test('removes an orphan whose lock names a process that is gone', async () => {
    const { repo } = makeRepo();
    const dead = spawn(process.execPath, ['-e', '']);
    await new Promise((resolve) => dead.on('close', resolve));
    const orphan = plantOrphan(repo, { lock: { pid: dead.pid, repoRoot: repo, startedAt: 'earlier' } });

    const result = runScript(repo, DRY);

    assert.match(result.stdout, new RegExp(`removed ${orphan} — abandoned by pid ${dead.pid}`));
    assert.equal(existsSync(orphan), false);
  });

  test('keeps an orphan whose lock names a live process', () => {
    const { repo } = makeRepo();
    const orphan = plantOrphan(repo, { lock: { pid: process.pid, repoRoot: repo, startedAt: 'now' } });

    const result = runScript(repo, DRY);

    assert.match(result.stdout, new RegExp(`kept ${orphan} — pid ${process.pid} is still running`));
    assert.equal(existsSync(join(orphan, 'src')), true);
    assert.ok(worktreePaths(repo).includes(join(orphan, 'src')));
  });

  test('keeps a recent lock-less scratch dir rather than racing a concurrent run', () => {
    const { repo } = makeRepo();
    const orphan = plantOrphan(repo);

    const result = runScript(repo, DRY);

    assert.match(result.stdout, new RegExp(`kept ${orphan} — no lock file`));
    assert.equal(existsSync(join(orphan, 'src')), true);
  });

  test('never touches a worktree outside its own naming pattern', () => {
    const { repo } = makeRepo();
    const other = track(realpathSync(mkdtempSync(join(TMP_ROOT, 'agent-scratch-'))));
    sh('git', ['worktree', 'add', '--detach', join(other, 'src'), 'HEAD'], repo);

    const result = runScript(repo, DRY);

    assert.equal(existsSync(join(other, 'src')), true, "another agent's scratch worktree was destroyed");
    assert.ok(worktreePaths(repo).includes(join(other, 'src')));
    assert.doesNotMatch(result.stdout, new RegExp(`removed ${other}`));
    assert.ok(worktreePaths(repo).includes(repo), 'the main worktree must survive');
  });

  test('never touches a scratch worktree belonging to a different repository', () => {
    const { repo } = makeRepo();
    const { repo: otherRepo } = makeRepo();
    const foreign = plantOrphan(otherRepo, { ageMs: LOCKLESS_GRACE_MS * 2 });

    const result = runScript(repo, DRY);

    assert.equal(existsSync(join(foreign, 'src')), true, "another repository's scratch worktree was destroyed");
    assert.doesNotMatch(result.stdout, new RegExp(`removed ${foreign}`));
    assert.match(result.stdout, /kept \d+ scratch dir\(s\) that could not be attributed to this repository/);
    assert.ok(worktreePaths(otherRepo).includes(join(foreign, 'src')));
  });

  test('sweeps up the empty dirs the old cleanup left behind, one per successful publish', () => {
    const { repo } = makeRepo();
    const stale = new Date(Date.now() - LOCKLESS_GRACE_MS * 2);
    const empties = Array.from({ length: 4 }, () => {
      const dir = track(realpathSync(mkdtempSync(join(TMP_ROOT, 'dunbar-ota-'))));
      utimesSync(dir, stale, stale);
      return dir;
    });

    const result = runScript(repo, DRY);

    for (const dir of empties) assert.equal(existsSync(dir), false, `${dir} should have been reclaimed`);
    assert.match(result.stdout, /removed \d+ scratch dirs — empty leftover from an earlier run/);
  });

  test('leaves a freshly created empty scratch dir alone', () => {
    const { repo } = makeRepo();
    const fresh = track(realpathSync(mkdtempSync(join(TMP_ROOT, 'dunbar-ota-'))));

    runScript(repo, DRY);

    assert.equal(existsSync(fresh), true, 'a scratch dir inside the grace window must survive');
  });
});
