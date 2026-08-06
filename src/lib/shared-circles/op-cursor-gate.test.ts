/**
 * @jest-environment node
 */
/// <reference types="jest" />

/**
 * THE RESIDUAL DIGEST-TREADMILL PHANTOM, at the timing that produces it.
 *
 * Commit eb0de81 bracketed the shared-circle op-cursor write in `runWhileApplyingSyncSnapshot` so it would
 * not dirty the paired call-home's device-sync gate. That works when the native change event is delivered
 * INLINE with the write (the sibling `paired-callhome.clean-foreground-gate.test.ts` fires events
 * synchronously, the way the offline harness does, and so it could only ever exercise the half that
 * already worked). But on iOS `onDatabaseChange` lands a tick — or, behind a busy foreground battery,
 * several seconds — LATE. The suppression CREDIT the scope leaves behind is expired once ~2s pass with no
 * event arriving (see `SUPPRESSION_CREDIT_GRACE_MS` in `data/store.ts`); a change event that arrives after
 * that finds no credit to spend and advances the user-data counter anyway. With N joined circles the
 * ~3-minute poll bumped the counter by N on an idle foreground "attributed to no job", the gate withheld
 * the cheap `/sync-digest.json` probe, and the phone re-pulled the whole ~17.8MB snapshot.
 *
 * The fix moves the live cursor OUT of the synced `shared_circles` column and into its own
 * `shared_circle_op_cursors` bookkeeping table. The store's change listener classifies a write by TABLE
 * NAME — the only thing the native hook reports — so a bookkeeping-table write NEVER advances the counter,
 * regardless of when its event is delivered. A GENUINE `shared_circles` edit (a rename) is a different,
 * non-bookkeeping table and still counts, so it still forces the pass that carries it to the desktop.
 *
 * Wired like the async siblings: the REAL store and a REAL sql.js database, but the change events are
 * QUEUED rather than fired inline, so each test puts an arbitrary tick boundary — and a credit-expiry —
 * between a write and its events, reproducing the device's delivery timing that every earlier offline
 * round was structurally blind to.
 */

import { drizzle } from 'drizzle-orm/expo-sqlite/driver';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from '@/data/ddl';
import * as schema from '@/data/schema';
import { getOpCursor, setOpCursor } from '@/data/shared-circles';
import { createSqlJsClient, type SqlJsClient } from '@/data/sqljs-driver';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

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

const changeHolder = (jest.requireMock('@/data/native-sqlite') as {
  __holder: { fire: ((event: { tableName: string }) => void) | null };
}).__holder;
const dbHolder = (jest.requireMock('@/data/db') as { __holder: { client: unknown; drizzle: unknown } })
  .__holder;

// Imported AFTER the mocks so the real store registers its listener against the holder at import time.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { getUserDataVersion, runWhileApplyingSyncSnapshot } =
  require('@/data/store') as typeof import('@/data/store');

/** The target table of a DML write (non-DML fires nothing), so the queued event names the right table. */
function parseWriteTable(sql: string): string | null {
  const s = sql.trimStart();
  const match =
    /^insert(?:\s+or\s+\w+)?\s+into\s+"?(\w+)"?/i.exec(s) ??
    /^replace\s+into\s+"?(\w+)"?/i.exec(s) ??
    /^update\s+"?(\w+)"?/i.exec(s) ??
    /^delete\s+from\s+"?(\w+)"?/i.exec(s);
  return match ? match[1] : null;
}

/** Table names of change events written but NOT yet delivered — the device's late-delivery queue. */
const deferredQueue: string[] = [];

/** Deliver everything queued so far, the way iOS flushes `onDatabaseChange` on a later tick. */
function flushDeferred(): void {
  const pending = deferredQueue.splice(0, deferredQueue.length);
  for (const table of pending) changeHolder.fire?.({ tableName: table });
}

/**
 * Wrap a real sql.js client so every DML write QUEUES one change event per row it actually touched,
 * instead of firing inline. A statement matching zero rows queues nothing (iOS's hook is row-driven), so
 * the deferred queue reflects exactly the churn the device would see — just delivered when the test says.
 */
