/// <reference types="jest" />
import { drizzle } from 'drizzle-orm/expo-sqlite';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from '@/data/ddl';
import * as schema from '@/data/schema';
import { createSqlJsClient, type SqlJsClient } from '@/data/sqljs-driver';
import type { DbSnapshot } from '@/lib/db-merge';
import { applyMergedSnapshot } from '@/lib/sync-devices';

import { pruneOrphanedSharedContributions } from './contributions';

// A mutable `db`/`expoDb` handle (kept INSIDE the hoisted mock, exposed via `__setDb`) so the heal —
// which reads `db` from `@/data/db` — sees a REAL sql.js-backed drizzle instance. Mirrors circles.test.ts.
jest.mock('@/data/db', () => {
  const state: { db: unknown; expoDb: unknown } = { db: null, expoDb: null };
  return {
    __setDb(db: unknown, expoDb: unknown) {
      state.db = db;
      state.expoDb = expoDb;
    },
    get db() {
      return state.db;
    },
    get expoDb() {
      return state.expoDb;
    },
    get hasDatabase() {
      return state.db != null;
    },
  };
});

const mockDb = jest.requireMock('@/data/db') as { __setDb: (db: unknown, expoDb: unknown) => void };

// `contributions.ts` imports the crypto + relay-sync stack at module load for saveSharedContribution;
// the orphan-prune heal never uses them, so stub them to keep the real relay/crypto modules out of Jest.
jest.mock('@/lib/shared-circles/crypto', () => ({ getOrCreateParticipantIdentity: jest.fn() }));
jest.mock('@/lib/shared-circles/sync', () => ({ publishContributionChange: jest.fn() }));

// bumpVersion is the version-reactive refresh the pool/board subscribe to; assert it rather than let it
// touch the real store.
const mockBumpVersion = jest.fn();
jest.mock('@/data/store', () => ({
  bumpVersion: (...args: unknown[]) => mockBumpVersion(...args),
  // applyMergedSnapshot brackets its transaction in this scope to suppress the store's user-data version
  // churn; the store isn't loaded here, so pass through and just run the apply body.
  runWhileApplyingSyncSnapshot: <T,>(fn: () => T): T => fn(),
}));

// The pure-JS asm.js build loads under Jest (the WASM build can't instantiate in the sandbox); it's the
// same SQLite engine, so this exercises the real Drizzle write path.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

const NOW = 1_700_000_000_000;
const DEAD_ID = 'vRwUnebFHAn4M3HrxW0Bv5G8'; // the dead original-"VCs" id with no registry anywhere
const LIVE_ID = 'JwHEBsfRn1q7wx02PGUfCbKG'; // the re-created VCs id the mapping now points at

