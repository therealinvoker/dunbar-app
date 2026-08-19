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
import { eq, getTableColumns, getTableName, is } from 'drizzle-orm';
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
  expireStalePendingInfoRequests,
  listInfoRequests,
  listInfoRequestsToPoll,
  markInfoRequestExpired,
  markInfoRequestSent,
  markInfoRequestsChecked,
  setContactDetail,
} from './repository';

import { isRecentlyUpdatedForBadge } from '@/lib/new-and-updated';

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

/** Seed a CONFIRMED-sent pending request with an explicit `expiresAt` (for age-out). */
async function seedSentRequestExpiring(
  personId: string,
  token: string,
  expiresAt: number,
): Promise<string> {
  await createInfoRequest({
    personId,
    token,
    fields: ['email'],
    medium: 'text',
    expiresAt,
    sent: true,
  });
  return token;
}

/** Read a person's info stamps back out (independent request-answer vs generic-update stamps). */
function readPersonStamps(id: string): {
  infoUpdatedAt: number | null;
  infoRequestAnsweredAt: number | null;
  infoFieldsUpdatedAt: number | null;
} {
  const row = mockDrizzle!
    .select({
      infoUpdatedAt: schema.people.infoUpdatedAt,
      infoRequestAnsweredAt: schema.people.infoRequestAnsweredAt,
      infoFieldsUpdatedAt: schema.people.infoFieldsUpdatedAt,
    })
    .from(schema.people)
    .where(eq(schema.people.id, id))
    .get();
  return row as never;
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

describe('friend-update REQUEST-completion stamp (desktop "Recently updated" source)', () => {
  it('should stamp infoRequestAnsweredAt when an answer is applied by row id', async () => {
    await seedSentRequest('p1', 'tok-by-id-stamp');
    const [before] = await listInfoRequests({ personId: 'p1' });
    const floor = Date.now();

    await applyInfoRequestAnswer(before.id, { phone: '+14155550100' });

    const stamps = readPersonStamps('p1');
    expect(stamps.infoRequestAnsweredAt).toBeGreaterThanOrEqual(floor);
    // The generic "New and Updated" stamp is still set alongside it.
    expect(stamps.infoUpdatedAt).toBeGreaterThanOrEqual(floor);
  });

  it('should stamp infoRequestAnsweredAt when an answer is applied by token', async () => {
    await seedSentRequest('p1', 'tok-token-stamp');
    const floor = Date.now();

    await applyInfoRequestAnswerByToken('tok-token-stamp', { email: 'ada@example.com' });

    const stamps = readPersonStamps('p1');
    expect(stamps.infoRequestAnsweredAt).toBeGreaterThanOrEqual(floor);
    expect(stamps.infoUpdatedAt).toBeGreaterThanOrEqual(floor);
  });

  it('should NOT stamp infoRequestAnsweredAt for a token-less (shared vCard) answer, but still stamp info_updated_at', async () => {
    const floor = Date.now();

    const applied = await applyInfoAnswerToPerson('p1', { email: 'shared@example.com' });

    const stamps = readPersonStamps('p1');
    expect(applied).toBe(true);
    // Shared-card update surfaces in "New and Updated" (info_updated_at) but is NOT a request
    // completion, so it must be excluded from the desktop "Recently updated" section.
    expect(stamps.infoUpdatedAt).toBeGreaterThanOrEqual(floor);
    expect(stamps.infoRequestAnsweredAt).toBeNull();
  });
});

describe('the "Updated" pill signal on the friend-answer path', () => {
  it('a friend filling in their address DOES badge them — this is what the pill is for', async () => {
    await seedSentRequest('p1', 'tok-badge');
    const floor = Date.now();

    await applyInfoRequestAnswerByToken('tok-badge', {
      mailing_address: '8999B Trudy’s Lndg, Whistler, BC, V8E 0G6',
    });

    const stamps = readPersonStamps('p1');
    expect(stamps.infoFieldsUpdatedAt).toBeGreaterThanOrEqual(floor);
    expect(isRecentlyUpdatedForBadge(stamps.infoFieldsUpdatedAt, Date.now())).toBe(true);
  });

  it('the same holds when the answer is applied by row id', async () => {
    await seedSentRequest('p1', 'tok-badge-by-id');
    const [before] = await listInfoRequests({ personId: 'p1' });
    const floor = Date.now();

    await applyInfoRequestAnswer(before.id, { birthday: { month: 4, day: 12 } });

    expect(readPersonStamps('p1').infoFieldsUpdatedAt).toBeGreaterThanOrEqual(floor);
  });

  it('an answer where every field was PROTECTED closes the request without badging', async () => {
    // Truthfulness, same rule as the acknowledgement: the request is answered and the person still
    // surfaces in New and Updated, but if a manual edit meant nothing could actually be written then
    // their information did not change and the pill must not say it did.
    await setContactDetail('p1', 'phone', '+14155550001'); // manual edit → phone is protected
    await seedSentRequest('p1', 'tok-protected');
    const floor = Date.now();

    await applyInfoRequestAnswerByToken('tok-protected', { phone: '+14155559999' });

    const stamps = readPersonStamps('p1');
    expect(stamps.infoRequestAnsweredAt).toBeGreaterThanOrEqual(floor); // request did complete
    expect(stamps.infoFieldsUpdatedAt).toBeNull(); // but nothing changed → no pill
  });

  it('should report back whether a field was written, so callers can react to a real change', async () => {
    // The same signal the pill reads, returned to the caller. The answer poll uses it to decide
    // whether the moment is worth an App Store review prompt (see `lib/store-review.ts`) — an answer
    // that closed a request without changing anything is not.
    await seedSentRequest('p1', 'tok-reports-applied');
    const [wrote] = await listInfoRequests({ personId: 'p1' });

    const applied = await applyInfoRequestAnswer(wrote.id, { email: 'ada@example.com' });

    expect(applied).toBe(true);
  });

  it('should report NO field written when every answered field was manually protected', async () => {
    await setContactDetail('p1', 'phone', '+14155550001'); // manual edit → phone is protected
    await seedSentRequest('p1', 'tok-reports-protected');
    const [blocked] = await listInfoRequests({ personId: 'p1' });

    const applied = await applyInfoRequestAnswer(blocked.id, { phone: '+14155559999' });

    expect(applied).toBe(false);
  });

  it('should report NO field written for an unknown request id', async () => {
    const applied = await applyInfoRequestAnswer('nope', { email: 'ada@example.com' });

    expect(applied).toBe(false);
  });
});

describe('scale-hardening: local expiry age-out', () => {
  it('should retire pending rows past expiresAt as expired (and leave live rows pending)', async () => {
    await seedSentRequestExpiring('p1', 'tok-stale', NOW - 1); // already expired
    await seedSentRequestExpiring('p1', 'tok-live', NOW + 60_000); // still live

    const retired = await expireStalePendingInfoRequests(NOW);
    const pending = await listInfoRequests({ status: 'pending' });
    const expired = await listInfoRequests({ status: 'expired' });

    expect(retired).toBe(1);
    expect(pending.map((r) => r.token)).toEqual(['tok-live']);
    expect(expired.map((r) => r.token)).toEqual(['tok-stale']);
  });

  it('should be a no-op returning 0 when nothing is past expiresAt', async () => {
    await seedSentRequestExpiring('p1', 'tok-live', NOW + 60_000);

    const retired = await expireStalePendingInfoRequests(NOW);
    const pending = await listInfoRequests({ status: 'pending' });

    expect(retired).toBe(0);
    expect(pending.map((r) => r.token)).toEqual(['tok-live']);
  });

  it('should mark a single token expired by token (the 410 path) without touching others', async () => {
    await seedSentRequest('p1', 'tok-410');
    await seedSentRequest('p1', 'tok-keep');

    await markInfoRequestExpired('tok-410');
    const pending = await listInfoRequests({ status: 'pending' });
    const expired = await listInfoRequests({ status: 'expired' });

    expect(pending.map((r) => r.token)).toEqual(['tok-keep']);
    expect(expired.map((r) => r.token)).toEqual(['tok-410']);
  });
});

describe('scale-hardening: per-cycle poll cap + round-robin fairness', () => {
  it('should return at most `limit` rows and exclude already-expired-by-time rows', async () => {
    await seedSentRequest('p1', 'tok-a');
    await seedSentRequest('p1', 'tok-b');
    await seedSentRequest('p1', 'tok-c');
    await seedSentRequestExpiring('p1', 'tok-old', NOW - 1); // must never be polled

    const batch = await listInfoRequestsToPoll(2, NOW);

    expect(batch).toHaveLength(2);
    expect(batch.map((r) => r.token)).not.toContain('tok-old');
  });

  it('should order oldest-checked first (never-checked rows lead) and advance across cycles', async () => {
    await seedSentRequest('p1', 'tok-A');
    await seedSentRequest('p1', 'tok-B');
    await seedSentRequest('p1', 'tok-C');
    // Establish a deterministic checked order: A oldest, then B, then C.
    await markInfoRequestsChecked(['tok-A'], 10);
    await markInfoRequestsChecked(['tok-B'], 20);
    await markInfoRequestsChecked(['tok-C'], 30);

    const cycle1 = await listInfoRequestsToPoll(2, NOW);
    // Simulate this cycle polling both: they rotate to the back (newest checked).
    await markInfoRequestsChecked(
      cycle1.map((r) => r.token),
      40,
    );
    const cycle2 = await listInfoRequestsToPoll(2, NOW);

    // Oldest-checked first → cycle 1 drains A then B.
    expect(cycle1.map((r) => r.token)).toEqual(['tok-A', 'tok-B']);
    // C (checked at 30, never polled in cycle 1) is now the oldest → served first,
    // proving the backlog advances instead of re-hitting the head (no starvation).
    expect(cycle2[0].token).toBe('tok-C');
  });

  it('should lead with a never-checked (NULL) row ahead of any checked row', async () => {
    await seedSentRequest('p1', 'tok-checked');
    await markInfoRequestsChecked(['tok-checked'], NOW);
    await seedSentRequest('p1', 'tok-fresh'); // checked_at stays NULL

    const batch = await listInfoRequestsToPoll(2, NOW + 1);

    expect(batch[0].token).toBe('tok-fresh');
  });
});
