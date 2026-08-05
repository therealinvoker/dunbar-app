/**
 * @jest-environment node
 */
/// <reference types="jest" />

// Exercises the shared-circle repository accessors against a REAL SQLite via the
// sql.js sync adapter (the same engine the desktop/web path runs), so the
// inserts, upserts, tombstone filtering, member ordering, and op-cursor
// read/write are all proven end to end rather than mocked. Node env so sql.js
// loads its asm.js build via fs (see `sqljs-driver.test.ts` for the rationale).

import { drizzle } from 'drizzle-orm/expo-sqlite';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

// The accessors read `db` from this module; hand back a mutable holder populated
// once the sql.js client exists (babel compiles named imports to live reads).
const dbHolder: { db: unknown; expoDb: unknown; hasDatabase: boolean } = {
  db: null,
  expoDb: null,
  hasDatabase: false,
};
jest.mock('@/data/db', () => dbHolder);
jest.mock('@/data/native-sqlite', () => ({
  openDatabaseSync: jest.fn(),
  addDatabaseChangeListener: jest.fn(() => ({ remove: jest.fn() })),
}));

// eslint-disable-next-line import/first
import {
  clearSharedCircleDeletedTomb,
  createSharedCircle,
  deleteSharedCircleLocal,
  getOpCursor,
  getSharedCircle,
  getSharedCircleContribution,
  isSharedCircleDeleted,
  isSharedCircleMappedLocally,
  listLiveSharedCircleMappings,
  listLiveSharedCircleMappingTargets,
  listSharedCircleContributions,
  listSharedCircleMembers,
  listSharedCircles,
  localContribIdOf,
  markSharedCircleDeleted,
  setOpCursor,
  sharedCircleDeletedTombKey,
  sharedContributionRowId,
  upsertSharedCircleContribution,
  upsertSharedCircleMember,
} from './shared-circles';

let SQL: SqlJsStatic;
let client: SqlJsClient;

beforeAll(async () => {
  SQL = await initSqlJs();
});

beforeEach(() => {
  client = createSqlJsClient(SQL, null);
  client.execSync(DDL);
  dbHolder.db = drizzle(client as never, { schema });
  dbHolder.expoDb = client;
  dbHolder.hasDatabase = true;
});

const circleInput = {
  id: 'circle-1',
  name: 'Book Club',
  createdBy: 'owner-participant',
  createdAt: 1_000,
  myRole: 'owner' as const,
  circleKey: 'base64circlekey==',
};

describe('createSharedCircle / getSharedCircle / listSharedCircles', () => {
  it('should persist a shared circle and read it back', async () => {
    await createSharedCircle(circleInput);

    const circle = await getSharedCircle('circle-1');

    expect(circle).toMatchObject({
      id: 'circle-1',
      name: 'Book Club',
      createdBy: 'owner-participant',
      myRole: 'owner',
      circleKey: 'base64circlekey==',
      opCursor: 0,
    });
  });

  it('should default opCursor to 0 when not supplied', async () => {
    await createSharedCircle(circleInput);

    const cursor = await getOpCursor('circle-1');

    expect(cursor).toBe(0);
  });

  it('should upsert on the same id rather than duplicate', async () => {
    await createSharedCircle(circleInput);
    await createSharedCircle({ ...circleInput, name: 'Renamed Club' });

    const circles = await listSharedCircles();

    expect(circles).toHaveLength(1);
    expect(circles[0].name).toBe('Renamed Club');
  });

  it('should return null for an unknown circle', async () => {
    const circle = await getSharedCircle('nope');

    expect(circle).toBeNull();
  });
});

