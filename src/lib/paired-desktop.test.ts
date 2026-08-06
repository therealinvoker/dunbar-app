/**
 * @jest-environment node
 */
/// <reference types="jest" />

// The paired-desktop helpers read/write the raw `expoDb` client, and the snapshot-exclusion guard
// reads the Drizzle `db`. Both are opened at import time in `db.ts` (no native binding under Jest), so
// we stub `@/data/db` with a REAL sql.js engine (same approach as `ddl.test.ts` / `sqljs-driver.test.ts`)
// — proving the helpers against real SQLite and proving `paired_desktop` never crosses a sync. Node env
// so sql.js loads its asm.js build via fs. `bumpVersion` (from the store) is stubbed to a no-op so the
// writes don't reach the native change listener.

import { drizzle } from 'drizzle-orm/expo-sqlite/driver';
import { type SqlJsStatic } from 'sql.js';

import { DDL } from '@/data/ddl';
import * as schema from '@/data/schema';
import { createSqlJsClient, type SqlJsClient } from '@/data/sqljs-driver';

import {
  clearPairedDesktop,
  DEFAULT_PEER_LABEL,
  isPaired,
  PAIRED_DESKTOP_ID,
  readPairedDesktop,
  updatePairedDesktopConnection,
  writePairedDesktop,
  writePairedDesktopMergedDigest,
} from './paired-desktop';
import { snapshotDigest } from './full-db-wire';
import { parseSnapshotPayload, readLocalSnapshot, readLocalSnapshotJson } from './sync-devices';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

// Mutable holder the mocked module reads through getters, so `beforeEach` can swap in a fresh DB
// AFTER the module factory has run (the factory itself runs once, at import time). `jest.mock` is
// hoisted above these imports by babel-jest, so the subject modules still load through the mock.
const mockDb: { client: SqlJsClient | null; drizzle: unknown } = { client: null, drizzle: null };
jest.mock('@/data/db', () => ({
  get expoDb() {
    return mockDb.client;
  },
  get db() {
    return mockDb.drizzle;
  },
  hasDatabase: true,
}));
jest.mock('@/data/store', () => ({ bumpVersion: jest.fn() }));

let SQL: SqlJsStatic;

beforeAll(async () => {
  SQL = await initSqlJs();
});

beforeEach(() => {
  const client = createSqlJsClient(SQL, null);
  client.execSync(DDL);
  mockDb.client = client;
  mockDb.drizzle = drizzle(client as never, { schema });
});

describe('paired-desktop read/write/clear helpers', () => {
  it('should return null when the phone is not paired', () => {
    const record = readPairedDesktop();

    expect(record).toBeNull();
    expect(isPaired()).toBe(false);
  });

  it('should persist a pairing and read it back as the typed singleton record', () => {
    writePairedDesktop({
      host: '192.168.1.42',
      port: '6060',
      token: 'lan-token',
      peerLabel: 'your Mac',
      pairedAt: 1000,
    });

    const record = readPairedDesktop();

    expect(record).toEqual({
      id: PAIRED_DESKTOP_ID,
      lastKnownHost: '192.168.1.42',
      lastKnownPort: 6060, // string QR port coerced to a number
      token: 'lan-token',
      peerLabel: 'your Mac',
      pairedAt: 1000,
      lastSyncedAt: 1000, // a fresh pairing IS a successful connect
      lastMergedDigest: null, // no converged sync yet
    });
    expect(isPaired()).toBe(true);
  });

  it('should persist and read back the last merged digest for cold-start probing', async () => {
    writePairedDesktop({ host: 'h', port: 1, token: 'tok', pairedAt: 1 });

    writePairedDesktopMergedDigest('cafe-babe-42');

    const record = readPairedDesktop();

    expect(record?.lastMergedDigest).toBe('cafe-babe-42');
    // The connect bookkeeping is untouched by a digest write.
    expect(record?.lastKnownHost).toBe('h');
    expect(record?.token).toBe('tok');
  });

  it('should NOT resurrect a forgotten pairing when persisting a merged digest', async () => {
    writePairedDesktopMergedDigest('orphan-digest');

    expect(readPairedDesktop()).toBeNull();
  });

  it('should default the peer label when none is supplied', () => {
    writePairedDesktop({ token: 'tok', pairedAt: 1 });

    const { peerLabel } = readPairedDesktop() ?? {};

    expect(peerLabel).toBe(DEFAULT_PEER_LABEL);
  });

  it('should upsert the singleton (a re-pair replaces rather than duplicates)', () => {
    writePairedDesktop({ host: 'a', port: 1, token: 'first', pairedAt: 1 });
    writePairedDesktop({ host: 'b', port: 2, token: 'second', pairedAt: 2 });

    const record = readPairedDesktop();
    const rowCount = (mockDb.client as SqlJsClient).getAllSync<{ n: number }>(
      'SELECT COUNT(*) AS n FROM paired_desktop',
    )[0]?.n;

    expect(rowCount).toBe(1);
    expect(record?.token).toBe('second');
    expect(record?.lastKnownHost).toBe('b');
  });

  it('should refresh host/port + last_synced_at on a successful connect', () => {
    writePairedDesktop({ host: 'old', port: 1, token: 'tok', pairedAt: 1 });

    updatePairedDesktopConnection({ host: '10.0.0.5', port: '7000', syncedAt: 5000 });

    const record = readPairedDesktop();

    expect(record?.lastKnownHost).toBe('10.0.0.5');
    expect(record?.lastKnownPort).toBe(7000);
    expect(record?.lastSyncedAt).toBe(5000);
    // The pair time and token are untouched by a connect refresh.
    expect(record?.pairedAt).toBe(1);
    expect(record?.token).toBe('tok');
  });

  it('should NOT resurrect a forgotten pairing when refreshing an unpaired device', () => {
    updatePairedDesktopConnection({ host: '10.0.0.5', port: 7000, syncedAt: 5000 });

    expect(readPairedDesktop()).toBeNull();
  });

  it('should forget the record on clear (stops auto call-home)', () => {
    writePairedDesktop({ host: 'a', port: 1, token: 'tok', pairedAt: 1 });

    clearPairedDesktop();

    expect(readPairedDesktop()).toBeNull();
    expect(isPaired()).toBe(false);
  });
});

