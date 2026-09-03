/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * The person-merge slice of `repository.ts`, against a REAL SQLite.
 *
 * Mirrors `repository.relationships.test.ts`: mocks `@/data/db` to a live sql.js-backed
 * Drizzle instance (the same adapter the desktop shell runs) in a Node env so the
 * merge's transactional row moves — repointing touchpoints, unioning contact points,
 * deleting absorbed rows, and the full undo — are proven end to end. The null-db stub
 * in `repository.test.ts` can only exercise the pure helpers, not this DB behaviour.
 *
 * Regression focus: merging duplicate contacts must UNION every distinct phone/email
 * from both sides onto the survivor (the "3 Joels, 3 emails" bug), not just backfill
 * the single primary column — and undo must restore each contact's original handles.
 */

import { drizzle } from 'drizzle-orm/expo-sqlite';
import { eq, getTableColumns, getTableName, inArray, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';
import {
  addTags,
  getContactPoints,
  getTags,
  listRecentActions,
  mergePeopleBatch,
  mergePeopleWithUndo,
  undoMerge,
  undoRecordedAction,
} from './repository';
import { getVersion } from '@/data/store';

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
// stays out of the Node env (mirrors repository.relationships.test.ts).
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
 * `DDL` is the ORIGINAL schema; newer columns arrive through `createSchema`'s
 * `ensureColumn` migrations, which live in the mocked `@/data/db` module. Diff the
 * Drizzle table definitions against what DDL created and add any missing columns so
 * the fixture can't drift as new columns land (same approach as the sibling tests).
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

/** Seed a person row with an optional primary phone/email. */
function seedPerson(
  id: string,
  opts: { name?: string; email?: string | null; phone?: string | null } = {},
): void {
  const name = opts.name ?? 'Joel Hansen';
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
      email: opts.email ?? null,
      phone: opts.phone ?? null,
    })
    .run();
}

/** Seed an EXTRA contact point on a person (beyond the primary on the row). */
function seedContactPoint(
  id: string,
  personId: string,
  kind: 'phone' | 'email',
  value: string,
  normalizedKey: string,
): void {
  mockDrizzle!
    .insert(schema.contactPoints)
    .values({ id, personId, kind, value, normalizedKey, isPrimary: 0, label: null, createdAt: NOW })
    .run();
}

/** The set of email values on a person, via the same reader the profile screen uses. */
async function emailsOf(personId: string): Promise<string[]> {
  const points = await getContactPoints(personId);
  return points.filter((p) => p.kind === 'email').map((p) => p.value).sort();
}

/** The set of phone values on a person, via the same reader the profile screen uses. */
async function phonesOf(personId: string): Promise<string[]> {
  const points = await getContactPoints(personId);
  return points.filter((p) => p.kind === 'phone').map((p) => p.value).sort();
}

/** The set of tag strings on a person, via the same reader the profile screen uses. */
async function tagsOf(personId: string): Promise<string[]> {
  const tags = await getTags(personId);
  return tags.map((t) => t.tag).sort();
}

const contactPointRowCount = (): number =>
  mockDrizzle!.select().from(schema.contactPoints).all().length;

const tagRowCount = (): number => mockDrizzle!.select().from(schema.personTags).all().length;

const personCount = (): number => mockDrizzle!.select().from(schema.people).all().length;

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

