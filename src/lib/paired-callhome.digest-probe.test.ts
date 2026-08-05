/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * PRODUCTION-FAITHFUL regression for the paired call-home digest probe.
 *
 * The sibling `paired-callhome.test.ts` mocks `@/data/store` and injects a jest.fn `commit`, so the
 * sync's OWN apply never runs and never advances the user-data counter — exactly the blind spot that let
 * the probe stay dead in production while those unit tests passed. This suite closes that gap: it wires
 * the REAL `@/data/store`, the REAL `applyMergedSnapshot`, and a REAL sql.js database, then bridges the
 * database's writes to the store's captured native change listener SYNCHRONOUSLY — the way iOS delivers
 * `onDatabaseChange` during a `*Sync` write. That makes the apply's upserts drive the actual
 * `getUserDataVersion()` the orchestration reads, so the three-pass scenario below reproduces the live
 * bug and proves the fix:
 *
 *   pass 1 — cold: a full pull whose auto-apply rewrites user-data rows (the churn source);
 *   pass 2 — no local edit: MUST re-use the digest via the probe and skip the ~17MB transfer;
 *   pass 3 — a real local edit: MUST withhold the digest and force a full verifying pull.
 *
 * Before the fix, pass 1's apply advanced the user-data counter, so pass 2 withheld the digest and
 * re-pulled — this test fails on `pass 2` (and on the direct "apply must not advance the counter"
 * assertion). After the fix (the apply runs inside `runWhileApplyingSyncSnapshot`), the counter is
 * stable across the apply and the probe re-arms.
 */

import { getTableColumns } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/expo-sqlite/driver';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { addColumnIfMissing, DDL } from '@/data/ddl';
import * as schema from '@/data/schema';
import { createSqlJsClient, type SqlJsClient } from '@/data/sqljs-driver';
import { getUserDataVersion } from '@/data/store';
import type { DbSnapshot } from './db-merge';
import { resetUnchangedMemoForTests, runPairedCallHome, seedMergedDigestForFreshPair } from './paired-callhome';
import { readPairedDesktop, writePairedDesktop } from './paired-desktop';
import { applyMergedSnapshot } from './sync-devices';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

