/**
 * @jest-environment node
 */
/// <reference types="jest" />

// Runs the avatar-path migration against a REAL SQLite engine (the same
// pure-JS asm.js build `sqljs-driver.test.ts` uses — jest-expo's hybrid sandbox
// can't instantiate the WASM one) so `instr`/`substr`/`length` are exercised
// for real rather than asserted against a hand-rolled string mock.

import { type SqlJsStatic } from 'sql.js';

import { DDL } from './ddl';
import { BACKFILL_CONTACT_POINTS_SQL, NORMALIZE_AVATAR_PATHS_SQL } from './migrations';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

/** A path exactly as older builds persisted it, container UUID and all. */
const LEGACY_ABSOLUTE =
  'file:///var/mobile/Containers/Data/Application/56100884-6059-4440-B7EB-08D903F24F48/Documents/contact-avatars/contact_65E92BDF.png';

let SQL: SqlJsStatic;
let client: SqlJsClient;

function addPerson(id: string, photoUri: string | null): void {
  client.runSync(
    `INSERT INTO people (id, name, initials, circle, cadence, last_contact_at, created_at, photo_uri)
     VALUES (?, ?, ?, 'friends', 'monthly', 0, 0, ?)`,
    [id, id, 'XX', photoUri],
  );
}

function photoUriOf(id: string): string | null {
  const row = client.getFirstSync<{ photo_uri: string | null }>(
    'SELECT photo_uri FROM people WHERE id = ?',
    [id],
  );
  return row?.photo_uri ?? null;
}

function migrate(): void {
  for (const sql of NORMALIZE_AVATAR_PATHS_SQL) client.execSync(sql);
}

beforeAll(async () => {
  SQL = await initSqlJs();
});

beforeEach(() => {
  client = createSqlJsClient(SQL, null);
  client.execSync(DDL);
});

describe('NORMALIZE_AVATAR_PATHS_SQL — people.photo_uri', () => {
  it('should rewrite an absolute container path to the relative reference', () => {
    addPerson('p1', LEGACY_ABSOLUTE);

    migrate();

    const stored = photoUriOf('p1');

    expect(stored).toBe('contact-avatars/contact_65E92BDF.png');
  });

  it('should leave photos that are not our avatar files untouched', () => {
    addPerson('data', 'data:image/png;base64,QUJD');
    addPerson('remote', 'https://cdn.example/a.png');
    addPerson('cache', '/var/mobile/Library/Caches/Contacts/thumb.png');
    addPerson('none', null);

    migrate();

    const data = photoUriOf('data');
    const remote = photoUriOf('remote');
    const cache = photoUriOf('cache');
    const none = photoUriOf('none');

    expect(data).toBe('data:image/png;base64,QUJD');
    expect(remote).toBe('https://cdn.example/a.png');
    expect(cache).toBe('/var/mobile/Library/Caches/Contacts/thumb.png');
    expect(none).toBeNull();
  });

  it('should be idempotent across repeated launches', () => {
    addPerson('p1', LEGACY_ABSOLUTE);

    migrate();
    const afterFirst = photoUriOf('p1');
    migrate();
    const afterSecond = photoUriOf('p1');

    expect(afterFirst).toBe('contact-avatars/contact_65E92BDF.png');
    expect(afterSecond).toBe(afterFirst);
  });

  it('should normalize a whole address book without touching any other column', () => {
    addPerson('a', LEGACY_ABSOLUTE);
    addPerson(
      'b',
      'file:///var/mobile/Containers/Data/Application/OTHER/Documents/contact-avatars/contact_D444E312ABPerson.png',
    );

    migrate();

    const rewritten = client
      .getAllSync<{ photo_uri: string }>('SELECT photo_uri FROM people ORDER BY id')
      .map((r) => r.photo_uri);
    const names = client
      .getAllSync<{ name: string }>('SELECT name FROM people ORDER BY id')
      .map((r) => r.name);

    expect(rewritten).toEqual([
      'contact-avatars/contact_65E92BDF.png',
      'contact-avatars/contact_D444E312ABPerson.png',
    ]);
    expect(names).toEqual(['a', 'b']);
  });
});