describe('pruneOrphanedSharedContributions — heal (real sql.js db)', () => {
  let SQL: SqlJsStatic;
  let client: SqlJsClient;

  const insertContribution = (id: string, circleId: string, name: string, deleted = 0, updatedAt = 1): void => {
    client.runSync(
      'INSERT INTO shared_circle_contributions (id,shared_circle_id,contributor_id,name,updated_at,deleted) VALUES (?,?,?,?,?,?)',
      [id, circleId, 'pid-abc', name, updatedAt, deleted],
    );
  };
  const insertRegistry = (id: string): void => {
    client.runSync(
      "INSERT INTO shared_circles (id,name,created_by,created_at,my_role,circle_key,op_cursor) VALUES (?,?,?,?,?,?,?)",
      [id, 'VCs', 'pid-abc', 0, 'owner', 'KEY', 0],
    );
  };
  const insertCircle = (key: string, deletedAt: number | null): void => {
    client.runSync(
      'INSERT INTO circles (key,label,short_label,position,cadence_days,is_builtin,is_terminal,created_at,deleted_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [key, 'VCs', 'VCs', 6, 30, 0, 0, 0, deletedAt],
    );
  };
  const setMapping = (circleKey: string, sharedId: string): void => {
    client.runSync('INSERT INTO settings (key,value) VALUES (?,?)', [`shared_circle_for:${circleKey}`, sharedId]);
  };
  const contribution = (id: string) =>
    client.getFirstSync<{ deleted: number; updated_at: number; name: string }>(
      'SELECT deleted, updated_at, name FROM shared_circle_contributions WHERE id = ?',
      [id],
    );

  beforeAll(async () => {
    SQL = await initSqlJs();
  });

  beforeEach(() => {
    client = createSqlJsClient(SQL, null);
    client.execSync(DDL);
    mockDb.__setDb(drizzle(client as never, { schema }), client);
    mockBumpVersion.mockReset();
  });

  it('should tombstone an ORPHANED contribution (no registry, no live mapping target) via a deleted+now write', async () => {
    insertContribution(`${DEAD_ID}:pid-abc:c1`, DEAD_ID, 'Joey Gibbons');

    const pruned = await pruneOrphanedSharedContributions(NOW);
    const row = contribution(`${DEAD_ID}:pid-abc:c1`);

    expect(pruned).toBe(1);
    expect(row?.deleted).toBe(1); // tombstoned, NOT hard-deleted (so a peer's live copy can't revive it)
    expect(row?.updated_at).toBe(NOW); // fresh stamp → wins the row-level LWW preservation union
    expect(mockBumpVersion).toHaveBeenCalledTimes(1);
  });

  it('should NOT prune a contribution under a LIVE registry id', async () => {
    insertRegistry(LIVE_ID);
    insertContribution(`${LIVE_ID}:pid-abc:c1`, LIVE_ID, 'Marcus New');

    const pruned = await pruneOrphanedSharedContributions(NOW);
    const row = contribution(`${LIVE_ID}:pid-abc:c1`);

    expect(pruned).toBe(0); // a registered circle's contributions are real — never pruned
    expect(row?.deleted).toBe(0);
    expect(mockBumpVersion).not.toHaveBeenCalled();
  });

  it('should NOT prune a contribution whose circle is the current shared_circle_for mapping target of a live circle', async () => {
    // "Not on this device yet": the column is genuinely shared (live mapping) but the relay-only
    // registry hasn't materialized here — it must be left intact so auto-join/join can still adopt it.
    insertCircle('circle_vcs', null);
    setMapping('circle_vcs', LIVE_ID);
    insertContribution(`${LIVE_ID}:pid-abc:c1`, LIVE_ID, 'Peeps');

    const pruned = await pruneOrphanedSharedContributions(NOW);
    const row = contribution(`${LIVE_ID}:pid-abc:c1`);

    expect(pruned).toBe(0);
    expect(row?.deleted).toBe(0);
  });

  it('should PRUNE a contribution whose only mapping target sits under a DELETED local circle', async () => {
    // A soft-deleted circle's mapping is NOT a protecting live target (the 92edcca ghost heal owns that
    // teardown), so a contribution stranded under it is a genuine orphan.
    insertCircle('circle_dead', 42);
    setMapping('circle_dead', DEAD_ID);
    insertContribution(`${DEAD_ID}:pid-abc:c1`, DEAD_ID, 'Jonathan Abrams');

    const pruned = await pruneOrphanedSharedContributions(NOW);
    const row = contribution(`${DEAD_ID}:pid-abc:c1`);

    expect(pruned).toBe(1);
    expect(row?.deleted).toBe(1);
  });

  it('should be idempotent — a re-run tombstones nothing more and does not re-bump', async () => {
    insertContribution(`${DEAD_ID}:pid-abc:c1`, DEAD_ID, 'Joey Gibbons');

    const first = await pruneOrphanedSharedContributions(NOW);
    mockBumpVersion.mockReset();
    const second = await pruneOrphanedSharedContributions(NOW + 5000);
    const row = contribution(`${DEAD_ID}:pid-abc:c1`);

    expect(first).toBe(1);
    expect(second).toBe(0); // already tombstoned → skipped (gate c)
    expect(row?.updated_at).toBe(NOW); // NOT re-stamped by the second run
    expect(mockBumpVersion).not.toHaveBeenCalled();
  });

  it('should skip an already-tombstoned orphan and leave its stamp untouched', async () => {
    insertContribution(`${DEAD_ID}:pid-abc:c1`, DEAD_ID, 'test 2', /* deleted */ 1, /* updatedAt */ 999);

    const pruned = await pruneOrphanedSharedContributions(NOW);
    const row = contribution(`${DEAD_ID}:pid-abc:c1`);

    expect(pruned).toBe(0);
    expect(row?.updated_at).toBe(999); // an existing tombstone is never disturbed
  });

  it('should prune the orphans but leave the live-registry contributions in the SAME pass (mixed)', async () => {
    insertRegistry(LIVE_ID);
    insertContribution(`${LIVE_ID}:pid-abc:c1`, LIVE_ID, 'Live One');
    insertContribution(`${DEAD_ID}:pid-abc:c1`, DEAD_ID, 'Joey Gibbons');
    insertContribution(`${DEAD_ID}:pid-abc:c2`, DEAD_ID, 'Marcus New');

    const pruned = await pruneOrphanedSharedContributions(NOW);
    const live = contribution(`${LIVE_ID}:pid-abc:c1`);
    const orphanA = contribution(`${DEAD_ID}:pid-abc:c1`);
    const orphanB = contribution(`${DEAD_ID}:pid-abc:c2`);

    expect(pruned).toBe(2);
    expect(live?.deleted).toBe(0);
    expect(orphanA?.deleted).toBe(1);
    expect(orphanB?.deleted).toBe(1);
  });

  it('should no-op without a database', async () => {
    mockDb.__setDb(null, null);

    const pruned = await pruneOrphanedSharedContributions(NOW);

    expect(pruned).toBe(0);
  });

  it('should NOT revive a pruned orphan when a peer full-DB hydrate re-adds the SAME row LIVE with an older stamp', async () => {
    // The anti-revive guarantee: the heal writes deleted=1 + updated_at=now, so it WINS the row-level
    // last-writer-wins contribution-preservation union (4eda813/0e46d6c) that a full-DB hydrate runs —
    // exactly the `ON CONFLICT(id) DO UPDATE ... WHERE excluded.updated_at > existing.updated_at` shape.
    insertContribution(`${DEAD_ID}:pid-abc:c1`, DEAD_ID, 'Joey Gibbons', 0, 10);
    await pruneOrphanedSharedContributions(NOW); // tombstone wins with updated_at = NOW

    // Simulate the peer's hydrate re-asserting its still-LIVE copy (older stamp) through the SAME union.
    client.runSync(
      'INSERT INTO shared_circle_contributions (id,shared_circle_id,contributor_id,name,updated_at,deleted) VALUES (?,?,?,?,?,?) ' +
        'ON CONFLICT(id) DO UPDATE SET deleted = excluded.deleted, updated_at = excluded.updated_at ' +
        'WHERE excluded.updated_at > shared_circle_contributions.updated_at',
      [`${DEAD_ID}:pid-abc:c1`, DEAD_ID, 'pid-abc', 'Joey Gibbons', NOW - 1000, 0],
    );
    const row = contribution(`${DEAD_ID}:pid-abc:c1`);

    expect(row?.deleted).toBe(1); // the older live row loses → the orphan stays gone, never resurfaces
    expect(row?.updated_at).toBe(NOW);
  });
});

