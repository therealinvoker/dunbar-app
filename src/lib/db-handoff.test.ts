/// <reference types="jest" />
import {
  applyIncomingSharedContributions,
  buildFullDbDeepLink,
  computeDeviceSync,
  fetchFullDbBytes,
  fetchRemoteSnapshot,
  FULL_DB_PATH,
  getDatabaseFilePath,
  ingestFullDbFromLan,
  installDatabaseBytes,
  readDatabaseSnapshotBase64,
  readDatabaseSnapshotBytes,
  readSuppressedIdentities,
  readSuppressedIdentitiesJson,
  requestPeerConverge,
  snapshotDatabase,
  startFullDbServer,
} from './db-handoff';
import { SYNC_CONVERGE_PATH } from './full-db-wire';

// The native LAN server module `startFullDbServer` (db-handoff.ts) dynamically requires — mocked so
// this test can inspect exactly what it's wired up with (host/port/token are irrelevant here; the
// callback wiring is what's under test), without pulling in react-native-tcp-socket/expo-network.
const mockStartNativeServer = jest.fn(async (..._args: unknown[]) => ({
  host: '192.168.1.50',
  port: 1,
  token: 't',
  deepLink: null,
  stop: () => {},
}));
jest.mock('./full-db-server', () => ({
  startFullDbServer: (...args: unknown[]) => mockStartNativeServer(...args),
}));

// Minimal in-memory filesystem so install/write/delete can be asserted; base64Sync is fixed so the
// snapshot-read tests stay deterministic (QkFTRTY0 === base64 of the bytes "BASE64").
const mockFs = new Map<string, Uint8Array>();
jest.mock('expo-file-system', () => {
  type MockSeg = string | { uri: string };
  const uriOf = (p: MockSeg): string => (typeof p === 'string' ? p : p.uri);
  class MockFile {
    uri: string;
    constructor(...parts: MockSeg[]) {
      this.uri = parts.map(uriOf).join('/');
    }
    get exists(): boolean {
      return mockFs.has(this.uri);
    }
    base64Sync(): string {
      return 'QkFTRTY0';
    }
    create(): void {
      if (!mockFs.has(this.uri)) mockFs.set(this.uri, new Uint8Array());
    }
    write(bytes: Uint8Array): void {
      mockFs.set(this.uri, bytes);
    }
    delete(): void {
      mockFs.delete(this.uri);
    }
  }
  class MockDirectory {
    uri: string;
    constructor(...parts: MockSeg[]) {
      this.uri = parts.map(uriOf).join('/');
    }
  }
  return {
    File: MockFile,
    Directory: MockDirectory,
    Paths: { document: { uri: 'file:///docs' }, cache: { uri: 'file:///cache' } },
  };
});

const mockExecSync = jest.fn();
const mockCloseSync = jest.fn();
const mockGetAllSync = jest.fn((..._args: unknown[]) => [] as unknown[]);
const mockLiveRunSync = jest.fn((..._args: unknown[]) => undefined);
jest.mock('@/data/db', () => ({
  expoDb: {
    execSync: (...args: unknown[]) => mockExecSync(...args),
    closeSync: () => mockCloseSync(),
    getAllSync: (...args: unknown[]) => mockGetAllSync(...args),
    runSync: (...args: unknown[]) => mockLiveRunSync(...args),
  },
}));

// Fresh synchronous handle the relay-registry preservation reopens on the just-installed file.
const mockRunSync = jest.fn((..._args: unknown[]) => undefined);
const mockFreshCloseSync = jest.fn();
const mockOpenDatabaseSync = jest.fn((..._args: unknown[]) => ({
  runSync: (...args: unknown[]) => mockRunSync(...args),
  closeSync: () => mockFreshCloseSync(),
}));
jest.mock('@/data/native-sqlite', () => ({
  openDatabaseSync: (...args: unknown[]) => mockOpenDatabaseSync(...args),
  // Re-exported by the real module and used by `@/data/store` (transitively imported); keep a no-op so
  // the import chain resolves under jest.
  addDatabaseChangeListener: () => ({ remove: () => {} }),
}));

