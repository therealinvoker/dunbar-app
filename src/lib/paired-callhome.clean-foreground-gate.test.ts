/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * CLEAN-FOREGROUND regression for the paired call-home digest gate.
 *
 * `_layout.tsx` registers a SECOND `AppState` listener beside `usePairedCallHome`, and on every
 * background→active transition it runs ~15 maintenance jobs (`foregroundSync`). Those jobs write to
 * `people` / `circles` / `settings` — synced tables — outside any suppression scope, so any one of them
 * that writes on a foreground where the user changed NOTHING advances the user-data counter the call-home
 * reads to decide whether it may offer its cheap `/sync-digest.json` probe. The probe is then withheld and
 * the pass re-pulls the whole ~23.9MB snapshot. Because both listeners fire on the same transition, the
 * ordering is irrelevant: a writer that runs BEFORE the sync withholds the probe on this pass, and one that
 * runs after withholds it on the next.
 *
 * Auditing the whole job set against a copy of the live 4,679-person database (write counts measured with
 * SQLite's `total_changes()`, the same counter the native update hook fires on) found exactly two writers
 * that fired with no genuine work to do:
 *
 *   1. `bulkAddPeople`'s legacy `in_contacts` column backfill — an unguarded blanket UPDATE of every
 *      `source='contacts'` row on every import. Measured: 3,409 rows rewritten, 0 of which needed the flag.
 *      Note its `bumpVersion()` was ALREADY correctly guarded on `added || refreshed`; guarding the
 *      REACTIVE store does nothing for the native change hook, which fires per row touched.
 *   2. `pullAndApply`'s per-circle relay poll cursor — `setSetting('shared_circle_last_pull:<id>', now)`,
 *      written with a FRESH timestamp every time its 3-minute window opens, so unlike a re-asserted flag
 *      the identical-value guard in `setSetting` can never absorb it.
 *
 * Both are now skip-when-clean (1 at the root, by adding the missing `in_contacts <> 1` predicate; 2 by
 * classifying the cursor family as per-device bookkeeping — see `DEVICE_LOCAL_SETTING_PREFIXES`). This
 * suite pins the outcome that matters: a converged foreground writes no user data, so the probe fires —
 * while a foreground that finds GENUINE work still advances the counter and forces the full pass that
 * carries it to the desktop. That second half is the load-bearing one: suppression would have been the
 * wrong tool here, because withholding a real change from the gate strands it locally.
 *
 * Wired like its siblings (`paired-callhome.cold-start-gate.test.ts`): the REAL store, a REAL sql.js
 * database, and writes bridged to the store's captured native change listener SYNCHRONOUSLY, the way iOS
 * delivers `onDatabaseChange` during a `*Sync` write.
 */

import { getTableColumns } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/expo-sqlite/driver';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { addColumnIfMissing, DDL } from '@/data/ddl';
import * as schema from '@/data/schema';
import { getOpCursor, setOpCursor } from '@/data/shared-circles';
import { createSqlJsClient, type SqlJsClient } from '@/data/sqljs-driver';
import { getUserDataVersion } from '@/data/store';
import type { DbSnapshot } from './db-merge';
import { resetUnchangedMemoForTests, runPairedCallHome } from './paired-callhome';
import { writePairedDesktop } from './paired-desktop';
import { applyMergedSnapshot } from './sync-devices';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

jest.mock('@/data/native-sqlite', () => {
  // Production's `addDatabaseChangeListener` (expo-sqlite) FANS OUT to every registered listener, and
  // the store is no longer the only consumer — `data/repository.ts` registers its own people-fold change
  // listener at module load. Modelling only the LAST registration (a single `fire` slot) let that second
  // listener DISPLACE the store's user-data-version listener the moment `repository` was imported, so the
  // harness's row events never reached the store and `getUserDataVersion()` sat at 0. Keep the SET of
  // listeners and fan out to all of them (through a stable `fire` the suite still calls) so every consumer
  // is notified exactly as on device.
  const listeners: Set<(event: { tableName: string }) => void> = new Set();
  const holder: { fire: (event: { tableName: string }) => void } = {
    fire: (event) => {
      for (const listener of listeners) listener(event);
    },
  };
  return {
    __holder: holder,
    openDatabaseSync: () => ({}),
    addDatabaseChangeListener: (listener: (event: { tableName: string }) => void) => {
      listeners.add(listener);
      return {
        remove: () => {
          listeners.delete(listener);
        },
      };
    },
  };
});
jest.mock('@/data/db', () => {
  const holder: { client: unknown; drizzle: unknown } = { client: {}, drizzle: null };
  return {
    __holder: holder,
    get expoDb() {
      return holder.client;
    },
    get db() {
      return holder.drizzle;
    },
    hasDatabase: true,
  };
});
jest.mock('expo-file-system', () => ({
  File: class {
    uri = '';
  },
  Directory: class {
    uri = '';
  },
  Paths: { document: { uri: 'file:///docs' }, cache: { uri: 'file:///cache' } },
}));
jest.mock('./db-handoff', () => ({
  ...(jest.requireActual('./db-handoff') as object),
  computeDeviceSync: jest.fn(),
  computeDeviceSyncCached: jest.fn(),
  commitDeviceSync: jest.fn(),
  startFullDbServer: jest.fn(),
  requestPeerConverge: jest.fn(),
  pushFullDbToPeer: jest.fn(),
}));
jest.mock('@/hooks/use-success-toast', () => ({ showInfoPill: jest.fn() }));
jest.mock('expo-keep-awake', () => ({
  activateKeepAwakeAsync: jest.fn().mockResolvedValue(undefined),
  deactivateKeepAwake: jest.fn(),
}));
jest.mock('@/lib/shared-circles/contributions', () => ({
  pruneOrphanedSharedContributions: jest.fn().mockResolvedValue(0),
}));
jest.mock('@/lib/post-sync-refresh', () => ({ refreshCachesAfterSync: jest.fn() }));

const changeHolder = (jest.requireMock('@/data/native-sqlite') as {
  __holder: { fire: ((event: { tableName: string }) => void) | null };
}).__holder;
const dbHolder = (jest.requireMock('@/data/db') as { __holder: { client: unknown; drizzle: unknown } }).__holder;

/** The target table of a DML write, so the bridge names the right table (non-DML fires nothing). */
function parseWriteTable(sql: string): string | null {
  const s = sql.trimStart();
  const match =
    /^insert(?:\s+or\s+\w+)?\s+into\s+"?(\w+)"?/i.exec(s) ??
    /^replace\s+into\s+"?(\w+)"?/i.exec(s) ??
    /^update\s+"?(\w+)"?/i.exec(s) ??
    /^delete\s+from\s+"?(\w+)"?/i.exec(s);
  return match ? match[1] : null;
}

/**
 * Wrap a real sql.js client so every DML write fires the store's change listener synchronously — but only
 * when the statement actually TOUCHED a row, which is the whole point here. iOS's `onDatabaseChange` is
 * driven by SQLite's row update hook, so a statement matching zero rows fires nothing; a bridge that fired
 * on every executed statement would report churn the device never sees and hide exactly the fix under test.
 */
function makeHookedClient(real: SqlJsClient): SqlJsClient {
  const changes = () => real.getFirstSync<{ n: number }>('SELECT total_changes() AS n')?.n ?? 0;
  const fireIfTouched = (sql: string, before: number): void => {
    const table = parseWriteTable(sql);
    if (!table) return;
    for (let i = changes() - before; i > 0; i--) changeHolder.fire?.({ tableName: table });
  };
  const hooked = {
    prepareSync(sql: string) {
      const stmt = real.prepareSync(sql);
      return {
        executeSync(params?: unknown[]) {
          const before = changes();
          const result = stmt.executeSync(params);
          fireIfTouched(sql, before);
          return result;
        },
        executeForRawResultSync(params?: unknown[]) {
          return stmt.executeForRawResultSync(params);
        },
        finalizeSync() {
          stmt.finalizeSync();
        },
      };
    },
    execSync(sql: string) {
      const before = changes();
      real.execSync(sql);
      fireIfTouched(sql, before);
    },
    getAllSync: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => real.getAllSync<T>(sql, params),
    getFirstSync: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => real.getFirstSync<T>(sql, params),
    runSync(sql: string, params?: unknown[]) {
      const before = changes();
      const result = real.runSync(sql, params);
      fireIfTouched(sql, before);
      return result;
    },
    withTransactionSync(fn: () => void) {
      real.withTransactionSync(fn);
    },
    export: () => real.export(),
    closeSync: () => real.closeSync(),
  };
  return hooked as unknown as SqlJsClient;
}

let SQL: SqlJsStatic;

const SYNCED_TABLES: readonly [string, SQLiteTable][] = [
  ['people', schema.people],
  ['suppressed_identities', schema.suppressedIdentities],
  ['touchpoints', schema.touchpoints],
  ['circles', schema.circles],
  ['settings', schema.settings],
  ['contact_points', schema.contactPoints],
  ['relationships', schema.relationships],
  ['person_tags', schema.personTags],
  ['shared_circles', schema.sharedCircles],
  ['shared_circle_members', schema.sharedCircleMembers],
];

function migrateToFullSchema(client: SqlJsClient): void {
  for (const [tableName, table] of SYNCED_TABLES) {
    for (const column of Object.values(getTableColumns(table))) {
      addColumnIfMissing(client as never, tableName, column.name, column.getSQLType());
    }
  }
}

beforeAll(async () => {
  SQL = await initSqlJs();
});

beforeEach(() => {
  const real = createSqlJsClient(SQL, null);
  real.execSync(DDL); // schema via the raw client so table creation fires no change events
  migrateToFullSchema(real);
  const hooked = makeHookedClient(real);
  dbHolder.client = hooked;
  dbHolder.drizzle = drizzle(hooked as never, { schema });
  resetUnchangedMemoForTests();
});

const emptySnapshot = (): DbSnapshot => ({
  people: [],
  suppressed: [],
  touchpoints: [],
  circles: [],
  settings: [],
  contactPoints: [],
  relationships: [],
});

const person = (id: string) =>
  ({
    id,
    name: id,
    initials: id.slice(0, 2).toUpperCase(),
    circle: 'inner',
    cadence: 'monthly',
    lastContactAt: 0,
    createdAt: 0,
  }) as unknown as DbSnapshot['people'][number];

const emptyStats = {
  peopleLocal: 0,
  peopleRemote: 0,
  peopleMerged: 0,
  peopleAdded: 0,
  peopleImported: 0,
  peopleDeduped: 0,
  suppressedMerged: 0,
  touchpointsMerged: 0,
  notesConcatenated: 0,
  circleDifferences: 0,
  circlesKeptLocal: 0,
  circlesFromRemote: 0,
};

function servingDigestWithProbe(digest: string, extraPeople: DbSnapshot['people'] = []) {
  const transfers = { count: 0 };
  const merged = { ...emptySnapshot(), people: [person('p1'), person('p2'), ...extraPeople] };
  const computeSync = jest.fn(async (_params: unknown, opts?: { knownDigest?: string }) => {
    if (opts?.knownDigest === digest) {
      return { unchanged: true as const, digest, resolved: { host: 'h', port: 1, token: 'tok' }, skippedTransfer: true };
    }
    transfers.count += 1;
    return {
      unchanged: false as const,
      digest,
      resolved: { host: 'h', port: 1, token: 'tok' },
      result: { merged, conflicts: [], stats: emptyStats },
      remote: emptySnapshot(),
      local: { ...emptySnapshot(), people: [person('p1')] },
    };
  });
  return { computeSync, transfers };
}

function makeDeps(computeSync: jest.Mock) {
  return {
    computeSync,
    commit: applyMergedSnapshot,
    startServer: jest
      .fn()
      .mockResolvedValue({ host: '10.0.0.9', port: 1, token: 't', deepLink: null, stop: jest.fn() }),
    requestConverge: jest.fn(async () => true),
    pushDb: jest.fn(async () => true),
    navigateToReview: jest.fn(),
    now: () => 5000,
    scheduleServerStop: jest.fn(),
    onSyncStart: jest.fn(),
    onSyncEnd: jest.fn(),
    onUnreachable: jest.fn(),
    yield: jest.fn().mockResolvedValue(undefined),
    keepAwake: jest.fn(),
    releaseWake: jest.fn(),
    onConvergeServing: jest.fn(),
  } as unknown as Parameters<typeof runPairedCallHome>[0];
}

/**
 * Put the phone where a normal foreground starts from: paired with the desktop, and one full pass already
 * completed so the memo records "the payload we last merged digested to D at user-data version V".
 *
 * Establishing that by RUNNING a pass rather than by seeding the cold-start hydration path is deliberate:
 * hydration pairs the persisted digest with the LAUNCH baseline, which only one test per module registry
 * can still be sitting at (`userDataVersion` is module state that only ever increments — see the sibling
 * `paired-callhome.cold-start-gate.test.ts`, whose first test carries a MUST-run-first comment for exactly
 * this reason). Driving a real pass makes each test here independent of file order.
 */
async function pairedHavingMerged(digest: string, extraPeople: DbSnapshot['people'] = []) {
  writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
  // Deliberately NO persisted digest: it would let the establishing pass short-circuit on the cold-start
  // hydration path and skip the very merge that is supposed to seed the memo (and land `extraPeople`).
  resetUnchangedMemoForTests();
  const serving = servingDigestWithProbe(digest, extraPeople);
  // The establishing pass: pulls, merges, applies, and memoizes the digest against the version it left.
  await runPairedCallHome(makeDeps(serving.computeSync));
  serving.computeSync.mockClear();
  serving.transfers.count = 0;
  return serving;
}

/**
 * An imported address-book row, as the establishing pass will land it. `inContacts: 0` models a row that
 * predates the column and still needs the legacy backfill.
 *
 * These arrive THROUGH the merged snapshot rather than being inserted afterwards, because applying a
 * snapshot replaces the people table — a row seeded before the establishing pass is wiped by it, and a row
 * inserted after it advances the counter past the version the memo was just paired with, which would
 * withhold the digest for reasons unrelated to the maintenance under test.
 */
const contactPerson = (id: string, inContacts = 1) =>
  ({
    id,
    name: id,
    initials: id.slice(0, 2).toUpperCase(),
    circle: 'inner',
    cadence: 'monthly',
    lastContactAt: 0,
    createdAt: 0,
    source: 'contacts',
    inContacts,
  }) as unknown as DbSnapshot['people'][number];

/** The clean-foreground contacts entry for a row that already exists and hasn't changed. */
const entryFor = (id: string) => ({ id, name: id });

/**
 * Seed a relay-only `shared_circles` registry row directly, the way a join/create materializes one. A
 * real write (the row is genuine, synced user data), done BEFORE the establishing pass so its counter
 * movement is folded into the memo's baseline — leaving the op-cursor advance under test as the only
 * movement a later idle foreground makes.
 */
function seedSharedCircle(id: string): void {
  (dbHolder.client as SqlJsClient).runSync(
    'INSERT INTO shared_circles (id, name, created_by, created_at, my_role, circle_key, op_cursor) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, id, 'ownerpub', 0, 'member', 'circlekey', 0],
  );
}

describe('paired call-home clean-foreground gate — converged maintenance must not withhold the digest', () => {
  it('leaves the counter untouched when a converged foreground re-runs the contacts import', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { bulkAddPeople } = require('@/data/repository') as typeof import('@/data/repository');
    const { computeSync, transfers } = await pairedHavingMerged('D', [
      contactPerson('contact_a'),
      contactPerson('contact_b'),
    ]);

    const versionBefore = getUserDataVersion();
    // What `autoSyncContacts` / `backfillEphemeralContactPhotos` drive on a foreground whose address book
    // has not moved. Before the fix the trailing `in_contacts` sweep rewrote BOTH rows here (and all 3,409
    // on the real device), advancing the counter every time.
    const added = await bulkAddPeople([entryFor('contact_a'), entryFor('contact_b')]);
    const versionAfterMaintenance = getUserDataVersion();

    const pass = await runPairedCallHome(makeDeps(computeSync));

    expect(added).toBe(0);
    expect(versionAfterMaintenance).toBe(versionBefore);
    expect(computeSync.mock.calls[0][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(pass).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(0);
  });

  it('leaves the counter untouched when the shared-circle poll advances its throttle cursor', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { setSetting } = require('@/data/repository') as typeof import('@/data/repository');
    const { computeSync, transfers } = await pairedHavingMerged('D');

    const versionBefore = getUserDataVersion();
    // `pullAndApply` stamps this the moment its 3-minute window opens, with a FRESH timestamp each time —
    // so the identical-value guard cannot absorb it and only the device-local classification can.
    await setSetting('shared_circle_last_pull:JwHEBsfRn1q7wx02PGUfCbKG', String(1785968807155));
    await setSetting('shared_circle_last_pull:JwHEBsfRn1q7wx02PGUfCbKG', String(1785968987421));
    const versionAfterMaintenance = getUserDataVersion();

    const pass = await runPairedCallHome(makeDeps(computeSync));

    expect(versionAfterMaintenance).toBe(versionBefore);
    expect(computeSync.mock.calls[0][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(pass).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(0);
  });

  it('still persists the poll cursor despite the gate exemption, so the throttle keeps working', async () => {
    // The exemption must not degrade into "silently dropped" — the cursor is what stops the relay being
    // re-polled on every foreground.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { setSetting } = require('@/data/repository') as typeof import('@/data/repository');

    await setSetting('shared_circle_last_pull:abc', '1785968807155');
    const stored = (dbHolder.client as SqlJsClient).getFirstSync<{ value: string }>(
      'SELECT value FROM settings WHERE key = ?',
      ['shared_circle_last_pull:abc'],
    );

    expect(stored?.value).toBe('1785968807155');
  });

  it('CONTROL: still carries the edit up when the import finds a row genuinely needing the flag', async () => {
    // The guard must not disable the repair it guards. A row predating the column still gets backfilled,
    // that is real syncable data, and it MUST advance the counter so the pass carries it to the desktop —
    // this is why suppression would have been the wrong tool for these writers.
    //
    // The counter is what these CONTROLs are really about, so they assert the DELIVERY rather than the
    // download that used to accompany it: with the Mac's digest matching, the pass now skips the body and
    // pushes. `transfers.count === 0` is the point, not a regression.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { bulkAddPeople } = require('@/data/repository') as typeof import('@/data/repository');
    const { computeSync, transfers } = await pairedHavingMerged('D', [
      contactPerson('contact_a'),
      contactPerson('contact_legacy', 0),
    ]);

    const versionBefore = getUserDataVersion();
    await bulkAddPeople([entryFor('contact_a')]);
    const versionAfterMaintenance = getUserDataVersion();
    // Read the repair BEFORE the pass: this pass legitimately pulls and applies, and the stub desktop's
    // payload still carries the pre-repair row, so applying it would mask what the sweep just did.
    const repaired = (dbHolder.client as SqlJsClient).getFirstSync<{ in_contacts: number }>(
      'SELECT in_contacts FROM people WHERE id = ?',
      ['contact_legacy'],
    );

    const deps = makeDeps(computeSync);
    const pass = await runPairedCallHome(deps);

    expect(repaired?.in_contacts).toBe(1);
    expect(versionAfterMaintenance).toBeGreaterThan(versionBefore);
    expect(computeSync.mock.calls[0][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(pass).toEqual({ status: 'pushed-only' });
    expect((deps as unknown as { pushDb: jest.Mock }).pushDb).toHaveBeenCalled();
    expect(transfers.count).toBe(0);
  });

  it('CONTROL: still forces the pull after a real user edit during the foreground', async () => {
    const { computeSync, transfers } = await pairedHavingMerged('D');

    const versionBefore = getUserDataVersion();
    (dbHolder.client as SqlJsClient).runSync(
      'INSERT INTO people (id, name, initials, circle, cadence, last_contact_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ['p7', 'p7', 'P7', 'inner', 'monthly', 0, 0],
    );
    const versionAfterEdit = getUserDataVersion();

    const deps = makeDeps(computeSync);
    const pass = await runPairedCallHome(deps);

    expect(versionAfterEdit).toBeGreaterThan(versionBefore);
    expect(computeSync.mock.calls[0][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(pass).toEqual({ status: 'pushed-only' });
    expect((deps as unknown as { pushDb: jest.Mock }).pushDb).toHaveBeenCalled();
    expect(transfers.count).toBe(0);
  });

  it('CONTROL: still forces the pull when a genuinely SHARED setting changes', async () => {
    // The device-local carve-out is key-scoped: a setting the peer legitimately reads must keep dirtying
    // the gate, or the phone would skip the pass that carries it up.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { setSetting } = require('@/data/repository') as typeof import('@/data/repository');
    const { computeSync, transfers } = await pairedHavingMerged('D');

    const versionBefore = getUserDataVersion();
    await setSetting('user_display_name', 'Ryan Holmes');
    const versionAfterChange = getUserDataVersion();

    const deps = makeDeps(computeSync);
    const pass = await runPairedCallHome(deps);

    expect(versionAfterChange).toBeGreaterThan(versionBefore);
    expect(computeSync.mock.calls[0][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(pass).toEqual({ status: 'pushed-only' });
    expect((deps as unknown as { pushDb: jest.Mock }).pushDb).toHaveBeenCalled();
    expect(transfers.count).toBe(0);
  });

  it('leaves the counter untouched when the shared-circle relay poll advances its op cursor', async () => {
    // THE RESIDUAL TREADMILL. With the relay armed (`sharedCircleRelayEnabled: true`), `pullSharedCircles`
    // runs off the SAME foreground as the call-home and, for each joined circle whose relay high-water mark
    // moved, `pullAndApply` calls `setOpCursor`. That write now lands in the per-device
    // `shared_circle_op_cursors` bookkeeping table (it never crosses to the desktop), so the native change
    // hook reports a bookkeeping table name and the user-data counter never moves. It USED to be an UPDATE
    // of an `op_cursor` COLUMN on the SYNCED `shared_circles` table, and before the fix each ~3-minute poll
    // advanced the counter by one PER circle. Two joined circles is the exact "phantom +2 on an idle
    // foreground, attributed to no job" the device reported: the gate withheld the digest and re-pulled the
    // whole ~23.9MB snapshot every other pass. (Here events fire inline; the credit-expiry timing that made
    // the earlier column-plus-scope fix insufficient is covered by `shared-circles/op-cursor-gate.test.ts`.)
    seedSharedCircle('sc-book-club');
    seedSharedCircle('sc-family');
    const { computeSync, transfers } = await pairedHavingMerged('D');

    const versionBefore = getUserDataVersion();
    // Exactly what the poll does when both circles' relay logs have advanced: bump each cursor. Fresh
    // values, so no identical-value guard could absorb them even if one existed.
    await setOpCursor('sc-book-club', 12);
    await setOpCursor('sc-family', 34);
    const versionAfterPoll = getUserDataVersion();

    const pass = await runPairedCallHome(makeDeps(computeSync));

    // The cursors really advanced (the throttle/consumption watermark still works)…
    expect(await getOpCursor('sc-book-club')).toBe(12);
    expect(await getOpCursor('sc-family')).toBe(34);
    // …but they left the device-sync gate untouched, so the probe still fires and nothing is re-pulled.
    expect(versionAfterPoll).toBe(versionBefore);
    expect(computeSync.mock.calls[0][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(pass).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(0);
  });

  it('stays armed across TWO consecutive idle foregrounds while the relay poll keeps advancing the cursor', async () => {
    // The load-bearing half: one armed pass was never the problem — the treadmill was that the NEXT idle
    // foreground re-dirtied the gate. Two joined circles advance their cursors on each of two passes; both
    // must remain digest-only no-ops.
    seedSharedCircle('sc-book-club');
    seedSharedCircle('sc-family');
    const { computeSync, transfers } = await pairedHavingMerged('D');

    await setOpCursor('sc-book-club', 5);
    await setOpCursor('sc-family', 9);
    const first = await runPairedCallHome(makeDeps(computeSync));
    expect(computeSync.mock.calls[0][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(first).toEqual({ status: 'unchanged' });

    await setOpCursor('sc-book-club', 11);
    await setOpCursor('sc-family', 20);
    const second = await runPairedCallHome(makeDeps(computeSync));

    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(second).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(0);
  });

  it('CONTROL: still forces the pull when a shared circle is genuinely renamed', async () => {
    // The carve-out is a DEDICATED cursor TABLE, so it does not touch the synced `shared_circles` registry:
    // that table still carries the circle name and roster, which a peer legitimately reads. A genuine edit
    // there (a rename) writes a non-bookkeeping table and must still withhold the digest so the pass carries
    // it to the desktop — housing the cursor on `shared_circles` and suppressing the whole table to quiet it
    // would strand every real shared-circle change on this device.
    seedSharedCircle('sc-book-club');
    const { computeSync, transfers } = await pairedHavingMerged('D');

    const versionBefore = getUserDataVersion();
    (dbHolder.client as SqlJsClient).runSync('UPDATE shared_circles SET name = ? WHERE id = ?', [
      'Weekend Book Club',
      'sc-book-club',
    ]);
    const versionAfterRename = getUserDataVersion();

    const deps = makeDeps(computeSync);
    const pass = await runPairedCallHome(deps);

    expect(versionAfterRename).toBeGreaterThan(versionBefore);
    expect(computeSync.mock.calls[0][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(pass).toEqual({ status: 'pushed-only' });
    expect((deps as unknown as { pushDb: jest.Mock }).pushDb).toHaveBeenCalled();
    expect(transfers.count).toBe(0);
  });
});
