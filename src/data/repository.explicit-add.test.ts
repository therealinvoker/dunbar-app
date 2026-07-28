/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * The suppression/tombstone slice of `repository.ts`, against a REAL SQLite.
 *
 * A separate file from `repository.test.ts` on purpose: that file stubs
 * `@/data/db` to the null/no-db shape so its pure helpers can be imported, which
 * makes it structurally unable to exercise anything that reads or writes rows.
 * Clearing a tombstone and un-hiding a soft-deleted person IS database behaviour,
 * so this file mocks `@/data/db` to a real sql.js-backed Drizzle instance (the
 * same adapter the desktop shell runs, proven in `sqljs-driver.test.ts`) and runs
 * in a Node env so sql.js can load its engine from disk.
 *
 * The two behaviours under test are complements, and both matter:
 *   - an EXPLICIT add (contact picker / manual form / shared card) beats a
 *     deletion tombstone and restores the person's surviving history, and
 *   - an AUTOMATED bulk import still honours the tombstone, unchanged.
 */

import { drizzle } from 'drizzle-orm/expo-sqlite';
import { eq, getTableColumns, getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';
import {
  bulkAddPeople,
  clearSuppressionForExplicitAdd,
  createOrRestoreManualPerson,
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

// Photo persistence is native file I/O with its own tests; the entries below carry
// no photo, so stub the module to keep expo-file-system out of the Node env.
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

/**
 * `DDL` is the ORIGINAL schema; every column added since arrives through
 * `createSchema`'s `ensureColumn` migrations, which live in `@/data/db` — the very
 * module this file has to mock. So bring the fresh database up to the CURRENT
 * schema by diffing the Drizzle table definitions against what DDL created. Doing
 * it from the definitions (rather than a hand-copied ALTER list) means this
 * fixture can't drift as new columns land. SQLite requires a DEFAULT on a NOT NULL
 * column added to an existing table, so `NOT NULL` is only emitted with one.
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
  circle?: string;
};

/** Insert a person with just the columns these tests care about. */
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
      lastContactAt: NOW,
      createdAt: NOW,
    })
    .run();
}