describe('delete / un-share tombstone (id-keyed)', () => {
  it('should exclude a shared circle carrying a delete tombstone from the list', async () => {
    await createSharedCircle(circleInput);
    await createSharedCircle({ ...circleInput, id: 'circle-2', name: 'Live' });

    await markSharedCircleDeleted('circle-1', 5_000);

    const circles = await listSharedCircles();

    expect(circles.map((c) => c.id)).toEqual(['circle-2']);
  });

  it('should filter a physically-present registry row that is tombstoned (revival-safe)', async () => {
    // Simulate a row RESTORED by a full-DB preserve / relay pull AFTER the delete —
    // inserted raw to bypass createSharedCircle's guard, exactly as the preservation
    // layer's INSERT OR REPLACE would. The tombstone must still hide it.
    client.runSync(
      'INSERT INTO shared_circles (id,name,created_by,created_at,my_role,circle_key,op_cursor) ' +
        "VALUES ('ghost','Mest','owner',1,'owner','k',0)",
    );
    await markSharedCircleDeleted('ghost', 9_000);

    const circles = await listSharedCircles();

    expect(circles.map((c) => c.id)).not.toContain('ghost');
  });

  it('should keep the delete tombstone grow-only (max of the existing stamp and now)', async () => {
    await markSharedCircleDeleted('circle-1', 5_000);
    await markSharedCircleDeleted('circle-1', 1_000);

    const row = client.getFirstSync<{ value: string }>('SELECT value FROM settings WHERE key = ?', [
      sharedCircleDeletedTombKey('circle-1'),
    ]);

    expect(row?.value).toBe('5000');
  });

  it('should refuse to re-materialize a registry row for a tombstoned circle id', async () => {
    await markSharedCircleDeleted('circle-1', 5_000);

    await createSharedCircle(circleInput);

    const circle = await getSharedCircle('circle-1');

    expect(circle).toBeNull();
  });

  it('should re-materialize once the delete tombstone is explicitly cleared', async () => {
    await markSharedCircleDeleted('circle-1', 5_000);
    await clearSharedCircleDeletedTomb('circle-1');

    await createSharedCircle(circleInput);
    const circles = await listSharedCircles();

    expect(circles.map((c) => c.id)).toEqual(['circle-1']);
  });

  it('should report whether a circle id is tombstoned', async () => {
    await markSharedCircleDeleted('circle-1', 5_000);

    const deleted = await isSharedCircleDeleted('circle-1');
    const live = await isSharedCircleDeleted('circle-2');

    expect(deleted).toBe(true);
    expect(live).toBe(false);
  });
});

describe('isSharedCircleMappedLocally', () => {
  const setSettingRow = (key: string, value: string) =>
    client.execSync(
      `INSERT INTO settings (key, value) VALUES ('${key}', '${value}') ` +
        `ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
    );

  it('should be true when a shared_circle_for mapping points at the id (registry row absent)', async () => {
    setSettingRow('shared_circle_for:circle_local_key', 'shared-abc');

    const mapped = await isSharedCircleMappedLocally('shared-abc');

    expect(mapped).toBe(true);
  });

  it('should be false when no mapping references the id', async () => {
    setSettingRow('shared_circle_for:circle_local_key', 'shared-abc');

    const mapped = await isSharedCircleMappedLocally('shared-xyz');

    expect(mapped).toBe(false);
  });

  it('should not match the _at / _tomb companion keys (their values are timestamps)', async () => {
    // A stray companion whose VALUE happened to equal an id must not be mistaken
    // for a live mapping — only the `shared_circle_for:` key counts.
    setSettingRow('shared_circle_for_at:circle_local_key', 'shared-abc');
    setSettingRow('shared_circle_for_tomb:circle_local_key', 'shared-abc');

    const mapped = await isSharedCircleMappedLocally('shared-abc');

    expect(mapped).toBe(false);
  });
});

describe('listLiveSharedCircleMappings', () => {
  const setSettingRow = (key: string, value: string) =>
    client.execSync(
      `INSERT INTO settings (key, value) VALUES ('${key}', '${value}') ` +
        `ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
    );

  const insertCircle = (key: string, label: string, deletedAt: number | null = null) =>
    client.execSync(
      `INSERT INTO circles (key, label, short_label, position, cadence_days, created_at, deleted_at) ` +
        `VALUES ('${key}', '${label}', '${label}', 1, 30, 1, ${deletedAt ?? 'NULL'})`,
    );

  it('should pair each live mapping with its local circle label', async () => {
    insertCircle('cabin', 'Cabin crew');
    setSettingRow('shared_circle_for:cabin', 'shared-abc');

    const mappings = await listLiveSharedCircleMappings();

    expect(mappings).toEqual([{ circleKey: 'cabin', label: 'Cabin crew', sharedCircleId: 'shared-abc' }]);
  });

  it('should skip a mapping hanging off a soft-deleted circle', async () => {
    insertCircle('cabin', 'Cabin crew', 123);
    setSettingRow('shared_circle_for:cabin', 'shared-abc');

    const mappings = await listLiveSharedCircleMappings();

    expect(mappings).toEqual([]);
  });

  it('should ignore the _at / _tomb companion keys', async () => {
    insertCircle('cabin', 'Cabin crew');
    setSettingRow('shared_circle_for_at:cabin', '1700000000000');
    setSettingRow('shared_circle_for_tomb:cabin', '1700000000000');

    const mappings = await listLiveSharedCircleMappings();

    expect(mappings).toEqual([]);
  });

  it('should keep reporting just the ids through listLiveSharedCircleMappingTargets', async () => {
    insertCircle('cabin', 'Cabin crew');
    setSettingRow('shared_circle_for:cabin', 'shared-abc');

    const targets = await listLiveSharedCircleMappingTargets();

    expect(targets).toEqual(['shared-abc']);
  });
});