describe('paired_desktop is EXCLUDED from the sync snapshot', () => {
  it('should never carry the paired-desktop record (token/host) into the snapshot payload', () => {
    // A paired record (with a persisted merged digest) AND a real person coexist in the live DB…
    writePairedDesktop({ host: '192.168.1.42', port: 6060, token: 'super-secret-lan-token', pairedAt: 1 });
    writePairedDesktopMergedDigest('super-secret-digest');
    (mockDb.client as SqlJsClient).runSync(
      `INSERT INTO people (id, name, initials, circle, cadence, last_contact_at, created_at)
       VALUES ('p1', 'Ada', 'A', 'inner', 'Weekly', 1000, 900)`,
    );

    const snapshot = readLocalSnapshot();
    const json = readLocalSnapshotJson();

    // …the person crosses the sync, but nothing about the pairing does.
    expect(snapshot.people).toHaveLength(1);
    expect(Object.keys(snapshot)).not.toContain('pairedDesktop');
    expect(Object.keys(snapshot)).not.toContain('paired_desktop');
    expect(json).not.toContain('super-secret-lan-token');
    expect(json).not.toContain('super-secret-digest');
    expect(json).not.toContain('paired_desktop');
    expect(json).not.toContain('192.168.1.42');
  });
});

describe('per-device settings keys are EXCLUDED from the sync snapshot body', () => {
  const setSettingRow = (key: string, value: string) =>
    (mockDb.client as SqlJsClient).runSync('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [
      key,
      value,
    ]);

  const readSettingRow = (key: string) =>
    (mockDb.client as SqlJsClient).getAllSync('SELECT value FROM settings WHERE key = ?', [key]) as {
      value: string;
    }[];

  it('should omit every per-device cursor from the body while carrying the shared settings', () => {
    setSettingRow('theme_pref', 'dark');
    setSettingRow('info_requests_last_pull', '1770000000000');
    setSettingRow('cal_last_import_diag', '{"at":"2026-08-05T19:00:00.000Z","scanned":2}');
    setSettingRow('app_run_count', '427');
    setSettingRow('shared_circle_last_pull:sc_1', '1770000000001');

    const json = readLocalSnapshotJson();
    const settings = parseSnapshotPayload(json).settings.map((row) => row.key);

    expect(settings).toEqual(['theme_pref']);
    expect(json).not.toContain('info_requests_last_pull');
    expect(json).not.toContain('2026-08-05T19:00:00.000Z');
  });

  it('should keep the omitted rows in the local DB — they are not synced, not deleted', () => {
    setSettingRow('app_run_count', '427');
    setSettingRow('cal_google_synced_at', '1770000000000');

    readLocalSnapshotJson();

    // The whole point of the filter is that these rows keep working locally; the Settings screens and the
    // throttles that read them must be untouched by the fact that they no longer cross.
    expect(readSettingRow('app_run_count')).toEqual([{ value: '427' }]);
    expect(readSettingRow('cal_google_synced_at')).toEqual([{ value: '1770000000000' }]);
  });

  it('should keep the LOCAL snapshot complete — it is also the merge/delta side', () => {
    setSettingRow('app_run_count', '427');

    const keys = readLocalSnapshot().settings.map((row) => row.key);

    // Filtered at the BODY boundary only. `readLocalSnapshot` feeds `mergeDatabases` and
    // `hasSnapshotDelta`, where a snapshot that under-reported the DB would make the local row look like a
    // difference the merge had introduced.
    expect(keys).toContain('app_run_count');
  });

  it('should hold the DIGEST STEADY across a per-device write, and move it for a shared one', () => {
    setSettingRow('theme_pref', 'dark');
    setSettingRow('info_requests_last_pull', '1770000000000');
    const before = snapshotDigest(readLocalSnapshotJson());

    // Exactly what an idle foreground does: advance the poll cursor and rewrite the calendar diagnostic
    // with a fresh timestamp, changing nothing the user can see.
    setSettingRow('info_requests_last_pull', '1770000999999');
    setSettingRow('cal_last_import_diag', '{"at":"2026-08-05T19:05:00.000Z"}');
    const afterIdlePass = snapshotDigest(readLocalSnapshotJson());

    // …and the control: a genuinely shared setting MUST still move the digest, or a real preference change
    // would never reach the peer.
    setSettingRow('theme_pref', 'light');
    const afterRealEdit = snapshotDigest(readLocalSnapshotJson());

    expect(afterIdlePass).toBe(before);
    expect(afterRealEdit).not.toBe(before);
  });
});
