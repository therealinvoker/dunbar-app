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
import { and, eq, getTableColumns, getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { type DbSnapshot, mergeDatabases } from '@/lib/db-merge';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';
import {
  bulkAddPeople,
  clearSuppressionForExplicitAdd,
  createOrRestoreManualPerson,
  ensureMessagesContact,
  findPersonIdByContact,
  recomputeAllScores,
  restoreRemovedPerson,
  setCircle,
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

/**
 * Everything "Sync devices" ships between machines, read straight out of the live
 * database. Taking it at two different moments lets a test model two devices that
 * diverged: snapshot once for the peer, mutate, snapshot again for this device.
 */
const snapshot = (): DbSnapshot => ({
  people: mockDrizzle!.select().from(schema.people).all(),
  suppressed: mockDrizzle!.select().from(schema.suppressedIdentities).all(),
  touchpoints: mockDrizzle!.select().from(schema.touchpoints).all(),
  circles: mockDrizzle!.select().from(schema.circles).all(),
  settings: mockDrizzle!.select().from(schema.settings).all(),
});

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

/**
 * The round trip a user actually performs, end to end: delete someone, change
 * their mind and add them back by name, then sync their two devices.
 *
 * Neither half was covered before — `clearSuppressionForExplicitAdd` was tested
 * against the database, and `mergeDatabases` against hand-built snapshots, but
 * nothing ran the real restore THROUGH a real merge. That seam is exactly where
 * this broke in production: the restore looked right on the device and was gone
 * again after the next "Sync devices".
 *
 * The peer here is modelled the only way it can honestly be modelled — as a
 * snapshot taken BEFORE the restore. That is precisely what the other device
 * holds: it saw the deletion, it has not seen the change of mind.
 */
describe('delete → explicit re-add → sync devices (round trip)', () => {
  /**
   * Put both devices in the post-deletion state and return the peer's snapshot,
   * frozen there. The caller then performs the re-add on this device.
   */
  function seedDeletedOnBothDevices(): DbSnapshot {
    seedPerson({ id: 'p1', name: 'Jane Doe', phone: '+16045551234', hidden: 1, circle: 'network' });
    seedTouchpoint('t1', 'p1');
    // Both keys a delete writes for someone with a phone.
    seedSuppression('phone:6045551234', 'phone');
    seedSuppression('name:jane doe', 'name');

    return snapshot();
  }

  it('should clear the bare name tombstone the sync merge re-hides on, not just the strong one', async () => {
    seedDeletedOnBothDevices();

    await clearSuppressionForExplicitAdd({ name: 'Jane Doe', phone: '+16045551234' });
    const remaining = suppressedKeys();

    // `importSuppressionKeys` ignores bare names, so clearing only those keys left
    // `name:jane doe` behind — invisible to every import path and fatal to the
    // sync merge, which re-hides on the full `identityKeys` set.
    expect(remaining).toEqual([]);
  });

  /**
   * The case that was a known failure until the merge learned to compare intent
   * by time. Clearing the local tombstones (above) is necessary but not
   * sufficient on its own: the peer still holds the row at `hidden = 1` and still
   * holds its own copies of the cleared keys, and a union merge hands both back.
   * What makes this pass is `restoredAt` — the restore is stamped, so it can
   * outrank both the stale flag and the resurrected tombstones.
   */
  it('should leave the re-added person VISIBLE after syncing with the device that still has them deleted', async () => {
    const remote = seedDeletedOnBothDevices();

    await clearSuppressionForExplicitAdd({ name: 'Jane Doe', phone: '+16045551234' });
    const local = snapshot();

    const { merged } = mergeDatabases(local, remote);
    const jane = merged.people.find((p) => p.name === 'Jane Doe');

    expect(jane?.hidden).toBe(0);
  });

  it('should keep the person visible when the same sync runs twice', async () => {
    const remote = seedDeletedOnBothDevices();

    await clearSuppressionForExplicitAdd({ name: 'Jane Doe', phone: '+16045551234' });
    const local = snapshot();

    // Re-merging a merged snapshot is what a second "Sync devices" does once both
    // sides hold the result. It must not flip back — the peer's tombstones are
    // still in the union, they are simply outranked.
    const first = mergeDatabases(local, remote).merged;
    const second = mergeDatabases(first, first).merged;
    const jane = second.people.find((p) => p.name === 'Jane Doe');

    expect(jane?.hidden).toBe(0);
  });

  it('should survive a sync when the restore came from Recently removed rather than a re-add', async () => {
    const remote = seedDeletedOnBothDevices();

    // The other route back from a deletion. Both share
    // `selectRestorableSuppressionKeys`, so both must be equally durable.
    await restoreRemovedPerson('p1');
    const local = snapshot();

    const { merged } = mergeDatabases(local, remote);
    const jane = merged.people.find((p) => p.name === 'Jane Doe');

    expect(jane?.hidden).toBe(0);
  });

  it('should still hide the person when the peer deleted them AFTER this device restored them', async () => {
    seedDeletedOnBothDevices();
    await clearSuppressionForExplicitAdd({ name: 'Jane Doe', phone: '+16045551234' });
    const local = snapshot();

    // The peer changed its mind later still: same person, deleted again at a
    // stamp NEWER than our restore. Later intent wins in BOTH directions — this
    // rule is "most recent wins", not "restore always wins".
    const restoredAt = local.people[0].restoredAt ?? 0;
    const remote: DbSnapshot = {
      ...local,
      people: [{ ...local.people[0], hidden: 1, hiddenAt: restoredAt + 60_000 }],
    };

    const { merged } = mergeDatabases(local, remote);
    const jane = merged.people.find((p) => p.name === 'Jane Doe');

    expect(jane?.hidden).toBe(1);
  });
});

describe('delete → re-add from the contact picker → file into a ring', () => {
  /**
   * The picker journey against a real database, in the order
   * `importPickedContact` runs it. Where the screen test proves the wiring, this
   * proves the OUTCOME: the ring actually persists on the person who came back,
   * with their history, rather than on a duplicate or nobody at all.
   */
  /**
   * The production shape: re-picking the SAME address-book card yields the same
   * `contact_<osId>` id, so `bulkAddPeople` recognises the row and skips it —
   * which is precisely why the operation wrote nothing at all. Nothing new is
   * inserted and nothing is folded, so the restore is the ONLY thing that makes
   * the person resolvable, and it is the only source of an id to file them under.
   */
  it('should land the chosen ring on the restored person, history intact', async () => {
    seedPerson({
      id: 'contact_OS-1',
      name: 'Paul Smith',
      phone: '+12502152668',
      email: 'paul@example.com',
      hidden: 1,
      circle: 'network',
    });
    seedTouchpoint('t1', 'contact_OS-1');
    seedSuppression('phone:2502152668', 'phone');
    seedSuppression('email:paul@example.com', 'email');

    const restored = await clearSuppressionForExplicitAdd({
      name: 'Paul Smith',
      phone: '+12502152668',
      email: 'paul@example.com',
    });
    await bulkAddPeople([
      { id: 'contact_OS-1', name: 'Paul Smith', phone: '+12502152668', email: 'paul@example.com' },
    ]);
    await recomputeAllScores();
    await setCircle(restored.restoredPersonId!, 'inner');

    const paul = personById('contact_OS-1');
    const people = mockDrizzle!.select().from(schema.people).all();
    const touchpoints = mockDrizzle!.select().from(schema.touchpoints).all();

    expect(restored.restoredPersonId).toBe('contact_OS-1');
    expect(paul?.hidden).toBe(0);
    expect(paul?.circle).toBe('inner');
    expect(people).toHaveLength(1);
    expect(touchpoints).toHaveLength(1);
  });

  /**
   * The other shape, and the reason the lookup still leads: when the re-add
   * arrives under a DIFFERENT id, `recomputeAllScores` folds the two rows
   * together and deletes one of them. Whichever row loses, the ring must land on
   * the survivor — an id resolved before the fold would point at a deleted row
   * and the write would silently go nowhere.
   */
  it('should land the chosen ring on the SURVIVOR when the identity merge folds the rows', async () => {
    seedPerson({
      id: 'p_old',
      name: 'Paul Smith',
      phone: '+12502152668',
      email: 'paul@example.com',
      hidden: 1,
      circle: 'network',
    });
    seedSuppression('phone:2502152668', 'phone');

    const restored = await clearSuppressionForExplicitAdd({
      name: 'Paul Smith',
      phone: '+12502152668',
      email: 'paul@example.com',
    });
    await bulkAddPeople([
      { id: 'contact_OS-9', name: 'Paul Smith', phone: '+12502152668', email: 'paul@example.com' },
    ]);
    await recomputeAllScores();

    const survivorId = await findPersonIdByContact({
      id: 'contact_OS-9',
      phone: '+12502152668',
      email: 'paul@example.com',
    });
    await setCircle((survivorId ?? restored.restoredPersonId)!, 'inner');

    const people = mockDrizzle!.select().from(schema.people).all();

    expect(people).toHaveLength(1);
    expect(people[0].hidden).toBe(0);
    expect(people[0].circle).toBe('inner');
  });

  it('should keep the ring after syncing with a device that still has them deleted', async () => {
    seedPerson({
      id: 'p1',
      name: 'Paul Smith',
      phone: '+12502152668',
      hidden: 1,
      circle: 'network',
    });
    seedSuppression('phone:2502152668', 'phone');
    const remote = snapshot();

    const restored = await clearSuppressionForExplicitAdd({
      name: 'Paul Smith',
      phone: '+12502152668',
    });
    await setCircle(restored.restoredPersonId!, 'inner');

    const { merged } = mergeDatabases(snapshot(), remote);
    const paul = merged.people.find((p) => p.id === 'p1');

    // Both halves of tonight's report, together: the person stays back AND the
    // ring the user picked for them stays applied.
    expect(paul?.hidden).toBe(0);
    expect(paul?.circle).toBe('inner');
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

describe('bulkAddPeople (strong-identity de-dupe of post-sync re-imports)', () => {
  const peopleCount = (): number =>
    mockDrizzle!.select().from(schema.people).all().length;

  it('should NOT re-insert a device contact whose identity already exists under a different id', async () => {
    // The post-sync shape: the surviving row lives under the PEER device's id.
    seedPerson({
      id: 'contact_OS-REMOTE',
      name: 'Paul Smith',
      phone: '+12502152668',
      email: 'paul@example.com',
    });

    // The daily re-sync re-imports the SAME device contact under this device's
    // (now-orphaned) local os id.
    const added = await bulkAddPeople([
      { id: 'contact_OS-LOCAL', name: 'Paul Smith', phone: '+12502152668', email: 'paul@example.com' },
    ]);

    // Matched to the survivor by phone/email: nothing added, no new row, so
    // `res.count === 0` and the "N new people" toast never fires.
    expect(added).toBe(0);
    expect(peopleCount()).toBe(1);
    expect(personById('contact_OS-LOCAL')).toBeUndefined();
  });

  it('should de-dupe on a phone-only identity match', async () => {
    seedPerson({ id: 'p_survivor', name: 'Paul Smith', phone: '+12502152668' });

    const added = await bulkAddPeople([
      // Locally formatted, no country code — same person via last-10-digit key.
      { id: 'contact_OS-LOCAL', name: 'Paul Smith', phone: '(250) 215-2668' },
    ]);

    expect(added).toBe(0);
    expect(peopleCount()).toBe(1);
  });

  it('should de-dupe on an email-only identity match regardless of case', async () => {
    seedPerson({ id: 'p_survivor', name: 'Jane Doe', email: 'jane@example.com' });

    const added = await bulkAddPeople([
      { id: 'contact_OS-LOCAL', name: 'Jane Doe', email: 'JANE@EXAMPLE.com' },
    ]);

    expect(added).toBe(0);
    expect(peopleCount()).toBe(1);
  });

  it('should still import a device contact with a brand-new identity', async () => {
    seedPerson({ id: 'p_existing', name: 'Paul Smith', phone: '+12502152668' });

    const added = await bulkAddPeople([
      { id: 'contact_OS-NEW', name: 'Fresh Face', phone: '+16045559999' },
    ]);

    expect(added).toBe(1);
    expect(peopleCount()).toBe(2);
    expect(personById('contact_OS-NEW')?.hidden).toBe(0);
  });

  it('should fall back to id-based insert for an entry with no phone and no email', async () => {
    // No strong key at all, so it cannot be resolved to anyone — genuinely new.
    seedPerson({ id: 'p_existing', name: 'Paul Smith', phone: '+12502152668' });

    const added = await bulkAddPeople([{ id: 'contact_OS-NAMEONLY', name: 'Nameless Nomad' }]);

    expect(added).toBe(1);
    expect(peopleCount()).toBe(2);
    expect(personById('contact_OS-NAMEONLY')).toBeDefined();
  });

  it('should resolve to a single survivor (not a duplicate) when several rows share the identity', async () => {
    // Two existing rows carry the same identity (e.g. mid-merge state). The
    // import must map onto ONE of them and never create a third row.
    seedPerson({ id: 'p_weak', name: 'Paul', phone: '+12502152668' });
    seedPerson({ id: 'p_strong', name: 'Paul Smith', phone: '+12502152668', email: 'paul@example.com' });

    const added = await bulkAddPeople([
      { id: 'contact_OS-LOCAL', name: 'Paul Smith', phone: '+12502152668', email: 'paul@example.com' },
    ]);

    expect(added).toBe(0);
    expect(peopleCount()).toBe(2);
    expect(personById('contact_OS-LOCAL')).toBeUndefined();
  });

  it('should mirror the full sync→re-import journey without recreating the folded row', async () => {
    // Model the two-device union: this device once had `contact_OS-LOCAL`, but a
    // sync merge folded the identity onto the peer's `contact_OS-REMOTE` and
    // deleted the local row. Re-importing the same device contact must not
    // resurrect it.
    seedPerson({
      id: 'contact_OS-REMOTE',
      name: 'Paul Smith',
      phone: '+12502152668',
      email: 'paul@example.com',
    });

    const first = await bulkAddPeople([
      { id: 'contact_OS-LOCAL', name: 'Paul Smith', phone: '+12502152668', email: 'paul@example.com' },
    ]);
    // A second re-sync (the daily cadence) must also stay a no-op.
    const second = await bulkAddPeople([
      { id: 'contact_OS-LOCAL', name: 'Paul Smith', phone: '+12502152668', email: 'paul@example.com' },
    ]);

    expect(first).toBe(0);
    expect(second).toBe(0);
    expect(peopleCount()).toBe(1);
  });
});

describe('bulkAddPeople (intake routing never re-files an already-sorted contact)', () => {
  const peopleCount = (): number => mockDrizzle!.select().from(schema.people).all().length;
  const contactsIdPoints = (personId: string) =>
    mockDrizzle!
      .select()
      .from(schema.contactPoints)
      .where(
        and(eq(schema.contactPoints.personId, personId), eq(schema.contactPoints.kind, 'contacts-id')),
      )
      .all();

  it('should NOT move a name-matched, real-circle person into intake, and should anchor the device id', async () => {
    // The reported bug's import-side shape: a contact long-lived in a REAL circle
    // (`network`) whose device twin arrives under a brand-new id with no shared
    // phone/email — only the same name. Routing it into intake must recognize the
    // existing person, leave their circle untouched, and anchor the new device id.
    seedPerson({ id: 'contact_MACOS', name: 'Derek Spalding', circle: 'network' });

    const added = await bulkAddPeople(
      [{ id: 'contact_IOS', name: 'Derek Spalding', contactsId: 'IOS-UUID' }],
      undefined,
      'new',
    );
    const derek = personById('contact_MACOS');
    const anchors = contactsIdPoints('contact_MACOS');

    expect(added).toBe(0);
    expect(peopleCount()).toBe(1);
    expect(personById('contact_IOS')).toBeUndefined();
    expect(derek?.circle).toBe('network');
    expect(anchors.map((a) => a.value)).toEqual(['IOS-UUID']);
  });

  it('should still file a GENUINELY-new device contact into intake', async () => {
    seedPerson({ id: 'contact_MACOS', name: 'Derek Spalding', circle: 'network' });

    const added = await bulkAddPeople(
      [{ id: 'contact_NEW', name: 'Fresh Face' }],
      undefined,
      'new',
    );
    const fresh = personById('contact_NEW');

    expect(added).toBe(1);
    expect(peopleCount()).toBe(2);
    expect(fresh?.circle).toBe('new');
  });

  it('should NOT anchor to a HIDDEN same-name person (a delete must not silently swallow the add)', async () => {
    // A hidden (deleted) same-name person must not block the intake add — otherwise a
    // deletion would silently absorb a genuinely-new contact. It still lands in intake.
    seedPerson({ id: 'contact_DEL', name: 'Derek Spalding', circle: 'network', hidden: 1 });

    const added = await bulkAddPeople(
      [{ id: 'contact_IOS', name: 'Derek Spalding' }],
      undefined,
      'new',
    );
    const inserted = personById('contact_IOS');

    expect(added).toBe(1);
    expect(inserted?.circle).toBe('new');
  });

  it('should NOT anchor on a lone first name (names are not unique enough to fold)', async () => {
    seedPerson({ id: 'contact_MACOS', name: 'Derek', circle: 'network' });

    const added = await bulkAddPeople(
      [{ id: 'contact_IOS', name: 'Derek' }],
      undefined,
      'new',
    );

    expect(added).toBe(1);
    expect(peopleCount()).toBe(2);
  });

  it('should keep an existing intake person in intake, not fold them into a real circle by name', async () => {
    // The guard only protects REAL-circle people. A same-name person ALREADY in intake is
    // not a "sorted" contact, so the new arrival is filed normally (no cross-fold).
    seedPerson({ id: 'contact_A', name: 'Derek Spalding', circle: 'new' });

    const added = await bulkAddPeople(
      [{ id: 'contact_B', name: 'Derek Spalding' }],
      undefined,
      'new',
    );

    expect(added).toBe(1);
    expect(personById('contact_A')?.circle).toBe('new');
  });
});

describe('ensureMessagesContact intake gating', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const messagesPerson = () =>
    mockDrizzle!
      .select()
      .from(schema.people)
      .all()
      .find((p) => p.source === 'messages');

  it('files a GENUINELY new handle (no history, not in Contacts) into the New circle', async () => {
    const now = Date.now();
    const id = await ensureMessagesContact({
      handle: '+14155550001',
      name: 'Nora New',
      lastMessageAt: now - 1000,
      firstMessageAt: now - 1000, // first message is right now ⇒ genuinely new
      inContacts: false,
    });
    expect(id).toBeTruthy();
    const p = messagesPerson();
    expect(p?.circle).toBe('new');
    expect(p?.enteredNewAt).toBeTruthy();
    // Anchored on the real last-message time, not a bogus "just imported" stamp.
    expect(p?.lastContactAt).toBe(now - 1000);
    expect(p?.contactAnchorReal).toBe(1);
  });

  it('files a handle with prior history (Diana Bolo) into Network, NOT New', async () => {
    const now = Date.now();
    const id = await ensureMessagesContact({
      handle: '+14154446806',
      name: 'Diana Bolo',
      lastMessageAt: now - 2 * DAY, // recently active…
      firstMessageAt: now - 400 * DAY, // …but the relationship is over a year old
      inContacts: false,
    });
    expect(id).toBeTruthy();
    const p = messagesPerson();
    expect(p?.circle).toBe('network');
    expect(p?.enteredNewAt ?? null).toBeNull();
    expect(p?.lastContactAt).toBe(now - 2 * DAY);
  });

  it('files an already-in-Contacts handle into Network even with no message history', async () => {
    const now = Date.now();
    await ensureMessagesContact({
      handle: '+14155550002',
      name: 'Carl Contact',
      lastMessageAt: now - 1000,
      firstMessageAt: now - 1000, // recent, so history alone would say "new"…
      inContacts: true, // …but they're already a saved contact
    });
    const p = messagesPerson();
    expect(p?.circle).toBe('network');
    expect(p?.enteredNewAt ?? null).toBeNull();
  });

  it('treats an unknown first-message date (older bridge) as possibly-new', async () => {
    const now = Date.now();
    await ensureMessagesContact({
      handle: '+14155550003',
      name: 'Omar Older',
      lastMessageAt: now - 1000,
      // firstMessageAt omitted (pre-first-seen desktop build), inContacts omitted
    });
    const p = messagesPerson();
    expect(p?.circle).toBe('new');
  });

  it('never creates a second card for a handle Dunbar already owns', async () => {
    seedPerson({
      id: 'contact_EXISTING',
      name: 'Rae Resident',
      phone: '+14155550009',
      circle: 'inner',
    });
    const id = await ensureMessagesContact({
      handle: '+14155550009',
      name: 'Rae Resident',
      lastMessageAt: Date.now(),
      firstMessageAt: Date.now(),
      inContacts: false,
    });
    // Dedupe returns the existing id and leaves their circle untouched — never yanked into New.
    expect(id).toBe('contact_EXISTING');
    expect(personById('contact_EXISTING')?.circle).toBe('inner');
    expect(messagesPerson()).toBeUndefined();
  });
});
