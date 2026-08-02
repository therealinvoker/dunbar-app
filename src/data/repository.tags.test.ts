/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * The tags slice of `repository.ts`, against a REAL SQLite.
 *
 * Mirrors `repository.relationships.test.ts`: mocks `@/data/db` to a live sql.js-backed
 * Drizzle instance (the same adapter the desktop shell runs) in a Node env so adding /
 * reading / removing `person_tags` rows — case-insensitive union + dedupe — is proven
 * end to end. The null-db stub in `repository.test.ts` can only exercise the pure helpers.
 */

import { drizzle } from 'drizzle-orm/expo-sqlite';
import { eq, getTableColumns, getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';
import {
  addLocationTagToPeople,
  addTags,
  applyAddressBackfill,
  getTags,
  importSpreadsheetPeople,
  listAuthoritativeLocationTagPersonIds,
  listLocationTags,
  LOCATION_TAG_SOURCE,
  normalizeTagKey,
  personTagId,
  removeLocationTagFromPeople,
  removeTag,
  setMailingAddress,
  writeMeetingGuesses,
} from './repository';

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
// of the Node env (mirrors repository.relationships.test.ts).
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
 * `DDL` is the ORIGINAL schema; newer columns/tables arrive through `createSchema`'s
 * migrations, which live in the mocked `@/data/db` module. Diff the Drizzle table
 * definitions against what DDL created and add any missing columns so the fixture can't
 * drift (same approach as the sibling tests).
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

/** Insert a minimal person row so tags have a real owner. */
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
  mockDrizzle!.select().from(schema.personTags).where(eq(schema.personTags.personId, personId)).all();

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

describe('normalizeTagKey / personTagId', () => {
  it('should lowercase, trim, and collapse whitespace when normalizing a tag', () => {
    const normalized = normalizeTagKey('  Product   Manager  ');

    expect(normalized).toBe('product manager');
  });

  it('should build a deterministic id from person + normalized key', () => {
    const id = personTagId('p1', 'product manager');

    expect(id).toBe('pt_p1_product manager');
  });
});

describe('addTags / getTags', () => {
  it('should add tags and read them back in order', async () => {
    const added = await addTags('p1', ['Engineer', 'Rock climbing']);
    const tags = await getTags('p1');

    expect(added).toHaveLength(2);
    expect(tags.map((t) => t.tag)).toEqual(['Engineer', 'Rock climbing']);
    expect(tags.every((t) => t.source === null)).toBe(true);
  });

  it('should record the source when one is provided (e.g. the linkedin import)', async () => {
    await addTags('p1', ['Acme Corp'], 'linkedin');
    const [row] = await getTags('p1');

    expect(row).toEqual({ tag: 'Acme Corp', source: 'linkedin' });
  });

  it('should union without duplicating a tag already present (case-insensitive)', async () => {
    await addTags('p1', ['Investor']);
    // Case + whitespace variant must resolve to the SAME normalized key → skipped.
    const added = await addTags('p1', ['  investor  ']);
    const rows = rowsFor('p1');

    expect(added).toHaveLength(0);
    expect(rows).toHaveLength(1);
    // The original display text is preserved, not overwritten by the variant.
    expect(rows[0].tag).toBe('Investor');
  });

  it('should dedupe duplicates WITHIN a single call', async () => {
    const added = await addTags('p1', ['Design', 'design', 'DESIGN']);
    const rows = rowsFor('p1');

    expect(added).toHaveLength(1);
    expect(rows).toHaveLength(1);
  });

  it('should skip blank tags and no-op on an empty/all-blank list', async () => {
    const blanks = await addTags('p1', ['   ', '']);
    const empty = await addTags('p1', []);
    const rows = rowsFor('p1');

    expect(blanks).toHaveLength(0);
    expect(empty).toHaveLength(0);
    expect(rows).toHaveLength(0);
  });

  it('should use a deterministic id so a re-add is idempotent', async () => {
    await addTags('p1', ['Founder']);
    const [row] = rowsFor('p1');

    expect(row.id).toBe(personTagId('p1', 'founder'));
  });
});

describe('removeTag', () => {
  it('should remove a tag matched case-insensitively', async () => {
    await addTags('p1', ['Product Manager']);
    await removeTag('p1', '  PRODUCT   manager ');
    const rows = rowsFor('p1');

    expect(rows).toHaveLength(0);
  });

  it('should be a no-op for a tag the person does not have', async () => {
    await addTags('p1', ['Engineer']);
    await removeTag('p1', 'Investor');
    const rows = rowsFor('p1');

    expect(rows).toHaveLength(1);
  });
});

describe('location tags (non-destructive grouping)', () => {
  beforeEach(() => {
    seedPerson('p2', 'Second');
    seedPerson('p3', 'Third');
  });

  it('should return home-location tags with their source across all people in one query', async () => {
    await addTags('p1', ['Engineer']); // manual skill tag (source null) — must be excluded
    await addLocationTagToPeople(['p1', 'p2'], 'Vancouver');

    const rows = await listLocationTags();

    expect(rows).toEqual(
      expect.arrayContaining([
        { personId: 'p1', value: 'Vancouver', source: LOCATION_TAG_SOURCE },
        { personId: 'p2', value: 'Vancouver', source: LOCATION_TAG_SOURCE },
      ]),
    );
    expect(rows).toHaveLength(2);
  });

  it('should stamp the location tag on every listed person and record its source', async () => {
    const changed = await addLocationTagToPeople(['p1', 'p2', 'p3'], 'Vancouver');

    expect(changed).toEqual(['p1', 'p2', 'p3']);
    expect(rowsFor('p1')[0]).toMatchObject({ tag: 'Vancouver', source: LOCATION_TAG_SOURCE });
  });

  it('should be idempotent — re-applying the same place adds nobody new', async () => {
    await addLocationTagToPeople(['p1', 'p2'], 'Vancouver');
    const changed = await addLocationTagToPeople(['p1', 'p2'], '  vancouver  ');

    expect(changed).toEqual([]);
    expect(rowsFor('p1')).toHaveLength(1);
  });

  it('should keep a person in their existing circle (grouping never moves rings)', async () => {
    // seedPerson placed p1 in the 'friends' circle; grouping must not touch it.
    await addLocationTagToPeople(['p1'], 'Vancouver');

    const [personRow] = mockDrizzle!
      .select()
      .from(schema.people)
      .where(eq(schema.people.id, 'p1'))
      .all();
    expect(personRow.circle).toBe('friends');
  });

  it('should remove only the given place from the given people on undo', async () => {
    await addTags('p1', ['Vancouver'], LOCATION_TAG_SOURCE);
    await addTags('p1', ['Investor']); // an unrelated manual tag that must survive
    await addLocationTagToPeople(['p2'], 'Vancouver');

    await removeLocationTagFromPeople(['p1', 'p2'], 'Vancouver');

    expect(await listLocationTags()).toEqual([]);
    // The unrelated manual tag on p1 is untouched.
    expect(rowsFor('p1').map((r) => r.tag)).toEqual(['Investor']);
  });
});

describe('meeting-guess writers + precedence ladder', () => {
  beforeEach(() => {
    seedPerson('p2', 'Second');
  });

  const setAddress = (id: string, address: string | null) =>
    mockDrizzle!
      .update(schema.people)
      .set({ mailingAddress: address })
      .where(eq(schema.people.id, id))
      .run();

  it('should write a meeting-guess ONLY for a friend with no home (address blocks it)', async () => {
    setAddress('p2', '9 Oak Ave, Seattle, WA'); // p2 has an addressbook home

    const changed = await writeMeetingGuesses([
      { personId: 'p1', city: 'Vancouver' },
      { personId: 'p2', city: 'Seattle' },
    ]);

    expect(changed).toEqual(['p1']);
    expect(rowsFor('p1')).toMatchObject([{ tag: 'Vancouver', source: 'meeting-guess' }]);
    expect(rowsFor('p2')).toEqual([]);
  });

  it('should NOT write a guess when the friend already has an authoritative (manual/linkedin) tag', async () => {
    await addLocationTagToPeople(['p1'], 'Toronto'); // manual "Group all as" (source 'location')

    const changed = await writeMeetingGuesses([{ personId: 'p1', city: 'Vancouver' }]);

    expect(changed).toEqual([]);
    expect(rowsFor('p1')).toMatchObject([{ tag: 'Toronto', source: LOCATION_TAG_SOURCE }]);
  });

  it('should refresh a stale guess to the newest city (replacing the prior guess)', async () => {
    await writeMeetingGuesses([{ personId: 'p1', city: 'Portland' }]);
    await writeMeetingGuesses([{ personId: 'p1', city: 'Vancouver' }]);

    expect(rowsFor('p1')).toMatchObject([{ tag: 'Vancouver', source: 'meeting-guess' }]);
  });

  it('should let a manual mailing address CLEAR a stale guess + linkedin city (authoritative wins)', async () => {
    await writeMeetingGuesses([{ personId: 'p1', city: 'Vancouver' }]);
    await addTags('p1', ['Seattle'], 'linkedin'); // a LinkedIn scan city
    // A manual "Group all as" tag must SURVIVE (equal authority, address never clears it).
    await addLocationTagToPeople(['p1'], 'Calgary');

    await setMailingAddress('p1', '1 Main St, Toronto, ON');

    const sources = rowsFor('p1').map((r) => r.source);
    expect(sources).not.toContain('meeting-guess');
    expect(sources).not.toContain('linkedin');
    expect(sources).toContain(LOCATION_TAG_SOURCE); // manual group tag preserved
  });

  it('should let an addressbook backfill clear a stale guess', async () => {
    await writeMeetingGuesses([{ personId: 'p1', city: 'Vancouver' }]);

    applyAddressBackfill([{ id: 'p1', mailingAddress: '5 Device Rd, Seattle, WA' }]);

    expect(rowsFor('p1')).toEqual([]);
  });

  it('should surface only non-guess location tags as authoritative person ids', async () => {
    await writeMeetingGuesses([{ personId: 'p1', city: 'Vancouver' }]);
    await addLocationTagToPeople(['p2'], 'Calgary');

    const ids = await listAuthoritativeLocationTagPersonIds();

    expect(ids.has('p2')).toBe(true); // manual group tag is authoritative
    expect(ids.has('p1')).toBe(false); // a meeting-guess is NOT authoritative
  });
});

describe('importSpreadsheetPeople — street-only → merge-in-missing-city on re-import', () => {
  // The import derives its person id as `imp_${basis}`; a name-only row basis is
  // the lowercased, underscore-joined name — so this row folds into the seeded row.
  const PAOLA_ID = 'imp_paola_test';
  const PAOLA_ROW = { name: 'Paola Test', mailingAddress: "8999B Trudy's landing, Whistler, BC" };

  const seedPersonWithAddress = (id: string, mailingAddress: string, manualEditedAt: string | null) =>
    mockDrizzle!
      .insert(schema.people)
      .values({
        id,
        name: 'Paola Test',
        initials: 'PT',
        circle: 'friends' as never,
        cadence: 'Weekly',
        lastContactAt: NOW,
        createdAt: NOW,
        mailingAddress,
        manualEditedAt,
      })
      .run();

  const addressOf = (id: string) =>
    mockDrizzle!
      .select({ mailingAddress: schema.people.mailingAddress })
      .from(schema.people)
      .where(eq(schema.people.id, id))
      .get()?.mailingAddress ?? null;

  it('merges the incoming city into a street-only stored address (no-clobber fill of missing components)', async () => {
    seedPersonWithAddress(PAOLA_ID, "8999B Trudy's landing", null);

    await importSpreadsheetPeople([PAOLA_ROW]);

    expect(addressOf(PAOLA_ID)).toBe("8999B Trudy's landing, Whistler, BC");
  });

  it('clears a stale meeting-guess once a real city is merged into the address', async () => {
    seedPersonWithAddress(PAOLA_ID, "8999B Trudy's landing", null);
    await addTags(PAOLA_ID, ['Whistler'], 'meeting-guess'); // stale low-confidence guess

    await importSpreadsheetPeople([PAOLA_ROW]);

    const sources = rowsFor(PAOLA_ID).map((r) => r.source);
    expect(sources).not.toContain('meeting-guess');
  });

  it('never merges into (or clears the guess of) a manually-edited address', async () => {
    const manualStamp = JSON.stringify({ mailingAddress: NOW });
    seedPersonWithAddress(PAOLA_ID, "8999B Trudy's landing", manualStamp);
    await addTags(PAOLA_ID, ['Whistler'], 'meeting-guess');

    await importSpreadsheetPeople([PAOLA_ROW]);

    expect(addressOf(PAOLA_ID)).toBe("8999B Trudy's landing"); // untouched
    const sources = rowsFor(PAOLA_ID).map((r) => r.source);
    expect(sources).toContain('meeting-guess'); // guess preserved (no authoritative merge happened)
  });
});
