/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * PERSON-TAG regression for the paired call-home's empty-delta short-circuit.
 *
 * `person_tags` rides `/sync-snapshot.json`, `db-merge.ts` unions it, `applyMergedSnapshot` writes it and
 * `peerNeedsOurSnapshot` compares it — but `hasSnapshotDelta` (`paired-sync.ts`), the comparison that
 * feeds `emptyDelta`, omitted the table. That mattered because of WHERE the decision sits in the pass:
 * `computeDeviceSync` only PULLS, PARSES, READS and MERGES — the merge is a dry run and nothing is
 * written — so `commit` on the `auto-apply` branch is the one and only thing that puts the union in the
 * database. A tags-only pass read as an empty delta, resolved to `noop`, and returned having written
 * nothing; worse, `noop` then memoises the digest as merged, so the next pass matched it at the probe and
 * skipped the pull entirely. The tag was stranded until the desktop's snapshot moved for some other
 * reason.
 *
 * Wired like `paired-callhome.clean-foreground-gate.test.ts`: the REAL store, a REAL sql.js database and
 * the REAL `applyMergedSnapshot` as the commit, so "the tags are present locally afterwards" is asserted
 * against the shipping apply rather than against a spy having been called.
 */

import { getTableColumns } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/expo-sqlite/driver';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { addColumnIfMissing, DDL } from '@/data/ddl';
import * as schema from '@/data/schema';
import { createSqlJsClient, type SqlJsClient } from '@/data/sqljs-driver';
import type { DbSnapshot } from './db-merge';
import { resetUnchangedMemoForTests, runPairedCallHome } from './paired-callhome';
import { writePairedDesktop } from './paired-desktop';
import { applyMergedSnapshot } from './sync-devices';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

jest.mock('@/data/native-sqlite', () => ({
  openDatabaseSync: () => ({}),
  addDatabaseChangeListener: () => ({ remove: () => {} }),
}));
jest.mock('@/data/db', () => {
  const holder: { client: unknown; drizzle: unknown } = { client: {}, drizzle: null };
  return {
    __holder: holder,
    get expoDb() {
      return holder.client;
    },
    get db() {
      return holder.drizzle;
    },
    hasDatabase: true,
  };
});
jest.mock('expo-file-system', () => ({
  File: class {
    uri = '';
  },
  Directory: class {
    uri = '';
  },
  Paths: { document: { uri: 'file:///docs' }, cache: { uri: 'file:///cache' } },
}));
jest.mock('./db-handoff', () => ({
  ...(jest.requireActual('./db-handoff') as object),
  computeDeviceSync: jest.fn(),
  computeDeviceSyncCached: jest.fn(),
  commitDeviceSync: jest.fn(),
  startFullDbServer: jest.fn(),
  requestPeerConverge: jest.fn(),
  pushFullDbToPeer: jest.fn(),
}));
jest.mock('@/hooks/use-success-toast', () => ({ showInfoPill: jest.fn() }));
jest.mock('expo-keep-awake', () => ({
  activateKeepAwakeAsync: jest.fn().mockResolvedValue(undefined),
  deactivateKeepAwake: jest.fn(),
}));
jest.mock('@/lib/post-sync-refresh', () => ({ refreshCachesAfterSync: jest.fn() }));

const dbHolder = (jest.requireMock('@/data/db') as { __holder: { client: unknown; drizzle: unknown } }).__holder;

let SQL: SqlJsStatic;

const SYNCED_TABLES: readonly [string, SQLiteTable][] = [
  ['people', schema.people],
  ['person_tags', schema.personTags],
];

function migrateToFullSchema(client: SqlJsClient): void {
  for (const [tableName, table] of SYNCED_TABLES) {
    for (const column of Object.values(getTableColumns(table))) {
      addColumnIfMissing(client as never, tableName, column.name, column.getSQLType());
    }
  }
}

beforeAll(async () => {
  SQL = await initSqlJs();
});

beforeEach(() => {
  const client = createSqlJsClient(SQL, null);
  client.execSync(DDL);
  migrateToFullSchema(client);
  dbHolder.client = client;
  dbHolder.drizzle = drizzle(client as never, { schema });
  resetUnchangedMemoForTests();
});

// sql.js databases share ONE emscripten heap across the file and it is not grown on demand, so a leaked
// database per case eventually aborts the run inside an unrelated test.
afterEach(() => {
  (dbHolder.client as SqlJsClient | null)?.closeSync();
  dbHolder.client = null;
});

const emptySnapshot = (): DbSnapshot => ({
  people: [],
  suppressed: [],
  touchpoints: [],
  circles: [],
  settings: [],
  contactPoints: [],
  relationships: [],
  personTags: [],
});

const person = (id: string) =>
  ({
    id,
    name: id,
    initials: id.slice(0, 2).toUpperCase(),
    circle: 'inner',
    cadence: 'monthly',
    lastContactAt: 0,
    createdAt: 0,
  }) as unknown as DbSnapshot['people'][number];

const personTag = (id: string, tag: string) =>
  ({
    id,
    personId: 'p1',
    tag,
    normalizedKey: tag.toLowerCase(),
    source: null,
    createdAt: 0,
  }) as unknown as NonNullable<DbSnapshot['personTags']>[number];

const emptyStats = {
  peopleLocal: 0,
  peopleRemote: 0,
  peopleMerged: 0,
  peopleAdded: 0,
  peopleImported: 0,
  peopleDeduped: 0,
  suppressedMerged: 0,
  touchpointsMerged: 0,
  notesConcatenated: 0,
  circleDifferences: 0,
  circlesKeptLocal: 0,
  circlesFromRemote: 0,
};

