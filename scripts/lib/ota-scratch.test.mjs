/**
 * Unit tests for the scratch-worktree safety rules. Run with `npm run test:scripts`.
 *
 * These cover the pure decisions — what counts as one of our scratch dirs, and
 * when a leftover may be removed. The end-to-end exit paths live in
 * `scripts/publish-ota.test.mjs`.
 */

import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { describe } from 'node:test';

import {
  decideScratchFate,
  isPidAlive,
  isScratchCheckout,
  isScratchDir,
  LOCKLESS_GRACE_MS,
  parseWorktreeList,
  removeScratch,
} from './ota-scratch.mjs';

const TMP = '/private/var/folders/ab/cd/T';

describe('isScratchDir', () => {
  test('matches exactly what mkdtemp produces in the temp root', () => {
    assert.equal(isScratchDir(`${TMP}/dunbar-ota-5bvPmk`, TMP), true);
    assert.equal(isScratchDir(`${TMP}/dunbar-ota-oqJuuU`, TMP), true);
  });

  test('rejects names that are not our six-character suffix', () => {
    assert.equal(isScratchDir(`${TMP}/dunbar-ota-`, TMP), false);
    assert.equal(isScratchDir(`${TMP}/dunbar-ota-toolongsuffix`, TMP), false);
    assert.equal(isScratchDir(`${TMP}/dunbar-ota-ab_cde`, TMP), false);
    assert.equal(isScratchDir(`${TMP}/dunbar-ota-5bvPmk-backup`, TMP), false);
  });

  test('rejects scratch dirs belonging to anything but this script', () => {
    assert.equal(isScratchDir(`${TMP}/agent-scratch-5bvPmk`, TMP), false);
    assert.equal(isScratchDir(`${TMP}/eas-build-5bvPmk`, TMP), false);
  });

  test('rejects matching names outside the temp root', () => {
    assert.equal(isScratchDir('/Users/me/Workspace/dunbar-ota-5bvPmk', TMP), false);
    assert.equal(isScratchDir(`${TMP}/nested/dunbar-ota-5bvPmk`, TMP), false);
  });
});

describe('isScratchCheckout', () => {
  test('matches only the src checkout inside a scratch dir', () => {
    assert.equal(isScratchCheckout(`${TMP}/dunbar-ota-5bvPmk/src`, TMP), true);
    assert.equal(isScratchCheckout(`${TMP}/dunbar-ota-5bvPmk`, TMP), false);
    assert.equal(isScratchCheckout(`${TMP}/dunbar-ota-5bvPmk/src/nested`, TMP), false);
    assert.equal(isScratchCheckout(`${TMP}/dunbar-ota-5bvPmk/other`, TMP), false);
  });

  test('rejects the main worktree', () => {
    assert.equal(isScratchCheckout('/Users/me/Workspace/Dunbar/dunbar-app', TMP), false);
  });
});

describe('parseWorktreeList', () => {
  test('flags the first entry as the main worktree', () => {
    const porcelain = [
      'worktree /Users/me/Workspace/Dunbar/dunbar-app',
      'HEAD fff53d2aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'branch refs/heads/main',
      '',
      `worktree ${TMP}/dunbar-ota-5bvPmk/src`,
      'HEAD 87d9105aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'detached',
      '',
    ].join('\n');

    const entries = parseWorktreeList(porcelain);

    assert.deepEqual(entries, [
      { path: '/Users/me/Workspace/Dunbar/dunbar-app', main: true },
      { path: `${TMP}/dunbar-ota-5bvPmk/src`, main: false },
    ]);
  });

  test('returns nothing for empty output', () => {
    assert.deepEqual(parseWorktreeList(''), []);
  });
});

