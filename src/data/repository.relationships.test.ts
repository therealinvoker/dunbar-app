/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * The relationships (family) slice of `repository.ts`, against a REAL SQLite.
 *
 * Like `repository.explicit-add.test.ts`, this mocks `@/data/db` to a live sql.js-backed
 * Drizzle instance (the same adapter the desktop shell runs) and runs in a Node env so
 * sql.js can load its engine from disk — because adding/reading/deleting relationship rows
 * IS database behaviour that the null-db stub in `repository.test.ts` can't exercise.
 */

import { drizzle } from 'drizzle-orm/expo-sqlite';
import { eq, getTableColumns, getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';
import {
  addRelationship,
  addRelationships,
  deleteRelationship,
  getRelationships,
  linkedRelationshipExists,
  linkedRelationshipId,
  linkRelationship,
  markInfoFieldsUpdated,
  normalizeRelationshipName,
  relationshipId,
  setRelationshipBirthday,
  updateRelationshipType,
} from './repository';
import { isRecentlyUpdated, isRecentlyUpdatedForBadge } from '@/lib/new-and-updated';

// Live bindings so the mocked module hands out whichever database the current test built.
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

// Photo persistence is native file I/O with its own tests; stub it so expo-file-system stays out
// of the Node env (mirrors repository.explicit-add.test.ts).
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
 * `DDL` is the ORIGINAL schema; columns added since arrive through `createSchema`'s `ensureColumn`
 * migrations, which live in the `@/data/db` module this file has to mock. Bring the fresh database
 * up to the CURRENT schema by diffing the Drizzle table definitions against what DDL created (same
 * approach as repository.explicit-add.test.ts), so the fixture can't drift as new columns land.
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

/** Insert a minimal person row so relationships have a real owner. */
function seedPerson(id: string, name = 'Owner'): void {
  mockDrizzle!
    .insert(schema.people)
    .values({
      id,
      name,
      initials: name.slice(0, 2).toUpperCase(),
      circle: 'friends' as never,
      cadence: 'Weekly',
      lastContactAt: NOW,
      createdAt: NOW,
    })
    .run();
}

const rowsFor = (personId: string) =>
  mockDrizzle!.select().from(schema.relationships).where(eq(schema.relationships.personId, personId)).all();

/** The stored birthday columns on a person row, for asserting linked-birthday writes. */
const personBirthday = (id: string) =>
  mockDrizzle!
    .select({
      month: schema.people.birthdayMonth,
      day: schema.people.birthdayDay,
      year: schema.people.birthdayYear,
    })
    .from(schema.people)
    .where(eq(schema.people.id, id))
    .get();

beforeEach(() => {
  mockClient = createSqlJsClient(SQL, null);
  mockClient.execSync(DDL);
  migrateToCurrentSchema(mockClient);
  mockDrizzle = drizzle(mockClient as never, { schema });
  seedPerson('p1');
});

afterEach(() => {
  jest.resetModules();
  mockClient = null;
  mockDrizzle = null;
});

describe('relationshipId / normalizeRelationshipName', () => {
  it('should build a deterministic id from person, normalized name, and relationship', () => {
    const id = relationshipId('p1', 'jamie doe', 'wife');

    expect(id).toBe('rel_p1_jamie doe_wife');
  });

  it('should lowercase, trim, and collapse whitespace when normalizing a name', () => {
    const normalized = normalizeRelationshipName('  Jamie   Doe  ');

    expect(normalized).toBe('jamie doe');
  });
});

describe('addRelationship / getRelationships', () => {
  it('should add a relationship and read it back', async () => {
    const added = await addRelationship('p1', { name: 'Jamie Doe', relationship: 'wife' });
    const rows = await getRelationships('p1');

    expect(added?.id).toBe('rel_p1_jamie doe_wife');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Jamie Doe', relationship: 'wife', source: 'assistant' });
  });

  it('should store an optional birthday on the row', async () => {
    await addRelationship('p1', {
      name: 'Mom',
      relationship: 'mother',
      birthday: { month: 6, day: 2, year: 1960 },
    });
    const [row] = await getRelationships('p1');

    expect(row).toMatchObject({ birthdayMonth: 6, birthdayDay: 2, birthdayYear: 1960 });
  });

  it('should skip an identical (name, relationship) fill-empty-only, never duplicating', async () => {
    const first = await addRelationship('p1', { name: 'Sam', relationship: 'son' });
    // Case/whitespace differences must still resolve to the same deterministic id.
    const second = await addRelationship('p1', { name: '  sam  ', relationship: 'SON' });
    const rows = await rowsFor('p1');

    expect(first).not.toBeNull();
    expect(second).toBeNull();
    expect(rows).toHaveLength(1);
  });

  it('should overwrite the birthday on an existing row when fillEmptyOnly is false', async () => {
    await addRelationship('p1', { name: 'Dad', relationship: 'father' });
    const updated = await addRelationship(
      'p1',
      { name: 'Dad', relationship: 'father', birthday: { month: 3, day: 14, year: 1958 } },
      { fillEmptyOnly: false },
    );
    const rows = await rowsFor('p1');

    expect(rows).toHaveLength(1);
    expect(updated).toMatchObject({ birthdayMonth: 3, birthdayDay: 14, birthdayYear: 1958 });
    expect(rows[0]).toMatchObject({ birthdayMonth: 3, birthdayDay: 14 });
  });

  it('should ignore a blank name or relationship', async () => {
    const blankName = await addRelationship('p1', { name: '   ', relationship: 'wife' });
    const blankRel = await addRelationship('p1', { name: 'Jamie', relationship: '  ' });
    const rows = await rowsFor('p1');

    expect(blankName).toBeNull();
    expect(blankRel).toBeNull();
    expect(rows).toHaveLength(0);
  });

  it('should refuse a person that does not exist, never writing an orphan row', async () => {
    // 'you' is the synthetic self/"You" card's reserved id — a display id with no `people` row behind
    // it. A relationship is only ever read back through its owner's card, so a row anchored here is
    // written, reported as a success, and invisible forever.
    const synthetic = await addRelationship('you', { name: 'Ellie', relationship: 'daughter' });
    const missing = await addRelationship('ghost', { name: 'Nina', relationship: 'wife' });
    const all = mockDrizzle!.select().from(schema.relationships).all();

    expect(synthetic).toBeNull();
    expect(missing).toBeNull();
    expect(all).toHaveLength(0);
  });
});

describe('addRelationships (bulk)', () => {
  it('should add each new item and return ONLY the rows written', async () => {
    const added = await addRelationships('p1', [
      { name: 'Jamie', relationship: 'wife' },
      { name: 'Sam', relationship: 'son' },
    ]);
    const rows = await rowsFor('p1');

    expect(added).toHaveLength(2);
    expect(rows).toHaveLength(2);
  });

  it('should dedupe duplicates within a single bulk call', async () => {
    const added = await addRelationships('p1', [
      { name: 'Alex', relationship: 'daughter' },
      { name: 'Alex', relationship: 'daughter' },
    ]);
    const rows = await rowsFor('p1');

    expect(added).toHaveLength(1);
    expect(rows).toHaveLength(1);
  });
});

describe('deleteRelationship', () => {
  it('should remove a single relationship by id', async () => {
    const added = await addRelationship('p1', { name: 'Jamie', relationship: 'wife' });
    await deleteRelationship(added!.id);
    const rows = await rowsFor('p1');

    expect(rows).toHaveLength(0);
  });
});

describe('linkRelationship (forward + reverse)', () => {
  beforeEach(() => {
    seedPerson('p2', 'Jamie');
  });

  it('should write a forward row on the owner and the reversed row on the linked person', async () => {
    const forward = await linkRelationship('p1', 'p2', 'Parent');
    const ownerRows = await rowsFor('p1');
    const linkedRows = await rowsFor('p2');

    // Forward: on p1's card, "Jamie is p1's Parent".
    expect(forward).toMatchObject({ personId: 'p1', relatedPersonId: 'p2', relationship: 'Parent', name: 'Jamie' });
    expect(ownerRows).toHaveLength(1);
    // Reverse: on p2's card, "Owner is p2's Child", pointing back at p1.
    expect(linkedRows).toHaveLength(1);
    expect(linkedRows[0]).toMatchObject({
      personId: 'p2',
      relatedPersonId: 'p1',
      relationship: 'Child',
      name: 'Owner',
    });
  });

  it('should use a pair-keyed deterministic id (not the free-text name)', async () => {
    await linkRelationship('p1', 'p2', 'Sibling');
    const [ownerRow] = await rowsFor('p1');

    expect(ownerRow.id).toBe(linkedRelationshipId('p1', 'p2', 'Sibling'));
  });

  it('should be idempotent — re-linking the same pair never duplicates', async () => {
    await linkRelationship('p1', 'p2', 'Parent');
    await linkRelationship('p1', 'p2', 'Parent');
    const ownerRows = await rowsFor('p1');
    const linkedRows = await rowsFor('p2');

    expect(ownerRows).toHaveLength(1);
    expect(linkedRows).toHaveLength(1);
  });

  it('should refuse a self-link and a link to a missing person', async () => {
    const self = await linkRelationship('p1', 'p1', 'Sibling');
    const missing = await linkRelationship('p1', 'ghost', 'Sibling');
    const rows = await rowsFor('p1');

    expect(self).toBeNull();
    expect(missing).toBeNull();
    expect(rows).toHaveLength(0);
  });

  // linkRelationship returns a row whether or not it wrote one, so a caller that must report
  // "added" vs "already linked" — the desktop write bridge, whose per-item outcome drives the
  // reviewer's toast — asks this first.
  it('should report whether a pair is already linked', async () => {
    expect(linkedRelationshipExists('p1', 'p2', 'Parent')).toBe(false);

    await linkRelationship('p1', 'p2', 'Parent');

    expect(linkedRelationshipExists('p1', 'p2', 'Parent')).toBe(true);
    // Keyed on the relationship, exactly as the written id is.
    expect(linkedRelationshipExists('p1', 'p2', 'Sibling')).toBe(false);
    // And keyed on the DIRECTION: the reverse row is its own pair.
    expect(linkedRelationshipExists('p2', 'p1', 'Parent')).toBe(false);
    expect(linkedRelationshipExists('p2', 'p1', 'Child')).toBe(true);
  });

  it('should answer false for the inputs linkRelationship itself refuses', () => {
    expect(linkedRelationshipExists('p1', 'p1', 'Sibling')).toBe(false);
    expect(linkedRelationshipExists('p1', 'p2', '   ')).toBe(false);
    expect(linkedRelationshipExists('', 'p2', 'Parent')).toBe(false);
  });
});

describe('updateRelationshipType', () => {
  beforeEach(() => {
    seedPerson('p2', 'Jamie');
  });

  it('should rewrite BOTH sides of a linked pair when the label changes', async () => {
    const forward = await linkRelationship('p1', 'p2', 'Parent');
    await updateRelationshipType(forward!.id, 'Child');
    const [ownerRow] = await rowsFor('p1');
    const [linkedRow] = await rowsFor('p2');

    // Forward flips to Child; the reverse flips to its counterpart Parent.
    expect(ownerRow).toMatchObject({ relationship: 'Child', relatedPersonId: 'p2' });
    expect(ownerRow.id).toBe(linkedRelationshipId('p1', 'p2', 'Child'));
    expect(linkedRow).toMatchObject({ relationship: 'Parent', relatedPersonId: 'p1' });
  });

  it('should re-key an unlinked free-text row under the new relationship', async () => {
    const added = await addRelationship('p1', { name: 'Sam', relationship: 'Sibling' });
    await updateRelationshipType(added!.id, 'Cousin');
    const rows = await rowsFor('p1');

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Sam', relationship: 'Cousin', relatedPersonId: null });
    expect(rows[0].id).toBe(relationshipId('p1', 'sam', 'Cousin'));
  });
});

describe('deleteRelationship (linked pairs)', () => {
  beforeEach(() => {
    seedPerson('p2', 'Jamie');
  });

  it('should remove BOTH the forward and reverse rows when a linked row is deleted', async () => {
    const forward = await linkRelationship('p1', 'p2', 'Parent');
    await deleteRelationship(forward!.id);
    const ownerRows = await rowsFor('p1');
    const linkedRows = await rowsFor('p2');

    expect(ownerRows).toHaveLength(0);
    expect(linkedRows).toHaveLength(0);
  });
});

describe('setRelationshipBirthday', () => {
  beforeEach(() => {
    seedPerson('p2', 'Jamie');
  });

  it('should write a LINKED member\u2019s birthday onto the linked person (for reminders)', async () => {
    const forward = await linkRelationship('p1', 'p2', 'Parent');
    await setRelationshipBirthday(forward!.id, { month: 4, day: 12, year: 1970 });
    const [ownerRow] = await rowsFor('p1');
    const bday = personBirthday('p2');

    // Person carries the birthday; the relationship row itself stays birthday-less.
    expect(bday).toMatchObject({ month: 4, day: 12, year: 1970 });
    expect(ownerRow).toMatchObject({ birthdayMonth: null, birthdayDay: null });
  });

  it('should write an UNLINKED member\u2019s birthday onto the relationship row', async () => {
    const added = await addRelationship('p1', { name: 'Sam', relationship: 'Sibling' });
    await setRelationshipBirthday(added!.id, { month: 9, day: 1, year: null });
    const [row] = await rowsFor('p1');

    expect(row).toMatchObject({ birthdayMonth: 9, birthdayDay: 1, birthdayYear: null });
  });
});

/**
 * The "Updated" pill signal around relationships.
 *
 * The pill means "something other than you changed this person's information", and a discovered family
 * member qualifies. But `addRelationship` is shared: the SAME function backs the Assistant's discovered
 * relationships and the user typing one in on a friend's card. So the stamp cannot live inside it — it
 * lives at the desktop bridge, the only caller that is automated by construction (see
 * `desktop-write-bridge.ts`). These tests hold both halves of that split in place from the repository
 * side: the primitive stays silent, and the explicit marker does the announcing.
 */
describe('markInfoFieldsUpdated (the discovered-relationship stamp)', () => {
  const stampsFor = (id: string) =>
    mockDrizzle!
      .select({
        infoFieldsUpdatedAt: schema.people.infoFieldsUpdatedAt,
        infoUpdatedAt: schema.people.infoUpdatedAt,
        circle: schema.people.circle,
        enteredNewAt: schema.people.enteredNewAt,
      })
      .from(schema.people)
      .where(eq(schema.people.id, id))
      .get();

  it('should leave a MANUAL relationship add completely unstamped', async () => {
    // What `person/[id].tsx` and `profile.tsx` do: the user adds a family member themselves. They do
    // not need a badge telling them about a change they just made.
    const added = await addRelationship('p1', { name: 'Jamie', relationship: 'wife' });

    const stamps = stampsFor('p1');
    expect(added).not.toBeNull(); // the row really was written
    expect(stamps?.infoFieldsUpdatedAt).toBeNull(); // …and it is not announced
    expect(stamps?.infoUpdatedAt).toBeNull();
    expect(isRecentlyUpdatedForBadge(stamps?.infoFieldsUpdatedAt, Date.now())).toBe(false);
  });

  it('should leave a manual LINK unstamped too', async () => {
    seedPerson('p2', 'Jamie');

    await linkRelationship('p1', 'p2', 'Parent');

    expect(stampsFor('p1')?.infoFieldsUpdatedAt).toBeNull();
    expect(stampsFor('p2')?.infoFieldsUpdatedAt).toBeNull();
  });

  it('should light the pill AND surface the friend when called for a discovered write', async () => {
    await addRelationship('p1', { name: 'Jamie', relationship: 'wife' });
    const floor = Date.now();

    const marked = await markInfoFieldsUpdated('p1');

    const stamps = stampsFor('p1');
    expect(marked).toBe(true);
    expect(stamps?.infoFieldsUpdatedAt).toBeGreaterThanOrEqual(floor);
    expect(isRecentlyUpdatedForBadge(stamps?.infoFieldsUpdatedAt, Date.now())).toBe(true);
    // The user asked for BOTH: the pill and a New-and-Updated appearance.
    expect(stamps?.infoUpdatedAt).toBeGreaterThanOrEqual(floor);
    expect(isRecentlyUpdated(stamps?.infoUpdatedAt, Date.now())).toBe(true);
  });

  it('should keep an already-sorted contact in their home circle', async () => {
    await markInfoFieldsUpdated('p1');

    // Surfacing must never cost someone their placement.
    expect(stampsFor('p1')?.circle).toBe('friends');
  });

  it('should resurface an intake contact so the 7-day age-out keeps working', async () => {
    mockDrizzle!
      .update(schema.people)
      .set({ circle: 'new' as never, enteredNewAt: null })
      .where(eq(schema.people.id, 'p1'))
      .run();
    const floor = Date.now();

    await markInfoFieldsUpdated('p1');

    const stamps = stampsFor('p1');
    expect(stamps?.circle).toBe('new');
    expect(stamps?.enteredNewAt).toBeGreaterThanOrEqual(floor);
  });

  it('should no-op on an unknown person rather than inventing a row', async () => {
    const marked = await markInfoFieldsUpdated('ghost');

    expect(marked).toBe(false);
    expect(mockDrizzle!.select().from(schema.people).all()).toHaveLength(1);
  });

  it('should no-op on a blank id', async () => {
    expect(await markInfoFieldsUpdated('   ')).toBe(false);
    expect(stampsFor('p1')?.infoFieldsUpdatedAt).toBeNull();
  });

  it('should re-stamp on a later discovery, so a NEW find lights the pill again', async () => {
    await markInfoFieldsUpdated('p1', 1_000);
    const first = stampsFor('p1')?.infoFieldsUpdatedAt;

    await markInfoFieldsUpdated('p1', 2_000);

    expect(first).toBe(1_000);
    expect(stampsFor('p1')?.infoFieldsUpdatedAt).toBe(2_000);
  });
});