/**
 * A `computeSync` stub standing in for a desktop that serves `local` unioned with whatever `merged`
 * carries — the dry-run shape `computeDeviceSyncCached` returns for a CHANGED body, so the pass reaches
 * `decideSyncAction` with a real local/merged pair to compare.
 */
function servingMerge(local: DbSnapshot, merged: DbSnapshot, remote: DbSnapshot = merged) {
  return jest.fn(async () => ({
    unchanged: false as const,
    digest: 'D',
    resolved: { host: 'h', port: 1, token: 'tok' },
    result: { merged, conflicts: [], stats: emptyStats },
    remote,
    local,
  }));
}

function makeDeps(computeSync: jest.Mock, commit: jest.Mock) {
  return {
    computeSync,
    commit,
    startServer: jest
      .fn()
      .mockResolvedValue({ host: '10.0.0.9', port: 1, token: 't', deepLink: null, stop: jest.fn() }),
    requestConverge: jest.fn(async () => true),
    pushDb: jest.fn(async () => true),
    navigateToReview: jest.fn(),
    now: () => 5000,
    scheduleServerStop: jest.fn(),
    onSyncStart: jest.fn(),
    onSyncEnd: jest.fn(),
    onUnreachable: jest.fn(),
    yield: jest.fn().mockResolvedValue(undefined),
    keepAwake: jest.fn(),
    releaseWake: jest.fn(),
    onConvergeServing: jest.fn(),
  } as unknown as Parameters<typeof runPairedCallHome>[0] & {
    navigateToReview: jest.Mock;
  };
}

/** The commit dep, delegating to the REAL apply so the assertions read the database it wrote. */
const realCommit = () => jest.fn((merged: DbSnapshot) => applyMergedSnapshot(merged));

/** Person-tag rows as the local database actually holds them after the pass. */
function storedTags(): { id: string; tag: string }[] {
  return (dbHolder.client as SqlJsClient).getAllSync<{ id: string; tag: string }>(
    'SELECT id, tag FROM person_tags ORDER BY id',
  );
}

describe('paired call-home person-tag delta — a tags-only pass must apply, quietly', () => {
  it('writes an incoming person tag to the local database', async () => {
    // The whole defect, end to end: the desktop is the only side holding the tag, everything else is
    // already converged. Before the fix this pass returned `noop` and `person_tags` stayed empty.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const local = { ...emptySnapshot(), people: [person('p1')], personTags: [] };
    const merged = { ...emptySnapshot(), people: [person('p1')], personTags: [personTag('pt1', 'Climbing')] };
    const commit = realCommit();

    const deps = makeDeps(servingMerge(local, merged), commit);
    const pass = await runPairedCallHome(deps);

    expect(pass).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(storedTags()).toEqual([{ id: 'pt1', tag: 'Climbing' }]);
  });

  it('does NOT route a tags-only delta to the user-facing import prompt', async () => {
    // `prompt-conflicts` / `prompt-enrichment` navigate to `import.tsx` AND invalidate the memo. Making
    // the tag visible to the delta check must not buy that: a tag is unambiguous data with no human
    // decision in it, so the only correct louder outcome is the silent `auto-apply` above.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const local = { ...emptySnapshot(), people: [person('p1')], personTags: [] };
    const merged = { ...emptySnapshot(), people: [person('p1')], personTags: [personTag('pt1', 'Climbing')] };

    const deps = makeDeps(servingMerge(local, merged), realCommit());
    const pass = await runPairedCallHome(deps);

    expect(deps.navigateToReview).not.toHaveBeenCalled();
    expect(pass).toEqual({ status: 'decided', decision: 'auto-apply' });
  });

  it('applies an EDITED tag the desktop re-pointed at the same row id', async () => {
    // Membership alone is not enough — the content compare has to catch a same-id row whose text moved,
    // or a tag renamed on the Mac would read as converged.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const local = { ...emptySnapshot(), people: [person('p1')], personTags: [personTag('pt1', 'Climbing')] };
    const merged = { ...emptySnapshot(), people: [person('p1')], personTags: [personTag('pt1', 'Bouldering')] };
    const commit = realCommit();

    const deps = makeDeps(servingMerge(local, merged), commit);
    const pass = await runPairedCallHome(deps);

    expect(pass).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(storedTags()).toEqual([{ id: 'pt1', tag: 'Bouldering' }]);
  });

  it('CONTROL: still short-circuits to noop when the delta is genuinely empty', async () => {
    // The performance property the short-circuit exists for — an unchanged pass must cost nothing, so it
    // must not commit, must not push and must not prompt. Tags are present on BOTH sides here, which is
    // exactly the case the widened comparison could have broken.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    const converged = { ...emptySnapshot(), people: [person('p1')], personTags: [personTag('pt1', 'Climbing')] };
    const commit = realCommit();

    const deps = makeDeps(servingMerge(converged, { ...converged }), commit);
    const pass = await runPairedCallHome(deps);

    expect(pass).toEqual({ status: 'decided', decision: 'noop' });
    expect(commit).not.toHaveBeenCalled();
    expect(deps.navigateToReview).not.toHaveBeenCalled();
    expect((deps as unknown as { pushDb: jest.Mock }).pushDb).not.toHaveBeenCalled();
  });
});