describe('mergePeopleWithUndo — unions contact methods onto the survivor', () => {
  it('should keep ALL distinct emails from every merged contact (the 3-Joels bug)', async () => {
    seedPerson('p1', { email: 'joel.hansen@mytwu.ca' });
    seedPerson('p2', { email: 'joelshansen@gmail.com' });
    seedPerson('p3', { email: 'joel@joelhansen.com' });

    const result = await mergePeopleWithUndo(['p1', 'p2', 'p3']);

    const survivorEmails = await emailsOf(result!.survivorId);

    expect(survivorEmails).toEqual([
      'joel.hansen@mytwu.ca',
      'joel@joelhansen.com',
      'joelshansen@gmail.com',
    ]);
  });

  it('should dedupe exact and case-variant emails across the merge', async () => {
    seedPerson('p1', { email: 'joel@joelhansen.com' });
    seedPerson('p2', { email: 'JOEL@JoelHansen.com' });
    seedPerson('p3', { email: 'joel@joelhansen.com' });

    const result = await mergePeopleWithUndo(['p1', 'p2', 'p3']);

    const survivorEmails = await emailsOf(result!.survivorId);

    expect(survivorEmails).toEqual(['joel@joelhansen.com']);
  });

  it('should union phones with a normalized (last-10-digit) dedupe', async () => {
    seedPerson('p1', { phone: '+16045551111' });
    // Same number, different formatting/country-code presentation → must dedupe.
    seedPerson('p2', { phone: '(604) 555-1111' });
    // A genuinely different number → must be unioned in.
    seedPerson('p3', { phone: '+16045552222' });

    const result = await mergePeopleWithUndo(['p1', 'p2', 'p3']);

    const survivorPhones = await phonesOf(result!.survivorId);

    expect(survivorPhones).toEqual(['+16045551111', '+16045552222']);
  });

  it('should union EXTRA contact_points (not just the primary column)', async () => {
    seedPerson('p1', { email: 'joel.hansen@mytwu.ca' });
    seedPerson('p2', { email: 'joelshansen@gmail.com' });
    // An extra work email stored as a contact point on the absorbed contact.
    seedContactPoint('cp_p2_extra', 'p2', 'email', 'joel@joelhansen.com', 'joel@joelhansen.com');

    const result = await mergePeopleWithUndo(['p1', 'p2']);

    const survivorEmails = await emailsOf(result!.survivorId);

    expect(survivorEmails).toEqual([
      'joel.hansen@mytwu.ca',
      'joel@joelhansen.com',
      'joelshansen@gmail.com',
    ]);
  });

  it('should preserve the survivor primary and not resurrect absorbed points as orphans', async () => {
    seedPerson('p1', { email: 'joel.hansen@mytwu.ca' });
    seedPerson('p2', { email: 'joelshansen@gmail.com' });

    const result = await mergePeopleWithUndo(['p1', 'p2']);

    // Only the survivor remains, and NO contact_point is keyed to a deleted person.
    const survivorId = result!.survivorId;
    const orphaned = mockDrizzle!
      .select()
      .from(schema.contactPoints)
      .where(eq(schema.contactPoints.personId, 'p2'))
      .all();

    expect(personCount()).toBe(1);
    expect(orphaned).toHaveLength(0);
    expect(survivorId).toBe('p1');
  });
});

describe('mergePeopleWithUndo — unions tags onto the survivor', () => {
  it('should keep ALL distinct tags from every merged contact, deduped case-insensitively', async () => {
    seedPerson('p1', { email: 'a@x.com' });
    seedPerson('p2', { email: 'b@x.com' });
    await addTags('p1', ['Engineer', 'Investor']);
    // A case-variant duplicate must collapse; a genuinely new tag must be unioned in.
    await addTags('p2', ['engineer', 'Rock climbing'], 'linkedin');

    const result = await mergePeopleWithUndo(['p1', 'p2']);

    const survivorTags = await tagsOf(result!.survivorId);

    expect(survivorTags).toEqual(['Engineer', 'Investor', 'Rock climbing']);
  });

  it('should not orphan an absorbed contact\u2019s tags onto the deleted person', async () => {
    seedPerson('p1', { email: 'a@x.com' });
    seedPerson('p2', { email: 'b@x.com' });
    await addTags('p2', ['Founder']);

    const result = await mergePeopleWithUndo(['p1', 'p2']);

    const orphaned = mockDrizzle!
      .select()
      .from(schema.personTags)
      .where(eq(schema.personTags.personId, 'p2'))
      .all();

    expect(orphaned).toHaveLength(0);
    expect(await tagsOf(result!.survivorId)).toEqual(['Founder']);
  });
});

describe('undoMerge — restores each contact and its original tags', () => {
  it('should bring both contacts back with only their own pre-merge tags', async () => {
    seedPerson('p1', { email: 'a@x.com' });
    seedPerson('p2', { email: 'b@x.com' });
    await addTags('p1', ['Engineer']);
    await addTags('p2', ['Investor']);
    const beforeRows = tagRowCount();

    const result = await mergePeopleWithUndo(['p1', 'p2']);
    await undoMerge(result!.undo);

    expect(await tagsOf('p1')).toEqual(['Engineer']);
    expect(await tagsOf('p2')).toEqual(['Investor']);
    expect(tagRowCount()).toBe(beforeRows);
  });
});