/** Bytes that begin with the SQLite file magic, so `looksLikeSqlite` accepts them. */
function sqliteBytes(size = 32): Uint8Array {
  const magic = 'SQLite format 3\u0000';
  const buf = new Uint8Array(size);
  for (let i = 0; i < magic.length; i += 1) buf[i] = magic.charCodeAt(i);
  return buf;
}

describe('db-handoff (phone-side full-DB snapshot)', () => {
  beforeEach(() => {
    mockExecSync.mockClear();
    mockCloseSync.mockClear();
    mockFs.clear();
  });

  it('should resolve the live expo-sqlite database file path', () => {
    const dbPath = getDatabaseFilePath();

    expect(dbPath).toBe('file:///docs/SQLite/dunbar.db');
  });

  it('should snapshot via VACUUM INTO to a bare cache path (no file:// scheme)', () => {
    const snapshotUri = snapshotDatabase();

    const vacuumSql = mockExecSync.mock.calls[0][0] as string;

    expect(snapshotUri).toMatch(/^file:\/\/\/cache\/dunbar-fulldb-\d+\.sqlite$/);
    expect(vacuumSql).toMatch(/^VACUUM INTO '\/cache\/dunbar-fulldb-\d+\.sqlite'$/);
  });

  it('should read the snapshot back as base64', () => {
    const { base64, snapshotUri } = readDatabaseSnapshotBase64();

    expect(base64).toBe('QkFTRTY0');
    expect(snapshotUri).toMatch(/dunbar-fulldb-\d+\.sqlite$/);
  });

  it('should decode the snapshot to raw bytes for the LAN server body', () => {
    const { bytes } = readDatabaseSnapshotBytes();

    expect(Array.from(bytes)).toEqual(Array.from(new TextEncoder().encode('BASE64')));
  });

  it('should build a full-DB deep link on the existing contract with mode=fulldb', () => {
    const link = buildFullDbDeepLink({ host: '192.168.1.5', port: 8080, token: 'tok-123' });

    const query = new URLSearchParams(link.split('?')[1]);

    expect(link.startsWith('dunbar://import?')).toBe(true);
    expect(query.get('host')).toBe('192.168.1.5');
    expect(query.get('port')).toBe('8080');
    expect(query.get('token')).toBe('tok-123');
    expect(query.get('mode')).toBe('fulldb');
  });

  it('should expose the distinct full-DB endpoint path', () => {
    const endpoint = FULL_DB_PATH;

    expect(endpoint).toBe('/db.sqlite');
  });

  it('should read the live suppressed-identity list mapping created_at → createdAt', () => {
    mockGetAllSync.mockReturnValueOnce([
      { key: 'phone:5551234567', kind: 'phone', created_at: 10 },
      { key: 'namesrc:jane doe@instagram', kind: 'namesrc', created_at: 20 },
    ]);

    const rows = readSuppressedIdentities();

    expect(rows).toEqual([
      { key: 'phone:5551234567', kind: 'phone', createdAt: 10 },
      { key: 'namesrc:jane doe@instagram', kind: 'namesrc', createdAt: 20 },
    ]);
  });

  it('should serialize the suppressed list into the versioned /suppressed.json envelope', () => {
    mockGetAllSync.mockReturnValueOnce([
      { key: 'namesrc:jane doe@instagram', kind: 'namesrc', created_at: 20 },
    ]);

    const json = readSuppressedIdentitiesJson();

    expect(JSON.parse(json)).toEqual({
      v: 1,
      suppressed: [{ key: 'namesrc:jane doe@instagram', kind: 'namesrc', createdAt: 20 }],
    });
  });
});

