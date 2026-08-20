/**
 * @jest-environment node
 */
/// <reference types="jest" />

// `reconcileImportedTouchpoints` and `backfillImportedContactTouchpoints` both run
// on EVERY app init and both document themselves as idempotent. They were not: a
// dedupe merge repoints an `import` touchpoint onto the surviving person while
// keeping its `import_<personId>` primary key, so once a later import re-created a
// person under the id that key was minted from, the backfill's write landed on the
// STRANGER's row (stamping the re-created person's date onto it) while the
// re-created person's timeline stayed empty — and the next launch's reconcile
// pushed the stranger's row back onto their own `lastContactAt`. Two genuine row
// writes per launch, forever, each one advancing the `userDataVersion` counter the
// paired call-home uses to decide whether it may offer the cheap digest probe.
//
// These run against a REAL SQLite through the sql.js sync adapter (same rationale
// as `nondestructive-demote.test.ts`): the claim under test is "the second run
// writes no rows", which only a real engine can settle.

import { drizzle } from 'drizzle-orm/expo-sqlite';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

// `expoDb` must be truthy when `store.ts` is first evaluated, because that is when
// it decides whether to attach the change listener that drives `userDataVersion`.
// The real client replaces the placeholder in `beforeEach` (babel compiles the
// named imports to live property reads).
const dbHolder: { db: unknown; expoDb: unknown; hasDatabase: boolean } = {
  db: null,
  expoDb: {},
  hasDatabase: false,
};
jest.mock('@/data/db', () => dbHolder);

type ChangeListener = (event: { tableName: string }) => void;

// Capture the store's change listener so the test can deliver the per-row events the
// native SQLite update hook would. The array lives inside the factory because the
// store attaches its listener while this module's own bindings are still uninitialized.
jest.mock('@/data/native-sqlite', () => {
  const attached: ChangeListener[] = [];
  return {
    openDatabaseSync: jest.fn(),
    addDatabaseChangeListener: jest.fn((cb: ChangeListener) => {
      attached.push(cb);
      return { remove: jest.fn() };
    }),
    /** Test-only handle on whatever the store attached at import time. */
    __changeListeners: attached,
  };
});

// Imported AFTER the mocks above are registered (jest hoists the mocks).
/* eslint-disable import/first */
import {
  backfillImportedContactTouchpoints,
  importedTouchpointId,
  reconcileImportedTouchpoints,
  selectImportedTouchpointId,
} from './repository';
import { getUserDataVersion } from './store';
/* eslint-enable import/first */

const changeListeners = (
  jest.requireMock('@/data/native-sqlite') as { __changeListeners: ChangeListener[] }
).__changeListeners;

let SQL: SqlJsStatic;
let client: SqlJsClient;

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_700_000_000_000;
/** Well clear of every anchor below, so the `createdAt` window never explains one away. */
const CREATED_AT = NOW - 400 * DAY;
/** The surviving merged person's genuine last-contact date. */
const REAL_DATE = NOW - 200 * DAY;
/** The re-created person's date — deliberately different, so a hijack is visible. */
const GHOST_DATE = NOW - 300 * DAY;

type PersonSeed = {
  id: string;
  source?: string;
  lastContactAt?: number;
  createdAt?: number;
  contactAnchorReal?: number;
};

function seedPerson(over: PersonSeed): string {
  client.runSync(
    `INSERT INTO people (id, name, initials, circle, cadence, last_contact_at,
       contact_anchor_real, anchor_phase_zero, source, created_at)
     VALUES (?, ?, ?, 'inner', 'Weekly', ?, ?, 1, ?, ?)`,
    [
      over.id,
      `Person ${over.id}`,
      'PX',
      over.lastContactAt ?? REAL_DATE,
      over.contactAnchorReal ?? 1,
      over.source ?? 'contacts',
      over.createdAt ?? CREATED_AT,
    ],
  );
  return over.id;
}

/** Seed an `import` touchpoint under an EXPLICIT id, so a merge's repointing can be modelled. */
function seedImportTouchpoint(id: string, personId: string, occurredAt: number): string {
  client.runSync(
    `INSERT INTO touchpoints (id, person_id, kind, detail, occurred_at, source)
     VALUES (?, ?, 'Imported', 'from your history', ?, 'import')`,
    [id, personId, occurredAt],
  );
  return id;
}