describe('op cursor', () => {
  it('should advance the op cursor', async () => {
    await createSharedCircle(circleInput);

    await setOpCursor('circle-1', 42);
    const cursor = await getOpCursor('circle-1');

    expect(cursor).toBe(42);
  });

  it('should read 0 for an unknown circle', async () => {
    const cursor = await getOpCursor('nope');

    expect(cursor).toBe(0);
  });
});

describe('members', () => {
  it('should upsert a member with a deterministic composite id', async () => {
    await upsertSharedCircleMember({
      sharedCircleId: 'circle-1',
      participantId: 'p-alice',
      displayName: 'Alice',
      publicKey: 'alicepubkey',
      role: 'owner',
      status: 'active',
      joinedAt: 1_000,
    });

    const members = await listSharedCircleMembers('circle-1');

    expect(members).toHaveLength(1);
    expect(members[0].id).toBe('circle-1:p-alice');
    expect(members[0].displayName).toBe('Alice');
  });

  it('should refresh a member on re-upsert instead of duplicating', async () => {
    const base = {
      sharedCircleId: 'circle-1',
      participantId: 'p-alice',
      publicKey: 'alicepubkey',
      role: 'member' as const,
      joinedAt: 1_000,
    };
    await upsertSharedCircleMember({ ...base, displayName: 'Alice', status: 'invited' });
    await upsertSharedCircleMember({ ...base, displayName: 'Alice B.', status: 'active' });

    const members = await listSharedCircleMembers('circle-1');

    expect(members).toHaveLength(1);
    expect(members[0].displayName).toBe('Alice B.');
    expect(members[0].status).toBe('active');
  });

  it('should list members in join order', async () => {
    await upsertSharedCircleMember({
      sharedCircleId: 'circle-1',
      participantId: 'p-bob',
      publicKey: 'bob',
      role: 'member',
      joinedAt: 3_000,
    });
    await upsertSharedCircleMember({
      sharedCircleId: 'circle-1',
      participantId: 'p-alice',
      publicKey: 'alice',
      role: 'owner',
      joinedAt: 1_000,
    });

    const members = await listSharedCircleMembers('circle-1');
    const ids = members.map((m) => m.participantId);

    expect(ids).toEqual(['p-alice', 'p-bob']);
  });
});

describe('sharedContributionRowId / localContribIdOf', () => {
  it('should build a circle-scoped row id from the per-circle wire id', () => {
    const id = sharedContributionRowId('circle-1', 'p-alice:local-1');

    expect(id).toBe('circle-1:p-alice:local-1');
  });

  it('should recover the localContribId from a circle-scoped row id', () => {
    const local = localContribIdOf('circle-1:p-alice:local-1');

    expect(local).toBe('local-1');
  });

  it('should recover the localContribId from a legacy 2-part row id', () => {
    const local = localContribIdOf('p-alice:local-1');

    expect(local).toBe('local-1');
  });

  it('should preserve colons inside the localContribId', () => {
    const local = localContribIdOf('circle-1:p-alice:weird:local:id');

    expect(local).toBe('weird:local:id');
  });
});

