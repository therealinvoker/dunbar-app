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
import {
  BACKFILL_CONTACT_POINTS_SQL,
  DEDUPE_CONTACT_POINTS_SQL,
  NORMALIZE_AVATAR_PATHS_SQL,
  REHOME_SELF_RELATIONSHIPS_SQL,
} from './migrations';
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

  it('should NOT mint a second row when the same email already exists under a different id', () => {
    // THE ~35MB-PER-IDLE-SYNC BUG. `INSERT OR IGNORE` only ignores a collision on the row ID, but
    // this is not the only writer of the value — the calendar importer mints `cp_cal_<email>_…`, and
    // an identity merge carries an absorbed person's points onto the survivor under their original
    // ids. The desktop re-runs this backfill on every `/sync-push` hydrate, so each duplicate came
    // straight back, and because `hasSnapshotDelta` keys contact points by row id those extra ids
    // made every idle pass a non-empty delta → auto-apply → 20.6MB push → hydrate → re-mint.
    addPersonContact('p1', null, 'ada@example.com');
    client.runSync(
      `INSERT INTO contact_points (id, person_id, kind, value, normalized_key, is_primary, label, created_at)
       VALUES ('cp_cal_ada@example.com_email_primary', 'p1', 'email', 'ada@example.com', 'ada@example.com', 1, NULL, 100)`,
    );

    backfill();

    const points = pointsOf('p1');

    expect(points).toHaveLength(1);
    expect(points[0].id).toBe('cp_cal_ada@example.com_email_primary');
  });

  it('should match on the NORMALIZED value, not the stored spelling', () => {
    // The existing row and the person row disagree on case/whitespace, which is exactly how these
    // duplicates arose — two writers normalising at different moments.
    addPersonContact('p1', '+1 (604) 555-1234', '  Ada@Example.COM ');
    client.runSync(
      `INSERT INTO contact_points (id, person_id, kind, value, normalized_key, is_primary, label, created_at)
       VALUES ('cp_other_email', 'p1', 'email', 'ada@example.com', 'ada@example.com', 0, NULL, 100),
              ('cp_other_phone', 'p1', 'phone', '6045551234', '6045551234', 0, NULL, 100)`,
    );

    backfill();

    const points = pointsOf('p1');

    expect(points.map((p) => p.id).sort()).toEqual(['cp_other_email', 'cp_other_phone']);
  });
});

describe('DEDUPE_CONTACT_POINTS_SQL — collapsing value-duplicate contact points', () => {
  function addPoint(id: string, personId: string, kind: string, key: string, isPrimary: number): void {
    client.runSync(
      `INSERT INTO contact_points (id, person_id, kind, value, normalized_key, is_primary, label, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, 100)`,
      [id, personId, kind, key, key, isPrimary],
    );
  }

  function dedupe(): void {
    for (const sql of DEDUPE_CONTACT_POINTS_SQL) client.execSync(sql);
  }

  function idsOf(personId: string): string[] {
    return client
      .getAllSync<{ id: string }>('SELECT id FROM contact_points WHERE person_id = ? ORDER BY id', [personId])
      .map((r) => r.id);
  }

  it('should keep exactly one row per (person, kind, normalized value)', () => {
    addPoint('cp_cal_ada@example.com_email_primary', 'p1', 'email', 'ada@example.com', 1);
    addPoint('cp_p1_email_primary', 'p1', 'email', 'ada@example.com', 1);

    dedupe();

    // Lowest id wins the tie — the same survivor both devices pick, which is what stops each side
    // reading the other's copy as a delta. Verified against the live pair: all 9 real duplicates
    // resolved to exactly the row the phone had already kept.
    expect(idsOf('p1')).toEqual(['cp_cal_ada@example.com_email_primary']);
  });

  it('should prefer the primary row over a non-primary duplicate', () => {
    addPoint('cp_aaa_first', 'p1', 'email', 'ada@example.com', 0);
    addPoint('cp_zzz_primary', 'p1', 'email', 'ada@example.com', 1);

    dedupe();

    expect(idsOf('p1')).toEqual(['cp_zzz_primary']);
  });

  it('should leave distinct values, kinds and people alone', () => {
    addPoint('cp_1', 'p1', 'email', 'ada@example.com', 1);
    addPoint('cp_2', 'p1', 'email', 'grace@example.com', 0);
    addPoint('cp_3', 'p1', 'phone', 'ada@example.com', 0);
    addPoint('cp_4', 'p2', 'email', 'ada@example.com', 1);

    dedupe();

    expect(idsOf('p1')).toEqual(['cp_1', 'cp_2', 'cp_3']);
    expect(idsOf('p2')).toEqual(['cp_4']);
  });

  it('should be idempotent — a second run deletes nothing', () => {
    addPoint('cp_a', 'p1', 'email', 'ada@example.com', 1);
    addPoint('cp_b', 'p1', 'email', 'ada@example.com', 1);

    dedupe();
    const afterFirst = idsOf('p1');
    dedupe();
    const afterSecond = idsOf('p1');

    expect(afterFirst).toEqual(['cp_a']);
    expect(afterSecond).toEqual(afterFirst);
  });

  it('should never collapse rows whose value did not normalize', () => {
    // Two rows sharing an empty key are two DIFFERENT unnormalizable values, not a duplicate.
    // Collapsing them would silently drop a handle the user can still see.
    addPoint('cp_n1', 'p1', 'email', '', 0);
    addPoint('cp_n2', 'p1', 'email', '', 0);

    dedupe();

    expect(idsOf('p1')).toEqual(['cp_n1', 'cp_n2']);
  });
});

