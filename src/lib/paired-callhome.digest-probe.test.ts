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
 *   pass 2 — no local edit: MUST re-use the digest via the probe and skip the ~23.9MB transfer;
 *   pass 3 — a real local edit: MUST carry it up. Note the MECHANISM here changed: the pass used to
 *     withhold the digest and do a full verifying pull, and now offers the digest, skips the download on a
 *     match (the matching digest is itself proof the body was already merged) and pushes instead. What the
 *     controls in this suite assert is the DELIVERY, which is what they were always for; a control that
 *     asserted the pull as such would be pinning the old mechanism rather than the guarantee.
 *
 * Before the fix, pass 1's apply advanced the user-data counter, so pass 2 withheld the digest and
 * re-pulled — this test fails on `pass 2` (and on the direct "apply must not advance the counter"
 * assertion). After the fix (the apply runs inside `runWhileApplyingSyncSnapshot`), the counter is
 * stable across the apply and the probe re-arms.
 *
 * The suite then covers the SECOND churn source that kept the probe dead even after the apply was
 * suppressed: the sync's RETURN LEGS. A pass remembers its digest against `versionBefore` and only THEN
 * runs `closeLoop`, whose `/sync-push` ack (and, on the pull fallback, the desktop's
 * `/sync-converge-contributions` POST) hands back the desktop's merged pooled contribution rows. Those
 * land in `shared_circle_contributions` — genuine user data, deliberately NOT a bookkeeping table —
 * OUTSIDE the apply's suppression scope, so every pass advanced the counter past the value it had just
 * paired its digest with and invalidated its OWN gate. The return-leg cases below drive the REAL
 * `applyIncomingSharedContributions` for both legs, and the control case proves the gate still fires for
 * a contribution the USER edits locally.
 */

import { getTableColumns } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/expo-sqlite/driver';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { type SqlJsStatic } from 'sql.js';

import { withoutDeviceLocalSettings } from '@/data/device-local-settings';
import { addColumnIfMissing, DDL } from '@/data/ddl';
import { setSetting } from '@/data/repository';
import * as schema from '@/data/schema';
import { createSqlJsClient, type SqlJsClient } from '@/data/sqljs-driver';
import { getUserDataVersion } from '@/data/store';
import { applyIncomingSharedContributions } from './db-handoff';
import type { DbSnapshot } from './db-merge';
import { snapshotDigest } from './full-db-wire';
import {
  readUnchangedMemoForTests,
  resetUnchangedMemoForTests,
  runPairedCallHome,
  seedMergedDigestForFreshPair,
} from './paired-callhome';
import { readPairedDesktop, writePairedDesktop } from './paired-desktop';
import { applyMergedSnapshot, toSnapshotPayload } from './sync-devices';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

// Holders live INSIDE the mock factories so they exist the moment `@/data/store` reads `expoDb` and
// registers its change listener at import time (a top-level `const` would still be in its TDZ then). The
// suite grabs the same objects below via `requireMock`.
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
// expo-file-system is only reachable through db-handoff's snapshot/install helpers, which these tests
// never call — stub it so requiring the REAL db-handoff (for the return-leg apply below) stays Node-safe.
jest.mock('expo-file-system', () => ({
  File: class {
    uri = '';
  },
  Directory: class {
    uri = '';
  },
  Paths: { document: { uri: 'file:///docs' }, cache: { uri: 'file:///cache' } },
}));
// The transport seams are injected per-test, so the network/LAN-server entry points are stubbed. But the
// module is otherwise REAL: `applyIncomingSharedContributions` — the return-leg apply this suite exercises
// — must be the production implementation, not a jest.fn, or the regression it guards is unobservable.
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
 * How the harness delivers the change events a write produces.
 *
 * `inline` fires them during the write, which is what the offline harness has always done — and is
 * exactly the assumption a device disproved. On iOS the events arrive on a LATER tick, after the
 * synchronous suppression scope has closed, so `deferred` queues them for {@link flushDeferredChanges}
 * to release once the pass has returned. Both modes must produce an armed gate.
 */
let deliveryMode: 'inline' | 'deferred' | 'leaky' = 'inline';
let deferredChanges: string[] = [];

function useDeferredChangeDelivery(): void {
  deliveryMode = 'deferred';
}

/**
 * A platform where suppression FAILS to cover the apply: every row is announced twice, so the scope's
 * credit absorbs one copy and the other advances `userDataVersion` anyway.
 *
 * This is the device's actual symptom rather than a hypothetical — the phone sat at `version now 48409,
 * last merged at 24205` for days, a gap of exactly one apply's worth of rows, because the watermark was
 * recorded pre-apply and the apply's movement was never covered. Whatever the underlying reason on iOS,
 * the gate has to converge anyway, and this mode is how that is proven offline.
 */
function useLeakyChangeDelivery(): void {
  deliveryMode = 'leaky';
}

/**
 * Whether `total_changes()` reports honestly. sql.js does, which is exactly why every case above passed
 * offline while the device stayed broken.
 *
 * The device's own header said `suppressed rows counted so far: 1` for a whole session that had just
 * applied ~24k rows — so the platform counter contributed ~nothing across the largest write the app makes,
 * `reseatMergedWatermark`'s budget was ~0, and the watermark stayed pinned at 0 with no way back. This
 * mode pins the counter so that platform is reproducible here, and the store's row accounting has to come
 * from what the caller DECLARES instead.
 */