describe('contributions', () => {
  const contribution = {
    id: 'circle-1:p-alice:local-1',
    sharedCircleId: 'circle-1',
    contributorId: 'p-alice',
    name: 'Grace Hopper',
    phone: '+16045551234',
    email: 'grace@example.com',
    updatedAt: 2_000,
  };

  it('should upsert and read back a contribution by circle + wire id', async () => {
    await upsertSharedCircleContribution(contribution);

    const row = await getSharedCircleContribution('circle-1', 'p-alice:local-1');

    expect(row).toMatchObject({
      id: 'circle-1:p-alice:local-1',
      contributorId: 'p-alice',
      name: 'Grace Hopper',
      phone: '+16045551234',
      deleted: 0,
    });
  });

  it('should update an existing contribution on re-upsert', async () => {
    await upsertSharedCircleContribution(contribution);
    await upsertSharedCircleContribution({ ...contribution, name: 'Grace B. Hopper', updatedAt: 3_000 });

    const rows = await listSharedCircleContributions('circle-1');

    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('Grace B. Hopper');
    expect(rows[0].updatedAt).toBe(3_000);
  });

  it('should hide tombstoned contributions by default and include them on request', async () => {
    await upsertSharedCircleContribution(contribution);
    await upsertSharedCircleContribution({
      id: 'circle-1:p-bob:local-9',
      sharedCircleId: 'circle-1',
      contributorId: 'p-bob',
      name: 'Ada Lovelace',
      updatedAt: 2_500,
      deleted: 1,
    });

    const live = await listSharedCircleContributions('circle-1');
    const all = await listSharedCircleContributions('circle-1', { includeDeleted: true });

    expect(live.map((r) => r.name)).toEqual(['Grace Hopper']);
    expect(all).toHaveLength(2);
  });

  it('should scope contributions to their circle', async () => {
    await upsertSharedCircleContribution(contribution);
    await upsertSharedCircleContribution({
      ...contribution,
      id: 'circle-2:p-alice:local-2',
      sharedCircleId: 'circle-2',
      name: 'Other Circle Person',
    });

    const rows = await listSharedCircleContributions('circle-1');

    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('Grace Hopper');
  });

  it('should let the SAME person live in two shared circles as two distinct rows', async () => {
    // Same contributor (p-alice) + same localContribId (local-1) → two rows, one
    // per circle, because the row id is circle-scoped (Case B).
    await upsertSharedCircleContribution(contribution);
    await upsertSharedCircleContribution({
      ...contribution,
      id: sharedContributionRowId('circle-2', 'p-alice:local-1'),
      sharedCircleId: 'circle-2',
    });

    const inC1 = await getSharedCircleContribution('circle-1', 'p-alice:local-1');
    const inC2 = await getSharedCircleContribution('circle-2', 'p-alice:local-1');

    expect(inC1?.id).toBe('circle-1:p-alice:local-1');
    expect(inC2?.id).toBe('circle-2:p-alice:local-1');
    expect(await listSharedCircleContributions('circle-1')).toHaveLength(1);
    expect(await listSharedCircleContributions('circle-2')).toHaveLength(1);
  });

  it('should tombstone only one circle when the person is withdrawn there', async () => {
    await upsertSharedCircleContribution(contribution);
    await upsertSharedCircleContribution({
      ...contribution,
      id: sharedContributionRowId('circle-2', 'p-alice:local-1'),
      sharedCircleId: 'circle-2',
    });

    // Withdraw from circle-1 only (tombstone that circle's row).
    await upsertSharedCircleContribution({
      ...contribution,
      deleted: 1,
      updatedAt: 4_000,
    });

    expect(await listSharedCircleContributions('circle-1')).toHaveLength(0);
    expect(await listSharedCircleContributions('circle-2')).toHaveLength(1);
  });
});

describe('deleteSharedCircleLocal', () => {
  const seedCircle = async (id: string) => {
    await createSharedCircle({ ...circleInput, id, name: `Circle ${id}` });
    await upsertSharedCircleMember({
      sharedCircleId: id,
      participantId: 'p-alice',
      displayName: 'Alice',
      publicKey: 'alicepubkey',
      role: 'owner',
      status: 'active',
      joinedAt: 1_000,
    });
    await upsertSharedCircleContribution({
      id: sharedContributionRowId(id, 'p-alice:local-1'),
      sharedCircleId: id,
      contributorId: 'p-alice',
      name: 'Grace Hopper',
      updatedAt: 2_000,
    });
  };

  it('should remove the registry row, its members, and its contributions', async () => {
    await seedCircle('circle-1');

    await deleteSharedCircleLocal('circle-1');

    const circle = await getSharedCircle('circle-1');
    const members = await listSharedCircleMembers('circle-1');
    const contributions = await listSharedCircleContributions('circle-1', { includeDeleted: true });

    expect(circle).toBeNull();
    expect(members).toHaveLength(0);
    expect(contributions).toHaveLength(0);
  });

  it('should only tear down the target circle, leaving other shared circles intact', async () => {
    await seedCircle('circle-1');
    await seedCircle('circle-2');

    await deleteSharedCircleLocal('circle-1');

    const remaining = await listSharedCircles();
    const survivorMembers = await listSharedCircleMembers('circle-2');

    expect(remaining.map((c) => c.id)).toEqual(['circle-2']);
    expect(survivorMembers).toHaveLength(1);
  });

  it('should be a no-op for an unknown circle id', async () => {
    await seedCircle('circle-1');

    await deleteSharedCircleLocal('nope');

    const remaining = await listSharedCircles();

    expect(remaining.map((c) => c.id)).toEqual(['circle-1']);
  });
});