describe('undoMerge — restores each contact and its original handles', () => {
  it('should bring both contacts back with only their own pre-merge emails', async () => {
    seedPerson('p1', { email: 'joel.hansen@mytwu.ca' });
    seedPerson('p2', { email: 'joelshansen@gmail.com' });
    const beforeRows = contactPointRowCount();

    const result = await mergePeopleWithUndo(['p1', 'p2']);
    await undoMerge(result!.undo);

    const p1Emails = await emailsOf('p1');
    const p2Emails = await emailsOf('p2');

    expect(personCount()).toBe(2);
    expect(p1Emails).toEqual(['joel.hansen@mytwu.ca']);
    expect(p2Emails).toEqual(['joelshansen@gmail.com']);
    expect(contactPointRowCount()).toBe(beforeRows);
  });

  it('should restore extra contact points to their original owner', async () => {
    seedPerson('p1', { email: 'joel.hansen@mytwu.ca' });
    seedPerson('p2', { email: 'joelshansen@gmail.com' });
    seedContactPoint('cp_p2_extra', 'p2', 'email', 'joel@joelhansen.com', 'joel@joelhansen.com');

    const result = await mergePeopleWithUndo(['p1', 'p2']);
    await undoMerge(result!.undo);

    const p1Emails = await emailsOf('p1');
    const p2Emails = await emailsOf('p2');
    const restoredExtra = mockDrizzle!
      .select()
      .from(schema.contactPoints)
      .where(inArray(schema.contactPoints.personId, ['p1', 'p2']))
      .all();

    expect(p1Emails).toEqual(['joel.hansen@mytwu.ca']);
    expect(p2Emails).toEqual(['joel@joelhansen.com', 'joelshansen@gmail.com']);
    expect(restoredExtra.some((r) => r.id === 'cp_p2_extra' && r.personId === 'p2')).toBe(true);
  });
});

describe('mergePeopleWithUndo — tombstones the absorbed identity as a MERGE, not a delete', () => {
  it('should record the absorbed identity with reason "merge" so it stays off Recently deleted', async () => {
    seedPerson('p1', { name: 'Joel Hansen', email: 'joel.hansen@mytwu.ca' });
    seedPerson('p2', { name: 'Joel Hansen', email: 'joelshansen@gmail.com' });

    await mergePeopleWithUndo(['p1', 'p2']);

    const tombstones = mockDrizzle!
      .select({
        key: schema.suppressedIdentities.key,
        reason: schema.suppressedIdentities.reason,
      })
      .from(schema.suppressedIdentities)
      .all();

    // The absorbed email is suppressed (so a re-import can't resurrect it)…
    expect(tombstones.map((t) => t.key)).toContain('email:joelshansen@gmail.com');
    // …but every tombstone this merge wrote is tagged 'merge', which is what lets
    // `listRemovedPeople` distinguish it from a user deletion.
    expect(tombstones.every((t) => t.reason === 'merge')).toBe(true);
  });
});

