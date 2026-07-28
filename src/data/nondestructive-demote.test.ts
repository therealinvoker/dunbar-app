/**
 * @jest-environment node
 */
/// <reference types="jest" />

// The import-anchor demote used to DESTROY its own evidence: it deleted the
// `import` touchpoint and overwrote the person's real `lastContactAt` with their
// `createdAt`, so a wrong demote (and `isUnverifiedContactImportAnchor` is known
// to be over-broad) was unrecoverable without a re-import. It now TOMBSTONES the
// touchpoint and stashes the anchor it replaced.
//
// These run against a REAL SQLite through the sql.js sync adapter — the same
// engine the desktop path uses — because the whole point is what the rows look
// like after the pass, which a mocked db can't prove. Node env so sql.js loads
// its asm.js build via fs (see `sqljs-driver.test.ts` for the rationale).

import { drizzle } from 'drizzle-orm/expo-sqlite';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

// The repository reads `db`/`expoDb` from this module. sql.js init is async but
// jest.mock factories are sync, so hand back a mutable holder and populate it in
// `beforeEach` once the client exists (babel compiles the named imports to live
// property reads, so the repository sees the assigned values).
const dbHolder: { db: unknown; expoDb: unknown; hasDatabase: boolean } = {
  db: null,
  expoDb: null,
  hasDatabase: false,
};
jest.mock('@/data/db', () => dbHolder);
// The native change-listener attach is a load-time side effect in the store; the
// sql.js client has no such listener, so stub the native module to a no-op.
jest.mock('@/data/native-sqlite', () => ({
  openDatabaseSync: jest.fn(),
  addDatabaseChangeListener: jest.fn(() => ({ remove: jest.fn() })),
}));

// Imported AFTER the mocks above are registered (jest hoists the mocks).
/* eslint-disable import/first */
import {
  countDemotedContactAnchors,
  getPerson,
  importedTouchpointId,
  reconcileImportedTouchpoints,
  restoreDemotedContactAnchors,
} from './repository';
/* eslint-enable import/first */

let SQL: SqlJsStatic;
let client: SqlJsClient;

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_700_000_000_000;
/** The genuine last-contact date the import resolved — the thing that used to be destroyed. */
const REAL_DATE = NOW - 200 * DAY;
/** Far enough from REAL_DATE that the `createdAt` window can't explain the anchor away. */
const CREATED_AT = NOW - 400 * DAY;

type PersonSeed = {
  id?: string;
  source?: string;
  lastContactAt?: number;
  createdAt?: number;
  contactAnchorReal?: number;
  anchorPhaseZero?: number;
};

/** Seed one person; defaults describe the exact row the over-broad rule demotes. */
function seedPerson(over: PersonSeed = {}): string {
  const id = over.id ?? 'p1';
  client.runSync(
    `INSERT INTO people (id, name, initials, circle, cadence, last_contact_at,
       contact_anchor_real, anchor_phase_zero, source, created_at)
     VALUES (?, ?, ?, 'inner', 'Weekly', ?, ?, ?, ?, ?)`,
    [
      id,
      `Person ${id}`,
      'PX',
      over.lastContactAt ?? REAL_DATE,
      over.contactAnchorReal ?? 1,
      over.anchorPhaseZero ?? 1,
      over.source ?? 'contacts',
      over.createdAt ?? CREATED_AT,
    ],
  );
  return id;
}

/** Seed the synthetic `import` touchpoint that holds the person's resolved date. */
function seedImportTouchpoint(personId: string, occurredAt = REAL_DATE): string {
  const id = importedTouchpointId(personId);
  client.runSync(
    `INSERT INTO touchpoints (id, person_id, kind, detail, occurred_at, source)
     VALUES (?, ?, 'Imported', 'from your history', ?, 'import')`,
    [id, personId, occurredAt],
  );
  return id;
}