describe('db-handoff — full-DB ingest (pull a peer DB onto this device)', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    mockFs.clear();
    mockExecSync.mockClear();
    mockCloseSync.mockClear();
    fetchMock.mockReset();
    (globalThis as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
  });

  it('should fetch bytes from /db.sqlite with the token and accept a SQLite response', async () => {
    const body = sqliteBytes();
    fetchMock.mockResolvedValue({ ok: true, status: 200, arrayBuffer: async () => body.buffer });

    const bytes = await fetchFullDbBytes({ host: '10.0.0.2', port: 5051, token: 'abc' });

    const calledUrl = fetchMock.mock.calls[0][0] as string;

    expect(calledUrl).toBe('http://10.0.0.2:5051/db.sqlite?token=abc');
    expect(Array.from(bytes.slice(0, 6))).toEqual(Array.from(sqliteBytes().slice(0, 6)));
  });

  it('should throw a readable error when the token is rejected (403)', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 403, arrayBuffer: async () => new ArrayBuffer(0) });

    await expect(fetchFullDbBytes({ host: 'h', port: 1, token: 'x' })).rejects.toThrow(/expired|already used/i);
  });

  it('should reject a non-SQLite response body', async () => {
    const junk = new TextEncoder().encode('not a database');
    fetchMock.mockResolvedValue({ ok: true, status: 200, arrayBuffer: async () => junk.buffer });

    await expect(fetchFullDbBytes({ host: 'h', port: 1, token: 'x' })).rejects.toThrow(/wasn.t a Dunbar database/i);
  });

  it('should install bytes over the canonical DB path, close the live handle, and clear WAL/SHM sidecars', () => {
    const dbPath = getDatabaseFilePath();
    mockFs.set(`${dbPath}-wal`, new Uint8Array([1]));
    mockFs.set(`${dbPath}-shm`, new Uint8Array([2]));

    installDatabaseBytes(sqliteBytes());

    const written = mockFs.get(dbPath);

    expect(mockCloseSync).toHaveBeenCalledTimes(1);
    expect(written && written[0]).toBe('SQLite format 3\u0000'.charCodeAt(0));
    expect(mockFs.has(`${dbPath}-wal`)).toBe(false);
    expect(mockFs.has(`${dbPath}-shm`)).toBe(false);
  });

  it('should refuse to install non-SQLite bytes', () => {
    const install = () => installDatabaseBytes(new TextEncoder().encode('garbage'));

    expect(install).toThrow(/non-SQLite/i);
  });

  it('should fetch, install, and reload end-to-end, returning the byte count', async () => {
    const body = sqliteBytes(64);
    fetchMock.mockResolvedValue({ ok: true, status: 200, arrayBuffer: async () => body.buffer });
    const reload = jest.fn().mockResolvedValue(undefined);

    const result = await ingestFullDbFromLan({ host: '10.0.0.2', port: 5051, token: 'abc' }, { reload });

    const written = mockFs.get(getDatabaseFilePath());

    expect(result).toEqual({ bytes: 64 });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(written && written.length).toBe(64);
  });
});

