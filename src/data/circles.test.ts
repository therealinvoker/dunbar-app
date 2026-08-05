/// <reference types="jest" />
import { drizzle } from 'drizzle-orm/expo-sqlite';
import { type SqlJsStatic } from 'sql.js';

import { BUILTIN_CIRCLES, orderedKeys } from '@/lib/circles';
import { applyMergedSnapshot, readLocalSnapshot } from '@/lib/sync-devices';

import { DDL } from './ddl';
import * as schema from './schema';
import type { CircleRow } from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';

import {
  addCircle,
  deleteCircle,
  ensureIntakeCircle,
  getCirclesSync,
  healDeletedSharedCircleMappings,
  healOrphanedCircleMembers,
  listCircles,
  loadCirclesSync,
  refreshCirclesCache,
  renameCircle,
  reorderCircles,
  seedCirclesIfNeeded,
  setCircleCadenceDays,
} from './circles';

// The registry reads through the SQLite-backed db. A mutable handle (kept INSIDE the hoisted mock
// factory, exposed via `__setDb`) lets a test flip between the no-db (web) fallback and a REAL
// sql.js-backed drizzle instance; `@/data/db` reads it via getters so `circles.ts` (and the
// `manualCircleMovePatch` it borrows from the repository) see the live handle.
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

// `deleteCircle` LAZILY requires this module only when the deleted circle carries a
// `shared_circle_for:<key>` mapping (a shared circle), to tear down its shared state
// without a circles → invite-link → repository → circles static import cycle. Mock it
// so the delegation is asserted without loading the real relay/crypto stack.
const mockStopSharingCircle = jest.fn((..._a: unknown[]) =>
  Promise.resolve({ unshared: true, sharedCircleId: 'sc1' }),
);
jest.mock('@/lib/shared-circles/invite-link', () => ({
  stopSharingCircle: (...a: unknown[]) => mockStopSharingCircle(...a),
}));

// `applyMergedSnapshot` (exercised by the device-sync describe below) lazily requires this to prune
// orphaned pooled contributions. Stubbed so the sync apply doesn't drag in the relay/crypto stack.
jest.mock('@/lib/shared-circles/contributions', () => ({
  pruneOrphanedSharedContributions: jest.fn(() => Promise.resolve(0)),
}));

// The pure-JS asm.js build loads under Jest (the WASM build can't instantiate in the sandbox); it's the
// same SQLite engine, so this exercises the real Drizzle write path — see sqljs-driver.test.ts.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

describe('circle registry (no-db fallback)', () => {
  beforeEach(() => {
    mockDb.__setDb(null, null);
    loadCirclesSync();
  });

  it('should fall back to the built-in five in order', () => {
    const keys = orderedKeys(getCirclesSync());

    expect(keys).toEqual(['inner', 'close', 'friends', 'acquaintances', 'network']);
  });

  it('should resolve the same list from the async accessor', async () => {
    const circles = await listCircles();

    expect(circles.map((c) => c.key)).toEqual(BUILTIN_CIRCLES.map((c) => c.key));
  });

  it('should no-op seeding without a database', () => {
    expect(() => seedCirclesIfNeeded()).not.toThrow();
  });

  it('should no-op the intake-circle migration without a database', () => {
    expect(() => ensureIntakeCircle()).not.toThrow();
  });

  it('should not create a circle without a database', async () => {
    const key = await addCircle({ label: 'Work', color: '#2F6FE0', cadenceDays: 30, afterKey: null });

    expect(key).toBeUndefined();
  });

  it('should no-op a cadence write without a database', async () => {
    await expect(setCircleCadenceDays('inner', 14)).resolves.toBeUndefined();
  });

  it('should no-op a rename without a database', async () => {
    await expect(renameCircle('inner', 'Besties')).resolves.toBeUndefined();
  });

  it('should not rename to an empty label', async () => {
    await expect(renameCircle('inner', '   ')).resolves.toBeUndefined();
  });
});

