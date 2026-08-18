/// <reference types="jest" />
import {
  applyIncomingSharedContributions,
  buildFullDbDeepLink,
  computeDeviceSync,
  computeDeviceSyncCached,
  DESKTOP_REACHABILITY_TIMEOUT_MS,
  fetchFullDbBytes,
  fetchRemoteSnapshot,
  fetchRemoteSnapshotDigest,
  FULL_DB_PATH,
  getDatabaseFilePath,
  ingestFullDbFromLan,
  installDatabaseBytes,
  probeDesktopReachable,
  readDatabaseSnapshotBase64,
  readDatabaseSnapshotBytes,
  readDatabaseSnapshotBytesAsync,
  readRelayRowFingerprint,
  readSuppressedIdentities,
  readSuppressedIdentitiesJson,
  requestPeerConverge,
  snapshotDatabase,
  startFullDbServer,
} from './db-handoff';
import { SNAPSHOT_DIGEST_VERSION, snapshotDigest, SYNC_CONVERGE_PATH } from './full-db-wire';
import { readLocalDbGeneration } from './local-db-generation';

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
// Reads on the reopened handle — how the per-device settings preservation learns which rows the PEER's bytes
// brought in, so it can drop them before re-asserting this device's own.
const mockFreshGetAllSync = jest.fn((..._args: unknown[]) => [] as unknown[]);
const mockOpenDatabaseSync = jest.fn((..._args: unknown[]) => ({
  runSync: (...args: unknown[]) => mockRunSync(...args),
  getAllSync: (...args: unknown[]) => mockFreshGetAllSync(...args),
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

/**
 * Run `body` with extra methods grafted onto the mock `File` prototype, then restore it.
 *
 * The byte-returning reads (`bytes` / `bytesSync`) exist on newer NATIVE builds only, and the code
 * feature-detects them precisely because an OTA bundle can land on a binary without them. The mock File
 * has neither by default — which is what makes it the older-build case — so a test that wants the newer
 * shape has to add it for the duration.
 */
async function withFileMethods(
  methods: Record<string, unknown>,
  body: () => Promise<void>,
): Promise<void> {
  const { File } = jest.requireMock('expo-file-system') as { File: { prototype: object } };
  const proto = File.prototype as Record<string, unknown>;
  const saved = new Map(Object.keys(methods).map((k) => [k, proto[k]]));
  Object.assign(proto, methods);
  try {
    await body();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete proto[k];
      else proto[k] = v;
    }
  }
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

  it('should read raw bytes DIRECTLY when the native File exposes bytesSync, skipping base64', async () => {
    // The whole point of the byte-returning read: a 20MB database no longer becomes a ~27MB JS string
    // that is immediately decoded back to the bytes the native side already had.
    const direct = sqliteBytes(64);
    const base64Sync = jest.fn(() => 'QkFTRTY0');
    await withFileMethods({ bytesSync: () => direct, base64Sync }, async () => {
      const { bytes } = await readDatabaseSnapshotBytesAsync();

      expect(bytes).toBe(direct); // the native buffer itself, not a copy decoded from a string
      expect(base64Sync).not.toHaveBeenCalled();
    });
  });

  it('should prefer the ASYNC bytes() read, which runs the file read off the JS thread', async () => {
    const direct = sqliteBytes(64);
    const bytesSync = jest.fn(() => sqliteBytes(8));
    await withFileMethods({ bytes: async () => direct, bytesSync }, async () => {
      const { bytes } = await readDatabaseSnapshotBytesAsync();

      expect(bytes).toBe(direct);
      expect(bytesSync).not.toHaveBeenCalled(); // the sync twin would have blocked the thread
    });
  });

  it('should FALL BACK to base64 on a native build whose File has no byte read', async () => {
    // This module ships over the air, so the JS can be newer than the binary underneath it. The mock
    // File deliberately has neither method — the shape of an older native build.
    const { bytes } = await readDatabaseSnapshotBytesAsync();

    expect(Array.from(bytes)).toEqual(Array.from(new TextEncoder().encode('BASE64')));
  });

  it('should yield the JS thread BETWEEN the VACUUM and the read, so neither phase waits out the other', async () => {
    const order: string[] = [];
    mockExecSync.mockImplementationOnce(() => {
      order.push('vacuum');
    });
    await withFileMethods(
      {
        bytes: async () => {
          order.push('read');
          return sqliteBytes(8);
        },
      },
      async () => {
        await readDatabaseSnapshotBytesAsync({
          yield: async () => {
            order.push('yield');
          },
        });
      },
    );

    expect(order).toEqual(['vacuum', 'yield', 'read']);
  });

  it('should build a full-DB deep link on the existing contract with mode=fulldb', () => {
    const link = buildFullDbDeepLink({ host: '192.168.1.5', port: 8080, token: 'tok-123' });

    const query = new URLSearchParams(link.split('?')[1]);

    // Now an https universal link (was dunbar://import) so a no-app scan degrades gracefully; the
    // query contract (host/port/token/mode) is unchanged.
    expect(link.startsWith('https://thedunbar.app/import?')).toBe(true);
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

  it('should ANNOUNCE the swap, so module-scoped caches keyed to the old database are void', () => {
    // Swapping the database file invalidates every cross-session fact derived from the old one — most
    // sharply the paired call-home's "this database is the merge of the Mac's body" memo, which decides
    // whether a foreground may skip the pull and push straight to the Mac. In practice
    // `ingestFullDbFromLan` reloads the bundle right after this, which would clear such caches anyway,
    // but that is the CALLER's behaviour: an injected reload (the tests below), a deferred one, or a
    // failed `Updates.reloadAsync()` all leave this process on the new database with caches describing
    // the old. The announcement makes the guarantee belong to the swap.
    const before = readLocalDbGeneration();

    installDatabaseBytes(sqliteBytes());

    expect(readLocalDbGeneration()).not.toBe(before);
  });

  it('should NOT announce a swap it refused to perform', () => {
    // The validation guards throw before touching the file, so nothing was replaced and a cache about
    // the live database is still perfectly true. Bumping here would cost a needless ~23.9MB pull.
    const before = readLocalDbGeneration();

    expect(() => installDatabaseBytes(new TextEncoder().encode('garbage'))).toThrow();

    expect(readLocalDbGeneration()).toBe(before);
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
    const injected = JSON.stringify({
      v: 1,
      people: [],
      suppressed: [],
      touchpoints: [],
      circles: [],
      settings: [],
    });
    (globalThis as { __dunbarSyncRemoteJson?: string }).__dunbarSyncRemoteJson = injected;

    const { result, digest } = await computeDeviceSync({ host: 'unused', port: 0, token: 'x' });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.merged.people).toEqual([]);
    // The returned digest is over the EXACT body consumed — the same value a later `/sync-digest.json`
    // reports — so a fresh-pair seed can prime the probe to match on the next pass.
    expect(digest).toBe(snapshotDigest(injected));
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

  it('should enforce the deadline across the BODY read, not just the headers', async () => {
    // The regression: the abort was disarmed the instant the status line landed, leaving the ~23.9MB
    // body — the slow part — with no deadline. A stall there left this promise pending forever, and with
    // it the whole call-home pass, which holds the "Syncing…" chip AND the re-entry guard: the phone span
    // its sync pill indefinitely and every later foreground bailed on `already-running`. Modelled with a
    // body that settles ONLY if the fetch's own abort signal fires, so this test HANGS on the old code
    // and fails the suite by timeout rather than passing vacuously.
    fetchMock.mockImplementation((_url: string, init: { signal: AbortSignal }) =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () =>
          new Promise<string>((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(new Error('aborted mid-body')));
          }),
      }),
    );
    const discover = jest.fn().mockResolvedValue(null);

    // A stalled body is a NETWORK-level failure, so it walks on to mDNS and surfaces the same readable
    // "couldn't reach" copy a dead host does — which is what lets the pass RETURN and clear the chip.
    await expect(
      fetchRemoteSnapshot({ host: '192.168.1.9', port: 5051, token: 'tok' }, 20, { discover }),
    ).rejects.toThrow(/couldn.t reach your other device/i);
    expect(discover).toHaveBeenCalled();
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

// UNCHANGED-SYNC PROBE. The phone calls home on every foreground and, when nothing moved on either side,
// used to download the whole ~23.9MB snapshot just to digest it and conclude "identical". `GET
// /sync-digest.json` lets it ask for the digest first. The correctness bar here is the whole point: a false
// "unchanged" silently drops a real sync, so EVERY doubtful case must fall back to the full transfer that
// shipped before this endpoint existed. These tests are mostly about proving that fallback, not the happy
// path.
describe('db-handoff — digest probe (skip the transfer on an unchanged sync)', () => {
  const fetchMock = jest.fn();
  const emptySnapshot = JSON.stringify({
    v: 1,
    people: [],
    suppressed: [],
    touchpoints: [],
    circles: [],
    settings: [],
  });
  const emptySnapshotDigest = snapshotDigest(emptySnapshot);
  const okSnapshot = () => ({ ok: true, status: 200, text: async () => emptySnapshot });
  const okDigest = (digest: string | null) => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ dv: SNAPSHOT_DIGEST_VERSION, v: 4, digest }),
  });

  beforeEach(() => {
    fetchMock.mockReset();
    (globalThis as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
    delete (globalThis as { __dunbarSyncRemoteJson?: string }).__dunbarSyncRemoteJson;
    mockGetAllSync.mockClear();
  });

  it('should read the digest from the paired host and report the coords that answered', async () => {
    fetchMock.mockResolvedValueOnce(okDigest('cafe-babe-10'));

    const probed = await fetchRemoteSnapshotDigest({ host: '192.168.1.9', port: 5051, token: 'tok' });
    const calledUrl = fetchMock.mock.calls[0][0] as string;

    expect(calledUrl).toBe('http://192.168.1.9:5051/sync-digest.json?token=tok');
    expect(probed).toEqual({ digest: 'cafe-babe-10', resolved: { host: '192.168.1.9', port: 5051, token: 'tok' } });
  });

  it('should learn nothing from a desktop that predates the endpoint (404)', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404, text: async () => '' });

    const probed = await fetchRemoteSnapshotDigest({ host: '192.168.1.9', port: 5051, token: 'tok' });

    expect(probed).toBeNull();
  });

  it('should learn nothing when the peer would have to serialize to answer (digest: null)', async () => {
    fetchMock.mockResolvedValueOnce(okDigest(null));

    const probed = await fetchRemoteSnapshotDigest({ host: '192.168.1.9', port: 5051, token: 'tok' });

    expect(probed).toBeNull();
  });

  it('should never throw when the host is unreachable, so the caller can fall through to the full fetch', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const probed = await fetchRemoteSnapshotDigest({ host: '10.99.0.1', port: 5051, token: 'tok' });

    expect(probed).toBeNull();
  });

  it('should try each routable candidate host, skip the unroutable ones, and report the one that answers', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED')); // primary (stale utun IP)
    fetchMock.mockResolvedValueOnce(okDigest('a-b-1')); // the one routable candidate

    const probed = await fetchRemoteSnapshotDigest({
      host: '10.99.0.1',
      port: 5051,
      token: 'tok',
      hosts: ['10.99.0.1', 'fe80::1', '169.254.1.1', '10.0.0.9'],
    });
    const secondUrl = fetchMock.mock.calls[1][0] as string;

    // The Mac binds 0.0.0.0, so any reachable interface IP reaches the same server — same reasoning as
    // the snapshot fetch's candidate walk. The duplicate primary and the two unroutable entries are
    // skipped, so exactly 2 attempts happen.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(secondUrl).toBe('http://10.0.0.9:5051/sync-digest.json?token=tok');
    expect(probed?.resolved).toEqual({ host: '10.0.0.9', port: 5051, token: 'tok' });
  });

  it('should skip mDNS discovery entirely, leaving that cost to the full fetch that follows', async () => {
    // An mDNS browse costs ~8s. A probe is pure upside, so it must not pay that: a null probe leads to the
    // full fetch, which does its own discovery and refreshes the stored coords for the NEXT probe.
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const probed = await fetchRemoteSnapshotDigest({ host: '10.99.0.1', port: 5051, token: 'tok' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(probed).toBeNull();
  });

  it('should skip the snapshot transfer entirely when the peer vouches for the digest we already merged', async () => {
    const probe = jest.fn().mockResolvedValue({
      digest: emptySnapshotDigest,
      resolved: { host: '192.168.1.9', port: 5051, token: 'tok' },
    });

    const synced = await computeDeviceSyncCached(
      { host: '192.168.1.9', port: 5051, token: 'tok' },
      { knownDigest: emptySnapshotDigest, probe },
    );

    // THE win: no snapshot request was made at all, so the ~23.9MB body never crossed the LAN.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(synced).toEqual({
      unchanged: true,
      digest: emptySnapshotDigest,
      resolved: { host: '192.168.1.9', port: 5051, token: 'tok' },
      skippedTransfer: true,
    });
  });

  it('should not read the local database when the probe short-circuits the pass', async () => {
    const probe = jest.fn().mockResolvedValue({
      digest: emptySnapshotDigest,
      resolved: { host: '192.168.1.9', port: 5051, token: 'tok' },
    });

    await computeDeviceSyncCached(
      { host: '192.168.1.9', port: 5051, token: 'tok' },
      { knownDigest: emptySnapshotDigest, probe },
    );

    // Reading the whole local DB into row arrays is the other half of the wasted work; the short-circuit
    // must land above it, not just above the merge.
    expect(mockGetAllSync).not.toHaveBeenCalled();
  });

  it('should fall back to the full fetch when the probe names a DIFFERENT digest', async () => {
    // A probe result is never trusted as "changed" either — a mismatch just means "can't skip", and the
    // authoritative comparison is still made against the body we actually receive.
    const probe = jest.fn().mockResolvedValue({
      digest: 'not-the-one-we-merged',
      resolved: { host: '192.168.1.9', port: 5051, token: 'tok' },
    });
    fetchMock.mockResolvedValueOnce(okSnapshot());

    const synced = await computeDeviceSyncCached(
      { host: '192.168.1.9', port: 5051, token: 'tok' },
      { knownDigest: emptySnapshotDigest, probe },
    );
    const calledUrl = fetchMock.mock.calls[0][0] as string;

    expect(calledUrl).toBe('http://192.168.1.9:5051/sync-snapshot.json?token=tok');
    expect(synced.unchanged).toBe(true);
    expect(synced).toMatchObject({ skippedTransfer: false });
  });

  it('should fall back to the full fetch against a desktop with no probe endpoint', async () => {
    // The capability-gating case in the desktop-is-older direction: the route 404s, the probe learns
    // nothing, and the pass behaves exactly as it did before this endpoint existed.
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404, text: async () => '' }); // the probe
    fetchMock.mockResolvedValueOnce(okSnapshot()); // the full fetch that follows

    const synced = await computeDeviceSyncCached(
      { host: '192.168.1.9', port: 5051, token: 'tok' },
      { knownDigest: emptySnapshotDigest },
    );
    const probeUrl = fetchMock.mock.calls[0][0] as string;
    const snapshotUrl = fetchMock.mock.calls[1][0] as string;

    expect(probeUrl).toBe('http://192.168.1.9:5051/sync-digest.json?token=tok');
    expect(snapshotUrl).toBe('http://192.168.1.9:5051/sync-snapshot.json?token=tok');
    expect(synced).toEqual({
      unchanged: true,
      digest: emptySnapshotDigest,
      resolved: { host: '192.168.1.9', port: 5051, token: 'tok' },
      skippedTransfer: false,
    });
  });

  it('should still detect a REAL change when the probe is unavailable', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404, text: async () => '' }); // no probe
    fetchMock.mockResolvedValueOnce(okSnapshot());

    const synced = await computeDeviceSyncCached(
      { host: '192.168.1.9', port: 5051, token: 'tok' },
      { knownDigest: 'a-digest-we-merged-long-ago' },
    );

    expect(synced.unchanged).toBe(false);
    expect(synced.digest).toBe(emptySnapshotDigest);
  });

  it('should not probe at all when the caller has no digest to compare against', async () => {
    // No `knownDigest` means the caller has local changes pending (or has never merged), so it can't skip
    // this pass no matter what the Mac says. Probing would be a wasted round trip — and this is precisely
    // why skipping a DOWNLOAD can never skip an UPLOAD: the probe is unreachable on exactly those passes.
    const probe = jest.fn();
    fetchMock.mockResolvedValueOnce(okSnapshot());

    const synced = await computeDeviceSyncCached({ host: '192.168.1.9', port: 5051, token: 'tok' }, { probe });

    expect(probe).not.toHaveBeenCalled();
    expect(synced.unchanged).toBe(false);
  });

  it('should not probe when the payload was injected locally (desktop-as-puller)', async () => {
    // The desktop app-view drives the same code with the body already in hand; a network probe would be
    // both pointless and wrong (there is no peer server to ask).
    (globalThis as { __dunbarSyncRemoteJson?: string }).__dunbarSyncRemoteJson = emptySnapshot;
    const probe = jest.fn();

    const synced = await computeDeviceSyncCached(
      { host: '192.168.1.9', port: 5051, token: 'tok' },
      { knownDigest: emptySnapshotDigest, probe },
    );

    expect(probe).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(synced).toMatchObject({ unchanged: true, skippedTransfer: false });
  });

  it('should fall back to the full fetch when the probe itself throws, rather than failing the sync', async () => {
    // An optimisation must never be the thing that breaks a sync, so even an unexpected throw degrades to
    // the pre-probe path.
    const probe = jest.fn().mockRejectedValue(new Error('probe exploded'));
    fetchMock.mockResolvedValueOnce(okSnapshot());

    const synced = await computeDeviceSyncCached(
      { host: '192.168.1.9', port: 5051, token: 'tok' },
      { knownDigest: emptySnapshotDigest, probe },
    );

    expect(synced).toMatchObject({ unchanged: true, skippedTransfer: false });
  });

  it('should yield the JS thread between the heavy compute phases on a CHANGED full-fetch pass', async () => {
    // The responsiveness fix: after the awaited fetch, the digest hash → parse → local read → merge run
    // as one synchronous block. A caller (the background call-home) injects a yield so RN can paint /
    // service a tap between each phase; a changed pass reaches all four, so the yield fires four times.
    fetchMock.mockResolvedValueOnce(okSnapshot());
    const yieldThread = jest.fn().mockResolvedValue(undefined);

    const synced = await computeDeviceSyncCached(
      { host: '192.168.1.9', port: 5051, token: 'tok' },
      { yield: yieldThread },
    );

    expect(synced.unchanged).toBe(false);
    // A pure scheduling change: the merge still ran and produced the same union it does without a yield.
    expect(synced).toMatchObject({ unchanged: false, digest: emptySnapshotDigest });
    expect(yieldThread).toHaveBeenCalledTimes(4);
  });

  it('should yield only ONCE when the fetched body matches the known digest (parse/read/merge skipped)', async () => {
    // The body was pulled and hashed, but it digests to what we already merged — so we return right after
    // the hash, before parsing/reading/merging. Exactly one yield (before the hash) precedes that return.
    // A null probe forces the FETCH+digest-match path (not the cheaper probe short-circuit).
    const probe = jest.fn().mockResolvedValue(null);
    fetchMock.mockResolvedValueOnce(okSnapshot());
    const yieldThread = jest.fn().mockResolvedValue(undefined);

    const synced = await computeDeviceSyncCached(
      { host: '192.168.1.9', port: 5051, token: 'tok' },
      { knownDigest: emptySnapshotDigest, probe, yield: yieldThread },
    );

    expect(synced).toMatchObject({ unchanged: true, skippedTransfer: false });
    expect(yieldThread).toHaveBeenCalledTimes(1);
  });

  it('should NOT yield at all on the probe short-circuit (there is no heavy work to interleave)', async () => {
    // The probe settles the pass before the fetch section is even reached, so the yield seam is never
    // touched — the whole point is that this path does none of the work the yields exist to break up.
    const probe = jest.fn().mockResolvedValue({
      digest: emptySnapshotDigest,
      resolved: { host: '192.168.1.9', port: 5051, token: 'tok' },
    });
    const yieldThread = jest.fn().mockResolvedValue(undefined);

    const synced = await computeDeviceSyncCached(
      { host: '192.168.1.9', port: 5051, token: 'tok' },
      { knownDigest: emptySnapshotDigest, probe, yield: yieldThread },
    );

    expect(synced).toMatchObject({ unchanged: true, skippedTransfer: true });
    expect(yieldThread).not.toHaveBeenCalled();
  });
});

