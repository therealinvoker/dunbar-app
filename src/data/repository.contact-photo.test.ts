/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * The contact-photo-change slice of `repository.ts` (Capability A), against a REAL SQLite.
 *
 * Mirrors `repository.info-requests.test.ts`: mocks `@/data/db` to a live sql.js-backed Drizzle
 * instance so `applyContactPhotoUpdate` is exercised end to end — writing the avatar AND stamping
 * `info_updated_at` so the friend surfaces in "New and Updated" (asserted via the same
 * `isRecentlyUpdated` predicate that view uses), plus its idempotent no-op on an unchanged photo.
 */

import { drizzle } from 'drizzle-orm/expo-sqlite';
import { eq, getTableColumns, getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { isRecentlyUpdated, isRecentlyUpdatedForBadge } from '@/lib/new-and-updated';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';
import {
  applyContactPhotoUpdate,
  applyInfoAnswerToPerson,
  setBirthday,
  setContactDetail,
  setMailingAddress,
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

// Photo persistence is native file I/O with its own tests; stub it so expo-file-system stays out of
// the Node env (mirrors the sibling real-SQLite tests). A `data:` avatar never touches this anyway.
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
// A tiny inline avatar — the transport the self-update poll forwards (a size-capped JPEG data URI).
const PHOTO_A = 'data:image/jpeg;base64,QUFBQQ==';
const PHOTO_B = 'data:image/jpeg;base64,QkJCQg==';

/** Bring a fresh DDL database up to the CURRENT schema (same approach as the sibling tests). */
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

/** Insert a minimal person row, optionally in a given circle / with an existing photo. */
function seedPerson(
  id: string,
  { circle = 'friends', photoUri }: { circle?: string; photoUri?: string | null } = {},
): void {
  mockDrizzle!
    .insert(schema.people)
    .values({
      id,
      name: 'Ada',
      initials: 'AD',
      circle: circle as never,
      cadence: 'Weekly',
      lastContactAt: NOW,
      createdAt: NOW,
      photoUri: photoUri ?? null,
    })
    .run();
}

/** Read a person's photo + stamp columns back out. */
function readPerson(id: string): {
  photoUri: string | null;
  photoThumb: string | null;
  infoUpdatedAt: number | null;
  infoRequestAnsweredAt: number | null;
  infoFieldsUpdatedAt: number | null;
  birthdayMonth: number | null;
} {
  const row = mockDrizzle!
    .select({
      photoUri: schema.people.photoUri,
      photoThumb: schema.people.photoThumb,
      infoUpdatedAt: schema.people.infoUpdatedAt,
      infoRequestAnsweredAt: schema.people.infoRequestAnsweredAt,
      infoFieldsUpdatedAt: schema.people.infoFieldsUpdatedAt,
      birthdayMonth: schema.people.birthdayMonth,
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
});

afterEach(() => {
  jest.resetModules();
  mockClient = null;
  mockDrizzle = null;
});

describe('applyContactPhotoUpdate (Capability A — photo change → friend update)', () => {
  it('should write the new photo AND stamp info_updated_at so the friend surfaces in New and Updated', async () => {
    seedPerson('p1', { photoUri: null });
    const floor = Date.now();

    const applied = await applyContactPhotoUpdate('p1', PHOTO_A);

    const person = readPerson('p1');
    expect(applied).toBe(true);
    expect(person.photoUri).toBe(PHOTO_A);
    expect(person.infoUpdatedAt).toBeGreaterThanOrEqual(floor);
    expect(isRecentlyUpdated(person.infoUpdatedAt, Date.now())).toBe(true);
    // Avatar poll is NOT a request completion → must never populate the desktop
    // "Recently updated" source stamp.
    expect(person.infoRequestAnsweredAt).toBeNull();
    // …and it is not an INFORMATION change either, so the "Updated" pill stays off.
    expect(person.infoFieldsUpdatedAt).toBeNull();
    expect(isRecentlyUpdatedForBadge(person.infoFieldsUpdatedAt, Date.now())).toBe(false);
  });

  it('should replace an existing photo when the contact poster changes', async () => {
    seedPerson('p1', { photoUri: PHOTO_A });

    const applied = await applyContactPhotoUpdate('p1', PHOTO_B);

    const person = readPerson('p1');
    expect(applied).toBe(true);
    expect(person.photoUri).toBe(PHOTO_B);
  });

  it('should be idempotent — an identical photo is a no-op that does NOT re-stamp', async () => {
    seedPerson('p1', { photoUri: PHOTO_A });

    const applied = await applyContactPhotoUpdate('p1', PHOTO_A);

    const person = readPerson('p1');
    expect(applied).toBe(false);
    expect(person.infoUpdatedAt).toBeNull();
  });

  it('should keep an intake (new) contact in place while stamping it as updated', async () => {
    seedPerson('p1', { circle: 'new', photoUri: null });
    const floor = Date.now();

    const applied = await applyContactPhotoUpdate('p1', PHOTO_A);

    const person = readPerson('p1');
    expect(applied).toBe(true);
    expect(person.infoUpdatedAt).toBeGreaterThanOrEqual(floor);
  });

  it('should reject a blank photo or an unknown person (no write)', async () => {
    seedPerson('p1', { photoUri: PHOTO_A });

    const blank = await applyContactPhotoUpdate('p1', '   ');
    const unknown = await applyContactPhotoUpdate('nope', PHOTO_B);

    const person = readPerson('p1');
    expect(blank).toBe(false);
    expect(unknown).toBe(false);
    expect(person.photoUri).toBe(PHOTO_A); // untouched
  });
});

describe('applyInfoAnswerToPerson photo (Capability B — shared vCard avatar, fill-empty)', () => {
  it('should fill an empty photo from a shared card AND stamp info_updated_at', async () => {
    seedPerson('p1', { photoUri: null });
    const floor = Date.now();

    const applied = await applyInfoAnswerToPerson('p1', { photo: PHOTO_A });

    const person = readPerson('p1');
    expect(applied).toBe(true);
    expect(person.photoUri).toBe(PHOTO_A);
    expect(person.infoUpdatedAt).toBeGreaterThanOrEqual(floor);
    expect(isRecentlyUpdated(person.infoUpdatedAt, Date.now())).toBe(true);
    // A tokenless shared vCard is NOT a request completion → no request-answer stamp.
    expect(person.infoRequestAnsweredAt).toBeNull();
  });

  it('should NOT clobber an existing photo — a photo-only shared card for someone who has one is a no-op', async () => {
    seedPerson('p1', { photoUri: PHOTO_A });

    const applied = await applyInfoAnswerToPerson('p1', { photo: PHOTO_B });

    const person = readPerson('p1');
    expect(applied).toBe(false); // nothing else to apply, photo protected → no-op
    expect(person.photoUri).toBe(PHOTO_A); // existing avatar untouched
    expect(person.infoUpdatedAt).toBeNull(); // no stamp
  });
});

/**
 * The "Updated" pill must mean ONE thing: this person's contact information changed. It used to be
 * derived from `infoUpdatedAt`, which is really "surface them in New and Updated" — a broader idea that
 * a photo refresh legitimately sets. So the pill appeared for people whose details had not changed.
 *
 * These assert the two stamps have genuinely come apart: the surfacing stamp keeps its old behavior on
 * every path, while the badge stamp is set only by a real field write.
 */
describe('the "Updated" pill means an INFORMATION change, not merely "surfaced"', () => {
  const badgeOn = (id: string): boolean =>
    isRecentlyUpdatedForBadge(readPerson(id).infoFieldsUpdatedAt, Date.now());

  it('a photo-only refresh surfaces the friend but does NOT badge them', async () => {
    // The avatar poll's whole purpose is the New and Updated surfacing, so that must survive; it is only
    // the claim "their information changed" that was wrong.
    seedPerson('p1', { photoUri: null });

    await applyContactPhotoUpdate('p1', PHOTO_A);

    const person = readPerson('p1');
    expect(isRecentlyUpdated(person.infoUpdatedAt, Date.now())).toBe(true); // still surfaced
    expect(badgeOn('p1')).toBe(false); // but not announced as updated
  });

  it('a photo-only SHARED CARD surfaces the friend but does NOT badge them', async () => {
    seedPerson('p1', { photoUri: null });

    await applyInfoAnswerToPerson('p1', { photo: PHOTO_A });

    expect(isRecentlyUpdated(readPerson('p1').infoUpdatedAt, Date.now())).toBe(true);
    expect(badgeOn('p1')).toBe(false);
  });

  it('a real ADDRESS from a shared card DOES badge them', async () => {
    seedPerson('p1');
    const floor = Date.now();

    const applied = await applyInfoAnswerToPerson('p1', {
      mailing_address: '8999B Trudy’s Lndg, Whistler, BC, V8E 0G6',
    });

    const person = readPerson('p1');
    expect(applied).toBe(true);
    expect(person.infoFieldsUpdatedAt).toBeGreaterThanOrEqual(floor);
    expect(badgeOn('p1')).toBe(true);
  });

  it('a real BIRTHDAY DOES badge them', async () => {
    seedPerson('p1');

    const applied = await applyInfoAnswerToPerson('p1', { birthday: { month: 4, day: 12 } });

    expect(applied).toBe(true);
    expect(badgeOn('p1')).toBe(true);
  });

  it('a real NAME change DOES badge them', async () => {
    seedPerson('p1');

    const applied = await applyInfoAnswerToPerson('p1', { name: 'Ada Lovelace' });

    expect(applied).toBe(true);
    expect(badgeOn('p1')).toBe(true);
  });

  it('a real EMAIL / PHONE DOES badge them', async () => {
    seedPerson('p1');

    const applied = await applyInfoAnswerToPerson('p1', {
      email: 'ada@example.com',
      phone: '+15551234567',
    });

    expect(applied).toBe(true);
    expect(badgeOn('p1')).toBe(true);
  });

  it('an address AND a photo together badge them — the photo does not cancel the real change', async () => {
    seedPerson('p1', { photoUri: null });

    await applyInfoAnswerToPerson('p1', {
      photo: PHOTO_A,
      mailing_address: 'Vancouver, BC, Canada',
    });

    const person = readPerson('p1');
    expect(person.photoUri).toBe(PHOTO_A);
    expect(badgeOn('p1')).toBe(true);
  });

  /**
   * The pill announces what the user did NOT do. Editing your own friend's card is the clearest case of
   * that: you were there, you typed it, and a badge telling you about it is noise.
   *
   * These setters are the primitives the friend card calls straight from `person/[id].tsx` and
   * `BirthdayAssignPicker`. The automated callers reach the very same setters, but only ever through
   * `desktop-write-bridge`, which is where the stamp lives — so these tests pin down that the primitives
   * themselves stay silent, which is what keeps a manual edit unbadged.
   */
  describe('a MANUAL edit on the friend card stays unbadged', () => {
    it('should not badge a birthday the user picked themselves', async () => {
      seedPerson('p1');

      await setBirthday('p1', { month: 4, day: 12, year: 1970 });

      const person = readPerson('p1');
      expect(person.birthdayMonth).toBe(4); // the edit really landed
      expect(person.infoFieldsUpdatedAt).toBeNull(); // …and said nothing about it
      expect(badgeOn('p1')).toBe(false);
    });

    it('should not badge a phone, email, or address the user typed in', async () => {
      seedPerson('p1');

      await setContactDetail('p1', 'phone', '+15551234567');
      await setContactDetail('p1', 'email', 'ada@example.com');
      await setMailingAddress('p1', 'Vancouver, BC, Canada');

      expect(readPerson('p1').infoFieldsUpdatedAt).toBeNull();
      expect(badgeOn('p1')).toBe(false);
    });

    it('should not badge a birthday the user CLEARED', async () => {
      seedPerson('p1');
      await setBirthday('p1', { month: 4, day: 12, year: 1970 });

      await setBirthday('p1', null);

      expect(readPerson('p1').infoFieldsUpdatedAt).toBeNull();
      expect(badgeOn('p1')).toBe(false);
    });
  });
});
