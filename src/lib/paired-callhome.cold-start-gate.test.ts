/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * COLD-START regression for the paired call-home digest gate.
 *
 * The in-memory digest memo dies with every JS launch, so a cold start re-hydrates it from the persisted
 * `paired_desktop.last_merged_digest` and pairs it with `LAUNCH_USER_DATA_VERSION` — the user-data counter
 * as it stands before anything has been written. That pairing is only honest if startup itself writes no
 * user data, and one routine broke it: `initDatabaseSync()` calls `incrementAppRunCount()`, which persists
 * `app_run_count` through `setSetting`. `settings` is a synced table, so that write advanced the counter
 * past the launch baseline BEFORE the first call-home ran — making the first pass after EVERY cold start
 * withhold `knownDigest` and re-pull the whole ~23.9MB snapshot, by construction, no matter how quiet the
 * desktop was. Combined with iOS silently terminating a backgrounded app (every apparent foreground return
 * is then a cold start), that alone was enough to keep the probe from ever firing.
 *
 * The fix classifies `app_run_count` as per-device bookkeeping INSIDE the synced table: `setSetting` runs
 * the write through `runWhileWritingDeviceLocalSetting`, so it lands on disk and still drives reactive
 * readers, but never advances the sync change-detection signal. See `data/device-local-settings.ts` for the
 * admission bar and for why the exclusion cannot live in the change listener (the native update hook reports
 * a table name, never a key).
 *
 * This suite must live in its OWN file: `userDataVersion` and `LAUNCH_USER_DATA_VERSION` are module state
 * that only a fresh module registry starts at zero, and reproducing a genuine cold start requires exactly
 * that. Like the sibling `paired-callhome.digest-probe.test.ts` it wires the REAL store, a REAL sql.js
 * database, and bridges writes to the store's captured native change listener SYNCHRONOUSLY — the way iOS
 * delivers `onDatabaseChange` during a `*Sync` write — so `incrementAppRunCount()` drives the actual
 * counter the orchestration reads.
 */

import { getTableColumns } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/expo-sqlite/driver';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { addColumnIfMissing, DDL } from '@/data/ddl';
import * as schema from '@/data/schema';
import { createSqlJsClient, type SqlJsClient } from '@/data/sqljs-driver';
import { getUserDataVersion } from '@/data/store';
import { incrementAppRunCount } from '@/hooks/use-onboarding-hints';
import type { DbSnapshot } from './db-merge';
import { resetUnchangedMemoForTests, runPairedCallHome } from './paired-callhome';
import { writePairedDesktop, writePairedDesktopMergedDigest } from './paired-desktop';
import { applyMergedSnapshot } from './sync-devices';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

// Holders live INSIDE the mock factories so they exist the moment `@/data/store` reads `expoDb` and
// registers its change listener at import time (a top-level `const` would still be in its TDZ then).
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

