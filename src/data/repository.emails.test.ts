/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * The multi-email CRUD slice of `repository.ts` (`addEmail` / `editEmail` /
 * `removeEmail`), against a REAL SQLite.
 *
 * Mirrors `repository.primary-email.test.ts`: mocks `@/data/db` to a live
 * sql.js-backed Drizzle instance in a Node env so add/edit/remove of the EXTRA
 * emails a friend owns are proven end to end — through the SAME `getContactPoints`
 * reader the profile screen renders from. These functions never touch the
 * canonical primary (`people.email`) except to seed the very first address;
 * promoting an extra to primary stays with `setPrimaryEmail` (its own suite).
 */

import { drizzle } from 'drizzle-orm/expo-sqlite';
import { and, eq, getTableColumns, getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';
import { addEmail, editEmail, getContactPoints, getPerson, removeEmail } from './repository';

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

// Photo persistence is native file I/O with its own tests; stub it so expo-file-system
// stays out of the Node env (mirrors repository.primary-email.test.ts).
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

/** Add any columns newer than the frozen DDL so the fixture can't drift (see merge test). */
function migrateToCurrentSchema(client: SqlJsClient): void {
  for (const table of Object.values(schema)) {
    if (!is(table, SQLiteTable)) continue;
    const name = getTableName(table);
    const existing = new Set(
      client.getAllSync<{ name: string }>(`PRAGMA table_info(${name})`).map((col) => col.name),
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

function seedPerson(id: string, email: string | null): void {
  mockDrizzle!
    .insert(schema.people)
    .values({
      id,
      name: 'Ryan Holmes',
      initials: 'RH',
      circle: 'friends' as never,
      cadence: 'Weekly',
      lastContactAt: NOW,
      createdAt: NOW,
      email,
      phone: null,
    })
    .run();
}

function seedEmailPoint(id: string, personId: string, value: string, isPrimary = 0): void {
  mockDrizzle!
    .insert(schema.contactPoints)
    .values({
      id,
      personId,
      kind: 'email',
      value,
      normalizedKey: value.toLowerCase(),
      isPrimary,
      label: null,
      createdAt: NOW,
    })
    .run();
}

/** Every email on a person, primary-first, via the reader the profile screen uses. */
async function emailsOf(personId: string): Promise<string[]> {
  const points = await getContactPoints(personId);
  return points.filter((p) => p.kind === 'email').map((p) => p.value);
}

const emailPointRows = (personId: string) =>
  mockDrizzle!
    .select()
    .from(schema.contactPoints)
    .where(and(eq(schema.contactPoints.personId, personId), eq(schema.contactPoints.kind, 'email')))
    .all();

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

describe('addEmail', () => {
  it('should store a second address as a non-primary contact point (primary untouched)', async () => {
    seedPerson('p1', 'ryanh@loi.vc');

    await addEmail('p1', 'ryan@personal.com');

    const person = await getPerson('p1');
    const emails = await emailsOf('p1');

    expect(person!.email).toBe('ryanh@loi.vc');
    expect(emails.sort()).toEqual(['ryan@personal.com', 'ryanh@loi.vc']);
  });

  it('should promote the first address to the canonical primary when none exists yet', async () => {
    seedPerson('p1', null);

    await addEmail('p1', 'ryan@personal.com');

    const person = await getPerson('p1');
    const rows = emailPointRows('p1');

    expect(person!.email).toBe('ryan@personal.com');
    // Seeded onto the person row, not duplicated as an extra point.
    expect(rows).toHaveLength(0);
  });

  it('should normalize a pasted "Name <addr>" address before storing', async () => {
    seedPerson('p1', 'ryanh@loi.vc');

    await addEmail('p1', 'Ryan Holmes <Ryan@Personal.com>');

    const emails = await emailsOf('p1');

    expect(emails.sort()).toEqual(['ryan@personal.com', 'ryanh@loi.vc']);
  });

  it('should be a no-op for a duplicate the friend already owns (case-insensitive)', async () => {
    seedPerson('p1', 'ryanh@loi.vc');
    seedEmailPoint('cp1', 'p1', 'ryan@personal.com');

    await addEmail('p1', 'RYAN@personal.com');
    await addEmail('p1', 'RyanH@loi.vc');

    const emails = await emailsOf('p1');

    expect(emails.sort()).toEqual(['ryan@personal.com', 'ryanh@loi.vc']);
  });

  it('should ignore a blank or unparseable value', async () => {
    seedPerson('p1', 'ryanh@loi.vc');

    await addEmail('p1', 'not-an-email');
    await addEmail('p1', '   ');

    const emails = await emailsOf('p1');

    expect(emails).toEqual(['ryanh@loi.vc']);
  });
});

describe('editEmail', () => {
  it('should rename an extra email in place, leaving the primary alone', async () => {
    seedPerson('p1', 'ryanh@loi.vc');
    seedEmailPoint('cp1', 'p1', 'ryan@personal.com');

    await editEmail('p1', 'ryan@personal.com', 'ryan@newmail.com');

    const person = await getPerson('p1');
    const emails = await emailsOf('p1');

    expect(person!.email).toBe('ryanh@loi.vc');
    expect(emails.sort()).toEqual(['ryan@newmail.com', 'ryanh@loi.vc']);
  });

  it('should remove the extra when edited to a blank value', async () => {
    seedPerson('p1', 'ryanh@loi.vc');
    seedEmailPoint('cp1', 'p1', 'ryan@personal.com');

    await editEmail('p1', 'ryan@personal.com', '   ');

    const emails = await emailsOf('p1');

    expect(emails).toEqual(['ryanh@loi.vc']);
  });

  it('should drop the extra (not duplicate) when edited to collide with the primary', async () => {
    seedPerson('p1', 'ryanh@loi.vc');
    seedEmailPoint('cp1', 'p1', 'ryan@personal.com');

    await editEmail('p1', 'ryan@personal.com', 'RyanH@loi.vc');

    const emails = await emailsOf('p1');

    expect(emails).toEqual(['ryanh@loi.vc']);
  });

  it('should be a no-op for an unknown current value', async () => {
    seedPerson('p1', 'ryanh@loi.vc');
    seedEmailPoint('cp1', 'p1', 'ryan@personal.com');

    await editEmail('p1', 'nobody@nowhere.com', 'ryan@newmail.com');

    const emails = await emailsOf('p1');

    expect(emails.sort()).toEqual(['ryan@personal.com', 'ryanh@loi.vc']);
  });
});

describe('removeEmail', () => {
  it('should delete the matching extra email point', async () => {
    seedPerson('p1', 'ryanh@loi.vc');
    seedEmailPoint('cp1', 'p1', 'ryan@personal.com');

    await removeEmail('p1', 'ryan@personal.com');

    const person = await getPerson('p1');
    const emails = await emailsOf('p1');

    expect(person!.email).toBe('ryanh@loi.vc');
    expect(emails).toEqual(['ryanh@loi.vc']);
  });

  it('should leave the canonical primary untouched (demote it via setPrimaryEmail first)', async () => {
    seedPerson('p1', 'ryanh@loi.vc');
    seedEmailPoint('cp1', 'p1', 'ryan@personal.com');

    await removeEmail('p1', 'ryanh@loi.vc');

    const person = await getPerson('p1');
    const emails = await emailsOf('p1');

    expect(person!.email).toBe('ryanh@loi.vc');
    expect(emails.sort()).toEqual(['ryan@personal.com', 'ryanh@loi.vc']);
  });

  it('should be a no-op for an address the friend does not own', async () => {
    seedPerson('p1', 'ryanh@loi.vc');
    seedEmailPoint('cp1', 'p1', 'ryan@personal.com');

    await removeEmail('p1', 'nobody@nowhere.com');

    const emails = await emailsOf('p1');

    expect(emails.sort()).toEqual(['ryan@personal.com', 'ryanh@loi.vc']);
  });
});