describe('db-handoff — closed-loop convergence transport', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    (globalThis as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
    delete (globalThis as { __dunbarSyncRemoteJson?: string }).__dunbarSyncRemoteJson;
  });

  it('should call the peer /sync-converge authed by the peer token, carrying the merger coords', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });

    const ok = await requestPeerConverge(
      { host: '10.0.0.9', port: 7000, token: 'peerTok' },
      { host: '10.0.0.2', port: 5051, token: 'mergerTok' },
    );
    const calledUrl = fetchMock.mock.calls[0][0] as string;
    const q = new URLSearchParams(calledUrl.split('?')[1]);

    expect(ok).toBe(true);
    expect(calledUrl.startsWith(`http://10.0.0.9:7000${SYNC_CONVERGE_PATH}?`)).toBe(true);
    expect(q.get('token')).toBe('peerTok');
    expect(q.get('host')).toBe('10.0.0.2');
    expect(q.get('port')).toBe('5051');
    expect(q.get('ctoken')).toBe('mergerTok');
  });

  it('should resolve false (never throw) when the peer is unreachable', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));

    const ok = await requestPeerConverge(
      { host: 'h', port: 1, token: 'p' },
      { host: 'h2', port: 2, token: 'm' },
    );

    expect(ok).toBe(false);
  });

  it('should merge an INJECTED remote snapshot without fetching (desktop-as-puller path)', async () => {
    (globalThis as { __dunbarSyncRemoteJson?: string }).__dunbarSyncRemoteJson = JSON.stringify({
      v: 1,
      people: [],
      suppressed: [],
      touchpoints: [],
      circles: [],
      settings: [],
    });

    const { result } = await computeDeviceSync({ host: 'unused', port: 0, token: 'x' });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.merged.people).toEqual([]);
  });
});

describe('db-handoff — mDNS reachability fallback (fetchRemoteSnapshot)', () => {
  const fetchMock = jest.fn();
  const emptySnapshot = JSON.stringify({
    v: 1,
    people: [],
    suppressed: [],
    touchpoints: [],
    circles: [],
    settings: [],
  });
  const okSnapshot = () => ({ ok: true, status: 200, text: async () => emptySnapshot });

  beforeEach(() => {
    fetchMock.mockReset();
    (globalThis as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
    delete (globalThis as { __dunbarSyncRemoteJson?: string }).__dunbarSyncRemoteJson;
  });

  it('should pull from the QR host on the happy path and report those coords (no discovery)', async () => {
    fetchMock.mockResolvedValueOnce(okSnapshot());
    const discover = jest.fn();
    const onResolved = jest.fn();

    await fetchRemoteSnapshot({ host: '192.168.1.9', port: 5051, token: 'tok' }, 3000, {
      discover,
      onResolved,
    });
    const calledUrl = fetchMock.mock.calls[0][0] as string;

    expect(calledUrl).toBe('http://192.168.1.9:5051/sync-snapshot.json?token=tok');
    expect(discover).not.toHaveBeenCalled();
    expect(onResolved).toHaveBeenCalledWith({ host: '192.168.1.9', port: 5051, token: 'tok' });
  });

  it('should fall back to an mDNS-discovered host when the QR host is unreachable, then retry + report it', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED')); // stale QR host
    fetchMock.mockResolvedValueOnce(okSnapshot()); // discovered host
    const discover = jest.fn().mockResolvedValue({ host: '192.168.1.42', port: 6060 });
    const onResolved = jest.fn();

    await fetchRemoteSnapshot({ host: '10.99.0.1', port: 5051, token: 'tok' }, 3000, {
      discover,
      onResolved,
    });
    const retryUrl = fetchMock.mock.calls[1][0] as string;

    expect(discover).toHaveBeenCalledWith('tok', 8000);
    expect(retryUrl).toBe('http://192.168.1.42:6060/sync-snapshot.json?token=tok');
    expect(onResolved).toHaveBeenCalledWith({ host: '192.168.1.42', port: 6060, token: 'tok' });
  });

  it('should try each additional QR candidate host before mDNS, and report the one that answers', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED')); // primary (unroutable utun IP)
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED')); // first candidate also unreachable
    fetchMock.mockResolvedValueOnce(okSnapshot()); // second candidate answers
    const discover = jest.fn();
    const onResolved = jest.fn();

    await fetchRemoteSnapshot(
      { host: '10.99.0.1', port: 5051, token: 'tok', hosts: ['10.99.0.1', '172.17.0.1', '192.168.1.20'] },
      3000,
      { discover, onResolved },
    );
    const secondUrl = fetchMock.mock.calls[2][0] as string;

    // Primary + 2 candidates were attempted; the working candidate is reported; mDNS never ran.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(secondUrl).toBe('http://192.168.1.20:5051/sync-snapshot.json?token=tok');
    expect(onResolved).toHaveBeenCalledWith({ host: '192.168.1.20', port: 5051, token: 'tok' });
    expect(discover).not.toHaveBeenCalled();
  });

  it('should skip non-routable candidates and fall through to mDNS when no candidate answers', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED')); // primary
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED')); // the one routable candidate
    fetchMock.mockResolvedValueOnce(okSnapshot()); // mDNS-discovered host
    const discover = jest.fn().mockResolvedValue({ host: '192.168.1.42', port: 6060 });

    await fetchRemoteSnapshot(
      // 'fe80::1' and '169.254.1.1' are non-routable and must never be fetched.
      { host: '10.99.0.1', port: 5051, token: 'tok', hosts: ['fe80::1', '10.0.0.9', '169.254.1.1'] },
      3000,
      { discover },
    );

    // primary + the single routable candidate + mDNS host = 3 fetches; the bad candidates were skipped.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toBe('http://10.0.0.9:5051/sync-snapshot.json?token=tok');
    expect(discover).toHaveBeenCalledWith('tok', 8000);
  });

  it('should throw the readable "couldn’t reach" error when discovery finds nothing', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const discover = jest.fn().mockResolvedValue(null);

    await expect(
      fetchRemoteSnapshot({ host: '10.99.0.1', port: 5051, token: 'tok' }, 3000, { discover }),
    ).rejects.toThrow(/couldn.t reach your other device/i);
  });

  it('should NOT attempt discovery for a 403 (the peer answered — token refused)', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 403, text: async () => '' });
    const discover = jest.fn();

    await expect(
      fetchRemoteSnapshot({ host: '192.168.1.9', port: 5051, token: 'tok' }, 3000, { discover }),
    ).rejects.toThrow(/expired|already used/i);
    expect(discover).not.toHaveBeenCalled();
  });

  it('computeDeviceSync should surface the discovered coords used for the pull', async () => {
    fetchMock.mockReset();
    // computeDeviceSync uses the DEFAULT discovery (native module), which is a no-op under jest, so
    // drive the fallback here by having the QR host succeed and asserting resolved mirrors it.
    fetchMock.mockResolvedValueOnce(okSnapshot());

    const { resolved } = await computeDeviceSync({ host: '192.168.1.9', port: 5051, token: 'tok' });

    expect(resolved).toEqual({ host: '192.168.1.9', port: 5051, token: 'tok' });
  });
});