describe('applyMergedSnapshot — auto-join adoption runs BEFORE the orphan prune (ordering guarantee)', () => {
  let SQL: SqlJsStatic;
  let client: SqlJsClient;

  const emptySnapshot = (): DbSnapshot => ({
    people: [],
    suppressed: [],
    touchpoints: [],
    circles: [],
    settings: [],
    contactPoints: [],
    relationships: [],
    personTags: [],
    sharedCircles: [],
    sharedCircleMembers: [],
  });
  const contribution = (id: string) =>
    client.getFirstSync<{ deleted: number }>('SELECT deleted FROM shared_circle_contributions WHERE id = ?', [id]);

  beforeAll(async () => {
    SQL = await initSqlJs();
  });

  beforeEach(() => {
    client = createSqlJsClient(SQL, null);
    client.execSync(DDL);
    mockDb.__setDb(drizzle(client as never, { schema }), client);
    mockBumpVersion.mockReset();
  });

  it('should NOT prune a circle adopted via auto-join in the same apply, while pruning a genuine orphan', async () => {
    // Pre-existing pooled rows: one under the circle the peer is about to hand us (no registry YET), and
    // one under a dead id that no peer has. The merged snapshot adopts ONLY the live circle's registry.
    client.runSync(
      'INSERT INTO shared_circle_contributions (id,shared_circle_id,contributor_id,name,updated_at,deleted) VALUES (?,?,?,?,?,?)',
      [`${LIVE_ID}:pid-abc:c1`, LIVE_ID, 'pid-abc', 'Adopted Friend', 1, 0],
    );
    client.runSync(
      'INSERT INTO shared_circle_contributions (id,shared_circle_id,contributor_id,name,updated_at,deleted) VALUES (?,?,?,?,?,?)',
      [`${DEAD_ID}:pid-abc:c1`, DEAD_ID, 'pid-abc', 'Joey Gibbons', 1, 0],
    );
    const merged: DbSnapshot = {
      ...emptySnapshot(),
      sharedCircles: [
        { id: LIVE_ID, name: 'VCs', createdBy: 'pid-abc', createdAt: 0, myRole: 'owner', circleKey: 'KEY', opCursor: 0 },
      ],
    };

    applyMergedSnapshot(merged);
    // The heal is fire-and-forget inside applyMergedSnapshot; flush the microtask chain its awaited
    // upserts run on before asserting.
    await new Promise((resolve) => setTimeout(resolve, 0));

    const adopted = contribution(`${LIVE_ID}:pid-abc:c1`);
    const orphan = contribution(`${DEAD_ID}:pid-abc:c1`);

    expect(adopted?.deleted).toBe(0); // its registry row was upserted first → protected, not pruned
    expect(orphan?.deleted).toBe(1); // the dead-id row has no registry anywhere → pruned
  });
});