describe('thumbnail backfill candidates — SQLite semantics', () => {
  // Mirrors the predicate in `listThumbnailBackfillCandidates`. The backfill has
  // no separate checkpoint: this query IS its cursor, so which rows SQLite
  // includes is the whole resumability and don't-retry-forever contract.
  const CANDIDATES_SQL = `SELECT id FROM people
     WHERE photo_thumb IS NULL
       AND photo_uri IS NOT NULL AND photo_uri != ''
       AND photo_uri NOT LIKE 'data:%'
       AND photo_uri NOT LIKE 'http%'
     ORDER BY id LIMIT ?`;

  function addPersonWithThumb(id: string, photoUri: string | null, thumb: string | null): void {
    addPerson(id, photoUri);
    client.runSync('UPDATE people SET photo_thumb = ? WHERE id = ?', [thumb, id]);
  }

  function candidates(limit = 100): string[] {
    return client.getAllSync<{ id: string }>(CANDIDATES_SQL, [limit]).map((r) => r.id);
  }

  it('should offer the column to installs created before it existed', () => {
    // The DDL is what a fresh install gets; `ensureColumn` covers upgrades.
    addPersonWithThumb('p1', 'contact-avatars/a.png', null);

    const pending = candidates();

    expect(pending).toEqual(['p1']);
  });

  it('should skip a row whose thumbnail has already been generated', () => {
    addPersonWithThumb('done', 'contact-avatars/a.png', 'data:image/jpeg;base64,AAAA');

    const pending = candidates();

    expect(pending).toEqual([]);
  });

  it('should skip a row marked as permanently unencodable', () => {
    addPersonWithThumb('failed', 'contact-avatars/gone.png', '');

    const pending = candidates();

    // The empty marker is what stops a deleted or corrupt photo from being
    // retried on every single launch. SQLite must not confuse it with NULL.
    expect(pending).toEqual([]);
  });

  it('should skip photos that are already inline or still remote', () => {
    addPersonWithThumb('inline', 'data:image/jpeg;base64,AAAA', null);
    addPersonWithThumb('remote', 'https://cdn.example/a.png', null);
    addPersonWithThumb('none', null, null);
    addPersonWithThumb('blank', '', null);

    const pending = candidates();

    // An inline photo already syncs as-is; a remote one is localized first by
    // `localizeRemoteContactPhotos` and becomes a candidate on a later pass.
    expect(pending).toEqual([]);
  });

  it('should hand back no more than one chunk of a large address book', () => {
    for (let i = 0; i < 50; i++) addPersonWithThumb(`p${i}`, `contact-avatars/p${i}.png`, null);

    const pending = candidates(12);

    expect(pending).toHaveLength(12);
  });
});

describe('BACKFILL_CONTACT_POINTS_SQL — people.phone/email → contact_points', () => {
  function addPersonContact(id: string, phone: string | null, email: string | null): void {
    client.runSync(
      `INSERT INTO people (id, name, initials, circle, cadence, last_contact_at, created_at, phone, email)
       VALUES (?, ?, 'XX', 'friends', 'monthly', 0, 100, ?, ?)`,
      [id, id, phone, email],
    );
  }

  function backfill(): void {
    for (const sql of BACKFILL_CONTACT_POINTS_SQL) client.execSync(sql);
  }

  function pointsOf(personId: string): { kind: string; value: string; normalized_key: string; is_primary: number; id: string }[] {
    return client.getAllSync(
      'SELECT id, kind, value, normalized_key, is_primary FROM contact_points WHERE person_id = ? ORDER BY kind',
      [personId],
    );
  }

  it('should backfill a primary phone + email as is_primary contact points with normalized keys', () => {
    addPersonContact('p1', '+16045551234', 'Ada@Example.com');

    backfill();

    const points = pointsOf('p1');

    expect(points).toEqual([
      { id: 'cp_p1_email_primary', kind: 'email', value: 'Ada@Example.com', normalized_key: 'ada@example.com', is_primary: 1 },
      { id: 'cp_p1_phone_primary', kind: 'phone', value: '+16045551234', normalized_key: '6045551234', is_primary: 1 },
    ]);
  });

  it('should skip a person with no phone/email (no empty contact points)', () => {
    addPersonContact('none', null, null);
    addPersonContact('blank', '   ', '');

    backfill();

    expect(pointsOf('none')).toEqual([]);
    expect(pointsOf('blank')).toEqual([]);
  });

  it('should be idempotent across repeated launches (deterministic id + INSERT OR IGNORE)', () => {
    addPersonContact('p1', '+16045551234', 'ada@example.com');

    backfill();
    const afterFirst = pointsOf('p1');
    backfill();
    const afterSecond = pointsOf('p1');

    expect(afterFirst).toHaveLength(2);
    expect(afterSecond).toEqual(afterFirst);
  });

  it('should not clobber a user-added extra point for the same person', () => {
    addPersonContact('p1', '+16045551234', null);
    client.runSync(
      `INSERT INTO contact_points (id, person_id, kind, value, normalized_key, is_primary, label, created_at)
       VALUES ('cp_extra', 'p1', 'phone', '+16045559999', '6045559999', 0, 'Work', 100)`,
    );

    backfill();

    const points = pointsOf('p1');
    const extra = points.find((p) => p.id === 'cp_extra');

    // The backfilled primary is added ALONGSIDE the pre-existing extra, untouched.
    expect(points).toHaveLength(2);
    expect(extra?.is_primary).toBe(0);
  });
});

describe('NORMALIZE_AVATAR_PATHS_SQL — the user profile photo in settings', () => {
  it('should rewrite the stored profile image and leave other settings alone', () => {
    client.runSync('INSERT INTO settings (key, value) VALUES (?, ?)', [
      'user_profile_image',
      LEGACY_ABSOLUTE,
    ]);
    client.runSync('INSERT INTO settings (key, value) VALUES (?, ?)', [
      'user_display_name',
      'Ada Lovelace',
    ]);

    migrate();

    const image = client.getFirstSync<{ value: string }>(
      'SELECT value FROM settings WHERE key = ?',
      ['user_profile_image'],
    );
    const name = client.getFirstSync<{ value: string }>('SELECT value FROM settings WHERE key = ?', [
      'user_display_name',
    ]);

    expect(image?.value).toBe('contact-avatars/contact_65E92BDF.png');
    expect(name?.value).toBe('Ada Lovelace');
  });
});