describe('circle registry (real sql.js db) — last-write-wins stamping + soft-delete', () => {
  let SQL: SqlJsStatic;
  let client: SqlJsClient;

  const circleRow = (key: string) =>
    client.getFirstSync<{ label: string; position: number; cadence_days: number; updated_at: number | null; deleted_at: number | null }>(
      'SELECT label, position, cadence_days, updated_at, deleted_at FROM circles WHERE key = ?',
      [key],
    );

  beforeAll(async () => {
    SQL = await initSqlJs();
  });

  beforeEach(() => {
    client = createSqlJsClient(SQL, null);
    client.execSync(DDL);
    mockDb.__setDb(drizzle(client as never, { schema }), client);
    seedCirclesIfNeeded();
    loadCirclesSync();
  });

  it('should stamp updatedAt = createdAt on a newly added circle', async () => {
    const key = await addCircle({ label: 'Work', color: '#2F6FE0', cadenceDays: 30, afterKey: null });
    const row = client.getFirstSync<{ created_at: number; updated_at: number | null; deleted_at: number | null }>(
      'SELECT created_at, updated_at, deleted_at FROM circles WHERE key = ?',
      [key!],
    );

    expect(row?.updated_at).toBe(row?.created_at);
    expect(row?.deleted_at).toBeNull();
  });

  it('should stamp updatedAt on a rename', async () => {
    await renameCircle('inner', 'Besties', 555);
    const row = circleRow('inner');

    expect(row?.label).toBe('Besties');
    expect(row?.updated_at).toBe(555);
  });

  it('should stamp updatedAt on a cadence change', async () => {
    await setCircleCadenceDays('close', 14, 777);
    const row = circleRow('close');

    expect(row?.cadence_days).toBe(14);
    expect(row?.updated_at).toBe(777);
  });

  it('should stamp updatedAt only on the rows a reorder actually moved', async () => {
    // Built-ins seed inner0 close1 friends2 acquaintances3 (network4, terminal). Swapping the first
    // two moves ONLY inner and close; friends/acquaintances keep their positions (and stay unstamped).
    await reorderCircles(['close', 'inner', 'friends', 'acquaintances'], 999);

    const inner = circleRow('inner');
    const close = circleRow('close');
    const friends = circleRow('friends');

    expect(close?.position).toBe(0);
    expect(inner?.position).toBe(1);
    expect(close?.updated_at).toBe(999);
    expect(inner?.updated_at).toBe(999);
    expect(friends?.updated_at).toBeNull();
  });

  it('should SOFT-delete a circle (tombstone, not remove), reassign + stamp members, and hide it from reads', async () => {
    client.runSync(
      "INSERT INTO people (id,name,initials,circle,cadence,channel_label,last_contact_at,created_at,circle_locked,circle_updated_at) " +
        "VALUES ('p1','Ada','A','close','Monthly','',0,0,0,NULL)",
    );

    await deleteCircle('close', 'network', 1234);

    const row = circleRow('close');
    const stillPresent = client.getFirstSync<{ n: number }>('SELECT COUNT(*) AS n FROM circles WHERE key = ?', ['close']);
    const person = client.getFirstSync<{ circle: string; circle_locked: number; circle_updated_at: number | null }>(
      'SELECT circle, circle_locked, circle_updated_at FROM people WHERE id = ?',
      ['p1'],
    );

    // Tombstoned in place (needed for cross-device convergence), not hard-deleted.
    expect(row?.deleted_at).toBe(1234);
    expect(row?.updated_at).toBe(1234);
    expect(stillPresent?.n).toBe(1);
    // The member reassignment itself is stamped so it SYNCS by last-write-wins.
    expect(person?.circle).toBe('network');
    expect(person?.circle_locked).toBe(1);
    expect(person?.circle_updated_at).toBe(1234);
    // Reads hide the tombstoned circle.
    expect(orderedKeys(getCirclesSync())).not.toContain('close');
  });

  it('should tear down shared-circle state when the deleted circle was shared', async () => {
    mockStopSharingCircle.mockClear();
    // Mark `close` as SHARED via a `shared_circle_for:<key>` mapping — the same
    // settings row the Share flow writes. Deleting it must delegate the un-share.
    client.runSync("INSERT INTO settings (key,value) VALUES ('shared_circle_for:close','sc1')");

    await deleteCircle('close', 'network', 1234);

    expect(mockStopSharingCircle).toHaveBeenCalledWith('close', 1234);
  });

  it('should NOT touch shared-circle state when the deleted circle was not shared', async () => {
    mockStopSharingCircle.mockClear();

    await deleteCircle('close', 'network', 1234);

    expect(mockStopSharingCircle).not.toHaveBeenCalled();
  });

  describe('healDeletedSharedCircleMappings (pre-fix ghost recovery)', () => {
    const seedGhost = (localKey: string, sharedId: string) => {
      client.runSync(
        'INSERT INTO shared_circles (id,name,created_by,created_at,my_role,circle_key,op_cursor) VALUES (?,?,?,?,?,?,0)',
        [sharedId, 'Mest', 'owner', 1, 'owner', 'k'],
      );
      client.runSync('INSERT INTO settings (key,value) VALUES (?, ?)', [
        `shared_circle_for:${localKey}`,
        sharedId,
      ]);
    };

    it('should tombstone + tear down a shared circle whose local circle was deleted', () => {
      seedGhost('close', 'ghost');
      client.runSync('UPDATE circles SET deleted_at = 1 WHERE key = ?', ['close']);

      healDeletedSharedCircleMappings(4242);

      const tomb = client.getFirstSync<{ value: string }>('SELECT value FROM settings WHERE key = ?', [
        'shared_circle_deleted:ghost',
      ]);
      const mapping = client.getFirstSync<{ n: number }>(
        "SELECT COUNT(*) AS n FROM settings WHERE key = 'shared_circle_for:close'",
      );
      const registry = client.getFirstSync<{ n: number }>('SELECT COUNT(*) AS n FROM shared_circles WHERE id = ?', [
        'ghost',
      ]);

      expect(tomb?.value).toBe('4242');
      expect(mapping?.n).toBe(0);
      expect(registry?.n).toBe(0);
    });

    it('should leave a shared circle whose local circle is still live untouched', () => {
      seedGhost('close', 'live-sc');

      healDeletedSharedCircleMappings(4242);

      const tomb = client.getFirstSync<{ n: number }>(
        "SELECT COUNT(*) AS n FROM settings WHERE key = 'shared_circle_deleted:live-sc'",
      );
      const registry = client.getFirstSync<{ n: number }>('SELECT COUNT(*) AS n FROM shared_circles WHERE id = ?', [
        'live-sc',
      ]);

      expect(tomb?.n).toBe(0);
      expect(registry?.n).toBe(1);
    });

    it('should be a cheap no-op when no circle is deleted', () => {
      expect(() => healDeletedSharedCircleMappings()).not.toThrow();
    });
  });

  it('should stamp updatedAt when the intake-circle retitle actually changes the label', () => {
    ensureIntakeCircle();
    client.runSync("UPDATE circles SET label = 'New', short_label = 'New', updated_at = NULL WHERE key = 'new'");

    ensureIntakeCircle(4242);
    const row = circleRow('new');

    expect(row?.label).toBe('New Friends');
    expect(row?.updated_at).toBe(4242);
  });

  it('should NOT stamp updatedAt when the intake-circle title already matches', () => {
    ensureIntakeCircle();
    client.runSync("UPDATE circles SET updated_at = NULL WHERE key = 'new'");

    ensureIntakeCircle(4242);
    const row = circleRow('new');

    expect(row?.updated_at).toBeNull();
  });

  it('should refuse to delete the terminal (Network) circle', async () => {
    await deleteCircle('network', 'inner', 4242);
    const row = circleRow('network');

    expect(row?.deleted_at).toBeNull();
  });

  it('should NOT resurrect a tombstoned built-in when seeding runs again', async () => {
    await deleteCircle('friends', 'network', 321);
    // A second seed pass (e.g. next launch) must see the table is non-empty and leave the tombstone be.
    seedCirclesIfNeeded();
    loadCirclesSync();

    const row = circleRow('friends');

    expect(row?.deleted_at).toBe(321);
    expect(orderedKeys(getCirclesSync())).not.toContain('friends');
  });
});