describe('mergePeopleBatch — merges many clusters in one batched pass', () => {
  it('should merge every selected group and report an accurate tally', async () => {
    // Three disjoint duplicate clusters, two records each.
    seedPerson('a1', { name: 'Ann Lee', email: 'a1@x.com' });
    seedPerson('a2', { name: 'Ann Lee', email: 'a2@x.com' });
    seedPerson('b1', { name: 'Ben Ng', email: 'b1@x.com' });
    seedPerson('b2', { name: 'Ben Ng', email: 'b2@x.com' });
    seedPerson('c1', { name: 'Cy Roe', email: 'c1@x.com' });
    seedPerson('c2', { name: 'Cy Roe', email: 'c2@x.com' });

    const result = await mergePeopleBatch([
      ['a1', 'a2'],
      ['b1', 'b2'],
      ['c1', 'c2'],
    ]);

    expect(result).toEqual({ mergedGroups: 3, mergedRecords: 3, failedGroups: 0 });
    expect(personCount()).toBe(3);
  });

  it('should bump the reactive store exactly ONCE for the whole batch', async () => {
    seedPerson('a1', { name: 'Ann Lee', email: 'a1@x.com' });
    seedPerson('a2', { name: 'Ann Lee', email: 'a2@x.com' });
    seedPerson('b1', { name: 'Ben Ng', email: 'b1@x.com' });
    seedPerson('b2', { name: 'Ben Ng', email: 'b2@x.com' });
    seedPerson('c1', { name: 'Cy Roe', email: 'c1@x.com' });
    seedPerson('c2', { name: 'Cy Roe', email: 'c2@x.com' });

    const before = getVersion();

    await mergePeopleBatch([
      ['a1', 'a2'],
      ['b1', 'b2'],
      ['c1', 'c2'],
    ]);

    // One bump for three merged clusters — the perf fix. Merging the same three
    // one-by-one would bump three times (see the contrast test below).
    expect(getVersion() - before).toBe(1);
  });

  it('should bump ONCE per merge when merged individually (the slow path being replaced)', async () => {
    seedPerson('a1', { name: 'Ann Lee', email: 'a1@x.com' });
    seedPerson('a2', { name: 'Ann Lee', email: 'a2@x.com' });
    seedPerson('b1', { name: 'Ben Ng', email: 'b1@x.com' });
    seedPerson('b2', { name: 'Ben Ng', email: 'b2@x.com' });
    seedPerson('c1', { name: 'Cy Roe', email: 'c1@x.com' });
    seedPerson('c2', { name: 'Cy Roe', email: 'c2@x.com' });

    const before = getVersion();

    await mergePeopleWithUndo(['a1', 'a2']);
    await mergePeopleWithUndo(['b1', 'b2']);
    await mergePeopleWithUndo(['c1', 'c2']);

    // Three separate merges → three bumps → three full duplicate rescans.
    expect(getVersion() - before).toBe(3);
  });

  it('should keep survivor union correctness across a batched merge', async () => {
    seedPerson('a1', { name: 'Ann Lee', email: 'ann.lee@x.com' });
    seedPerson('a2', { name: 'Ann Lee', email: 'annlee@work.com' });

    const result = await mergePeopleBatch([['a1', 'a2']]);

    // Equal-rank rows tie-break on the smallest id, so 'a1' survives.
    const survivorEmails = await emailsOf('a1');

    expect(result.mergedGroups).toBe(1);
    expect(personCount()).toBe(1);
    expect(survivorEmails).toEqual(['ann.lee@x.com', 'annlee@work.com']);
  });

  it('should handle partial failure gracefully — bad groups are skipped, good ones still merge', async () => {
    seedPerson('a1', { name: 'Ann Lee', email: 'a1@x.com' });
    seedPerson('a2', { name: 'Ann Lee', email: 'a2@x.com' });

    // One valid group plus a group of ids that no longer exist (a concurrent
    // delete/merge). The whole batch must not throw; the good group still merges.
    const result = await mergePeopleBatch([
      ['a1', 'a2'],
      ['ghost1', 'ghost2'],
    ]);

    expect(result.mergedGroups).toBe(1);
    expect(result.failedGroups).toBe(1);
    expect(personCount()).toBe(1);
  });

  it('should de-duplicate ids and skip groups with fewer than two unique people', async () => {
    seedPerson('a1', { name: 'Ann Lee', email: 'a1@x.com' });

    const before = getVersion();
    const result = await mergePeopleBatch([['a1', 'a1']]);

    // A single unique id is not a merge: nothing merged, nothing bumped.
    expect(result).toEqual({ mergedGroups: 0, mergedRecords: 0, failedGroups: 0 });
    expect(getVersion() - before).toBe(0);
    expect(personCount()).toBe(1);
  });
});

describe('History action log — a merge is durably reversible', () => {
  it('should log a merge as a reversible action naming both contacts', async () => {
    seedPerson('p1', { name: 'Diana Bolo', email: 'a@x.com' });
    seedPerson('p2', { name: 'Diana B', email: 'a@x.com' });

    await mergePeopleWithUndo(['p1', 'p2']);

    const actions = await listRecentActions();
    expect(actions).toHaveLength(1);
    expect(actions[0]!.kind).toBe('merge');
    expect(actions[0]!.undoneAt).toBeNull();
    // Absorbed contact into survivor — both are named so the row is legible later.
    expect(actions[0]!.summary).toMatch(/^Merged Diana B(olo)? into Diana B/);
  });

  it('should fully reverse the merge from History and stamp the row undone', async () => {
    seedPerson('p1', { name: 'Diana Bolo', email: 'a@x.com' });
    seedPerson('p2', { name: 'Diana B', email: 'a@x.com' });

    await mergePeopleWithUndo(['p1', 'p2']);
    // The merge absorbed one record into the other.
    expect(personCount()).toBe(1);

    const [action] = await listRecentActions();
    const ok = await undoRecordedAction(action!.id);

    expect(ok).toBe(true);
    // Both original people are back.
    expect(personCount()).toBe(2);
    // The row now reads as undone and can't be undone again.
    const after = await listRecentActions();
    expect(after[0]!.undoneAt).not.toBeNull();
    expect(await undoRecordedAction(action!.id)).toBe(false);
  });
});