describe('REHOME_SELF_RELATIONSHIPS_SQL — family written against the synthetic "You" id', () => {
  const SELF = 'contact_33BBCB4E';

  function designateSelf(id: string): void {
    client.runSync('INSERT INTO settings (key, value) VALUES (?, ?)', ['user_self_person_id', id]);
  }

  function addRelationshipRow(personId: string, name: string, relationship: string): void {
    client.runSync(
      `INSERT INTO relationships (id, person_id, name, normalized_name, relationship, source, created_at)
       VALUES (?, ?, ?, ?, ?, 'assistant', 0)`,
      [
        `rel_${personId}_${name.toLowerCase()}_${relationship.toLowerCase()}`,
        personId,
        name,
        name.toLowerCase(),
        relationship,
      ],
    );
  }

  function rehome(): void {
    for (const sql of REHOME_SELF_RELATIONSHIPS_SQL) client.execSync(sql);
  }

  function rows(): { id: string; person_id: string; name: string }[] {
    return client.getAllSync('SELECT id, person_id, name FROM relationships ORDER BY id');
  }

  it('should re-point a sentinel row onto the designated self person and re-key its id', () => {
    addPerson(SELF, null);
    designateSelf(SELF);
    addRelationshipRow('you', 'Ellie', 'daughter');

    rehome();

    // The id must be re-derived from the new owner, or the next identical write computes a different
    // id, finds nothing, and inserts a duplicate.
    expect(rows()).toEqual([
      { id: `rel_${SELF}_ellie_daughter`, person_id: SELF, name: 'Ellie' },
    ]);
  });

  it('should resolve the owner by DESIGNATION, never by a matching name', () => {
    // The mail-derived junk rows a real database carries. A name match would pick one of these.
    addPerson('gmail_ryan.holmes@hootsuite.com', null);
    addPerson('gmail_testflight', null);
    addPerson(SELF, null);
    designateSelf(SELF);
    addRelationshipRow('you', 'Ellie', 'daughter');

    rehome();

    expect(rows()[0].person_id).toBe(SELF);
  });

  it('should do nothing when no self person is designated — never guess, never delete', () => {
    addPerson(SELF, null);
    addRelationshipRow('you', 'Ellie', 'daughter');

    rehome();

    expect(rows()).toEqual([{ id: 'rel_you_ellie_daughter', person_id: 'you', name: 'Ellie' }]);
  });

  it('should do nothing when the designated row is missing or hidden', () => {
    addPerson(SELF, null);
    client.runSync('UPDATE people SET hidden = 1 WHERE id = ?', [SELF]);
    designateSelf(SELF);
    addRelationshipRow('you', 'Ellie', 'daughter');

    rehome();

    expect(rows()[0].person_id).toBe('you');
  });

  it('should collapse a sentinel row the self card already records', () => {
    addPerson(SELF, null);
    designateSelf(SELF);
    addRelationshipRow(SELF, 'Ellie', 'daughter');
    addRelationshipRow('you', 'Ellie', 'daughter');

    rehome();

    expect(rows()).toEqual([{ id: `rel_${SELF}_ellie_daughter`, person_id: SELF, name: 'Ellie' }]);
  });

  it('should leave valid rows and NON-sentinel orphans alone', () => {
    addPerson(SELF, null);
    addPerson('p1', null);
    designateSelf(SELF);
    addRelationshipRow('p1', 'Tommy', 'son');
    // A relationship stranded by a deleted contact. Re-homing it onto the user's own card would
    // invent family they never had, so only the sentinel is ever in scope.
    addRelationshipRow('deleted_contact', 'Nina', 'wife');

    rehome();

    const byName = Object.fromEntries(rows().map((r) => [r.name, r.person_id]));
    expect(byName).toEqual({ Tommy: 'p1', Nina: 'deleted_contact' });
  });

  it('should be idempotent — a second run changes nothing', () => {
    addPerson(SELF, null);
    designateSelf(SELF);
    addRelationshipRow('you', 'Ellie', 'daughter');

    rehome();
    const afterFirst = rows();
    rehome();

    expect(rows()).toEqual(afterFirst);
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