describe('circle registry (real sql.js db) — a peer\u2019s delete arriving over device sync', () => {
  let SQL: SqlJsStatic;
  let client: SqlJsClient;

  const circleRow = (key: string) =>
    client.getFirstSync<{ updated_at: number | null; deleted_at: number | null }>(
      'SELECT updated_at, deleted_at FROM circles WHERE key = ?',
      [key],
    );

  /** Apply the peer's registry as a real sync would: merged snapshot straight into SQLite. */
  const syncPeerRegistry = (mutate: (c: CircleRow) => CircleRow): void => {
    const local = readLocalSnapshot();
    applyMergedSnapshot({ ...local, circles: local.circles.map(mutate) });
  };

  const tombstoneClose = (c: CircleRow): CircleRow =>
    c.key === 'close' ? { ...c, deletedAt: 1234, updatedAt: 1234 } : c;

  beforeAll(async () => {
    SQL = await initSqlJs();
  });

  beforeEach(() => {
    client = createSqlJsClient(SQL, null);
    client.execSync(DDL);
    mockDb.__setDb(drizzle(client as never, { schema }), client);
    seedCirclesIfNeeded();
    loadCirclesSync();
  });

  it('should drop a circle the peer deleted from the read path (not just from SQLite)', () => {
    // THE BUG: the merge + local write were always correct — the phone's `circles` row was tombstoned
    // exactly like the desktop's. But the sync apply writes rows straight to SQLite, bypassing this
    // module's writers, so the in-memory registry cache kept serving the PRE-sync list and the deleted
    // circle stayed on the board through every later sync until the app was relaunched.
    syncPeerRegistry(tombstoneClose);

    const row = circleRow('close');
    const keys = orderedKeys(getCirclesSync());

    expect(row?.deleted_at).toBe(1234);
    expect(keys).not.toContain('close');
  });

  it('should keep the circle gone when the same delete syncs again', () => {
    // Convergence: re-applying the peer's snapshot is idempotent — no resurrection on the next round.
    syncPeerRegistry(tombstoneClose);
    syncPeerRegistry((c) => c);

    const row = circleRow('close');
    const keys = orderedKeys(getCirclesSync());

    expect(row?.deleted_at).toBe(1234);
    expect(keys).not.toContain('close');
  });

  it('should NOT let a later reorder resurrect the synced-in tombstone', () => {
    // The stale cache was a DATA hazard, not just a display one: `reorderCircles` re-sequences whatever
    // the cache holds, so a tombstoned row still in it got a fresh `updatedAt` — which beats the delete
    // in `resolveCircleRegistry` and revives the circle on BOTH devices at the next merge.
    syncPeerRegistry(tombstoneClose);

    void reorderCircles(['acquaintances', 'friends', 'inner'], 9999);
    const row = circleRow('close');

    expect(row?.deleted_at).toBe(1234);
    expect(row?.updated_at).toBe(1234);
  });

  it('should re-read the registry from SQLite on refreshCirclesCache', () => {
    client.runSync('UPDATE circles SET deleted_at = ?, updated_at = ? WHERE key = ?', [77, 77, 'friends']);

    refreshCirclesCache();
    const keys = orderedKeys(getCirclesSync());

    expect(keys).not.toContain('friends');
  });
});