/** Seed a genuine logged interaction, which corroborates the anchor and blocks the demote. */
function seedGenuineTouchpoint(personId: string, occurredAt = REAL_DATE): void {
  client.runSync(
    `INSERT INTO touchpoints (id, person_id, kind, detail, occurred_at, source)
     VALUES (?, ?, 'Texted', '', ?, 'manual')`,
    [`real_${personId}`, personId, occurredAt],
  );
}

function readPerson(id: string) {
  return client.getFirstSync<{
    last_contact_at: number;
    contact_anchor_real: number;
    anchor_phase_zero: number;
    demoted_last_contact_at: number | null;
    demoted_anchor_phase_zero: number | null;
  }>('SELECT * FROM people WHERE id = ?', [id]);
}

function readTouchpoint(id: string) {
  return client.getFirstSync<{ id: string; occurred_at: number; demoted_at: number | null }>(
    'SELECT * FROM touchpoints WHERE id = ?',
    [id],
  );
}

function countTouchpoints(): number {
  return client.getFirstSync<{ c: number }>('SELECT COUNT(*) AS c FROM touchpoints')?.c ?? 0;
}

beforeAll(async () => {
  SQL = await initSqlJs();
});

beforeEach(() => {
  client = createSqlJsClient(SQL, null);
  client.execSync(DDL);
  dbHolder.db = drizzle(client as never, { schema });
  dbHolder.expoDb = client;
  dbHolder.hasDatabase = true;
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('reconcileImportedTouchpoints — the demote keeps its evidence', () => {
  it('should tombstone the offending touchpoint instead of deleting the row', () => {
    const personId = seedPerson();
    const touchpointId = seedImportTouchpoint(personId);

    reconcileImportedTouchpoints();

    const row = readTouchpoint(touchpointId);
    const remaining = countTouchpoints();

    expect(row).toBeDefined();
    expect(row?.demoted_at).toBe(NOW);
    expect(remaining).toBe(1);
  });

  it('should stash the real last-contact date the demote replaced', () => {
    const personId = seedPerson();
    seedImportTouchpoint(personId);

    reconcileImportedTouchpoints();

    const row = readPerson(personId);

    expect(row?.demoted_last_contact_at).toBe(REAL_DATE);
    expect(row?.demoted_anchor_phase_zero).toBe(1);
  });

  it('should leave the LIVE anchor columns exactly as the destructive pass left them', () => {
    const personId = seedPerson();
    seedImportTouchpoint(personId);

    reconcileImportedTouchpoints();

    const row = readPerson(personId);

    expect(row?.contact_anchor_real).toBe(0);
    expect(row?.anchor_phase_zero).toBe(0);
    expect(row?.last_contact_at).toBe(CREATED_AT);
  });

  it('should still read as never-contacted, with the rhythm aging from the add date', async () => {
    const personId = seedPerson();
    seedImportTouchpoint(personId);

    reconcileImportedTouchpoints();
    const person = await getPerson(personId);

    expect(person?.hasRealContact).toBe(false);
    expect(person?.lastContactAt).toBe(CREATED_AT);
    expect(person?.lastContactDays).toBe(400);
  });

  it('should keep the tombstoned touchpoint out of the person timeline', async () => {
    const personId = seedPerson();
    seedImportTouchpoint(personId);

    reconcileImportedTouchpoints();
    const person = await getPerson(personId);

    expect(person?.touchpoints).toEqual([]);
  });

  it('should report nothing to do on a second run, leaving every row untouched', () => {
    const personId = seedPerson();
    const touchpointId = seedImportTouchpoint(personId);
    reconcileImportedTouchpoints();
    const afterFirst = readPerson(personId);

    jest.spyOn(Date, 'now').mockReturnValue(NOW + DAY);
    const secondRunChanges = reconcileImportedTouchpoints();
    const thirdRunChanges = reconcileImportedTouchpoints();

    const afterThird = readPerson(personId);
    const tombstone = readTouchpoint(touchpointId);

    expect(secondRunChanges).toBe(0);
    expect(thirdRunChanges).toBe(0);
    expect(afterThird).toEqual(afterFirst);
    expect(tombstone?.demoted_at).toBe(NOW);
  });

  it('should hold the touchpoint count steady across repeated passes', () => {
    seedImportTouchpoint(seedPerson({ id: 'a' }));
    seedImportTouchpoint(seedPerson({ id: 'b' }));
    seedImportTouchpoint(seedPerson({ id: 'c' }));
    const before = countTouchpoints();

    reconcileImportedTouchpoints();
    const afterFirst = countTouchpoints();
    reconcileImportedTouchpoints();
    const afterSecond = countTouchpoints();

    expect(before).toBe(3);
    expect(afterFirst).toBe(3);
    expect(afterSecond).toBe(3);
  });

  it('should leave a corroborated anchor alone (no tombstone, no stash)', () => {
    const personId = seedPerson();
    const touchpointId = seedImportTouchpoint(personId);
    seedGenuineTouchpoint(personId);

    reconcileImportedTouchpoints();

    const person = readPerson(personId);
    const touchpoint = readTouchpoint(touchpointId);

    expect(person?.contact_anchor_real).toBe(1);
    expect(person?.last_contact_at).toBe(REAL_DATE);
    expect(person?.demoted_last_contact_at).toBeNull();
    expect(touchpoint?.demoted_at).toBeNull();
  });

  it('should still re-date a drifted genuine anchor rather than tombstone it', () => {
    const personId = seedPerson({ source: 'spreadsheet' });
    const touchpointId = seedImportTouchpoint(personId, REAL_DATE - 10 * DAY);

    const changed = reconcileImportedTouchpoints();

    const touchpoint = readTouchpoint(touchpointId);

    expect(changed).toBe(1);
    expect(touchpoint?.occurred_at).toBe(REAL_DATE);
    expect(touchpoint?.demoted_at).toBeNull();
  });

  it('should tombstone rather than delete an orphaned touchpoint on a placeholder person', () => {
    const personId = seedPerson({ contactAnchorReal: 0, lastContactAt: CREATED_AT });
    const touchpointId = seedImportTouchpoint(personId);

    reconcileImportedTouchpoints();

    const touchpoint = readTouchpoint(touchpointId);
    const person = readPerson(personId);

    expect(touchpoint?.demoted_at).toBe(NOW);
    // Nothing to stash: this person was already a placeholder before the pass ran.
    expect(person?.demoted_last_contact_at).toBeNull();
  });
});

describe('restoreDemotedContactAnchors — the demote is reversible', () => {
  it('should count the people whose real date is still recoverable', () => {
    seedImportTouchpoint(seedPerson({ id: 'a' }));
    seedImportTouchpoint(seedPerson({ id: 'b' }));
    seedGenuineTouchpoint(seedPerson({ id: 'c' }));

    reconcileImportedTouchpoints();
    const recoverable = countDemotedContactAnchors();

    expect(recoverable).toBe(2);
  });

  it('should put back the real date, the real flag and the phase flag', () => {
    const personId = seedPerson();
    seedImportTouchpoint(personId);
    reconcileImportedTouchpoints();

    const result = restoreDemotedContactAnchors();

    const row = readPerson(personId);

    expect(result.restoredPeople).toBe(1);
    expect(row?.last_contact_at).toBe(REAL_DATE);
    expect(row?.contact_anchor_real).toBe(1);
    expect(row?.anchor_phase_zero).toBe(1);
  });

  it('should clear the stash so the row reads as plainly not demoted', () => {
    const personId = seedPerson();
    seedImportTouchpoint(personId);
    reconcileImportedTouchpoints();

    restoreDemotedContactAnchors();

    const row = readPerson(personId);
    const stillRecoverable = countDemotedContactAnchors();

    expect(row?.demoted_last_contact_at).toBeNull();
    expect(row?.demoted_anchor_phase_zero).toBeNull();
    expect(stillRecoverable).toBe(0);
  });

  it('should lift the tombstone and return the touchpoint to the timeline', async () => {
    const personId = seedPerson();
    const touchpointId = seedImportTouchpoint(personId);
    reconcileImportedTouchpoints();

    const result = restoreDemotedContactAnchors();

    const touchpoint = readTouchpoint(touchpointId);
    const person = await getPerson(personId);

    expect(result.restoredTouchpoints).toBe(1);
    expect(touchpoint?.demoted_at).toBeNull();
    expect(person?.touchpoints).toHaveLength(1);
  });

  it('should restore the whole person as they read before the demote', async () => {
    const personId = seedPerson();
    seedImportTouchpoint(personId);
    const before = await getPerson(personId);

    reconcileImportedTouchpoints();
    restoreDemotedContactAnchors();

    const after = await getPerson(personId);

    expect(after).toEqual(before);
  });

  it('should restore only the people it is given', () => {
    seedImportTouchpoint(seedPerson({ id: 'a' }));
    seedImportTouchpoint(seedPerson({ id: 'b' }));
    reconcileImportedTouchpoints();

    const result = restoreDemotedContactAnchors(['a']);

    const restored = readPerson('a');
    const untouched = readPerson('b');

    expect(result.restoredPeople).toBe(1);
    expect(restored?.contact_anchor_real).toBe(1);
    expect(untouched?.contact_anchor_real).toBe(0);
    expect(untouched?.demoted_last_contact_at).toBe(REAL_DATE);
  });

  it('should be a no-op when nothing is demoted', () => {
    seedGenuineTouchpoint(seedPerson());

    const result = restoreDemotedContactAnchors();

    expect(result).toEqual({ restoredPeople: 0, restoredTouchpoints: 0 });
  });

  it('should keep a newer real date the row picked up after the demote', () => {
    const personId = seedPerson();
    seedImportTouchpoint(personId);
    reconcileImportedTouchpoints();
    // What a device sync does to a demoted row: `mergeContactAnchor` is
    // promote-only, so a peer still holding a real anchor wins.
    const newerDate = REAL_DATE + 30 * DAY;
    client.runSync('UPDATE people SET last_contact_at = ?, contact_anchor_real = 1 WHERE id = ?', [
      newerDate,
      personId,
    ]);

    restoreDemotedContactAnchors();

    const row = readPerson(personId);

    expect(row?.last_contact_at).toBe(newerDate);
  });
});

describe('re-demoting a row a sync promoted back', () => {
  it('should keep the better of the two real dates in the stash', () => {
    const personId = seedPerson();
    seedImportTouchpoint(personId);
    reconcileImportedTouchpoints();
    // A sync promotes the person back AND restores a live import touchpoint from
    // the peer, so the pass gets a second crack at the same row.
    const newerDate = REAL_DATE + 30 * DAY;
    client.runSync('UPDATE people SET last_contact_at = ?, contact_anchor_real = 1 WHERE id = ?', [
      newerDate,
      personId,
    ]);
    client.runSync('UPDATE touchpoints SET demoted_at = NULL WHERE person_id = ?', [personId]);

    reconcileImportedTouchpoints();

    const row = readPerson(personId);

    expect(row?.demoted_last_contact_at).toBe(newerDate);
    expect(row?.contact_anchor_real).toBe(0);
  });

  it('should never overwrite the stash with the placeholder it just wrote', () => {
    const personId = seedPerson();
    seedImportTouchpoint(personId);
    reconcileImportedTouchpoints();
    // Re-liven the touchpoint WITHOUT promoting the person: the pass must skip a
    // row that is already a placeholder rather than stash `createdAt` over the
    // real date.
    client.runSync('UPDATE touchpoints SET demoted_at = NULL WHERE person_id = ?', [personId]);

    reconcileImportedTouchpoints();

    const row = readPerson(personId);

    expect(row?.demoted_last_contact_at).toBe(REAL_DATE);
  });
});
