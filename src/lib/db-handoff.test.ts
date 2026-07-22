/// <reference types="jest" />
import {
  buildFullDbDeepLink,
  FULL_DB_PATH,
  getDatabaseFilePath,
  readDatabaseSnapshotBase64,
  snapshotDatabase,
  startFullDbServer,
} from './db-handoff';

jest.mock('expo-file-system', () => {
  type MockSeg = string | { uri: string };
  const mockUriOf = (p: MockSeg): string => (typeof p === 'string' ? p : p.uri);
  class MockFile {
    uri: string;
    constructor(...parts: MockSeg[]) {
      this.uri = parts.map(mockUriOf).join('/');
    }
    base64Sync(): string {
      return 'QkFTRTY0';
    }
  }
  class MockDirectory {
    uri: string;
    constructor(...parts: MockSeg[]) {
      this.uri = parts.map(mockUriOf).join('/');
    }
  }
  return {
    File: MockFile,
    Directory: MockDirectory,
    Paths: { document: { uri: 'file:///docs' }, cache: { uri: 'file:///cache' } },
  };
});

const mockExecSync = jest.fn();
jest.mock('@/data/db', () => ({
  expoDb: { execSync: (...args: unknown[]) => mockExecSync(...args) },
}));

describe('db-handoff (phone-side full-DB snapshot)', () => {
  beforeEach(() => {
    mockExecSync.mockClear();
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

  it('should flag that serving over the LAN needs a native module (not OTA-safe)', () => {
    const startServer = () => startFullDbServer();

    expect(startServer).toThrow(/native/i);
  });
});
