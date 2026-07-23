/**
 * @jest-environment node
 */
/// <reference types="jest" />

// Proof that the sql.js synchronous adapter satisfies the EXACT interface the app + Drizzle need,
// de-risking the desktop spike's #1 technical risk. Runs in a Node env so sql.js loads its WASM via
// fs (jsdom would try to fetch it). Exercises:
//   - the raw expo-sqlite surface the repo calls directly (execSync / getAllSync / getFirstSync /
//     runSync / withTransactionSync),
//   - the Drizzle path (prepareSync → stmt.executeSync / executeForRawResultSync) via real queries,
//   - schema identity (the canonical DDL applies + yields the same columns as native),
//   - persistence: export() bytes rehydrate into a fresh client with all data intact.

import { type SqlJsStatic } from 'sql.js';
import { drizzle } from 'drizzle-orm/expo-sqlite';
import { eq } from 'drizzle-orm';

import { DDL } from './ddl';
import * as schema from './schema';
import { createSqlJsClient, type SqlJsClient } from './sqljs-driver';

// Use the pure-JS asm.js build here: the WASM build (used in the real desktop/renderer) can't
// instantiate under jest-expo's hybrid jsdom/node sandbox, but sql-asm.js is the SAME SQLite engine
// with an identical API — so this still proves the real adapter against a real SQLite.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

let SQL: SqlJsStatic;

beforeAll(async () => {
  SQL = await initSqlJs();
});

describe('sql.js sync adapter — schema identity', () => {
  it('applies the canonical DDL and yields the expected tables + people columns', () => {
    const client = createSqlJsClient(SQL, null);
    client.execSync(DDL);

    const tables = client
      .getAllSync<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .map((r) => r.name);
    const peopleCols = client
      .getAllSync<{ name: string }>('PRAGMA table_info(people)')
      .map((r) => r.name);

    expect(tables).toEqual(
      expect.arrayContaining([
        'circles',
        'daily_skips',
        'info_requests',
        'new_friends',
        'people',
        'place_coords',
        'settings',
        'suppressed_identities',
        'touchpoints',
      ]),
    );
    expect(peopleCols).toEqual(
      expect.arrayContaining([
        'id',
        'name',
        'circle',
        'cadence',
        'last_contact_at',
        'contact_anchor_real',
        'anchor_phase_zero',
        'contact_note',
        'created_at',
      ]),
    );
  });
});

describe('sql.js sync adapter — Drizzle round-trip', () => {
  let client: SqlJsClient;
  let d: ReturnType<typeof drizzle>;

  beforeEach(() => {
    client = createSqlJsClient(SQL, null);
    client.execSync(DDL);
    d = drizzle(client as never, { schema });
  });

  it('supports insert / select all / select one / field-mapped select / update / delete', () => {
    d.insert(schema.settings).values({ key: 'a', value: '1' }).run();
    d.insert(schema.settings).values({ key: 'b', value: '2' }).run();

    const all = d.select().from(schema.settings).all();
    const one = d.select().from(schema.settings).where(eq(schema.settings.key, 'a')).get();
    // Field-mapped select exercises Drizzle's array-mode path (executeForRawResultSync).
    const values = d.select({ v: schema.settings.value }).from(schema.settings).all();

    expect(all).toEqual([
      { key: 'a', value: '1' },
      { key: 'b', value: '2' },
    ]);
    expect(one).toEqual({ key: 'a', value: '1' });
    expect(values).toEqual([{ v: '1' }, { v: '2' }]);

    d.update(schema.settings).set({ value: '9' }).where(eq(schema.settings.key, 'a')).run();
    d.delete(schema.settings).where(eq(schema.settings.key, 'b')).run();

    const afterEdits = d.select().from(schema.settings).all();

    expect(afterEdits).toEqual([{ key: 'a', value: '9' }]);
  });
});

describe('sql.js sync adapter — raw transaction surface', () => {
  it('commits a withTransactionSync block and rolls back on throw', () => {
    const client = createSqlJsClient(SQL, null);
    client.execSync(DDL);

    client.withTransactionSync(() => {
      client.runSync('INSERT INTO settings (key, value) VALUES (?, ?)', ['t', 'x']);
      client.runSync('INSERT INTO settings (key, value) VALUES (?, ?)', ['u', 'y']);
    });

    const committed = client
      .getAllSync<{ key: string }>('SELECT key FROM settings ORDER BY key')
      .map((r) => r.key);

    expect(committed).toEqual(['t', 'u']);

    const boom = () =>
      client.withTransactionSync(() => {
        client.runSync('INSERT INTO settings (key, value) VALUES (?, ?)', ['z', '1']);
        throw new Error('boom');
      });

    expect(boom).toThrow('boom');

    const rolledBack = client.getFirstSync('SELECT value FROM settings WHERE key = ?', ['z']);

    expect(rolledBack).toBeNull();
  });
});

describe('sql.js sync adapter — persistence', () => {
  it('rehydrates exported bytes into a fresh client with data intact', () => {
    const client = createSqlJsClient(SQL, null);
    client.execSync(DDL);
    client.runSync('INSERT INTO settings (key, value) VALUES (?, ?)', ['persist', 'yes']);

    const bytes = client.export();
    const restored = createSqlJsClient(SQL, bytes);

    const row = restored.getFirstSync<{ value: string }>('SELECT value FROM settings WHERE key = ?', [
      'persist',
    ]);

    expect(row).toEqual({ value: 'yes' });
  });

  it('invokes the debounced persist callback after a write', () => {
    jest.useFakeTimers();
    const onPersist = jest.fn();
    const client = createSqlJsClient(SQL, null, onPersist, 250);
    client.execSync(DDL);
    client.runSync('INSERT INTO settings (key, value) VALUES (?, ?)', ['k', 'v']);

    jest.advanceTimersByTime(300);

    expect(onPersist).toHaveBeenCalled();
    const savedBytes = onPersist.mock.calls.at(-1)?.[0] as Uint8Array;
    expect(savedBytes.byteLength).toBeGreaterThan(0);
    jest.useRealTimers();
  });
});