describe('decideScratchFate', () => {
  const old = LOCKLESS_GRACE_MS * 2;
  const mine = 'registered worktree of this repository';

  test('keeps a non-empty dir it cannot attribute to this repository', () => {
    const fate = decideScratchFate({ attribution: null, empty: false, lock: null, pidAlive: false, ageMs: old });

    assert.equal(fate.remove, false);
    assert.equal(fate.kind, 'foreign');
  });

  test('keeps a scratch dir whose lock names a live process', () => {
    const fate = decideScratchFate({
      attribution: mine,
      empty: false,
      lock: { pid: 4321 },
      pidAlive: true,
      ageMs: old,
    });

    assert.equal(fate.remove, false);
    assert.match(fate.reason, /4321 is still running/);
  });

  test('keeps a live-locked dir even when it is empty', () => {
    const fate = decideScratchFate({
      attribution: null,
      empty: true,
      lock: { pid: 4321 },
      pidAlive: true,
      ageMs: old,
    });

    assert.equal(fate.remove, false);
    assert.equal(fate.kind, 'live');
  });

  test('removes a scratch dir whose owning process is gone', () => {
    const fate = decideScratchFate({
      attribution: mine,
      empty: false,
      lock: { pid: 4321, startedAt: '2026-08-05T12:00:00.000Z' },
      pidAlive: false,
      ageMs: 1_000,
    });

    assert.equal(fate.remove, true);
    assert.match(fate.reason, /abandoned by pid 4321/);
  });

  test('keeps a lock-less scratch dir that is younger than the grace window', () => {
    const fate = decideScratchFate({
      attribution: 'checkout links to this repository',
      empty: false,
      lock: null,
      pidAlive: false,
      ageMs: LOCKLESS_GRACE_MS - 1,
    });

    assert.equal(fate.remove, false);
    assert.match(fate.reason, /too new to call abandoned/);
  });

  test('removes a lock-less scratch dir left by an older version of the script', () => {
    const fate = decideScratchFate({ attribution: mine, empty: false, lock: null, pidAlive: false, ageMs: old });

    assert.equal(fate.remove, true);
    assert.equal(fate.kind, 'legacy');
  });

  test('removes an old empty dir without needing to attribute it — there is nothing inside to lose', () => {
    const fate = decideScratchFate({ attribution: null, empty: true, lock: null, pidAlive: false, ageMs: old });

    assert.equal(fate.remove, true);
    assert.equal(fate.kind, 'empty');
  });

  test('keeps an empty dir that is still inside the grace window', () => {
    const fate = decideScratchFate({ attribution: null, empty: true, lock: null, pidAlive: false, ageMs: 1_000 });

    assert.equal(fate.remove, false);
  });
});

describe('removeScratch', () => {
  test('is a no-op the second time, so finally and a signal handler can both call it', () => {
    const scratchDir = mkdtempSync(join(tmpdir(), 'ota-remove-'));
    mkdirSync(join(scratchDir, 'src'));
    writeFileSync(join(scratchDir, 'src', 'file.txt'), 'x');

    const first = removeScratch({ repoRoot: process.cwd(), scratchDir });
    const second = removeScratch({ repoRoot: process.cwd(), scratchDir });

    assert.deepEqual(first, { removed: true, error: null });
    assert.deepEqual(second, { removed: false, error: null });
    assert.equal(existsSync(scratchDir), false);
  });

  test('returns the error instead of throwing, so it cannot mask a publish failure', () => {
    const parent = mkdtempSync(join(tmpdir(), 'ota-locked-'));
    const scratchDir = join(parent, 'dunbar-ota-AAbb11');
    mkdirSync(join(scratchDir, 'src'), { recursive: true });
    chmodSync(parent, 0o500); // read + execute only: the child cannot be unlinked

    try {
      const result = removeScratch({ repoRoot: process.cwd(), scratchDir });

      assert.equal(result.removed, false);
      assert.ok(result.error instanceof Error);
    } finally {
      chmodSync(parent, 0o700);
      rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe('isPidAlive', () => {
  test('is true for this process', () => {
    assert.equal(isPidAlive(process.pid), true);
  });

  test('is false for a process that has exited', async () => {
    const child = spawn(process.execPath, ['-e', '']);
    await new Promise((resolve) => child.on('close', resolve));

    assert.equal(isPidAlive(child.pid), false);
  });

  test('is false for nonsense pids', () => {
    assert.equal(isPidAlive(0), false);
    assert.equal(isPidAlive(-1), false);
    assert.equal(isPidAlive(undefined), false);
  });
});