// REACHABILITY PRE-CHECK. Before committing to the full ~38s sync walk, the phone asks a SHORT question:
// is a paired desktop on the network at all? The correctness bar is the mirror image of the digest
// probe's: here a FALSE "absent" would silently skip a sync that could have run, so a live-but-old desktop
// (which answers 404 to the digest route) must read as REACHABLE — the mere fact that a server answered is
// the whole signal. Only a network-level failure/abort/timeout counts as absent.
describe('db-handoff — reachability probe (probeDesktopReachable)', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    (globalThis as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
  });

  it('should treat a 200 response as reachable and report the coords that answered', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, text: async () => '{}' });

    const reached = await probeDesktopReachable({ host: '192.168.1.9', port: 5051, token: 'tok' });
    const calledUrl = fetchMock.mock.calls[0][0] as string;

    expect(calledUrl).toBe('http://192.168.1.9:5051/sync-digest.json?token=tok');
    expect(reached).toEqual({ resolved: { host: '192.168.1.9', port: 5051, token: 'tok' } });
  });

  it('should treat a 404 (old desktop predating the digest route) as reachable — a server answered', async () => {
    // THE load-bearing case that forbids reusing fetchDigestOnce: it collapses a 404 to null, which for
    // reachability would misclassify a present, syncable desktop as absent.
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404, text: async () => '' });

    const reached = await probeDesktopReachable({ host: '192.168.1.9', port: 5051, token: 'tok' });

    expect(reached).toEqual({ resolved: { host: '192.168.1.9', port: 5051, token: 'tok' } });
  });

  it('should treat a 403 (token refused, but the server spoke) as reachable', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 403, text: async () => '' });

    const reached = await probeDesktopReachable({ host: '192.168.1.9', port: 5051, token: 'tok' });

    expect(reached).toEqual({ resolved: { host: '192.168.1.9', port: 5051, token: 'tok' } });
  });

  it('should treat a network failure as absent when neither the direct host nor mDNS answers', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const discover = jest.fn().mockResolvedValue(null);

    const reached = await probeDesktopReachable({ host: '10.99.0.1', port: 5051, token: 'tok' }, { discover });

    expect(reached).toBeNull();
    expect(discover).toHaveBeenCalledWith('tok', 8000);
  });

  it('should count a connected-but-silent host (deadline elapses) as absent, not reachable', async () => {
    // Captive portal: the socket connects but no HTTP response ever arrives, so the fetch settles ONLY
    // when its OWN abort signal fires. A connect-only check would wrongly pass this; the fetch-with-deadline
    // must fail it.
    fetchMock.mockImplementationOnce(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('aborted — deadline')));
        }),
    );
    const discover = jest.fn().mockResolvedValue(null);

    const reached = await probeDesktopReachable(
      { host: '192.168.1.9', port: 5051, token: 'tok' },
      { timeoutMs: 20, discover },
    );

    expect(reached).toBeNull();
  });

  it('should fall back to an mDNS-discovered host when the primary is unreachable, and return those coords', async () => {
    // A desktop whose IP changed since pairing is still found via the browse; the resolved coords flow back
    // so the full sync addresses (and re-stores) the fresh host without re-running discovery.
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED')); // stale primary
    const discover = jest.fn().mockResolvedValue({ host: '192.168.1.42', port: 6060 });

    const reached = await probeDesktopReachable({ host: '10.99.0.1', port: 5051, token: 'tok' }, { discover });

    expect(discover).toHaveBeenCalledWith('tok', 8000);
    expect(reached).toEqual({ resolved: { host: '192.168.1.42', port: 6060, token: 'tok' } });
  });

  it('should try each routable candidate before mDNS and report the one that answers', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED')); // primary (stale utun IP)
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404, text: async () => '' }); // routable candidate (404 = reachable)
    const discover = jest.fn();

    const reached = await probeDesktopReachable(
      { host: '10.99.0.1', port: 5051, token: 'tok', hosts: ['10.99.0.1', 'fe80::1', '10.0.0.9'] },
      { discover },
    );
    const secondUrl = fetchMock.mock.calls[1][0] as string;

    // Primary + the single routable candidate = 2 attempts; the duplicate primary and unroutable entry are
    // skipped, and mDNS never ran because a candidate answered.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(secondUrl).toBe('http://10.0.0.9:5051/sync-digest.json?token=tok');
    expect(reached).toEqual({ resolved: { host: '10.0.0.9', port: 5051, token: 'tok' } });
    expect(discover).not.toHaveBeenCalled();
  });

  it('should default to a 3s reachability deadline, tighter than the 4s digest probe', () => {
    const timeout = DESKTOP_REACHABILITY_TIMEOUT_MS;

    expect(timeout).toBe(3000);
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
    mockFreshGetAllSync.mockReset();
    mockFreshGetAllSync.mockReturnValue([]);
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

  it('should NOT reopen the DB when there is nothing at all to preserve (the empty-DB path)', () => {
    // Default getAllSync → [] for every read: no registry, no contributions, and no per-device settings
    // either. A real device holds at least `app_run_count`, so in practice the reopen does happen — it is
    // cheap next to the ~23.9MB write that precedes it — but nothing should be reopened for an empty DB.
    installDatabaseBytes(sqliteBytes());

    expect(mockOpenDatabaseSync).not.toHaveBeenCalled();
    expect(mockRunSync).not.toHaveBeenCalled();
  });

  it('should keep THIS device\u2019s per-device settings and DROP the ones the peer bytes carried', () => {
    // `readLocalSnapshotJson` keeps these keys out of the JSON body, but a full-DB replace adopts the peer's
    // RAW BYTES, which carry its whole `settings` table. Without this the byte path still overwrote this
    // phone's cursors with the Mac's — so Settings ▸ Connections would report the Mac's calendars as this
    // phone's last import, and the poll cursors would resume from readings of sources this phone lacks.
    mockGetAllSync.mockImplementation((...args: unknown[]) => {
      if (String(args[0]).includes('FROM settings')) {
        return [
          { key: 'app_run_count', value: '427' },
          { key: 'cal_last_import_diag', value: '{"at":"2026-08-06T02:26:04.336Z"}' },
          { key: 'shared_circle_last_pull:sc_1', value: '1770000000001' },
          // A genuinely shared row: NOT preserved, because the peer's copy is the merged truth.
          { key: 'theme_pref', value: 'dark' },
        ];
      }
      return [];
    });
    // What the peer's bytes brought in: its own cursor, plus a shared row that must survive untouched.
    mockFreshGetAllSync.mockReturnValue([
      { key: 'app_run_count', value: '12' },
      { key: 'info_requests_last_pull', value: '999' },
      { key: 'theme_pref', value: 'light' },
    ]);

    installDatabaseBytes(sqliteBytes());

    const deletes = mockRunSync.mock.calls.filter((c) =>
      /^DELETE FROM settings WHERE key = \?$/.test(String(c[0])),
    );
    const deletedKeys = deletes.map((c) => (c[1] as unknown[])[0]);
    const restored = mockRunSync.mock.calls
      .filter((c) => /^INSERT OR REPLACE INTO settings \(key, value\)/.test(String(c[0])))
      .map((c) => c[1] as unknown[]);

    // Every per-device key the peer's bytes carried is dropped — including one this device has no value for
    // (`info_requests_last_pull`), because adopting a peer's cursor would skip interactions this device has
    // never seen. The shared row is untouched by the prune.
    expect(deletedKeys.sort()).toEqual(['app_run_count', 'info_requests_last_pull']);
    expect(deletedKeys).not.toContain('theme_pref');
    // …and this device's own values are written back, prefix family included.
    expect(restored).toEqual([
      ['app_run_count', '427'],
      ['cal_last_import_diag', '{"at":"2026-08-06T02:26:04.336Z"}'],
      ['shared_circle_last_pull:sc_1', '1770000000001'],
    ]);
    expect(restored.map((r) => r[0])).not.toContain('theme_pref');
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

describe('db-handoff — relay row fingerprint (what the push gate consults)', () => {
  // The pooled contribution/eviction rows ride no snapshot, so a snapshot comparison alone can't tell
  // whether a push has anything to carry. This fingerprint is the second half of that gate: it must MOVE
  // for every mutation (or a real contribution silently never leaves the phone) and must never report a
  // confident value it didn't actually read.
  beforeEach(() => {
    mockGetAllSync.mockReset();
  });

  // Restore the file-wide default so this suite's stubbing can't leak into later ones.
  afterAll(() => {
    mockGetAllSync.mockReset();
    mockGetAllSync.mockImplementation(() => []);
  });

  /** Aggregate rows in the order `readRelayRowFingerprint` queries the two relay tables. */
  const aggregates = (...rows: { n: number; s: number; m: number }[]) => {
    let i = 0;
    mockGetAllSync.mockImplementation(() => [rows[Math.min(i++, rows.length - 1)]]);
  };

  it('should cover BOTH relay tables, so an eviction is as visible as a contribution', () => {
    aggregates({ n: 2, s: 700, m: 400 }, { n: 1, s: 900, m: 900 });

    const fingerprint = readRelayRowFingerprint();

    expect(fingerprint).toContain('shared_circle_contributions:2/700/400');
    expect(fingerprint).toContain('shared_circle_evictions:1/900/900');
  });

  it('should CHANGE when a row is added', () => {
    aggregates({ n: 1, s: 300, m: 300 });
    const before = readRelayRowFingerprint();
    aggregates({ n: 2, s: 700, m: 400 });

    expect(readRelayRowFingerprint()).not.toBe(before);
  });

  it('should CHANGE when a row is edited in place, where the count alone would not move', () => {
    // Every relay write must advance `updated_at` (it is the LWW discriminator), so summing it catches
    // an edit or a tombstone that leaves the row count exactly where it was.
    aggregates({ n: 2, s: 700, m: 400 });
    const before = readRelayRowFingerprint();
    aggregates({ n: 2, s: 900, m: 600 });

    expect(readRelayRowFingerprint()).not.toBe(before);
  });

  it('should be STABLE across reads when nothing changed, so the gate can actually skip', () => {
    aggregates({ n: 2, s: 700, m: 400 });

    expect(readRelayRowFingerprint()).toBe(readRelayRowFingerprint());
  });

  it('should return EMPTY when the read fails, which the gate treats as unknown and pushes', () => {
    mockGetAllSync.mockImplementation(() => {
      throw new Error('no such table: shared_circle_evictions');
    });

    expect(readRelayRowFingerprint()).toBe('');
  });

  it('should report zero counts — NOT empty — for a device with no shared circles at all', () => {
    // The distinction the gate leans on: empty means "couldn't read", so the common no-shared-circles
    // case must produce a real, stable, comparable value instead.
    aggregates({ n: 0, s: 0, m: 0 });

    expect(readRelayRowFingerprint()).toBe(
      'shared_circle_contributions:0/0/0|shared_circle_evictions:0/0/0',
    );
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