let blindRowCounter = false;

function useBlindRowCounter(): void {
  blindRowCounter = true;
}

/** Run out the store's settle grace so the deferred watermark reseat completes. */
async function settleWatermark(): Promise<void> {
  await jest.advanceTimersByTimeAsync(5000);
}

/**
 * What the calendar import does at the END of every run: persist a fresh diagnostic blob, once per
 * connected Google account (`CAL_IMPORT_DIAG_KEY` in `lib/google-calendar.ts`).
 *
 * Written through the REAL `setSetting`, so the test exercises the actual device-local classification rather
 * than asserting against a stand-in. Two accounts because that is what the device has, and it is what made
 * the counter move by exactly 2 on every foreground.
 */
async function writeCalendarImportDiagnostics(at: string): Promise<void> {
  for (const account of ['primary@gmail.com', 'family@group.calendar.google.com']) {
    await setSetting('cal_last_import_diag', JSON.stringify({ at, account, mode: 'incremental' }));
  }
}

/** Release every queued change event, the way iOS drains its update-hook backlog a tick later. */
function flushDeferredChanges(): void {
  const queued = deferredChanges;
  deferredChanges = [];
  for (const tableName of queued) changeHolder.fire?.({ tableName });
}

/**
 * Wrap a real sql.js client so every DML write drives the store's captured native change listener, ONE
 * EVENT PER ROW — matching SQLite's `sqlite3_update_hook`, which fires per row and not per statement.
 * That per-row fidelity is what lets the store's row-count accounting be exercised honestly here rather
 * than against a harness that under-reports a bulk upsert as a single event.
 */
