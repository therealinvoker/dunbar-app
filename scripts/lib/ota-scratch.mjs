/**
 * Scratch-worktree lifecycle for `scripts/publish-ota.mjs`.
 *
 * WHY THIS EXISTS
 * ---------------
 * `publish-ota.mjs` bundles from a throwaway detached worktree under the system
 * temp dir. That worktree used to be removed in a `finally` block, which covers
 * a clean exit and a thrown error but NOT an interrupt: Ctrl-C during `npm ci`
 * kills node before `finally` runs and strands the checkout — ~1 GB of
 * `node_modules` — in the temp dir forever. Two such orphans (1.9 GB combined)
 * were found on one machine.
 *
 * `git worktree prune` does not reclaim them: prune only drops entries whose
 * directory has already disappeared, and these directories are very much still
 * there. Reclaiming requires `git worktree remove --force` plus deleting the
 * temp parent directory that `mkdtemp` created.
 *
 * So the lifecycle lives here, where it can be:
 *   - idempotent — a `finally` and a signal handler may both fire;
 *   - non-throwing — a cleanup failure must never mask the publish failure the
 *     operator actually needs to see;
 *   - swept at startup — orphans from earlier runs self-heal instead of
 *     silently accumulating gigabytes.
 */

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

/** Temp-dir name prefix for a scratch worktree. `mkdtemp` appends 6 alphanumerics. */
export const SCRATCH_PREFIX = 'dunbar-ota-';

/** Marks a scratch dir as belonging to a specific (possibly still running) publish. */
export const LOCK_FILENAME = 'publish-ota.lock.json';

/** The checkout lives one level down so the lock file is never inside the worktree. */
export const CHECKOUT_DIRNAME = 'src';

/**
 * How old a lock-less scratch dir must be before the sweep will remove it.
 *
 * A scratch dir written by this module always carries a lock file naming the
 * owning pid, so "no lock" means one of two things: it predates lock files
 * (the orphans this whole change is about — those are hours or days old), or it
 * was created in the microseconds between `mkdtemp` and the lock write of a
 * concurrent run. The grace window costs us nothing on the first case and
 * removes any realistic chance of hitting the second.
 */
export const LOCKLESS_GRACE_MS = 30 * 60_000;

/**
 * Exactly what `mkdtempSync(join(tmpdir(), 'dunbar-ota-'))` produces, and
 * nothing else. Other agents create their own scratch worktrees against this
 * repo; destroying one mid-run would be far worse than leaking a temp dir, so
 * the sweep never widens beyond this shape.
 */
const SCRATCH_DIR_PATTERN = /^dunbar-ota-[A-Za-z0-9]{6}$/;