// Holders live INSIDE the mock factories so they exist the moment `@/data/store` reads `expoDb` and
// registers its change listener at import time (a top-level `const` would still be in its TDZ then). The
// suite grabs the same objects below via `requireMock`.
jest.mock('@/data/native-sqlite', () => {
  const holder: { fire: ((event: { tableName: string }) => void) | null } = { fire: null };
  return {
    __holder: holder,
    openDatabaseSync: () => ({}),
    addDatabaseChangeListener: (listener: (event: { tableName: string }) => void) => {
      holder.fire = listener;
      return {
        remove: () => {
          holder.fire = null;
        },
      };
    },
  };
});
jest.mock('@/data/db', () => {
  // `client` is truthy at import so the store's `if (expoDb)` listener registration runs; `beforeEach`
  // swaps in the real hooked client for the actual reads/writes.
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
// Keep importing paired-callhome from dragging the native LAN server / expo-file-system into Node — the
// tests inject every side effect, so these defaults are never invoked.
jest.mock('./db-handoff', () => ({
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
// The post-apply heals are async/heavy and are NOT part of the user-data churn under test; stub them so
// the apply's own transaction is the only write source and the require-graph stays Node-safe.
jest.mock('@/lib/shared-circles/contributions', () => ({
  pruneOrphanedSharedContributions: jest.fn().mockResolvedValue(0),
}));
jest.mock('@/lib/post-sync-refresh', () => ({ refreshCachesAfterSync: jest.fn() }));

const changeHolder = (jest.requireMock('@/data/native-sqlite') as {
  __holder: { fire: ((event: { tableName: string }) => void) | null };
}).__holder;
const dbHolder = (jest.requireMock('@/data/db') as { __holder: { client: unknown; drizzle: unknown } }).__holder;

/**
 * The target table of a DML write, so the bridge fires the store's change listener with the right table
 * name (a bookkeeping table like `paired_desktop` must classify as such). Non-DML (BEGIN/COMMIT/CREATE/
 * SELECT/PRAGMA) returns null → no row-change event, matching the native update hook.
 */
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
 * Wrap a real sql.js client so every DML write fires the store's captured native change listener
 * SYNCHRONOUSLY — exactly how iOS delivers `onDatabaseChange` during a `*Sync` write. This is what lets
 * `applyMergedSnapshot`'s upserts drive the REAL store `userDataVersion` in the test.
 */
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

/**
 * Bring the base DDL up to the full drizzle schema — the real `createSchema` adds later columns via
 * `ensureColumn`/`addColumnIfMissing`, and `applyMergedSnapshot`'s bulk upsert lists EVERY schema
 * column, so a missing migration column would break the insert. Added nullable regardless of the schema
 * NOT NULL/default: the upsert binds each column's value (or its declared default) anyway; the DB column
 * only needs to exist.
 */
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
  // Fake timers so the store's 140ms coalescing `emitSoon` timer can't leak past the test.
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

/**
 * A `computeSync` modelling a desktop that answers the `/sync-digest.json` probe: a `knownDigest` match
 * settles from the probe alone (`skippedTransfer: true`, `transfers` unchanged); otherwise it serves the
 * full body (advancing `transfers`) as a real delta so the pass auto-applies. `local` is a single person
 * and `merged` adds a second, so `decideSyncAction` sees a non-empty, conflict-free delta.
 */
function servingDigestWithProbe(digest: string) {
  const transfers = { count: 0 };
  const merged = { ...emptySnapshot(), people: [person('p1'), person('p2')] };
  const computeSync = jest.fn(async (_params: unknown, opts?: { knownDigest?: string }) => {
    if (opts?.knownDigest === digest) {
      return {
        unchanged: true as const,
        digest,
        resolved: { host: 'h', port: 1, token: 'tok' },
        skippedTransfer: true,
      };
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
  return { computeSync, transfers, merged };
}

/** Deps that run the REAL apply as `commit` and no-op every transport/UI seam. */
function makeDeps(computeSync: jest.Mock) {
  return {
    computeSync,
    commit: applyMergedSnapshot,
    startServer: jest.fn().mockResolvedValue({ host: null, port: 0, token: '', deepLink: null, stop: jest.fn() }),
    requestConverge: jest.fn().mockResolvedValue(false),
    // A successful outbound push short-circuits closeLoop, so no LAN server is stood up in the test.
    pushDb: jest.fn().mockResolvedValue(true),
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

describe('paired call-home digest probe — real store + real apply (production repro)', () => {
  it('does not advance the user-data version when the sync applies its OWN merged snapshot', async () => {
    // The crux. `applyMergedSnapshot` upserts every user-data row — those writes fire the change listener
    // synchronously — but they are the sync's own rewrite, not a user edit, so the user-data signal the
    // probe depends on must be UNCHANGED across the apply. (Before the fix it advanced once per row.)
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync } = servingDigestWithProbe('D');

    const versionBeforeApply = getUserDataVersion();
    const outcome = await runPairedCallHome(makeDeps(computeSync));
    const versionAfterApply = getUserDataVersion();

    expect(outcome).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(versionAfterApply).toBe(versionBeforeApply);
  });

  it('re-arms the probe after its own apply, skips an idle converged pass, and forces a full pull after a real local edit', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    // PASS 1 — cold start: nothing to offer, so the whole body is pulled and auto-applied. The apply
    // rewrites user-data rows (the churn that used to defeat the probe).
    const first = await runPairedCallHome(makeDeps(computeSync));
    expect(first).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(transfers.count).toBe(1);

    // PASS 2 — no local edit: the user-data version is unchanged since the merge, so the memo re-arms and
    // the pass settles on the digest probe alone. This is the assertion that fails before the fix (the
    // apply's churn withheld the digest and re-pulled the ~17MB body every idle pass).
    const second = await runPairedCallHome(makeDeps(computeSync));
    expect(second).toEqual({ status: 'unchanged' });
    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(transfers.count).toBe(1);

    // A genuine LOCAL user edit — a write OUTSIDE any apply scope — advances the user-data signal.
    (dbHolder.client as SqlJsClient).runSync(
      'INSERT INTO people (id, name, initials, circle, cadence, last_contact_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ['p3', 'p3', 'P3', 'inner', 'monthly', 0, 0],
    );

    // PASS 3 — after the edit: the digest is withheld and a full verifying pull happens (never a false
    // skip that would strand the local edit on this device).
    const third = await runPairedCallHome(makeDeps(computeSync));
    expect(computeSync.mock.calls[2][1]).toEqual({ knownDigest: undefined, yield: expect.any(Function) });
    expect(third).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(transfers.count).toBe(2);
  });

  it('lets the FIRST call-home after a fresh pairing probe (no full seeding pull) from the seeded digest', async () => {
    // THE FRESH-PAIR GAP. A brand-new pairing (import.tsx's QR/review flow) writes the pairing record but
    // leaves `last_merged_digest` NULL, so without a seed the first automatic call-home cannot probe
    // (`knownDigest` is undefined) and must do one full ~17.7MB seeding pull before the fast path can ever
    // engage. import.tsx now seeds the digest of the EXACT body it just merged via
    // `seedMergedDigestForFreshPair`, priming BOTH the persisted column (for a later cold start) and the
    // in-memory memo (for this same launch) with the same value a later `/sync-digest.json` reports.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    // The fresh-pair seed — as import.tsx runs it right after the first merge+apply.
    seedMergedDigestForFreshPair('D');

    // Persisted on the (non-synced) pairing record, so the FIRST cold-start call-home can offer it too.
    const persisted = readPairedDesktop()?.lastMergedDigest;
    expect(persisted).toBe('D');

    // The very next call-home offers the seeded digest to the probe and settles on it — WITHOUT the full
    // seeding pull the unseeded first pass would have forced (transfers stays at 0).
    const outcome = await runPairedCallHome(makeDeps(computeSync));

    expect(computeSync.mock.calls[0][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(outcome).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(0);
  });
});