/** A genuine logged interaction — corroborates the anchor so the demote rule leaves it alone. */
function seedGenuineTouchpoint(personId: string): void {
  client.runSync(
    `INSERT INTO touchpoints (id, person_id, kind, detail, occurred_at, source)
     VALUES (?, ?, 'Texted', '', ?, 'manual')`,
    [`real_${personId}`, personId, REAL_DATE],
  );
}

function readTouchpoint(id: string) {
  return client.getFirstSync<{ person_id: string; occurred_at: number; demoted_at: number | null }>(
    'SELECT * FROM touchpoints WHERE id = ?',
    [id],
  );
}

function liveTouchpointsOf(personId: string) {
  return client.getAllSync<{ id: string; occurred_at: number }>(
    'SELECT id, occurred_at FROM touchpoints WHERE person_id = ? AND demoted_at IS NULL ORDER BY id',
    [personId],
  );
}

/** Rows SQLite has written on this connection — what the native update hook counts. */
function totalChanges(): number {
  return client.getFirstSync<{ c: number }>('SELECT total_changes() AS c')?.c ?? 0;
}

/**
 * Run `fn`, then deliver one change event per row SQLite actually wrote. The native
 * listener fires per row and is the ONLY thing that advances `userDataVersion`, so
 * replaying it here is what makes the digest-gate assertions mean anything. Returns
 * the number of rows written.
 */
function runAndSettle(fn: () => void): number {
  const before = totalChanges();
  fn();
  const written = totalChanges() - before;
  for (let i = 0; i < written; i += 1) {
    changeListeners.forEach((listener) => listener({ tableName: 'touchpoints' }));
  }
  return written;
}

/** One app init's worth of the two routines, in the order `initDatabaseSync` runs them. */
function runInitPass(): { reconciled: number; backfilled: number } {
  let reconciled = 0;
  let backfilled = 0;
  runAndSettle(() => {
    reconciled = reconcileImportedTouchpoints();
    backfilled = backfillImportedContactTouchpoints();
  });
  return { reconciled, backfilled };
}

/**
 * The exact shape found in the live desktop database: `Joel Hansen` (a `contacts`
 * survivor) holds `import_imp_joel@…` because a dedupe merge repointed it, and a
 * later import re-created `imp_joel@…` as its own real-anchored, timeline-empty row.
 */
