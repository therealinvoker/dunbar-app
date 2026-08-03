/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * The info-request lifecycle slice of `repository.ts`, against a REAL SQLite.
 *
 * Mirrors `repository.relationships.test.ts` / `repository.tags.test.ts`: mocks `@/data/db`
 * to a live sql.js-backed Drizzle instance (the same adapter the desktop shell runs) in a
 * Node env so the pending → received state transition IS exercised end to end — the null-db
 * stub in `repository.test.ts` can only reach the pure guards.
 *
 * This is the CLOSE-THE-LOOP proof for the desktop text-back sweep: applying a friend's
 * answer for a request TOKEN must flip that request to `received` so it drops out of
 * `listInfoRequests({ status: 'pending' })` — the exact query the desktop
 * `__dunbarListPendingInfoRequests` bridge reads to decide what to re-extract. Otherwise the
 * sweep re-extracts the same reply on every run.
 */

import { drizzle } from 'drizzle-orm/expo-sqlite';
import { getTableColumns, getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';
import {
  applyInfoAnswerToPerson,
  applyInfoRequestAnswer,
  applyInfoRequestAnswerByToken,
  createInfoRequest,
  listInfoRequests,
  markInfoRequestSent,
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

// Applying a birthday reschedules OS notifications (dynamic import, best-effort). Stub it so the
// Node env never reaches expo-notifications; the apply write itself is what we assert.
jest.mock('@/lib/birthday-notifications', () => ({
  syncBirthdayNotifications: async () => undefined,
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

let SQL: SqlJsStatic;

beforeAll(async () => {
  SQL = await initSqlJs();
});

const NOW = 1_700_000_000_000;

/**
 * `DDL` is the ORIGINAL schema; columns added since arrive through `createSchema`'s migrations,
 * which live in the mocked `@/data/db` module. Bring the fresh database up to the CURRENT schema
 * by diffing the Drizzle table definitions against what DDL created (same approach as the sibling
 * real-SQLite tests), so the fixture can't drift as new columns land.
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

/** Insert a minimal person row so an info request has a real owner. */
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

/** Register a CONFIRMED-sent pending info request for a person and return its token. */
async function seedSentRequest(personId: string, token: string): Promise<string> {
  await createInfoRequest({
    personId,
    token,
    fields: ['email', 'mailing_address'],
    medium: 'text',
    expiresAt: NOW + 60 * 24 * 60 * 60 * 1000,
    sent: true,
  });
  return token;
}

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

describe('info request pending → received lifecycle', () => {
  it('should list a confirmed-sent request as pending before any answer is applied', async () => {
    await seedSentRequest('p1', 'tok-pending');

    const pending = await listInfoRequests({ status: 'pending' });

    expect(pending.map((r) => r.token)).toContain('tok-pending');
  });

  it('should flip a request to received (dropping it from pending) when its answer is applied by token', async () => {
    await seedSentRequest('p1', 'tok-apply');
    const appliedAtFloor = Date.now();

    const applied = await applyInfoRequestAnswerByToken('tok-apply', { email: 'ada@example.com' });
    const pending = await listInfoRequests({ status: 'pending' });
    const [request] = await listInfoRequests({ personId: 'p1' });

    expect(applied).toBe(true);
    expect(pending.map((r) => r.token)).not.toContain('tok-apply');
    expect(request.status).toBe('received');
    expect(request.receivedAt).toBeGreaterThanOrEqual(appliedAtFloor);
  });

  it('should flip a request to received when its answer is applied by row id', async () => {
    await seedSentRequest('p1', 'tok-by-id');
    const [before] = await listInfoRequests({ personId: 'p1' });

    await applyInfoRequestAnswer(before.id, { phone: '+14155550100' });
    const pending = await listInfoRequests({ status: 'pending' });
    const [after] = await listInfoRequests({ personId: 'p1' });

    expect(pending).toHaveLength(0);
    expect(after.status).toBe('received');
  });

  it('should not fulfill any pending request when a token-less (vCard) answer is applied to the person', async () => {
    await seedSentRequest('p1', 'tok-untouched');

    const applied = await applyInfoAnswerToPerson('p1', { email: 'shared@example.com' });
    const pending = await listInfoRequests({ status: 'pending' });

    expect(applied).toBe(true);
    expect(pending.map((r) => r.token)).toContain('tok-untouched');
  });

  it('should create a fresh pending entry when the same person is re-requested after a prior request was received', async () => {
    await seedSentRequest('p1', 'tok-first');
    await applyInfoRequestAnswerByToken('tok-first', { email: 'ada@example.com' });

    await createInfoRequest({
      personId: 'p1',
      token: 'tok-second',
      fields: ['birthday'],
      medium: 'text',
      expiresAt: NOW + 60 * 24 * 60 * 60 * 1000,
      sent: false,
    });
    await markInfoRequestSent('tok-second');
    const pending = await listInfoRequests({ status: 'pending' });

    expect(pending.map((r) => r.token)).toEqual(['tok-second']);
  });

  it('should be idempotent — re-applying an answer to an already-received request keeps it out of pending', async () => {
    await seedSentRequest('p1', 'tok-twice');

    await applyInfoRequestAnswerByToken('tok-twice', { email: 'ada@example.com' });
    const secondApply = await applyInfoRequestAnswerByToken('tok-twice', { email: 'ada@example.com' });
    const pending = await listInfoRequests({ status: 'pending' });

    expect(secondApply).toBe(true);
    expect(pending).toHaveLength(0);
  });
});