function makeHookedClient(real: SqlJsClient): SqlJsClient {
  const fire = (sql: string): void => {
    const table = parseWriteTable(sql);
    if (!table) return;
    const changed = real.getFirstSync<{ n?: number }>('SELECT changes() AS n')?.n ?? 0;
    const copies = deliveryMode === 'leaky' ? 2 : 1;
    for (let i = 0; i < changed * copies; i += 1) {
      if (deliveryMode === 'inline') changeHolder.fire?.({ tableName: table });
      else deferredChanges.push(table);
    }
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
    getFirstSync: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {
      // The one platform difference that hid this bug offline for weeks — see `blindRowCounter`.
      if (blindRowCounter && /total_changes\(\)/i.test(sql)) return { n: 1 } as unknown as T;
      return real.getFirstSync<T>(sql, params);
    },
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
  deliveryMode = 'inline';
  deferredChanges = [];
  blindRowCounter = false;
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

/**
 * A peer whose digest is COMPUTED from the body it would serve, rather than pinned to a constant.
 *
 * Every other case in this file models the desktop as `servingDigestWithProbe('D')` — a peer whose digest
 * never moves. That is exactly the assumption production violated: the phone's gate armed correctly and
 * offered the right digest, but the desktop's digest had drifted, so the pass missed on a MISMATCH instead of
 * on the gate and pulled ~23.9MB anyway. A constant digest cannot see that class of bug at all.
 *
 * So this peer builds a real body from its own `settings` (through the same exclusion both ends apply) and
 * hashes it with the real {@link snapshotDigest} on every request. Advancing one of ITS per-device cursors
 * must therefore leave the digest untouched, while a shared change must move it.
 */
function peerServingComputedDigest(initialSettings: { key: string; value: string }[]) {
  const transfers = { count: 0 };
  const settings = new Map(initialSettings.map((row) => [row.key, row.value]));
  const merged = { ...emptySnapshot(), people: [person('p1'), person('p2')] };
  /** What the peer would serve + hash right now — the filter is what makes this stable across cursor churn. */
  const currentDigest = () => {
    const rows = [...settings].map(([key, value]) => ({ key, value }));
    return snapshotDigest(
      JSON.stringify(toSnapshotPayload({ ...emptySnapshot(), settings: withoutDeviceLocalSettings(rows) })),
    );
  };
  const computeSync = jest.fn(async (_params: unknown, opts?: { knownDigest?: string }) => {
    const digest = currentDigest();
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
  /** The peer writes one of its own settings rows between passes. */
  const peerWrites = (key: string, value: string) => settings.set(key, value);
  return { computeSync, transfers, peerWrites, currentDigest };
}

/**
 * A pooled `shared_circle_contributions` row shaped like the ones the desktop's merged pool hands back
 * on a return leg. Each call uses a fresh id/stamp so the LWW upsert performs a REAL write (and so fires
 * a real change event) — the same thing production's "returning 15 merged contribution row(s)" does.
 */
const contributionRow = (id: string, updatedAt: number) => ({
  id: `vcs:desktop:${id}`,
  shared_circle_id: 'vcs',
  contributor_id: 'desktop',
  name: id,
  updated_at: updatedAt,
  deleted: 0,
});

/**
 * Deps that run the REAL apply as `commit` and no-op every transport/UI seam.
 *
 * `returnLeg` models what the desktop hands back AFTER the snapshot apply has finished — the pooled
 * contribution rows the `/sync-push` ack carries (`pushAck`) or the `/sync-converge-contributions` POST
 * the desktop makes back into the phone's LAN server while it pulls (`converge`). Both are applied by
 * the REAL `applyIncomingSharedContributions`, so their writes hit the real store exactly as they do on
 * a device. When `converge` rows are supplied the push is reported as FAILED, so `closeLoop` takes the
 * legacy pull fallback and the converge return-leg is the one that fires.
 */
function makeDeps(
  computeSync: jest.Mock,
  returnLeg: { pushAck?: Record<string, unknown>[]; converge?: Record<string, unknown>[] } = {},
) {
  const convergeRows = returnLeg.converge;
  return {
    computeSync,
    commit: applyMergedSnapshot,
    startServer: jest
      .fn()
      .mockResolvedValue({ host: '10.0.0.9', port: 1, token: 't', deepLink: null, stop: jest.fn() }),
    requestConverge: jest.fn(async () => {
      // The desktop pulls our union, merges the pooled contributions on its side, then POSTs the merged
      // set back to the server instance we just stood up — `startFullDbServer`'s `onContributions`.
      if (convergeRows) applyIncomingSharedContributions(convergeRows as never);
      return true;
    }),
    // A successful outbound push short-circuits closeLoop, so no LAN server is stood up in the test.
    pushDb: jest.fn(async () => {
      if (convergeRows) return false;
      if (returnLeg.pushAck) applyIncomingSharedContributions(returnLeg.pushAck as never);
      return true;
    }),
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

  it('re-arms the probe after its own apply, skips an idle converged pass, and PUSHES after a real local edit', async () => {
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
    // apply's churn withheld the digest and re-pulled the ~23.9MB body every idle pass).
    const second = await runPairedCallHome(makeDeps(computeSync));
    expect(second).toEqual({ status: 'unchanged' });
    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(transfers.count).toBe(1);

    // A genuine LOCAL user edit — a write OUTSIDE any apply scope — advances the user-data signal.
    (dbHolder.client as SqlJsClient).runSync(
      'INSERT INTO people (id, name, initials, circle, cadence, last_contact_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ['p3', 'p3', 'P3', 'inner', 'monthly', 0, 0],
    );

    // PASS 3 — after the edit: the digest is still offered (it answers a question about the REMOTE, which
    // has not moved), so the body is not re-downloaded — but the pass must still PUSH, or the edit would be
    // stranded on this device. Skip the download, never the upload.
    const third = await runPairedCallHome(makeDeps(computeSync));
    expect(computeSync.mock.calls[2][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(third).toEqual({ status: 'pushed-only' });
    expect(transfers.count).toBe(1);
  });

  it('re-arms the probe when the apply delivers its change events ASYNCHRONOUSLY (the iOS path)', async () => {
    // THE BUG THIS SUITE COULD NOT SEE. Every case above delivers change events inline, which is the
    // half that always worked. A device reported `fg=6790; def=17412` on a plain foreground: 17,412 bumps
    // landed after the apply's synchronous scope had closed, inline + deferred matching the row count the
    // apply rewrites. So the sync's own apply dirtied its own gate, `knownDigest` was withheld forever,
    // and every pass re-pulled ~23.9MB. Here the apply's events are released only AFTER the pass returns —
    // the depth counter is long since back to zero — and the gate must still arm.
    useDeferredChangeDelivery();
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    const first = await runPairedCallHome(makeDeps(computeSync));
    expect(first).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(transfers.count).toBe(1);

    const versionAfterPass = getUserDataVersion();
    flushDeferredChanges(); // iOS drains the update-hook backlog a tick later

    expect(getUserDataVersion()).toBe(versionAfterPass);

    const second = await runPairedCallHome(makeDeps(computeSync));

    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(second).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(1);
  });

  it('still carries up a real user edit that lands while the apply events are draining', async () => {
    // The guard that matters most. Absorbing the apply's own churn must not also absorb a genuine edit
    // made in the same window — that would let the phone skip the pass and strand the edit locally. The
    // edit's row is not in the apply's row count, so its event finds no credit to spend.
    useDeferredChangeDelivery();
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    await runPairedCallHome(makeDeps(computeSync));
    // The user adds a friend while the apply's events are still queued behind it.
    (dbHolder.client as SqlJsClient).runSync(
      'INSERT INTO people (id, name, initials, circle, cadence, last_contact_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ['p9', 'p9', 'P9', 'inner', 'monthly', 0, 0],
    );
    flushDeferredChanges();

    const second = await runPairedCallHome(makeDeps(computeSync));

    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(second).toEqual({ status: 'pushed-only' });
    expect(transfers.count).toBe(1);
  });

  it('reseats the merged watermark to the SETTLED version when the apply leaks past suppression', async () => {
    // THE GAP THE DEVICE IS STUCK IN. `rememberMergedPayload` pairs the digest with the PRE-apply
    // version, which is only the right watermark if the apply moved the counter by exactly zero. When
    // anything leaks, the watermark sits one apply behind forever — `version now 48409, last merged at
    // 24205` — and nothing self-heals it, so every foreground re-pulls ~23.9MB. Suppression is now the
    // fast path, not the only path: once the events settle the watermark is re-paired with whatever the
    // counter actually reached, and the NEXT pass arms.
    useLeakyChangeDelivery();
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    await runPairedCallHome(makeDeps(computeSync));
    flushDeferredChanges(); // the apply's events land, and half of them leak past the credit
    const leaked = getUserDataVersion();
    await settleWatermark();

    // The watermark now names the version the gate will actually read next pass — the precondition.
    expect(leaked).toBeGreaterThan(0);
    expect(readUnchangedMemoForTests()).toEqual({ digest: 'D', version: getUserDataVersion() });

    const second = await runPairedCallHome(makeDeps(computeSync));

    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(second).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(1);
  });

  it('does NOT reseat the watermark when a real edit moved the counter past the apply', async () => {
    // The bound that keeps the reseat honest. An edit made outside any suppression scope is not in the
    // pass's row budget, so the watermark is left behind and the next pass is the one that carries the edit
    // up. Reseating here would silently strand it on the phone.
    useLeakyChangeDelivery();
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    await runPairedCallHome(makeDeps(computeSync));
    (dbHolder.client as SqlJsClient).runSync(
      'INSERT INTO people (id, name, initials, circle, cadence, last_contact_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ['p7', 'p7', 'P7', 'inner', 'monthly', 0, 0],
    );
    flushDeferredChanges();
    await settleWatermark();

    const { version } = readUnchangedMemoForTests();
    expect(version).toBeLessThan(getUserDataVersion());

    await runPairedCallHome(makeDeps(computeSync));

    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(transfers.count).toBe(1);
  });

  it('stays armed across TWO consecutive idle foregrounds while the calendar import writes its diagnostic', async () => {
    // THE LAST WRITER TO HOLD THE GATE OPEN, and the reason one armed pass was never enough. Every case
    // above proves a pass can arm; this one proves the gate STAYS armed, which is what an idle no-op needs.
    // The device reached `armed (version now 7, last merged at 7)` and still re-pulled, because the
    // watermark reseat caught up WITHIN a pass while a foreground writer moved the counter again BEFORE the
    // next one — so the gate armed on the same pass and never on the following one.
    //
    // The writer is `importGoogleCalendar`, which persists a diagnostic blob per connected account at the
    // end of every run (`CAL_IMPORT_DIAG_KEY`). Its `at` field is a fresh timestamp, so it never repeats
    // and `setSetting`'s identical-value guard cannot absorb it; the fix classifies the key as per-device
    // so the write persists without moving the gate. Two accounts, two writes, on each of two passes —
    // the exact shape read off the device's own settings table between consecutive snapshots.
    useDeferredChangeDelivery();
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    // PASS 1 — cold: the full body is pulled and applied, and the watermark settles on what it reached.
    await runPairedCallHome(makeDeps(computeSync));
    flushDeferredChanges();
    await settleWatermark();

    // FOREGROUND 1 — the calendar sync runs and both accounts persist their fresh diagnostic.
    await writeCalendarImportDiagnostics('2026-08-06T02:11:56.798Z');
    flushDeferredChanges();

    const second = await runPairedCallHome(makeDeps(computeSync));
    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(second).toEqual({ status: 'unchanged' });
    await settleWatermark();

    // FOREGROUND 2 — it runs again with a DIFFERENT timestamp, the case a value-equality guard can't cover.
    await writeCalendarImportDiagnostics('2026-08-06T02:22:44.077Z');
    flushDeferredChanges();

    // The assertion the whole chase was for: the SECOND consecutive idle pass is still a digest-only no-op.
    const third = await runPairedCallHome(makeDeps(computeSync));
    expect(computeSync.mock.calls[2][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(third).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(1);
  });

  it('stays a no-op across TWO idle passes when BOTH ends advance their own per-device cursors', async () => {
    // The case the constant-digest peer above cannot see, and the one that was still failing on the device
    // after the gate was provably correct. The phone's gate armed (`version now 7, last merged at 7`) and it
    // offered the right digest — but the desktop's digest had MOVED, so the pass missed on a MISMATCH and
    // pulled ~23.9MB regardless. The cause was the same rows, one step further along: they rode the snapshot
    // body, `hydrateFromBytes` replaced `settings` wholesale, and so every push handed the desktop the
    // phone's `info_requests_last_pull` — which advances on EVERY foreground, so the desktop's digest was
    // dirtied again before each pass and could never settle.
    //
    // Both ends now omit these rows from the body they serve and hash, so this peer's digest is computed from
    // a filtered body: its cursor advances between passes and its digest must not budge.
    useDeferredChangeDelivery();
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers, peerWrites } = peerServingComputedDigest([
      { key: 'theme_pref', value: 'dark' },
      { key: 'info_requests_last_pull', value: '1000' },
    ]);

    // PASS 1 — cold: full body pulled and applied, watermark settles where it lands.
    await runPairedCallHome(makeDeps(computeSync));
    flushDeferredChanges();
    await settleWatermark();

    // IDLE FOREGROUND 1 — this phone rewrites its calendar diagnostic; the peer advances its own poll cursor.
    await writeCalendarImportDiagnostics('2026-08-06T02:11:56.798Z');
    flushDeferredChanges();
    peerWrites('info_requests_last_pull', '2000');

    const second = await runPairedCallHome(makeDeps(computeSync));
    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: expect.any(String), yield: expect.any(Function) });
    expect(second).toEqual({ status: 'unchanged' });
    await settleWatermark();

    // IDLE FOREGROUND 2 — again, with fresh values on both sides.
    await writeCalendarImportDiagnostics('2026-08-06T02:22:44.077Z');
    flushDeferredChanges();
    peerWrites('info_requests_last_pull', '3000');
    peerWrites('cal_last_import_diag', '{"at":"2026-08-06T02:22:50.000Z"}');

    const third = await runPairedCallHome(makeDeps(computeSync));

    expect(third).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(1);
  });

  it('still forces a full pull when the PEER changes a genuinely shared setting (computed-digest control)', () => {
    // Belt-and-braces on the harness above: prove its digest actually responds to a shared change, so the
    // two no-ops it reports are the filter working rather than a digest that can never move.
    const { peerWrites, currentDigest } = peerServingComputedDigest([
      { key: 'theme_pref', value: 'dark' },
      { key: 'info_requests_last_pull', value: '1000' },
    ]);

    const before = currentDigest();
    peerWrites('info_requests_last_pull', '9999');
    const afterCursor = currentDigest();
    peerWrites('theme_pref', 'light');
    const afterSharedEdit = currentDigest();

    expect(afterCursor).toBe(before);
    expect(afterSharedEdit).not.toBe(before);
  });

  it('still carries up a genuinely SHARED setting written during a foreground', async () => {
    // The control for the case above, and the reason the allowlist is per-key rather than per-table:
    // `settings` carries the user's theme, name order and profile, which a peer legitimately reads. A write
    // there has to be carried up by the pass that follows — suppressing the whole table
    // to quiet the calendar diagnostic would strand every one of those edits on this device.
    useDeferredChangeDelivery();
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    await runPairedCallHome(makeDeps(computeSync));
    flushDeferredChanges();
    await settleWatermark();

    await setSetting('theme_pref', 'dark');
    flushDeferredChanges();

    const second = await runPairedCallHome(makeDeps(computeSync));

    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(second).toEqual({ status: 'pushed-only' });
    expect(transfers.count).toBe(1);
  });

  it('does not advance the user-data version when a return leg applies peer-returned contribution rows', async () => {
    // Rows that arrive FROM the peer as a sync's return leg are that sync's own convergence write, not a
    // local user edit — so, exactly like the snapshot apply, they must leave the user-data signal alone.
    const versionBeforeReturnLeg = getUserDataVersion();

    applyIncomingSharedContributions([contributionRow('friendA', 100), contributionRow('friendB', 100)] as never);

    const versionAfterReturnLeg = getUserDataVersion();

    expect(versionAfterReturnLeg).toBe(versionBeforeReturnLeg);
  });

  it('re-arms the probe when the /sync-push ack return leg applies pooled contribution rows', async () => {
    // THE SELF-PERPETUATING BUG. `rememberMergedPayload` pairs the digest with `versionBefore`, and only
    // THEN does `closeLoop` push — whose ack carries the desktop's merged pooled contributions back.
    // `shared_circle_contributions` is genuine user data (deliberately NOT a bookkeeping table), so
    // before the fix that return-leg write advanced the user-data counter AFTER the digest was
    // remembered: every pass invalidated its own gate, `knownDigest` was withheld forever, and the phone
    // re-pulled the whole ~23.9MB snapshot on every idle foreground.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');
    const pushAck = [contributionRow('friendA', 100), contributionRow('friendB', 100)];

    const first = await runPairedCallHome(makeDeps(computeSync, { pushAck }));
    const second = await runPairedCallHome(makeDeps(computeSync, { pushAck: [contributionRow('friendC', 200)] }));

    expect(first).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(second).toEqual({ status: 'unchanged' });
    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(transfers.count).toBe(1);
  });

  it('re-arms the probe when the /sync-converge return leg applies pooled contribution rows', async () => {
    // The pull fallback has its OWN return leg: the desktop pulls our union, merges the pool on its side,
    // then POSTs the merged rows back to the phone's ephemeral LAN server (`onContributions`). Production
    // logs show it writing the same rows the push ack does, so it must be suppressed identically —
    // otherwise a device that falls back to the pull keeps the bug the push path just lost.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');
    const converge = [contributionRow('friendA', 100), contributionRow('friendB', 100)];

    const first = await runPairedCallHome(makeDeps(computeSync, { converge }));
    const second = await runPairedCallHome(makeDeps(computeSync, { converge: [contributionRow('friendC', 200)] }));

    expect(first).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(second).toEqual({ status: 'unchanged' });
    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(transfers.count).toBe(1);
  });

  it('still carries up a contribution the USER edits between passes (the gate is not weakened)', async () => {
    // The control. Suppression is scoped to the sync's OWN return-leg writes — a contribution the USER
    // changes locally is a real edit the next sync must carry, so the pass must still push it up. (This is why `shared_circle_contributions` stays OUT of the bookkeeping
    // table set: the table is user data; only a sync-applied write to it is exempt.)
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');
    const pushAck = [contributionRow('friendA', 100)];

    await runPairedCallHome(makeDeps(computeSync, { pushAck }));
    // A LOCAL contribution edit — written outside every sync-apply scope, exactly like a user action.
    (dbHolder.client as SqlJsClient).runSync(
      'INSERT INTO shared_circle_contributions (id, shared_circle_id, contributor_id, name, updated_at, deleted) VALUES (?, ?, ?, ?, ?, ?)',
      ['vcs:me:friendMine', 'vcs', 'me', 'Friend Mine', 500, 0],
    );
    const second = await runPairedCallHome(makeDeps(computeSync, { pushAck }));

    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(second).toEqual({ status: 'pushed-only' });
    expect(transfers.count).toBe(1);
  });

  it('lets the FIRST call-home after a fresh pairing probe (no full seeding pull) from the seeded digest', async () => {
    // THE FRESH-PAIR GAP. A brand-new pairing (import.tsx's QR/review flow) writes the pairing record but
    // leaves `last_merged_digest` NULL, so without a seed the first automatic call-home cannot probe
    // (`knownDigest` is undefined) and must do one full ~23.9MB seeding pull before the fast path can ever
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

  it('re-arms the probe when a foreground routine re-asserts an UNCHANGED setting between passes', async () => {
    // THE PER-PASS CHURN SOURCE. `settings` is genuine synced user data, so a write to it advances the
    // user-data counter — and `setSetting`'s `ON CONFLICT DO UPDATE` used to rewrite the row even when the
    // value was byte-identical, which SQLite counts as a row change and reports through the update hook.
    //
    // `_layout.tsx` runs its foreground maintenance block off the SAME `AppState` → active event as the
    // call-home, and `syncNewContacts` re-serializes the same ~167KB `contact_snapshot_ids` list on every
    // pass whenever the address book hasn't changed. Its write lands AFTER the pass paired its digest with
    // `versionBefore`, so the next pass saw a moved counter, withheld the digest and re-pulled the whole
    // ~23.9MB snapshot — self-perpetuating, exactly the observed "zero digest probes across seven
    // consecutive passes" against a verifiably quiet desktop.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');
    const snapshotBlob = JSON.stringify(['contact-a', 'contact-b']);

    // The book was already recorded on an earlier foreground — a real write, correctly counted.
    await setSetting('contact_snapshot_ids', snapshotBlob);

    // PASS 1 — full pull + auto-apply, pairing the digest with the counter as it stands.
    const first = await runPairedCallHome(makeDeps(computeSync));
    expect(first).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(transfers.count).toBe(1);

    // The foreground block re-asserts the IDENTICAL blob (the address book didn't change). This must not
    // look like a local edit: nothing a sync has to carry changed.
    await setSetting('contact_snapshot_ids', snapshotBlob);

    // PASS 2 — offers the digest and settles on the cheap probe. Before the fix `knownDigest` was
    // `undefined` here and `transfers` climbed on every pass, forever.
    const second = await runPairedCallHome(makeDeps(computeSync));

    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(second).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(1);
  });

  it('still carries up a SHARED setting that genuinely CHANGES between passes', async () => {
    // The control. Only an identical re-assert is exempt — a real change to a SHARED settings key rides
    // the sync snapshot and must still be pushed so the desktop actually receives it. Uses the
    // display name deliberately: it is one of the keys `post-sync-refresh.ts` re-reads after a merge,
    // i.e. documented as something a peer can legitimately change. (Per-device keys like `app_run_count`
    // and the throttle cursors are exempt by design — see `data/device-local-settings.ts`.)
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    await setSetting('user_display_name', 'Ryan');
    await runPairedCallHome(makeDeps(computeSync));

    await setSetting('user_display_name', 'Ryan H');
    const second = await runPairedCallHome(makeDeps(computeSync));

    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(second).toEqual({ status: 'pushed-only' });
    expect(transfers.count).toBe(1);
  });

  it('keeps the memo across an UNREACHABLE pass, so one blip does not degrade the rest of the session', async () => {
    // THE SESSION-LONG REGRESSION. The unreachable path used to call `invalidateUnchangedMemo()`, nulling
    // the in-memory digest. Because `hydratePersistedDigest` re-seeds from the persisted column at most
    // ONCE per session, nothing could ever refill it — so a single transient blip (sleeping Wi-Fi radio,
    // brief cellular fallback, failed mDNS resolution) withheld `knownDigest` from EVERY later pass and
    // each one re-pulled the whole ~23.9MB snapshot until the next app launch.
    //
    // Keeping the memo is also the correct semantics: an unreachable pass fetched nothing, merged
    // nothing, applied nothing and wrote nothing, so "we last merged D at version V" is still true. The
    // memo is only ever a HINT the peer adjudicates — `computeDeviceSyncCached` skips solely when the Mac
    // vouches its current body matches the offered digest — so a Mac that moved while unreachable answers
    // with a different digest and the full pass runs anyway.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    // PASS 1 — establishes the memo the honest way: full pull + auto-apply.
    const first = await runPairedCallHome(makeDeps(computeSync));
    expect(first).toEqual({ status: 'decided', decision: 'auto-apply' });
    expect(transfers.count).toBe(1);

    // PASS 2 — the Mac is unreachable even after the mDNS fallback, so `computeSync` throws. Nothing
    // happens: no body, no merge, no apply, no local write.
    const unreachableSync = jest.fn(async () => {
      throw new Error('Couldn’t reach your other device');
    });
    const unreachableDeps = makeDeps(unreachableSync as unknown as jest.Mock);
    const second = await runPairedCallHome(unreachableDeps);
    expect(second).toEqual({ status: 'unreachable' });

    // PASS 3 — the Mac is back. The memo survived the blip, so this pass offers the digest and settles on
    // the cheap probe. Before the fix `knownDigest` was `undefined` here and `transfers` climbed to 2.
    // Placed past the 2-min dormant backoff (`DESKTOP_UNREACHABLE_BACKOFF_MS`) armed by the unreachable
    // PASS 2 so this idle foreground actually re-probes instead of being short-circuited — an in-window
    // re-attempt is deliberately backed off (see `paired-callhome.test.ts`'s dedicated backoff cases).
    const third = await runPairedCallHome({ ...makeDeps(computeSync), now: () => 5000 + 3 * 60_000 });

    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(third).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(1);
  });

  it('still carries up a local edit made during an unreachable stretch', async () => {
    // The control for the fix above: keeping the memo must not weaken the LOCAL half of the gate. A user
    // edit made while the Mac was unreachable is a change the next reachable pass has to carry, so the
    // pass must still push — the memo's version no longer matches `versionBefore`.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    await runPairedCallHome(makeDeps(computeSync));

    const unreachableSync = jest.fn(async () => {
      throw new Error('Couldn’t reach your other device');
    });
    await runPairedCallHome(makeDeps(unreachableSync as unknown as jest.Mock));

    // A genuine local edit while the desktop was away.
    (dbHolder.client as SqlJsClient).runSync(
      'INSERT INTO people (id, name, initials, circle, cadence, last_contact_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ['p9', 'p9', 'P9', 'inner', 'monthly', 0, 0],
    );

    const afterEdit = await runPairedCallHome(makeDeps(computeSync));

    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(afterEdit).toEqual({ status: 'pushed-only' });
    expect(transfers.count).toBe(1);
  });

  it('leaves last_synced_at unstamped on an unreachable pass (the only phone-side trace one leaves)', async () => {
    // Diagnostic, not just behaviour: an unreachable pass returns BEFORE
    // `updatePairedDesktopConnection`, so the pairing record keeps the previous pass's stamp and
    // Settings' "Paired · last synced …" row reads stale. That is the only inspectable evidence a blip
    // leaves — the desktop sees nothing at all, because nothing ever reached it.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync } = servingDigestWithProbe('D');

    await runPairedCallHome(makeDeps(computeSync));
    const stampAfterGoodPass = readPairedDesktop()?.lastSyncedAt;

    const unreachableSync = jest.fn(async () => {
      throw new Error('Couldn’t reach your other device');
    });
    await runPairedCallHome(makeDeps(unreachableSync as unknown as jest.Mock));

    const stampAfterBlip = readPairedDesktop()?.lastSyncedAt;

    expect(stampAfterGoodPass).toBe(5000);
    expect(stampAfterBlip).toBe(stampAfterGoodPass);
  });

  it('advances the watermark after a full apply even where total_changes() never moves', async () => {
    // THE STARVED BUDGET. `reseatMergedWatermark` may only forgive movement its own scopes can account
    // for, and it asked SQLite for that number. On the device SQLite answered 1 — for the whole session,
    // across an apply of ~24k rows — so the budget was ~0, every reseat bailed, and the watermark stayed
    // at 0 while the counter climbed: `withheld (version now 6, last merged at 0)` on every pass, each
    // one re-pulling ~23.9MB. Offline this never reproduced, because sql.js counts honestly.
    //
    // The scope now takes the count from the CALLER, which knows it exactly (the merged snapshot's array
    // lengths), and only lets the platform counter raise that floor. So the budget is the same number on
    // both platforms and a blind counter degrades to "what was declared" instead of to zero.
    useBlindRowCounter();
    useLeakyChangeDelivery();
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    await runPairedCallHome(makeDeps(computeSync));
    flushDeferredChanges();
    const leaked = getUserDataVersion();
    await settleWatermark();

    expect(leaked).toBeGreaterThan(0);
    expect(readUnchangedMemoForTests()).toEqual({ digest: 'D', version: leaked });

    const second = await runPairedCallHome(makeDeps(computeSync));

    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(second).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(1);
  });

  it('still leaves the watermark BEHIND after a real edit when total_changes() is blind (the budget is not just widened)', async () => {
    // The control for the fix above. With the platform counter useless, the temptation is to let the
    // reseat always advance — which would swallow exactly the edit the next pass exists to carry. The
    // declared count is a REAL bound, so an edit made outside every scope is still not in it.
    useBlindRowCounter();
    useLeakyChangeDelivery();
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    // No return leg AND no push: nothing this pass did was carried up, so neither reseat reason applies.
    const deps = makeDeps(computeSync);
    (deps as unknown as { pushDb: jest.Mock }).pushDb = jest.fn(async () => false);
    (deps as unknown as { startServer: jest.Mock }).startServer = jest
      .fn()
      .mockResolvedValue({ host: '', port: 0, token: '', deepLink: null, stop: jest.fn() });
    await runPairedCallHome(deps);

    // An edit far larger than the apply's declared rows could account for.
    for (let i = 0; i < 400; i += 1) {
      (dbHolder.client as SqlJsClient).runSync(
        'INSERT INTO people (id, name, initials, circle, cadence, last_contact_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [`edit${i}`, `edit${i}`, 'ED', 'inner', 'monthly', 0, 0],
      );
    }
    flushDeferredChanges();
    await settleWatermark();

    const { version } = readUnchangedMemoForTests();
    expect(version).toBeLessThan(getUserDataVersion());

    await runPairedCallHome(makeDeps(computeSync));

    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(transfers.count).toBe(1);
  });

  it('escapes the pinned watermark when a post-apply heal writes outside every suppression scope', async () => {
    // THE TRAP STATE. `rememberMergedPayload` pairs the digest with `versionBefore`, so any write the pass
    // makes AFTER that point leaves the watermark exactly one pass behind — and the next pass repeats the
    // trick, so the gap never closes. The device sat at `withheld (version now 6, last merged at 0)` doing
    // this on every foreground: withhold, pull ~23.9MB, apply, move the counter again, re-pair with the stale
    // value. The row budget structurally cannot rescue it, because these writes are correctly OUTSIDE the
    // sync's scopes (`pruneOrphanedSharedContributions` fires right after the apply's scope closes, and a
    // cold start's `initDatabaseSync()` repairs are the same shape) and that bound must reject them.
    //
    // A SUCCESSFUL push is the missing proof: the desktop has hydrated our whole DB as of the version we
    // read it at, so every local write up to that point is converged and none is owed a future pass.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    // A commit that applies the union and then heals, the way the real one does — the heal's rows are real
    // user data, land outside the apply's scope, and are far more numerous than the apply declared.
    const healingCommit = (merged: Parameters<typeof applyMergedSnapshot>[0]) => {
      applyMergedSnapshot(merged);
      for (let i = 0; i < 10; i += 1) {
        (dbHolder.client as SqlJsClient).runSync(
          'INSERT INTO people (id, name, initials, circle, cadence, last_contact_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [`heal${i}`, `heal${i}`, 'HE', 'inner', 'monthly', 0, 0],
        );
      }
    };
    const deps = makeDeps(computeSync);
    (deps as unknown as { commit: unknown }).commit = healingCommit;

    // PASS 1 — full pull, apply, heal, push. The heal moved the counter past `versionBefore`.
    await runPairedCallHome(deps);
    const afterHeal = getUserDataVersion();
    expect(afterHeal).toBeGreaterThan(0);
    await settleWatermark();

    // The escape: the watermark names what the push delivered, not the pre-pass value.
    expect(readUnchangedMemoForTests()).toEqual({ digest: 'D', version: afterHeal });

    // PASS 2 — the assertion the treadmill denied: an idle pass that never fetches the body.
    const second = await runPairedCallHome(makeDeps(computeSync));

    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(second).toEqual({ status: 'unchanged' });
    expect(transfers.count).toBe(1);
  });

  it('does not claim an edit made AFTER the push was carried up', async () => {
    // The bound on the escape above, and why it re-pairs with the PUSHED version rather than the settled
    // one. The push carries the DB as of the moment it read it, so an edit landing after that is still
    // owed a pass. Reseating to whatever the counter reached by settle time would strand it.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync, transfers } = servingDigestWithProbe('D');

    const deps = makeDeps(computeSync);
    (deps as unknown as { pushDb: jest.Mock }).pushDb = jest.fn(async () => {
      // The desktop has our bytes; the user then edits before the pass finishes settling. Enough rows to
      // exceed the apply's declared budget, so this tests the push escape rather than the row bound.
      for (let i = 0; i < 10; i += 1) {
        (dbHolder.client as SqlJsClient).runSync(
          'INSERT INTO people (id, name, initials, circle, cadence, last_contact_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [`late${i}`, `late${i}`, 'LA', 'inner', 'monthly', 0, 0],
        );
      }
      return true;
    });

    await runPairedCallHome(deps);
    await settleWatermark();

    expect(readUnchangedMemoForTests().version).toBeLessThan(getUserDataVersion());

    await runPairedCallHome(makeDeps(computeSync));

    expect(computeSync.mock.calls[1][1]).toEqual({ knownDigest: 'D', yield: expect.any(Function) });
    expect(transfers.count).toBe(1);
  });

  it('finishes the pass when startServer() never resolves', async () => {
    // The last unbounded await in the pass. `startServer()` binds a socket and advertises over mDNS; if
    // that native call hangs, the pass never returns, `endPairedSync()` never runs, and EVERY later pass
    // short-circuits on `already-running` for the rest of the session — one stuck call wedging sync until
    // relaunch. The same wedge as the snapshot-body stall, just a rarer trigger. A deadline routes into
    // the teardown that already handles a failed bind.
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });
    resetUnchangedMemoForTests();
    const { computeSync } = servingDigestWithProbe('D');

    const deps = makeDeps(computeSync);
    // Push declined, so the pass takes the legacy pull fallback — the path that stands up the server.
    (deps as unknown as { pushDb: jest.Mock }).pushDb = jest.fn(async () => false);
    (deps as unknown as { startServer: jest.Mock }).startServer = jest.fn(() => new Promise(() => {}));
    const releaseWake = (deps as unknown as { releaseWake: jest.Mock }).releaseWake;

    const pass = runPairedCallHome(deps);
    await jest.advanceTimersByTimeAsync(15_000);
    const outcome = await pass;

    expect(outcome).toEqual({ status: 'decided', decision: 'auto-apply' });
    // The wake lock is released rather than left pinning the screen awake forever.
    expect(releaseWake).toHaveBeenCalled();

    // And the session is not wedged: the very next pass runs instead of hitting `already-running`.
    const next = await runPairedCallHome(makeDeps(computeSync));
    expect(next.status).not.toBe('already-running');
  });
});