/** Wrap a real sql.js client so every DML write fires the store's change listener synchronously. */
function makeHookedClient(real: SqlJsClient): SqlJsClient {
  const fire = (sql: string): void => {
    const table = parseWriteTable(sql);
    if (table) changeHolder.fire?.({ tableName: table });
  };
  const hooked = {
    prepareSync(sql: string) {
      const stmt = real.prepareSync(sql);
      return {
        executeSync(params?: unknown[]) {
          const result = stmt.executeSync(params);
          fire(sql);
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
      real.execSync(sql);
      fire(sql);
    },
    getAllSync: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => real.getAllSync<T>(sql, params),
    getFirstSync: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => real.getFirstSync<T>(sql, params),
    runSync(sql: string, params?: unknown[]) {
      const result = real.runSync(sql, params);
      fire(sql);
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

/** Bring the base DDL up to the full drizzle schema (see the sibling suite for why). */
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
  jest.useFakeTimers();
  const real = createSqlJsClient(SQL, null);
  real.execSync(DDL); // schema via the raw client so table creation fires no change events
  migrateToFullSchema(real);
  const hooked = makeHookedClient(real);
  dbHolder.client = hooked;
  dbHolder.drizzle = drizzle(hooked as never, { schema });
  resetUnchangedMemoForTests();
});

afterEach(() => {
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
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

/** A person carrying every NOT NULL/no-default column, so a real apply can insert it. */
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

/** A desktop that answers the probe on a `knownDigest` match, else serves a full applicable delta. */
function servingDigestWithProbe(digest: string) {
  const transfers = { count: 0 };
  const merged = { ...emptySnapshot(), people: [person('p1'), person('p2')] };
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

describe('paired call-home cold-start gate — startup must not withhold the digest', () => {
  // MUST run first: it is the only test that can observe the launch baseline, which is only zero while
  // nothing in this module registry has written user data yet.
  it('lets the FIRST pass after a cold start probe, even though startup bumped app_run_count', async () => {
    // A paired device that merged digest 'D' in an earlier session. Both writes target `paired_desktop`,
    // a bookkeeping table, so neither moves the user-data counter.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    writePairedDesktopMergedDigest('D');
    // Cold start: the memo is empty and un-hydrated, exactly as after a relaunch or an iOS kill.
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    // What `initDatabaseSync()` does on every cold start, before the first call-home runs.
    incrementAppRunCount();

    // THE CRUX. The row is written (the counter must still be able to gate real edits), but it is
    // per-device bookkeeping, so the launch baseline the re-hydrated digest is paired with is still valid.
    const versionAfterStartup = getUserDataVersion();
    expect(versionAfterStartup).toBe(0);

    // So the very first pass re-hydrates 'D', offers it, and settles on the ~90-byte probe — no
    // ~23.9MB transfer. Before the fix `knownDigest` was `undefined` here and `transfers` was 1.
    const first = await runPairedCallHome(makeDeps(computeSync));

    expect(computeSync.mock.calls[0][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(first).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(0);
  });

  it('persists app_run_count despite the gate exemption, so the first-run window still closes', async () => {
    // The exemption must not degrade into "silently dropped": the counter is a real, durable value the
    // first-run hint window reads on the next launch.
    incrementAppRunCount();
    const first = (dbHolder.client as SqlJsClient).getFirstSync<{ value: string }>(
      'SELECT value FROM settings WHERE key = ?',
      ['app_run_count'],
    );

    incrementAppRunCount();
    const second = (dbHolder.client as SqlJsClient).getFirstSync<{ value: string }>(
      'SELECT value FROM settings WHERE key = ?',
      ['app_run_count'],
    );

    expect(first?.value).toBe('1');
    expect(second?.value).toBe('2');
  });

  it('still CARRIES UP a genuine local edit made before the first pass — without re-pulling the body', async () => {
    // The control, and the case the skip-the-download path exists for. Exempting per-device keys must not
    // blunt the gate for real user data written during or after startup — the one-time repair routines in
    // `initDatabaseSync()` do exactly that, and their writes must reach the desktop.
    //
    // What changed is the MECHANISM, not the guarantee. This used to withhold the digest and pull the whole
    // ~23.9MB body to carry up a handful of repair rows: a full download on the first foreground of every
    // launch, spent re-learning rows the phone already held. The persisted digest still matches, which is
    // proof the Mac holds nothing new for us, so the pass skips the download and pushes instead.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    writePairedDesktopMergedDigest('D');
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    incrementAppRunCount();
    // A real user-data row written during startup, as a repair/backfill routine would.
    (dbHolder.client as SqlJsClient).runSync(
      'INSERT INTO people (id, name, initials, circle, cadence, last_contact_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ['p7', 'p7', 'P7', 'inner', 'monthly', 0, 0],
    );

    const deps = makeDeps(computeSync);
    const first = await runPairedCallHome(deps);

    expect(computeSync.mock.calls[0][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(first).toEqual({ status: 'pushed-only' });
    // The edit went up…
    expect((deps as unknown as { pushDb: jest.Mock }).pushDb).toHaveBeenCalled();
    // …and the body never came down.
    expect(transfers.count).toBe(0);
  });
});