function makeDeferredClient(real: SqlJsClient): SqlJsClient {
  const changes = () => real.getFirstSync<{ n: number }>('SELECT total_changes() AS n')?.n ?? 0;
  const queueIfTouched = (sql: string, before: number): void => {
    const table = parseWriteTable(sql);
    if (!table) return;
    for (let i = changes() - before; i > 0; i--) deferredQueue.push(table);
  };
  const hooked = {
    prepareSync(sql: string) {
      const stmt = real.prepareSync(sql);
      return {
        executeSync(params?: unknown[]) {
          const before = changes();
          const result = stmt.executeSync(params);
          queueIfTouched(sql, before);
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
      queueIfTouched(sql, before);
    },
    getAllSync: <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
      real.getAllSync<T>(sql, params),
    getFirstSync: <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
      real.getFirstSync<T>(sql, params),
    runSync(sql: string, params?: unknown[]) {
      const before = changes();
      const result = real.runSync(sql, params);
      queueIfTouched(sql, before);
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

/**
 * Let the suppression credit expire: the grace has to elapse with no event arriving, and the timer
 * re-arms once when it fires having seen activity, so run it out twice (mirrors the async store test).
 */
function drainCreditExpiry(): void {
  jest.advanceTimersByTime(5000);
  jest.advanceTimersByTime(5000);
}

let SQL: SqlJsStatic;

beforeAll(async () => {
  SQL = await initSqlJs();
});

beforeEach(() => {
  jest.useFakeTimers();
  const real = createSqlJsClient(SQL, null);
  real.execSync(DDL); // schema via the raw client so table creation queues no events
  const hooked = makeDeferredClient(real);
  dbHolder.client = hooked;
  dbHolder.drizzle = drizzle(hooked as never, { schema });
  deferredQueue.length = 0;
});

afterEach(() => {
  drainCreditExpiry();
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
});

function seedSharedCircle(id: string, opCursor = 0): void {
  (dbHolder.client as SqlJsClient).runSync(
    'INSERT INTO shared_circles (id, name, created_by, created_at, my_role, circle_key, op_cursor) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, id, 'ownerpub', 0, 'member', 'circlekey', opCursor],
  );
  deferredQueue.length = 0; // the seed is setup, not part of any pass under test
}

describe('shared-circle op cursor — the write must not dirty the device-sync gate under LATE delivery', () => {
  it('REPRODUCTION: the eb0de81 column-write approach bumps the counter when its event lands after credit expiry', () => {
    // What eb0de81 did: an op-cursor UPDATE on the SYNCED `shared_circles` column, credited by the apply
    // scope. Inline that is covered — but here the event is deferred past the credit's grace, exactly as a
    // busy foreground battery delays iOS's change hook, and the stale credit can no longer absorb it.
    seedSharedCircle('sc-book-club');
    const before = getUserDataVersion();

    runWhileApplyingSyncSnapshot(() => {
      (dbHolder.client as SqlJsClient).runSync('UPDATE shared_circles SET op_cursor = ? WHERE id = ?', [
        12,
        'sc-book-club',
      ]);
    }, 1);
    drainCreditExpiry(); // ~2s of foreground work pass with the event still undelivered
    flushDeferred(); // iOS finally delivers onDatabaseChange — too late for the credit

    // The phantom: a byte-unchanged idle poll advanced the user-data counter, which withholds the digest.
    expect(getUserDataVersion()).toBe(before + 1);
  });

  it('FIX: setOpCursor leaves the counter untouched even when its events land long after credit expiry', () => {
    // Two joined circles — the exact "+2 on an idle foreground" the device reported. Each cursor advances,
    // its event is deferred past the grace window, and none of them move the user-data counter, because
    // `shared_circle_op_cursors` is classified as a bookkeeping table by name.
    seedSharedCircle('sc-book-club');
    seedSharedCircle('sc-family');
    const before = getUserDataVersion();

    return (async () => {
      await setOpCursor('sc-book-club', 12);
      await setOpCursor('sc-family', 34);
      drainCreditExpiry();
      flushDeferred();

      // The cursors really advanced (the consumption watermark still works)…
      expect(await getOpCursor('sc-book-club')).toBe(12);
      expect(await getOpCursor('sc-family')).toBe(34);
      // …but nothing dirtied the gate, so the probe stays armed and the ~17.8MB snapshot is not re-pulled.
      expect(getUserDataVersion()).toBe(before);
    })();
  });

  it('FIX: stays untouched across TWO consecutive idle foregrounds that each advance the cursor late', async () => {
    // The load-bearing half: one armed pass was never the problem — the treadmill was the NEXT idle
    // foreground re-dirtying the gate. Both passes' late-delivered cursor writes must leave it clean.
    seedSharedCircle('sc-book-club');
    seedSharedCircle('sc-family');
    const before = getUserDataVersion();

    await setOpCursor('sc-book-club', 5);
    await setOpCursor('sc-family', 9);
    drainCreditExpiry();
    flushDeferred();
    expect(getUserDataVersion()).toBe(before);

    await setOpCursor('sc-book-club', 11);
    await setOpCursor('sc-family', 20);
    drainCreditExpiry();
    flushDeferred();
    expect(getUserDataVersion()).toBe(before);
  });

  it('CONTROL: a genuine shared-circle rename still advances the counter under the same late delivery', async () => {
    // The carve-out is TABLE-scoped to the cursor's own table, not to `shared_circles`: a real edit there
    // (a rename the peer legitimately reads) must still dirty the gate so the pass carries it to the
    // desktop — even when ITS event is delivered just as late as the cursor's. Suppressing the whole
    // registry to quiet the cursor would strand every real shared-circle change on this device.
    seedSharedCircle('sc-book-club');
    await setOpCursor('sc-book-club', 7); // an idle cursor advance on the same pass — bookkeeping, no bump
    const before = getUserDataVersion();

    (dbHolder.client as SqlJsClient).runSync('UPDATE shared_circles SET name = ? WHERE id = ?', [
      'Weekend Book Club',
      'sc-book-club',
    ]);
    drainCreditExpiry();
    flushDeferred();

    expect(getUserDataVersion()).toBe(before + 1);
  });

  it('getOpCursor falls back to the legacy shared_circles column until the new table has a row', async () => {
    // A device upgrading to the split table keeps its watermark seamlessly: the first read finds no cursor
    // row and reads the old column, and the first write moves it to the new table for good.
    seedSharedCircle('sc-legacy', 42);

    expect(await getOpCursor('sc-legacy')).toBe(42); // read the legacy column

    await setOpCursor('sc-legacy', 99);
    expect(await getOpCursor('sc-legacy')).toBe(99); // now served from the bookkeeping table
  });
});