function gitOutput(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

/** The temp dir with symlinks resolved — git reports `/private/var/...`, `tmpdir()` says `/var/...`. */
export function scratchRoot() {
  return realpathSync(tmpdir());
}

/** True when `dirPath` is a direct child of the temp root named like one of our scratch dirs. */
export function isScratchDir(dirPath, root) {
  return dirname(dirPath) === root && SCRATCH_DIR_PATTERN.test(basename(dirPath));
}

/** True when `checkoutPath` is the `src` checkout inside one of our scratch dirs. */
export function isScratchCheckout(checkoutPath, root) {
  return basename(checkoutPath) === CHECKOUT_DIRNAME && isScratchDir(dirname(checkoutPath), root);
}

/** Parse `git worktree list --porcelain` into `{ path, main }` records, main worktree first. */
export function parseWorktreeList(porcelain) {
  const entries = [];
  for (const block of porcelain.split('\n\n')) {
    const line = block.split('\n').find((candidate) => candidate.startsWith('worktree '));
    if (line) entries.push({ path: line.slice('worktree '.length), main: entries.length === 0 });
  }
  return entries;
}

/** Whether `pid` is a live process. EPERM means it exists but belongs to someone else. */
export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/**
 * Decide whether a scratch dir may be removed. Pure, so the safety rules are
 * unit-testable without a filesystem.
 *
 * The bias is deliberate: every uncertain case skips. A skipped orphan is a
 * directory the next run will collect; a wrongly removed one is somebody else's
 * build destroyed mid-flight. The one exception is an empty dir, which needs no
 * attribution because there is nothing inside it to lose — and there are a lot
 * of those, since the old cleanup removed the checkout but never the `mkdtemp`
 * parent, leaking one empty dir per successful publish.
 */
export function decideScratchFate({ attribution, empty, lock, pidAlive, ageMs, graceMs = LOCKLESS_GRACE_MS }) {
  if (lock && pidAlive) {
    return { remove: false, kind: 'live', reason: `pid ${lock.pid} is still running — a publish may be in progress` };
  }
  if (empty && ageMs >= graceMs) {
    return { remove: true, kind: 'empty', reason: 'empty leftover from an earlier run' };
  }
  if (!attribution) {
    return { remove: false, kind: 'foreign', reason: 'cannot confirm it belongs to this repository' };
  }
  if (lock) {
    return { remove: true, kind: 'abandoned', reason: `abandoned by pid ${lock.pid} (started ${lock.startedAt ?? 'unknown'})` };
  }
  if (ageMs < graceMs) {
    return {
      remove: false,
      kind: 'recent',
      reason: `no lock file and only ${Math.round(ageMs / 1000)}s old — too new to call abandoned`,
    };
  }
  return { remove: true, kind: 'legacy', reason: `left behind by an earlier run (${Math.round(ageMs / 60_000)}m old)` };
}

function readLock(scratchDir) {
  try {
    const lock = JSON.parse(readFileSync(join(scratchDir, LOCK_FILENAME), 'utf8'));
    return typeof lock?.pid === 'number' ? lock : null;
  } catch {
    return null;
  }
}

function realpathOrSelf(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * A linked worktree's `.git` is a file reading `gitdir: <repo>/.git/worktrees/<name>`.
 * Reading it attributes an unregistered leftover to this repo without trusting its name.
 */
function checkoutLinksTo(checkoutPath, gitCommonDir) {
  try {
    const pointer = readFileSync(join(checkoutPath, '.git'), 'utf8').trim();
    if (!pointer.startsWith('gitdir:')) return false;
    const gitDir = realpathOrSelf(resolve(pointer.slice('gitdir:'.length).trim()));
    return gitDir === gitCommonDir || gitDir.startsWith(`${gitCommonDir}/`);
  } catch {
    return false;
  }
}

/**
 * Find scratch dirs from earlier runs, split into those safe to remove and
 * those deliberately left alone (returned so the caller can report them).
 *
 * Only two things are ever considered: worktrees this repo has registered whose
 * path matches our own temp-dir shape, and temp dirs matching that shape which
 * link back to this repo. The main worktree, and any worktree outside that
 * shape, are excluded structurally rather than by a special case.
 */
export function findStaleScratch({ repoRoot, now = Date.now(), graceMs = LOCKLESS_GRACE_MS, selfDir = null }) {
  const root = scratchRoot();
  const repoRootReal = realpathOrSelf(repoRoot);
  const gitCommonDir = realpathOrSelf(gitOutput(['rev-parse', '--path-format=absolute', '--git-common-dir'], repoRoot));

  const worktrees = parseWorktreeList(gitOutput(['worktree', 'list', '--porcelain'], repoRoot));
  const registered = new Set(
    worktrees.filter((entry) => !entry.main).map((entry) => realpathOrSelf(entry.path)),
  );

  const candidates = new Set();
  for (const path of registered) {
    if (isScratchCheckout(path, root)) candidates.add(dirname(path));
  }
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory() && SCRATCH_DIR_PATTERN.test(entry.name)) candidates.add(join(root, entry.name));
    }
  } catch {
    // An unreadable temp root just means the directory scan contributes nothing.
  }

  const stale = [];
  const skipped = [];
  for (const dir of [...candidates].sort()) {
    if (selfDir && realpathOrSelf(dir) === realpathOrSelf(selfDir)) continue;

    const checkout = join(dir, CHECKOUT_DIRNAME);
    const lock = readLock(dir);
    const attribution = registered.has(checkout)
      ? 'registered worktree of this repository'
      : checkoutLinksTo(checkout, gitCommonDir)
        ? 'checkout links to this repository'
        : lock && realpathOrSelf(lock.repoRoot ?? '') === repoRootReal
          ? 'lock file names this repository'
          : null;

    let ageMs;
    let empty;
    try {
      ageMs = now - statSync(dir).mtimeMs;
      empty = readdirSync(dir).every((name) => name === LOCK_FILENAME);
    } catch {
      continue; // Vanished between the scan and now — nothing to do.
    }

    const fate = decideScratchFate({
      attribution,
      empty,
      lock,
      pidAlive: lock ? isPidAlive(lock.pid) : false,
      ageMs,
      graceMs,
    });
    (fate.remove ? stale : skipped).push({ dir, checkout, kind: fate.kind, reason: fate.reason });
  }
  return { stale, skipped };
}

/**
 * Remove a scratch dir and its registered worktree. Idempotent and never
 * throws: returns the error instead so the caller can report it as a secondary
 * warning without losing the failure that actually matters.
 */
export function removeScratch({ repoRoot, scratchDir }) {
  const checkout = join(scratchDir, CHECKOUT_DIRNAME);
  if (!existsSync(scratchDir)) return { removed: false, error: null };

  try {
    if (existsSync(checkout)) {
      try {
        execFileSync('git', ['worktree', 'remove', '--force', checkout], { cwd: repoRoot, stdio: 'ignore' });
      } catch {
        // A worktree git refuses to remove (locked, corrupt, never registered)
        // is still just a directory: delete it, then drop the dangling entry.
        rmSync(checkout, { recursive: true, force: true });
        execFileSync('git', ['worktree', 'prune'], { cwd: repoRoot, stdio: 'ignore' });
      }
    }
    // `git worktree remove` deletes the checkout but not the `mkdtemp` parent.
    rmSync(scratchDir, { recursive: true, force: true });
    if (existsSync(scratchDir)) throw new Error(`${scratchDir} still exists after removal`);
    return { removed: true, error: null };
  } catch (error) {
    return { removed: false, error };
  }
}

/**
 * Create the scratch dir, claim it with a lock file, and check HEAD out into it.
 *
 * `onScratchDir` fires as soon as the directory exists, before the checkout, so
 * a caller registering it for cleanup cannot lose it to a failing `worktree add`.
 */
export function createScratch({ repoRoot, headSha, onScratchDir }) {
  const scratchDir = mkdtempSync(join(scratchRoot(), SCRATCH_PREFIX));
  // Written before the checkout so the window in which the dir exists without
  // an owner — the only case the sweep has to guess about — stays sub-millisecond.
  writeFileSync(
    join(scratchDir, LOCK_FILENAME),
    `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), repoRoot, headSha }, null, 2)}\n`,
  );
  onScratchDir?.(scratchDir);
  const checkout = join(scratchDir, CHECKOUT_DIRNAME);
  execFileSync('git', ['worktree', 'add', '--detach', checkout, headSha], { cwd: repoRoot, stdio: 'ignore' });
  return { scratchDir, checkout };
}