describe('healOrphanedCircleMembers', () => {
  let SQL: SqlJsStatic;
  let client: SqlJsClient;

  const insertPerson = (id: string, circle: string, locked: number, circleUpdatedAt: number | null): void => {
    client.runSync(
      'INSERT INTO people (id,name,initials,circle,cadence,channel_label,last_contact_at,created_at,' +
        'circle_locked,circle_updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [id, id, 'X', circle, 'Monthly', '', 0, 0, locked, circleUpdatedAt],
    );
  };

  const personRow = (id: string) =>
    client.getFirstSync<{ circle: string; circle_locked: number; circle_updated_at: number | null }>(
      'SELECT circle, circle_locked, circle_updated_at FROM people WHERE id = ?',
      [id],
    );

  beforeAll(async () => {
    SQL = await initSqlJs();
  });

  beforeEach(() => {
    client = createSqlJsClient(SQL, null);
    client.execSync(DDL);
    mockDb.__setDb(drizzle(client as never, { schema }), client);
    seedCirclesIfNeeded();
    loadCirclesSync();
    client.runSync('UPDATE circles SET deleted_at = ?, updated_at = ? WHERE key = ?', [500, 500, 'close']);
  });

  it('should repoint a circle_locked person stranded in a tombstoned circle onto Network', () => {
    // The Andrew Lugsdin case: locked, last moved BEFORE the circle was deleted. An earlier build
    // exempted locked people, leaving him pinned to a dead key and off every board.
    insertPerson('andrew', 'close', 1, 400);

    const moved = healOrphanedCircleMembers();
    const person = personRow('andrew');

    expect(moved).toBe(1);
    expect(person?.circle).toBe('network');
  });

  it('should preserve the lock and the move stamp it repoints', () => {
    // The lock guards against AUTO-SORTING, so it must survive the repoint — we only fix the dead key.
    insertPerson('andrew', 'close', 1, 400);

    healOrphanedCircleMembers();
    const person = personRow('andrew');

    expect(person?.circle_locked).toBe(1);
    expect(person?.circle_updated_at).toBe(400);
  });

  it('should leave a person whose move is stamped AFTER the tombstone alone', () => {
    // That move REVIVES the circle in resolveCircleRegistry, so they already land somewhere live.
    insertPerson('pinned', 'close', 1, 900);

    const moved = healOrphanedCircleMembers();
    const person = personRow('pinned');

    expect(moved).toBe(0);
    expect(person?.circle).toBe('close');
  });

  it('should leave people in live circles untouched', () => {
    insertPerson('ada', 'inner', 0, null);

    const moved = healOrphanedCircleMembers();
    const person = personRow('ada');

    expect(moved).toBe(0);
    expect(person?.circle).toBe('inner');
  });

  it('should be idempotent across repeated runs', () => {
    insertPerson('andrew', 'close', 1, 400);

    healOrphanedCircleMembers();
    const secondRun = healOrphanedCircleMembers();

    expect(secondRun).toBe(0);
  });
});