/** Record a deletion tombstone the way `hideContactWithUndo` would. */
function seedSuppression(key: string, kind: 'phone' | 'email' | 'name'): void {
  mockDrizzle!.insert(schema.suppressedIdentities).values({ key, kind, createdAt: NOW }).run();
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
    .map((r) => r.key);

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

describe('clearSuppressionForExplicitAdd', () => {
  it('should clear the phone tombstone that would otherwise re-hide the add', async () => {
    seedSuppression('phone:6045551234', 'phone');

    const outcome = await clearSuppressionForExplicitAdd({
      name: 'Ron Lake',
      phone: '+16045551234',
    });

    expect(outcome.clearedKeys).toEqual(['phone:6045551234']);
    expect(suppressedKeys()).toEqual([]);
  });

  it('should un-hide the soft-deleted person so their surviving history comes back', async () => {
    seedPerson({ id: 'p1', name: 'Ron Lake', phone: '+16045551234', hidden: 1, circle: 'close' });
    seedTouchpoint('t1', 'p1');
    seedSuppression('phone:6045551234', 'phone');

    const outcome = await clearSuppressionForExplicitAdd({
      name: 'Ron Lake',
      phone: '+16045551234',
    });
    const restored = personById('p1');
    const history = mockDrizzle!
      .select()
      .from(schema.touchpoints)
      .where(eq(schema.touchpoints.personId, 'p1'))
      .all();

    expect(outcome.restoredPersonId).toBe('p1');
    expect(outcome.restoredName).toBe('Ron Lake');
    expect(restored?.hidden).toBe(0);
    // Deletion is a soft delete, so the circle and the touchpoints were never lost.
    expect(restored?.circle).toBe('close');
    expect(history).toHaveLength(1);
  });

  it('should match a tombstone regardless of how the phone is formatted', async () => {
    seedPerson({ id: 'p1', name: 'Ron Lake', phone: '+16045551234', hidden: 1 });
    seedSuppression('phone:6045551234', 'phone');

    // Typed straight off a contact card — local formatting, no country code.
    const outcome = await clearSuppressionForExplicitAdd({
      name: 'Ron Lake',
      phone: '(604) 555-1234',
    });

    expect(outcome.clearedKeys).toEqual(['phone:6045551234']);
    expect(outcome.restoredPersonId).toBe('p1');
  });

  it('should restore on an email match', async () => {
    seedPerson({ id: 'p1', name: 'Jane Doe', email: 'jane@example.com', hidden: 1 });
    seedSuppression('email:jane@example.com', 'email');

    const outcome = await clearSuppressionForExplicitAdd({
      name: 'Jane Doe',
      email: 'JANE@example.com',
    });

    expect(outcome.clearedKeys).toEqual(['email:jane@example.com']);
    expect(outcome.restoredPersonId).toBe('p1');
  });

  it('should leave a bare name tombstone alone and restore nobody on a name-only add', async () => {
    seedPerson({ id: 'p1', name: 'Jane Doe', hidden: 1 });
    seedSuppression('name:jane doe', 'name');

    const outcome = await clearSuppressionForExplicitAdd({ name: 'Jane Doe' });
    const untouched = personById('p1');

    // Names aren't unique — resurrecting a stranger is worse than a duplicate.
    expect(outcome.clearedKeys).toEqual([]);
    expect(outcome.restoredPersonId).toBeUndefined();
    expect(untouched?.hidden).toBe(1);
    expect(suppressedKeys()).toEqual(['name:jane doe']);
  });

  it('should not restore a hidden person who only shares the name', async () => {
    seedPerson({ id: 'other', name: 'Jane Doe', phone: '+16049990000', hidden: 1 });

    const outcome = await clearSuppressionForExplicitAdd({
      name: 'Jane Doe',
      phone: '+16045551234',
    });
    const stillHidden = personById('other');

    expect(outcome.restoredPersonId).toBeUndefined();
    expect(stillHidden?.hidden).toBe(1);
  });

  it('should leave every OTHER tombstone in place', async () => {
    seedSuppression('phone:6045551234', 'phone');
    seedSuppression('phone:6047778888', 'phone');
    seedSuppression('email:someone@else.com', 'email');

    const outcome = await clearSuppressionForExplicitAdd({ phone: '+16045551234' });
    const remaining = suppressedKeys().sort();

    expect(outcome.clearedKeys).toEqual(['phone:6045551234']);
    expect(remaining).toEqual(['email:someone@else.com', 'phone:6047778888']);
  });

  it('should be a no-op when there is no tombstone and nobody hidden', async () => {
    seedPerson({ id: 'p1', name: 'Visible Person', phone: '+16045551234', hidden: 0 });

    const outcome = await clearSuppressionForExplicitAdd({ phone: '+16045551234' });
    const untouched = personById('p1');

    expect(outcome).toEqual({ clearedKeys: [] });
    expect(untouched?.hidden).toBe(0);
  });
});

describe('createOrRestoreManualPerson', () => {
  it('should restore the deleted person instead of inserting a duplicate', async () => {
    seedPerson({ id: 'p1', name: 'Ron Lake', phone: '+16045551234', hidden: 1, circle: 'close' });
    seedTouchpoint('t1', 'p1');
    seedSuppression('phone:6045551234', 'phone');

    const result = await createOrRestoreManualPerson({ name: 'Ron Lake', phone: '6045551234' });
    const people = mockDrizzle!.select().from(schema.people).all();

    expect(result.id).toBe('p1');
    expect(result.restoredName).toBe('Ron Lake');
    expect(people).toHaveLength(1);
    expect(people[0].hidden).toBe(0);
  });

  it('should apply an explicitly chosen ring to the restored person', async () => {
    seedPerson({ id: 'p1', name: 'Ron Lake', phone: '+16045551234', hidden: 1, circle: 'network' });

    const result = await createOrRestoreManualPerson({
      name: 'Ron Lake',
      phone: '6045551234',
      circle: 'inner' as never,
    });
    const restored = personById('p1');

    expect(result.id).toBe('p1');
    expect(restored?.circle).toBe('inner');
    expect(restored?.circleLocked).toBe(1);
  });

  it('should insert a brand-new person when nobody matches', async () => {

    const result = await createOrRestoreManualPerson({ name: 'Brand New', phone: '6045550000' });
    const people = mockDrizzle!.select().from(schema.people).all();

    expect(result.restoredName).toBeUndefined();
    expect(people).toHaveLength(1);
    expect(people[0].name).toBe('Brand New');
    expect(people[0].source).toBe('manual');
  });
});

describe('bulkAddPeople (automated import still respects tombstones)', () => {
  it('should re-hide a re-imported person whose identity was suppressed', async () => {
    seedSuppression('phone:6045551234', 'phone');

    const added = await bulkAddPeople([
      { id: 'contact_1', name: 'Ron Lake', phone: '+16045551234' },
    ]);
    const inserted = personById('contact_1');

    // The whole point of the mechanism: an automated import must not resurrect
    // someone the user deleted.
    expect(added).toBe(1);
    expect(inserted?.hidden).toBe(1);
    expect(suppressedKeys()).toEqual(['phone:6045551234']);
  });

  it('should import a person with no tombstone as visible', async () => {

    const added = await bulkAddPeople([
      { id: 'contact_2', name: 'Fresh Face', phone: '+16045559999' },
    ]);
    const inserted = personById('contact_2');

    expect(added).toBe(1);
    expect(inserted?.hidden).toBe(0);
  });

  it('should leave the person VISIBLE once an explicit add cleared the tombstone', async () => {
    seedSuppression('phone:6045551234', 'phone');

    // Exactly the order `importPickedContact` uses: clear, then create.
    await clearSuppressionForExplicitAdd({ name: 'Ron Lake', phone: '+16045551234' });
    const added = await bulkAddPeople([
      { id: 'contact_1', name: 'Ron Lake', phone: '+16045551234' },
    ]);
    const inserted = personById('contact_1');

    expect(added).toBe(1);
    expect(inserted?.hidden).toBe(0);
  });
});
