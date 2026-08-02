/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * The group-circle slice of `repository.ts`, against a REAL SQLite.
 *
 * Mirrors `repository.tags.test.ts`: mocks `@/data/db` to a live sql.js-backed
 * Drizzle instance (the same adapter the desktop shell runs) in a Node env so
 * creating groups, adding/removing members (idempotent, multi-membership, no
 * closeness-ring mutation) is proven end to end.
 */

import { drizzle } from 'drizzle-orm/expo-sqlite';
import { eq, getTableColumns, getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';
import {
  deleteGroupCircle,
  groupCircleId,
  groupMemberId,
  groupPeopleAs,
  listGroupCircleMembers,
  listGroupCircles,
  removePersonFromGroupCircle,
  renameGroupCircle,
} from './repository';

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

/** Add any columns newer than the original DDL, so the fixture can't drift. */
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

/** Insert a minimal person row in a known circle so membership has a real owner. */
function seedPerson(id: string, circle = 'friends', name = 'Owner'): void {
  mockDrizzle!
    .insert(schema.people)
    .values({
      id,
      name,
      initials: name.slice(0, 2).toUpperCase(),
      circle: circle as never,
      cadence: 'Weekly',
      lastContactAt: NOW,
      createdAt: NOW,
    })
    .run();
}

const circleOf = (personId: string): string =>
  mockDrizzle!.select().from(schema.people).where(eq(schema.people.id, personId)).get()!.circle;

beforeEach(() => {
  mockClient = createSqlJsClient(SQL, null);
  mockClient.execSync(DDL);
  migrateToCurrentSchema(mockClient);
  mockDrizzle = drizzle(mockClient as never, { schema });
  seedPerson('p1', 'inner');
  seedPerson('p2', 'friends');
  seedPerson('p3', 'network');
});

afterEach(() => {
  jest.resetModules();
  mockClient = null;
  mockDrizzle = null;
});

describe('groupCircleId / groupMemberId', () => {
  it('should build a deterministic group id from a normalized name', () => {
    const id = groupCircleId('vancouver');

    expect(id).toBe('gc_vancouver');
  });

  it('should build a deterministic composite member id', () => {
    const id = groupMemberId('gc_vancouver', 'p1');

    expect(id).toBe('gc_vancouver:p1');
  });
});

describe('groupPeopleAs', () => {
  it('should create the group and add every listed person as a member', async () => {
    const result = await groupPeopleAs('Vancouver', ['p1', 'p2', 'p3']);
    const groups = await listGroupCircles();
    const members = await listGroupCircleMembers();

    expect(result?.group.name).toBe('Vancouver');
    expect(result?.group.id).toBe(groupCircleId('vancouver'));
    expect(result?.added).toEqual(['p1', 'p2', 'p3']);
    expect(groups).toHaveLength(1);
    expect(members.map((m) => m.personId).sort()).toEqual(['p1', 'p2', 'p3']);
  });

  it('should NOT change any member\u2019s closeness ring (multi-membership)', async () => {
    await groupPeopleAs('Vancouver', ['p1', 'p2', 'p3']);

    const inner = circleOf('p1');
    const friends = circleOf('p2');
    const network = circleOf('p3');

    expect(inner).toBe('inner');
    expect(friends).toBe('friends');
    expect(network).toBe('network');
  });

  it('should be create-OR-find + idempotent — re-grouping the same place adds nobody new', async () => {
    await groupPeopleAs('Vancouver', ['p1', 'p2']);
    const second = await groupPeopleAs('  vancouver  ', ['p1', 'p2']);
    const groups = await listGroupCircles();
    const members = await listGroupCircleMembers();

    expect(second?.group.id).toBe(groupCircleId('vancouver'));
    expect(second?.added).toEqual([]);
    expect(groups).toHaveLength(1);
    expect(members).toHaveLength(2);
  });

  it('should add only the newly-enriched people on a repeat run', async () => {
    await groupPeopleAs('Vancouver', ['p1']);
    const second = await groupPeopleAs('Vancouver', ['p1', 'p2', 'p3']);
    const members = await listGroupCircleMembers();

    expect(second?.added).toEqual(['p2', 'p3']);
    expect(members).toHaveLength(3);
  });

  it('should dedupe duplicate person ids within a single call', async () => {
    const result = await groupPeopleAs('Vancouver', ['p1', 'p1', 'p1']);
    const members = await listGroupCircleMembers();

    expect(result?.added).toEqual(['p1']);
    expect(members).toHaveLength(1);
  });

  it('should no-op (return null) on a blank name', async () => {
    const result = await groupPeopleAs('   ', ['p1']);
    const groups = await listGroupCircles();

    expect(result).toBeNull();
    expect(groups).toHaveLength(0);
  });
});

describe('removePersonFromGroupCircle', () => {
  it('should remove only that membership and leave the closeness ring intact', async () => {
    const created = await groupPeopleAs('Vancouver', ['p1', 'p2']);
    const groupId = created!.group.id;

    await removePersonFromGroupCircle(groupId, 'p1');

    const members = await listGroupCircleMembers();
    expect(members.map((m) => m.personId)).toEqual(['p2']);
    // p1 keeps their Inner ring — drag-out never touches closeness.
    expect(circleOf('p1')).toBe('inner');
  });

  it('should be a no-op for a person who is not in the group', async () => {
    const created = await groupPeopleAs('Vancouver', ['p1']);
    const groupId = created!.group.id;

    await removePersonFromGroupCircle(groupId, 'p3');

    const members = await listGroupCircleMembers();
    expect(members).toHaveLength(1);
  });
});

describe('renameGroupCircle', () => {
  it('should update only the display name (keeping the row + members intact)', async () => {
    const created = await groupPeopleAs('Vancouver', ['p1', 'p2']);
    const groupId = created!.group.id;

    await renameGroupCircle(groupId, 'Vancity');

    const groups = await listGroupCircles();
    const members = await listGroupCircleMembers();
    expect(groups).toHaveLength(1);
    expect(groups[0].id).toBe(groupId);
    expect(groups[0].name).toBe('Vancity');
    expect(members.map((m) => m.personId).sort()).toEqual(['p1', 'p2']);
  });

  it('should no-op on a blank name', async () => {
    const created = await groupPeopleAs('Vancouver', ['p1']);
    const groupId = created!.group.id;

    await renameGroupCircle(groupId, '   ');

    const groups = await listGroupCircles();
    expect(groups[0].name).toBe('Vancouver');
  });
});

describe('deleteGroupCircle', () => {
  it('should delete the group and ALL its memberships, leaving closeness rings intact', async () => {
    const created = await groupPeopleAs('Vancouver', ['p1', 'p2', 'p3']);
    const groupId = created!.group.id;

    await deleteGroupCircle(groupId);

    const groups = await listGroupCircles();
    const members = await listGroupCircleMembers();
    expect(groups).toHaveLength(0);
    expect(members).toHaveLength(0);
    // Members keep their closeness rings — delete never touches `people.circle`.
    expect(circleOf('p1')).toBe('inner');
    expect(circleOf('p2')).toBe('friends');
    expect(circleOf('p3')).toBe('network');
  });

  it('should only delete the targeted group, leaving other groups untouched', async () => {
    const van = await groupPeopleAs('Vancouver', ['p1']);
    await groupPeopleAs('Toronto', ['p2']);

    await deleteGroupCircle(van!.group.id);

    const groups = await listGroupCircles();
    const members = await listGroupCircleMembers();
    expect(groups.map((g) => g.name)).toEqual(['Toronto']);
    expect(members.map((m) => m.personId)).toEqual(['p2']);
  });
});