describe('db-handoff — relay-only registry preservation across a full-DB replace', () => {
  beforeEach(() => {
    mockFs.clear();
    mockCloseSync.mockClear();
    mockGetAllSync.mockReset();
    mockGetAllSync.mockReturnValue([]);
    mockRunSync.mockClear();
    mockFreshCloseSync.mockClear();
    mockOpenDatabaseSync.mockClear();
  });

  it('should snapshot the registry, re-assert it over the installed DB, and prune orphaned mappings', () => {
    // The live handle holds this device's relay-only registry (circle_key + membership) — data the
    // incoming peer bytes would otherwise wipe (these tables ride NO snapshot).
    mockGetAllSync.mockImplementation((...args: unknown[]) => {
      const sql = String(args[0]);
      if (sql.includes('shared_circle_members')) {
        return [
          {
            id: 'scX:m1',
            shared_circle_id: 'scX',
            participant_id: 'm1',
            display_name: 'Me',
            public_key: 'pk-me',
            role: 'owner',
            status: 'active',
            joined_at: 0,
          },
        ];
      }
      if (sql.includes('shared_circles')) {
        return [
          {
            id: 'scX',
            name: 'Inner Pool',
            created_by: 'm1',
            created_at: 0,
            my_role: 'owner',
            circle_key: 'KEY',
            op_cursor: 7,
          },
        ];
      }
      return [];
    });

    installDatabaseBytes(sqliteBytes());

    // The registry was READ before the live handle closed.
    const snapshotSqls = mockGetAllSync.mock.calls.map((c) => String(c[0]));
    expect(snapshotSqls).toEqual(
      expect.arrayContaining(['SELECT * FROM shared_circles', 'SELECT * FROM shared_circle_members']),
    );

    // The just-installed file was reopened and each registry row re-asserted (local-wins union), then
    // the stale-mapping prune ran; the fresh handle was closed.
    const runSqls = mockRunSync.mock.calls.map((c) => String(c[0]));

    expect(runSqls.some((s) => /INSERT OR REPLACE INTO shared_circles \(/.test(s))).toBe(true);
    expect(runSqls.some((s) => /INSERT OR REPLACE INTO shared_circle_members \(/.test(s))).toBe(true);
    expect(runSqls.some((s) => /DELETE FROM settings WHERE key LIKE 'shared_circle_for:%'/.test(s))).toBe(true);
    expect(mockOpenDatabaseSync).toHaveBeenCalledTimes(1);
    expect(mockFreshCloseSync).toHaveBeenCalledTimes(1);
  });

  it('should NOT reopen the DB when there is no registry to preserve (the common path)', () => {
    // Default getAllSync → [] (empty registry) means nothing to preserve — no reopen, no extra work.
    installDatabaseBytes(sqliteBytes());

    expect(mockOpenDatabaseSync).not.toHaveBeenCalled();
    expect(mockRunSync).not.toHaveBeenCalled();
  });

  it('should UNION every local pooled contribution back over the installed peer DB (row-level LWW)', () => {
    // TWO contributions to the SAME shared circle live only in THIS device's contributions table — the
    // incoming peer bytes lack them, so the full-DB replace would wipe both without this preservation.
    mockGetAllSync.mockImplementation((...args: unknown[]) => {
      const sql = String(args[0]);
      if (sql.includes('shared_circle_contributions')) {
        return [
          { id: 'vcs:me:friendA', shared_circle_id: 'vcs', contributor_id: 'me', name: 'Friend A', updated_at: 100, deleted: 0 },
          { id: 'vcs:me:friendB', shared_circle_id: 'vcs', contributor_id: 'me', name: 'Friend B', updated_at: 200, deleted: 0 },
        ];
      }
      return [];
    });

    installDatabaseBytes(sqliteBytes());

    const contribUpserts = mockRunSync.mock.calls
      .map((c) => String(c[0]))
      .filter((s) => /INSERT INTO shared_circle_contributions/.test(s));

    // Both rows are re-asserted, each as a per-id upsert gated on a strictly-newer updated_at (LWW).
    expect(contribUpserts).toHaveLength(2);
    expect(
      contribUpserts.every((s) =>
        /ON CONFLICT\(id\) DO UPDATE SET/.test(s) &&
        /WHERE excluded\.updated_at > shared_circle_contributions\.updated_at/.test(s),
      ),
    ).toBe(true);
  });

  it('should preserve contributions even when this device holds NO relay registry row', () => {
    // A device can have pooled contributions without a local `shared_circles` registry row (the registry
    // is relay-only). Preservation must still reopen + union them — never treat a missing registry as
    // "nothing to preserve" and let the swap wipe the contributions.
    mockGetAllSync.mockImplementation((...args: unknown[]) => {
      const sql = String(args[0]);
      if (sql.includes('shared_circle_contributions')) {
        return [{ id: 'vcs:me:friendA', shared_circle_id: 'vcs', contributor_id: 'me', name: 'Friend A', updated_at: 100, deleted: 0 }];
      }
      return [];
    });

    installDatabaseBytes(sqliteBytes());

    const contribUpserts = mockRunSync.mock.calls
      .map((c) => String(c[0]))
      .filter((s) => /INSERT INTO shared_circle_contributions/.test(s));

    expect(mockOpenDatabaseSync).toHaveBeenCalledTimes(1);
    expect(contribUpserts).toHaveLength(1);
  });
});

describe('db-handoff — applying the desktop /sync-push ack contributions (durable return leg)', () => {
  beforeEach(() => {
    mockLiveRunSync.mockClear();
  });

  it('should upsert every returned row onto the LIVE handle with the same row-level LWW guard', () => {
    const rows = [
      { id: 'vcs:peer:friendA', shared_circle_id: 'vcs', contributor_id: 'peer', name: 'Friend A', updated_at: 300, deleted: 0 },
      { id: 'vcs:peer:friendB', shared_circle_id: 'vcs', contributor_id: 'peer', name: 'Friend B', updated_at: 400, deleted: 0 },
    ];

    applyIncomingSharedContributions(rows);

    const upserts = mockLiveRunSync.mock.calls
      .map((c) => String(c[0]))
      .filter((s) => /INSERT INTO shared_circle_contributions/.test(s));

    expect(upserts).toHaveLength(2);
    expect(
      upserts.every(
        (s) =>
          /ON CONFLICT\(id\) DO UPDATE SET/.test(s) &&
          /WHERE excluded\.updated_at > shared_circle_contributions\.updated_at/.test(s),
      ),
    ).toBe(true);
  });

  it('should be a silent no-op for an empty row list (bare ack, nothing to apply)', () => {
    applyIncomingSharedContributions([]);

    expect(mockLiveRunSync).not.toHaveBeenCalled();
  });

  it('should skip a malformed row (missing updated_at) without throwing or touching the DB', () => {
    applyIncomingSharedContributions([{ id: 'vcs:peer:friendA', shared_circle_id: 'vcs' }]);

    expect(mockLiveRunSync).not.toHaveBeenCalled();
  });

  it('should scope a legacy unscoped id to the circle-prefixed form before upserting', () => {
    applyIncomingSharedContributions([
      { id: 'peer:friendA', shared_circle_id: 'vcs', contributor_id: 'peer', name: 'Friend A', updated_at: 300 },
    ]);

    const [, params] = mockLiveRunSync.mock.calls[0] as [string, unknown[]];
    const idCol = params[0];

    expect(idCol).toBe('vcs:peer:friendA');
  });
});

describe('db-handoff — startFullDbServer wires the pull-based converge return-leg (onContributions)', () => {
  beforeEach(() => {
    mockLiveRunSync.mockClear();
    mockStartNativeServer.mockClear();
  });

  it('should pass an onContributions handler that applies rows with the same LWW upsert as the /sync-push ack', async () => {
    await startFullDbServer();

    const passedOpts = mockStartNativeServer.mock.calls[0][0] as {
      onContributions: (rows: Record<string, unknown>[]) => void;
    };
    passedOpts.onContributions([
      { id: 'vcs:peer:friendA', shared_circle_id: 'vcs', contributor_id: 'peer', name: 'Friend A', updated_at: 300 },
    ]);

    const upserts = mockLiveRunSync.mock.calls
      .map((c) => String(c[0]))
      .filter((s) => /INSERT INTO shared_circle_contributions/.test(s));

    expect(upserts).toHaveLength(1);
  });

  it('should let explicit opts (host/port/token) override the defaults without dropping onContributions', async () => {
    await startFullDbServer({ host: '10.0.0.5', port: 5051, token: 'explicit' });

    const passedOpts = mockStartNativeServer.mock.calls[0][0] as {
      host?: string;
      port?: number;
      token?: string;
      onContributions?: unknown;
    };

    expect(passedOpts.host).toBe('10.0.0.5');
    expect(passedOpts.port).toBe(5051);
    expect(passedOpts.token).toBe('explicit');
    expect(typeof passedOpts.onContributions).toBe('function');
  });
});
