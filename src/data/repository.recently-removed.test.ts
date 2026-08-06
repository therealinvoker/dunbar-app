/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * The Settings ▸ Recently removed slice of `repository.ts`, against a REAL SQLite.
 *
 * Listing who is removed and restoring them IS database behaviour — reading
 * hidden rows, counting their surviving touchpoints, and deleting exactly the
 * right tombstones inside one transaction — so this file follows
 * `repository.explicit-add.test.ts` and mocks `@/data/db` to a sql.js-backed
 * Drizzle instance rather than the null/no-db stub `repository.test.ts` uses.
 *
 * The behaviour that matters most here is the tombstone policy on restore. A
 * restore that leaves a strong tombstone behind is not a restore: the next
 * contacts sync would fold the person straight back out of view. A restore that
 * clears a bare `name:` key someone ELSE still relies on is too greedy. Both
 * halves are covered.
 */

import { drizzle } from 'drizzle-orm/expo-sqlite';
import { eq, getTableColumns, getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';
import {
  countRemovedPeople,
  hideContactWithUndo,
  listRemovedPeople,
  restoreRemovedPerson,
  selectRestorableSuppressionKeys,
} from './repository';

// Live bindings so the mocked module hands out whichever database the current test
// built. `repository.ts` reads `db` at call time, so the getters resolve per call.
// `mock`-prefixed names are the ones jest allows inside a hoisted factory.
let mockClient: SqlJsClient | null = null;
let mockDrizzle: ReturnType<typeof drizzle> | null = null;
jest.mock('@/data/db', () => ({
  get db() {
    return mockDrizzle;
  },
  get expoDb() {
    return mockClient;
  },
  get hasDatabase() {
    return !!mockDrizzle;
  },
}));

// Photo persistence is native file I/O with its own tests; nothing here carries a
// photo, so stub the module to keep expo-file-system out of the Node env.
jest.mock('@/lib/avatar-storage', () => ({
  isEphemeralContactPhotoUri: () => false,
  isRemoteContactPhotoUri: () => false,
  parseDataImageUri: () => null,
  persistContactPhoto: async () => undefined,
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

let SQL: SqlJsStatic;

beforeAll(async () => {
  SQL = await initSqlJs();
});

const NOW = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

/**
 * `DDL` is the ORIGINAL schema; every column added since arrives through
 * `createSchema`'s `ensureColumn` migrations, which live in `@/data/db` — the very
 * module this file has to mock. So bring the fresh database up to the CURRENT
 * schema by diffing the Drizzle table definitions against what DDL created.
 */
function migrateToCurrentSchema(client: SqlJsClient): void {
  for (const table of Object.values(schema)) {
    if (!is(table, SQLiteTable)) continue;
    const name = getTableName(table);
    const existing = new Set(
      client.getAllSync<{ name: string }>(`PRAGMA table_info(${name})`).map((c) => c.name),
    );
    for (const column of Object.values(getTableColumns(table))) {
      if (existing.has(column.name)) continue;
      const literal = typeof column.default === 'string' ? `'${column.default}'` : column.default;
      const constraint = column.hasDefault ? ` NOT NULL DEFAULT ${literal}` : '';
      client.execSync(
        `ALTER TABLE ${name} ADD COLUMN ${column.name} ${column.getSQLType()}${
          column.notNull ? constraint : ''
        }`,
      );
    }
  }
}

type PersonSeed = {
  id: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  hidden?: 0 | 1;
  hiddenAt?: number | null;
  circle?: string;
  contactNote?: string | null;
  birthdayMonth?: number | null;
  birthdayDay?: number | null;
  contactAnchorReal?: 0 | 1;
  lastContactAt?: number;
};

function seedPerson(seed: PersonSeed): void {
  mockDrizzle!
    .insert(schema.people)
    .values({
      id: seed.id,
      name: seed.name,
      initials: 'XX',
      circle: (seed.circle ?? 'friends') as never,
      cadence: 'Weekly',
      phone: seed.phone ?? null,
      email: seed.email ?? null,
      hidden: seed.hidden ?? 0,
      hiddenAt: seed.hiddenAt ?? null,
      contactNote: seed.contactNote ?? null,
      birthdayMonth: seed.birthdayMonth ?? null,
      birthdayDay: seed.birthdayDay ?? null,
      contactAnchorReal: seed.contactAnchorReal ?? 0,
      lastContactAt: seed.lastContactAt ?? NOW,
      createdAt: NOW,
    })
    .run();
}

function seedSuppression(
  key: string,
  kind: 'phone' | 'email' | 'name',
  reason: 'delete' | 'merge' = 'delete',
): void {
  mockDrizzle!
    .insert(schema.suppressedIdentities)
    .values({ key, kind, createdAt: NOW, reason })
    .run();
}

function seedTouchpoint(id: string, personId: string): void {
  mockDrizzle!
    .insert(schema.touchpoints)
    .values({ id, personId, kind: 'Phone call', detail: '', occurredAt: NOW, source: 'manual' })
    .run();
}

const suppressedKeys = (): string[] =>
  mockDrizzle!
    .select({ key: schema.suppressedIdentities.key })
    .from(schema.suppressedIdentities)
    .all()
    .map((r) => r.key)
    .sort();

const personById = (id: string) =>
  mockDrizzle!.select().from(schema.people).where(eq(schema.people.id, id)).get();

beforeEach(() => {
  mockClient = createSqlJsClient(SQL, null);
  mockClient.execSync(DDL);
  migrateToCurrentSchema(mockClient);
  mockDrizzle = drizzle(mockClient as never, { schema });
});

afterEach(() => {
  jest.resetModules();
  mockClient = null;
  mockDrizzle = null;
});

describe('selectRestorableSuppressionKeys', () => {
  it('should always clear the strong keys the import re-hide sites consult', () => {
    const keys = selectRestorableSuppressionKeys(
      ['phone:6045551234', 'email:jane@example.com', 'namesrc:jane doe@instagram'],
      new Set<string>(),
    );

    expect(keys).toEqual([
      'phone:6045551234',
      'email:jane@example.com',
      'namesrc:jane doe@instagram',
    ]);
  });

  it('should clear a strong key even when another hidden person shares it', () => {
    // The recycled-phone-number case: a tombstone written for one person caught
    // an unrelated later holder of the number. Restoring that person has to lift
    // the block, or the next import re-hides them. The original owner's row keeps
    // `hidden = 1` regardless — clearing a tombstone un-hides nobody.
    const keys = selectRestorableSuppressionKeys(
      ['phone:6045551234'],
      new Set(['phone:6045551234']),
    );

    expect(keys).toEqual(['phone:6045551234']);
  });

  it('should clear a bare name key when nobody else hidden claims it', () => {
    const keys = selectRestorableSuppressionKeys(['name:jane doe'], new Set(['name:ron lake']));

    expect(keys).toEqual(['name:jane doe']);
  });

  it('should keep a bare name key another hidden person still relies on', () => {
    // Names aren't unique. The device-sync merge re-hides on a bare name match,
    // so dropping this key would un-suppress a DIFFERENT same-name person the
    // user also deleted.
    const keys = selectRestorableSuppressionKeys(['name:jane doe'], new Set(['name:jane doe']));

    expect(keys).toEqual([]);
  });
});

describe('listRemovedPeople', () => {
  it('should return only the soft-deleted people', async () => {
    seedPerson({ id: 'kept', name: 'Visible Person', hidden: 0 });
    seedPerson({ id: 'gone', name: 'Removed Person', hidden: 1, hiddenAt: NOW });

    const removed = await listRemovedPeople();

    expect(removed.map((p) => p.id)).toEqual(['gone']);
  });

  it('should report the history a restore would bring back', async () => {
    seedPerson({
      id: 'p1',
      name: 'Jane Doe',
      hidden: 1,
      hiddenAt: NOW,
      circle: 'close',
      contactNote: 'met at the conference',
      birthdayMonth: 3,
      birthdayDay: 14,
    });
    seedTouchpoint('t1', 'p1');
    seedTouchpoint('t2', 'p1');

    const [person] = await listRemovedPeople();

    expect(person.touchpointCount).toBe(2);
    expect(person.hasNote).toBe(true);
    expect(person.hasBirthday).toBe(true);
    expect(person.circle).toBe('close');
  });

  it('should not present a placeholder import stamp as a real contact date', async () => {
    seedPerson({ id: 'p1', name: 'Jane Doe', hidden: 1, contactAnchorReal: 0, lastContactAt: NOW });
    seedPerson({
      id: 'p2',
      name: 'Ron Lake',
      hidden: 1,
      contactAnchorReal: 1,
      lastContactAt: NOW,
    });

    const removed = await listRemovedPeople();
    const placeholder = removed.find((p) => p.id === 'p1');
    const real = removed.find((p) => p.id === 'p2');

    expect(placeholder?.lastContactAt).toBeNull();
    expect(real?.lastContactAt).toBe(NOW);
  });

  it('should order most-recently-removed first, with undated legacy rows last', async () => {
    seedPerson({ id: 'old', name: 'Old Removal', hidden: 1, hiddenAt: NOW - 10 * DAY });
    seedPerson({ id: 'legacy', name: 'Legacy Removal', hidden: 1, hiddenAt: null });
    seedPerson({ id: 'recent', name: 'Recent Removal', hidden: 1, hiddenAt: NOW });

    const removed = await listRemovedPeople();

    expect(removed.map((p) => p.id)).toEqual(['recent', 'old', 'legacy']);
  });

  it('should name which identities are blocking a re-import', async () => {
    seedPerson({
      id: 'p1',
      name: 'Jane Doe',
      phone: '+16045551234',
      email: 'jane@example.com',
      hidden: 1,
      hiddenAt: NOW,
    });
    seedSuppression('phone:6045551234', 'phone');

    const [person] = await listRemovedPeople();

    expect(person.blockedBy).toEqual(['phone']);
  });

  it('should count the removed people without loading them', async () => {
    seedPerson({ id: 'kept', name: 'Visible Person', hidden: 0 });
    seedPerson({ id: 'a', name: 'Removed A', hidden: 1 });
    seedPerson({ id: 'b', name: 'Removed B', hidden: 1 });

    const total = await countRemovedPeople();

    expect(total).toBe(2);
  });

  it('should exclude a person hidden ONLY because they were merged away', async () => {
    // A merge hard-deletes the absorbed person but leaves a `reason: 'merge'`
    // tombstone; a later re-import/sync can re-create + re-hide them by that key.
    // They weren't deleted by the user, so Recently deleted must not list them.
    seedPerson({
      id: 'absorbed',
      name: 'Jane Doe',
      phone: '+16045551234',
      email: 'jane@example.com',
      hidden: 1,
      hiddenAt: NOW,
    });
    seedSuppression('phone:6045551234', 'phone', 'merge');
    seedSuppression('email:jane@example.com', 'email', 'merge');

    const removed = await listRemovedPeople();

    expect(removed.map((p) => p.id)).toEqual([]);
  });

  it('should still list a genuinely user-deleted person (delete-reason tombstone)', async () => {
    seedPerson({
      id: 'deleted',
      name: 'Ron Lake',
      phone: '+16049990000',
      hidden: 1,
      hiddenAt: NOW,
    });
    seedSuppression('phone:6049990000', 'phone', 'delete');

    const removed = await listRemovedPeople();

    expect(removed.map((p) => p.id)).toEqual(['deleted']);
  });

  it('should list a hidden person with a MIX of merge and delete tombstones', async () => {
    // Any delete-origin tombstone means the user did remove this identity, so the
    // row stays listed even if some of its keys were only ever merge-suppressed.
    seedPerson({
      id: 'mixed',
      name: 'Jane Doe',
      phone: '+16045551234',
      email: 'jane@example.com',
      hidden: 1,
      hiddenAt: NOW,
    });
    seedSuppression('phone:6045551234', 'phone', 'merge');
    seedSuppression('email:jane@example.com', 'email', 'delete');

    const [person] = await listRemovedPeople();

    expect(person?.id).toBe('mixed');
    expect(person?.blockedBy.sort()).toEqual(['email', 'phone']);
  });

  it('should keep listing a hidden person that has NO tombstone at all', async () => {
    // A soft delete of someone with no re-importable identity keys writes no
    // tombstone; with nothing marked 'merge', they must remain restorable.
    seedPerson({ id: 'noname-keys', name: 'Legacy Removal', hidden: 1, hiddenAt: NOW });

    const removed = await listRemovedPeople();

    expect(removed.map((p) => p.id)).toEqual(['noname-keys']);
  });
});

describe('restoreRemovedPerson', () => {
  it('should un-hide the person and reconnect their surviving history', async () => {
    seedPerson({ id: 'p1', name: 'Jane Doe', hidden: 1, hiddenAt: NOW, circle: 'close' });
    seedTouchpoint('t1', 'p1');

    const done = await restoreRemovedPerson('p1');
    const restored = personById('p1');
    const history = mockDrizzle!
      .select()
      .from(schema.touchpoints)
      .where(eq(schema.touchpoints.personId, 'p1'))
      .all();

    expect(done).toBe(true);
    expect(restored?.hidden).toBe(0);
    // Deletion was a soft delete, so the circle and touchpoints were never lost.
    expect(restored?.circle).toBe('close');
    expect(history).toHaveLength(1);
  });

  it('should clear the hidden stamp so a later re-delete records a fresh one', async () => {
    seedPerson({ id: 'p1', name: 'Jane Doe', hidden: 1, hiddenAt: NOW - 10 * DAY });

    await restoreRemovedPerson('p1');
    const restored = personById('p1');

    expect(restored?.hiddenAt).toBeNull();
  });

  it('should clear the tombstones that would let the next import re-hide them', async () => {
    seedPerson({
      id: 'p1',
      name: 'Jane Doe',
      phone: '+16045551234',
      email: 'jane@example.com',
      hidden: 1,
    });
    seedSuppression('phone:6045551234', 'phone');
    seedSuppression('email:jane@example.com', 'email');

    await restoreRemovedPerson('p1');

    const remaining = suppressedKeys();

    expect(remaining).toEqual([]);
  });

  it('should list a person deleted through the real hide path, then restore them', async () => {
    // End-to-end proof the merge filter never swallows a genuine deletion: the
    // real `hideContactWithUndo` writes `reason: 'delete'` tombstones, so the
    // person shows in Recently deleted and restores cleanly.
    seedPerson({ id: 'p1', name: 'Jane Doe', phone: '+16045551234', hidden: 0 });

    await hideContactWithUndo('p1');
    const listed = await listRemovedPeople();

    expect(listed.map((p) => p.id)).toEqual(['p1']);

    const done = await restoreRemovedPerson('p1');

    expect(done).toBe(true);
    expect(personById('p1')?.hidden).toBe(0);
    expect(await listRemovedPeople()).toEqual([]);
  });

  it('should end a real hide-then-restore round trip with nothing suppressed', async () => {
    seedPerson({ id: 'p1', name: 'Jane Doe', phone: '+16045551234', hidden: 0 });

    await hideContactWithUndo('p1');
    const afterHide = suppressedKeys();

    await restoreRemovedPerson('p1');
    const afterRestore = suppressedKeys();
    const restored = personById('p1');

    expect(afterHide).toEqual(['name:jane doe', 'phone:6045551234']);
    expect(afterRestore).toEqual([]);
    expect(restored?.hidden).toBe(0);
  });

  it('should keep a bare name tombstone another still-hidden person shares', async () => {
    seedPerson({ id: 'p1', name: 'Jane Doe', phone: '+16045551234', hidden: 1 });
    seedPerson({ id: 'p2', name: 'Jane Doe', phone: '+16049990000', hidden: 1 });
    seedSuppression('name:jane doe', 'name');
    seedSuppression('phone:6045551234', 'phone');

    await restoreRemovedPerson('p1');

    const remaining = suppressedKeys();

    expect(remaining).toEqual(['name:jane doe']);
  });

  it('should leave every OTHER person and tombstone untouched', async () => {
    seedPerson({ id: 'p1', name: 'Jane Doe', phone: '+16045551234', hidden: 1 });
    seedPerson({ id: 'p2', name: 'Ron Lake', phone: '+16049990000', hidden: 1 });
    seedSuppression('phone:6045551234', 'phone');
    seedSuppression('phone:6049990000', 'phone');

    await restoreRemovedPerson('p1');

    const stillHidden = personById('p2');
    const remaining = suppressedKeys();

    expect(stillHidden?.hidden).toBe(1);
    expect(remaining).toEqual(['phone:6049990000']);
  });

  it('should free a recycled phone number so the wrongly-caught person stays back', async () => {
    // The reported bug: deleting one holder of a number tombstoned it, and an
    // unrelated later holder of the same number was auto-hidden on import.
    // Restoring the wrongly-caught person must lift the block, or the next sync
    // hides them again — while the person the user actually deleted stays gone.
    seedPerson({ id: 'old-owner', name: 'Old Owner', phone: '+16045551234', hidden: 1 });
    seedPerson({ id: 'new-owner', name: 'New Owner', phone: '+16045551234', hidden: 1 });
    seedSuppression('phone:6045551234', 'phone');

    await restoreRemovedPerson('new-owner');

    const rescued = personById('new-owner');
    const stillGone = personById('old-owner');
    const remaining = suppressedKeys();

    expect(rescued?.hidden).toBe(0);
    expect(stillGone?.hidden).toBe(1);
    expect(remaining).toEqual([]);
  });

  it('should report failure for someone who is not hidden', async () => {
    seedPerson({ id: 'p1', name: 'Visible Person', hidden: 0 });

    const done = await restoreRemovedPerson('p1');

    expect(done).toBe(false);
  });

  it('should report failure for an unknown id', async () => {
    const done = await restoreRemovedPerson('nobody');

    expect(done).toBe(false);
  });
});