function seedMergeCollision(): { stranger: string; recreated: string; hijackedId: string } {
  const recreated = seedPerson({
    id: 'imp_ghost@example.com',
    source: 'import',
    lastContactAt: GHOST_DATE,
  });
  const stranger = seedPerson({ id: 'contact_survivor', source: 'contacts' });
  seedGenuineTouchpoint(stranger);
  const hijackedId = seedImportTouchpoint(
    importedTouchpointId(recreated),
    stranger,
    GHOST_DATE, // where the previous launch's backfill left it
  );
  return { stranger, recreated, hijackedId };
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

describe('selectImportedTouchpointId', () => {
  it('should take the deterministic id when nobody holds it', () => {
    const id = selectImportedTouchpointId('p1', new Map());

    expect(id).toBe('import_p1');
  });

  it('should reuse the deterministic id when this person already owns it', () => {
    const id = selectImportedTouchpointId('p1', new Map([['import_p1', 'p1']]));

    expect(id).toBe('import_p1');
  });

  it('should step past a row a merge handed to somebody else', () => {
    const id = selectImportedTouchpointId('p1', new Map([['import_p1', 'someone-else']]));

    expect(id).toBe('import_p1__2');
  });

  it('should keep stepping until it finds a row of its own', () => {
    const owners = new Map([
      ['import_p1', 'a'],
      ['import_p1__2', 'b'],
      ['import_p1__3', 'p1'],
    ]);

    const id = selectImportedTouchpointId('p1', owners);

    expect(id).toBe('import_p1__3');
  });

  it('should refuse to write at all when every candidate belongs to a stranger', () => {
    const owners = new Map([
      ['import_p1', 'a'],
      ['import_p1__2', 'b'],
      ['import_p1__3', 'c'],
      ['import_p1__4', 'd'],
    ]);

    const id = selectImportedTouchpointId('p1', owners);

    expect(id).toBeNull();
  });
});

describe('the every-launch write loop between reconcile and backfill', () => {
  it('should repair on the first pass and do nothing on the second', () => {
    seedMergeCollision();

    const first = runInitPass();
    const second = runInitPass();

    expect(first).toEqual({ reconciled: 1, backfilled: 1 });
    expect(second).toEqual({ reconciled: 0, backfilled: 0 });
  });

  it('should write zero rows on the second pass', () => {
    seedMergeCollision();
    runInitPass();

    const written = runAndSettle(() => {
      reconcileImportedTouchpoints();
      backfillImportedContactTouchpoints();
    });

    expect(written).toBe(0);
  });

  it('should not advance the user-data version on the second pass', () => {
    seedMergeCollision();
    runInitPass();
    const versionAfterFirst = getUserDataVersion();

    runInitPass();

    const versionAfterSecond = getUserDataVersion();

    expect(versionAfterSecond).toBe(versionAfterFirst);
  });

  it('should still advance the user-data version on the first pass, which really repairs', () => {
    seedMergeCollision();
    const versionBefore = getUserDataVersion();

    runInitPass();

    const versionAfter = getUserDataVersion();

    expect(versionAfter).toBeGreaterThan(versionBefore);
  });

  it('should give the re-created person their own row instead of a stranger’s', () => {
    const { recreated, hijackedId } = seedMergeCollision();

    runInitPass();

    const own = liveTouchpointsOf(recreated);

    expect(own).toHaveLength(1);
    expect(own[0]?.id).not.toBe(hijackedId);
    expect(own[0]?.occurred_at).toBe(GHOST_DATE);
  });

  it('should leave the merged owner’s touchpoint dated at their own last contact', () => {
    const { stranger, hijackedId } = seedMergeCollision();

    runInitPass();
    runInitPass();

    const hijacked = readTouchpoint(hijackedId);

    expect(hijacked?.person_id).toBe(stranger);
    expect(hijacked?.occurred_at).toBe(REAL_DATE);
  });

  // Sampled INSIDE the pass: the two routines used to hand the same row back and
  // forth, so a per-launch sample (reconcile then backfill, always in that order)
  // saw a stable value and hid the churn. This is where the oscillation showed.
  it('should not let the backfill undo the date the reconcile just set', () => {
    const { hijackedId } = seedMergeCollision();
    reconcileImportedTouchpoints();
    const afterReconcile = readTouchpoint(hijackedId)?.occurred_at;

    backfillImportedContactTouchpoints();

    const afterBackfill = readTouchpoint(hijackedId)?.occurred_at;

    expect(afterReconcile).toBe(REAL_DATE);
    expect(afterBackfill).toBe(REAL_DATE);
  });
});

/**
 * THE ONE-PASS-LATE REDATE, which cost a whole extra full-database push per ingest.
 *
 * `initDatabaseSync` runs the reconcile near the START of a cold start, before anything that can move an
 * import-anchored person's `lastContactAt` — a device-sync merge, a re-import, a contacts re-sync. So the
 * move landed on pass N and the reconcile only noticed on pass N+1, and because the phone pushes the
 * WHOLE database, that second noticing cost a second ~20.6MB push. One captured push moved 20,664,320
 * bytes in 8,024ms to deliver exactly two rows: `occurred_at` redates on `import_imp_+16042151250` and
 * `import_imp_joel@joelhansen.com`, both onto values `last_contact_at` had already taken in the PREVIOUS
 * push.
 *
 * The fix re-runs the same pass at the tail of the foreground maintenance cascade, so the redate rides
 * the push the move itself already earned. These tests pin the difference between the two orderings: the
 * control below reproduces the two-pass lag, and the fix's ordering converges in one.
 *
 * Note what is NOT being changed: both orderings write the SAME rows. The fix moves when the write
 * happens, never whether it happens — which is why it cannot strand a change short of the Mac.
 */
describe('reconcileImportedTouchpoints — the redate must ride the pass that caused it', () => {
  /** A converged import-anchored person: their touchpoint already agrees with their anchor. */
  function seedConvergedImportPerson(): string {
    const personId = seedPerson({ id: 'imp_+16042151250', source: 'import' });
    seedImportTouchpoint(importedTouchpointId(personId), personId, REAL_DATE);
    return personId;
  }

  /** An ingest moving the person's anchor forward — the write that starts the whole sequence. */
  function ingestMovesAnchor(personId: string, to: number): void {
    client.runSync('UPDATE people SET last_contact_at = ? WHERE id = ?', [to, personId]);
  }

  const NEWER_DATE = REAL_DATE + 30 * DAY;

  it('should leave the touchpoint stale for a whole pass when the reconcile runs only at init', () => {
    // THE CONTROL — today's ordering, and the bug. The ingest happens after init's reconcile has already
    // run, so this pass ends with the touchpoint still on the old date.
    const personId = seedConvergedImportPerson();
    runInitPass();

    ingestMovesAnchor(personId, NEWER_DATE);

    expect(liveTouchpointsOf(personId)[0]?.occurred_at).toBe(REAL_DATE);
    // …and it takes the NEXT cold start — i.e. a second push — to carry the redate.
    expect(runInitPass().reconciled).toBe(1);
    expect(liveTouchpointsOf(personId)[0]?.occurred_at).toBe(NEWER_DATE);
  });

  it('should land the redate in the SAME pass when the reconcile re-runs after the ingest', () => {
    const personId = seedConvergedImportPerson();
    runInitPass();

    ingestMovesAnchor(personId, NEWER_DATE);
    // The cascade's trailing reconcile, in the same foreground pass as the ingest.
    reconcileImportedTouchpoints();

    expect(liveTouchpointsOf(personId)[0]?.occurred_at).toBe(NEWER_DATE);
  });

  it('should leave the following pass with nothing to do, so it costs no second push', () => {
    const personId = seedConvergedImportPerson();
    runInitPass();
    ingestMovesAnchor(personId, NEWER_DATE);
    reconcileImportedTouchpoints();

    // The next cold start finds a converged database: no rows, no version movement, no push earned.
    const versionBefore = getUserDataVersion();
    const written = runAndSettle(() => {
      reconcileImportedTouchpoints();
      backfillImportedContactTouchpoints();
    });

    expect(written).toBe(0);
    expect(getUserDataVersion()).toBe(versionBefore);
  });

  it('should write the redate, not suppress it — the row still crosses, one pass earlier', () => {
    // The property that makes this a CAUSE fix rather than a suppression: the same row is written either
    // way. If a future change ever makes the trailing pass skip or defer the write instead of merely
    // reordering it, this fails.
    const personId = seedConvergedImportPerson();
    runInitPass();
    ingestMovesAnchor(personId, NEWER_DATE);

    const versionBefore = getUserDataVersion();
    const written = runAndSettle(() => reconcileImportedTouchpoints());

    expect(written).toBe(1);
    expect(getUserDataVersion()).toBeGreaterThan(versionBefore);
  });

  it('should stay quiet on a foreground where the anchor did not move', () => {
    // The trailing call runs on EVERY foreground, so a converged database must write nothing and leave
    // the change counter alone — otherwise the reconcile itself would withhold the digest probe on every
    // pass and make sync permanently expensive.
    seedConvergedImportPerson();
    runInitPass();

    const versionBefore = getUserDataVersion();
    const written = runAndSettle(() => reconcileImportedTouchpoints());

    expect(written).toBe(0);
    expect(getUserDataVersion()).toBe(versionBefore);
  });
});

describe('backfillImportedContactTouchpoints — idempotency', () => {
  it('should backfill once and report nothing on a re-run', () => {
    seedPerson({ id: 'p1', source: 'import' });

    const first = backfillImportedContactTouchpoints();
    const second = backfillImportedContactTouchpoints();

    expect(first).toBe(1);
    expect(second).toBe(0);
  });

  it('should write no rows and leave the user-data version alone on a re-run', () => {
    seedPerson({ id: 'p1', source: 'import' });
    runAndSettle(() => backfillImportedContactTouchpoints());
    const versionAfterFirst = getUserDataVersion();

    const written = runAndSettle(() => backfillImportedContactTouchpoints());

    const versionAfterSecond = getUserDataVersion();

    expect(written).toBe(0);
    expect(versionAfterSecond).toBe(versionAfterFirst);
  });
});

describe('reconcileImportedTouchpoints — idempotency', () => {
  it('should re-date a drifted touchpoint once and report nothing on a re-run', () => {
    const personId = seedPerson({ id: 'p1', source: 'spreadsheet' });
    seedImportTouchpoint(importedTouchpointId(personId), personId, REAL_DATE - 10 * DAY);

    const first = reconcileImportedTouchpoints();
    const second = reconcileImportedTouchpoints();

    expect(first).toBe(1);
    expect(second).toBe(0);
  });

  it('should write no rows and leave the user-data version alone on a re-run', () => {
    const personId = seedPerson({ id: 'p1', source: 'spreadsheet' });
    seedImportTouchpoint(importedTouchpointId(personId), personId, REAL_DATE - 10 * DAY);
    runAndSettle(() => reconcileImportedTouchpoints());
    const versionAfterFirst = getUserDataVersion();

    const written = runAndSettle(() => reconcileImportedTouchpoints());

    const versionAfterSecond = getUserDataVersion();

    expect(written).toBe(0);
    expect(versionAfterSecond).toBe(versionAfterFirst);
  });
});
