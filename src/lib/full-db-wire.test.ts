/// <reference types="jest" />
import {
  base64ToBytes,
  buildFullDbUrl,
  buildHttpResponseHead,
  buildSyncDevicesDeepLink,
  buildSyncSnapshotUrl,
  byteLengthUtf8,
  FULL_DB_PATH,
  generateToken,
  looksLikeSqlite,
  parseRequestTarget,
  parseSuppressedIdentities,
  planFullDbResponse,
  planLanResponse,
  serializeSuppressedIdentities,
  SUPPRESSED_PATH,
  SYNC_CONVERGE_PATH,
  SYNC_SNAPSHOT_PATH,
  buildConvergeUrl,
  parseConvergeParams,
} from './full-db-wire';

/** Bytes beginning with the SQLite magic header. */
function sqliteBytes(size = 32): Uint8Array {
  const magic = 'SQLite format 3\u0000';
  const buf = new Uint8Array(size);
  for (let i = 0; i < magic.length; i += 1) buf[i] = magic.charCodeAt(i);
  return buf;
}

describe('full-db-wire — SQLite detection', () => {
  it('should accept bytes starting with the SQLite magic header', () => {
    const ok = looksLikeSqlite(sqliteBytes());

    expect(ok).toBe(true);
  });

  it('should reject too-short or non-magic bytes', () => {
    const short = looksLikeSqlite(new Uint8Array([1, 2, 3]));
    const wrong = looksLikeSqlite(new TextEncoder().encode('not a database at all'));

    expect(short).toBe(false);
    expect(wrong).toBe(false);
  });
});

describe('full-db-wire — URL + request planning', () => {
  it('should build the LAN URL with the endpoint and encoded token', () => {
    const url = buildFullDbUrl({ host: '192.168.0.9', port: 5051, token: 'a b/c' });

    expect(url).toBe(`http://192.168.0.9:5051${FULL_DB_PATH}?token=a%20b%2Fc`);
  });

  it('should parse method, path, and query from a request line', () => {
    const { method, path, query } = parseRequestTarget('GET /db.sqlite?token=xyz HTTP/1.1\r\nHost: x\r\n\r\n');

    expect(method).toBe('GET');
    expect(path).toBe('/db.sqlite');
    expect(query.get('token')).toBe('xyz');
  });

  it('should serve bytes only for GET /db.sqlite with the matching token', () => {
    const raw = (line: string) => `${line}\r\nHost: x\r\n\r\n`;

    const ok = planFullDbResponse(raw('GET /db.sqlite?token=secret HTTP/1.1'), 'secret');
    const badToken = planFullDbResponse(raw('GET /db.sqlite?token=nope HTTP/1.1'), 'secret');
    const badPath = planFullDbResponse(raw('GET /other?token=secret HTTP/1.1'), 'secret');
    const badMethod = planFullDbResponse(raw('POST /db.sqlite?token=secret HTTP/1.1'), 'secret');

    expect(ok).toEqual({ status: 200, serveBytes: true });
    expect(badToken).toEqual({ status: 403, serveBytes: false });
    expect(badPath).toEqual({ status: 404, serveBytes: false });
    expect(badMethod).toEqual({ status: 405, serveBytes: false });
  });

  it('should build an octet-stream response head for 200 and text for errors', () => {
    const okHead = buildHttpResponseHead(200, 42);
    const forbiddenHead = buildHttpResponseHead(403, 0);

    expect(okHead).toContain('HTTP/1.1 200 OK');
    expect(okHead).toContain('Content-Type: application/octet-stream');
    expect(okHead).toContain('Content-Length: 42');
    expect(okHead.endsWith('\r\n\r\n')).toBe(true);
    expect(forbiddenHead).toContain('HTTP/1.1 403 Forbidden');
  });

  it('should honour a content-type override (JSON) for the suppressed-list body', () => {
    const jsonHead = buildHttpResponseHead(200, 12, 'application/json; charset=utf-8');

    expect(jsonHead).toContain('Content-Type: application/json; charset=utf-8');
    expect(jsonHead).toContain('Content-Length: 12');
  });
});

describe('full-db-wire — LAN request planning (fulldb + suppressed endpoints)', () => {
  const raw = (line: string) => `${line}\r\nHost: x\r\n\r\n`;

  it('should route /db.sqlite and /suppressed.json under one token, rejecting bad requests', () => {
    const fulldb = planLanResponse(raw('GET /db.sqlite?token=secret HTTP/1.1'), 'secret');
    const suppressed = planLanResponse(raw(`GET ${SUPPRESSED_PATH}?token=secret HTTP/1.1`), 'secret');
    const badToken = planLanResponse(raw(`GET ${SUPPRESSED_PATH}?token=nope HTTP/1.1`), 'secret');
    const badPath = planLanResponse(raw('GET /other?token=secret HTTP/1.1'), 'secret');
    const badMethod = planLanResponse(raw('POST /db.sqlite?token=secret HTTP/1.1'), 'secret');

    expect(fulldb).toEqual({ status: 200, kind: 'fulldb' });
    expect(suppressed).toEqual({ status: 200, kind: 'suppressed' });
    expect(badToken).toEqual({ status: 403, kind: 'none' });
    expect(badPath).toEqual({ status: 404, kind: 'none' });
    expect(badMethod).toEqual({ status: 405, kind: 'none' });
  });

  it('should route the sync-snapshot endpoint under the same token', () => {
    const snapshot = planLanResponse(raw(`GET ${SYNC_SNAPSHOT_PATH}?token=secret HTTP/1.1`), 'secret');
    const badToken = planLanResponse(raw(`GET ${SYNC_SNAPSHOT_PATH}?token=nope HTTP/1.1`), 'secret');

    expect(snapshot).toEqual({ status: 200, kind: 'snapshot' });
    expect(badToken).toEqual({ status: 403, kind: 'none' });
  });

  it('should route the sync-converge endpoint under the same token', () => {
    const converge = planLanResponse(raw(`GET ${SYNC_CONVERGE_PATH}?token=secret&host=h&port=1&ctoken=t HTTP/1.1`), 'secret');
    const badToken = planLanResponse(raw(`GET ${SYNC_CONVERGE_PATH}?token=nope HTTP/1.1`), 'secret');

    expect(converge).toEqual({ status: 200, kind: 'converge' });
    expect(badToken).toEqual({ status: 403, kind: 'none' });
  });
});

describe('full-db-wire — sync-converge coords', () => {
  it('should build a converge URL authed by the peer token, carrying the merger coords', () => {
    const url = buildConvergeUrl(
      { host: '10.0.0.9', port: 7000, token: 'peerTok' },
      { host: '10.0.0.2', port: 5051, token: 'mergerTok' },
    );
    const q = new URLSearchParams(url.split('?')[1]);

    expect(url.startsWith(`http://10.0.0.9:7000${SYNC_CONVERGE_PATH}?`)).toBe(true);
    expect(q.get('token')).toBe('peerTok');
    expect(q.get('host')).toBe('10.0.0.2');
    expect(q.get('port')).toBe('5051');
    expect(q.get('ctoken')).toBe('mergerTok');
  });

  it('should parse the merger coords out of a converge request', () => {
    const coords = parseConvergeParams(`GET ${SYNC_CONVERGE_PATH}?token=peerTok&host=10.0.0.2&port=5051&ctoken=mergerTok HTTP/1.1\r\n\r\n`);

    expect(coords).toEqual({ host: '10.0.0.2', port: '5051', token: 'mergerTok' });
  });

  it('should return null when the converge request is missing coords', () => {
    const coords = parseConvergeParams(`GET ${SYNC_CONVERGE_PATH}?token=peerTok&host=10.0.0.2 HTTP/1.1\r\n\r\n`);

    expect(coords).toBeNull();
  });
});

describe('full-db-wire — sync-devices deep link + snapshot URL', () => {
  it('should build a dunbar://import link with mode=syncdevices', () => {
    const link = buildSyncDevicesDeepLink({ host: '10.0.0.2', port: 5051, token: 'tok' });

    expect(link).toBe('dunbar://import?host=10.0.0.2&port=5051&token=tok&mode=syncdevices');
  });

  it('should build the snapshot URL with the endpoint and encoded token', () => {
    const url = buildSyncSnapshotUrl({ host: '10.0.0.2', port: 5051, token: 'a/b' });

    expect(url).toBe(`http://10.0.0.2:5051${SYNC_SNAPSHOT_PATH}?token=a%2Fb`);
  });
});

describe('full-db-wire — UTF-8 byte length', () => {
  it('should count multi-byte characters by their true UTF-8 byte length', () => {
    const ascii = byteLengthUtf8('abc');
    const accented = byteLengthUtf8('café'); // é = 2 bytes
    const emoji = byteLengthUtf8('a😀'); // 😀 = 4 bytes (surrogate pair)

    expect(ascii).toBe(3);
    expect(accented).toBe(5);
    expect(emoji).toBe(5);
  });
});

describe('full-db-wire — suppressed-identity payload round-trip', () => {
  it('should serialize into a versioned envelope and parse back', () => {
    const rows = [
      { key: 'phone:5551234567', kind: 'phone', createdAt: 1 },
      { key: 'namesrc:jane doe@instagram', kind: 'namesrc', createdAt: 2 },
    ];

    const json = serializeSuppressedIdentities(rows);
    const parsed = parseSuppressedIdentities(json);

    expect(JSON.parse(json).v).toBe(1);
    expect(parsed).toEqual(rows);
  });

  it('should tolerate a bare array, skip malformed rows, and never throw on bad JSON', () => {
    const fromArray = parseSuppressedIdentities('[{"key":"email:a@b.com","kind":"email"}]');
    const skipsBad = parseSuppressedIdentities(
      JSON.stringify({ suppressed: [{ key: '', kind: 'phone' }, { kind: 'email' }, 'x'] }),
    );
    const fromGarbage = parseSuppressedIdentities('nope');

    expect(fromArray).toEqual([{ key: 'email:a@b.com', kind: 'email', createdAt: 0 }]);
    expect(skipsBad).toEqual([]);
    expect(fromGarbage).toEqual([]);
  });
});

describe('full-db-wire — encoding + token', () => {
  it('should decode base64 back to the original bytes', () => {
    const bytes = base64ToBytes('QkFTRTY0');

    expect(Array.from(bytes)).toEqual(Array.from(new TextEncoder().encode('BASE64')));
  });

  it('should generate a hex token of the requested byte length', () => {
    const token = generateToken(16);

    expect(token).toMatch(/^[0-9a-f]{32}$/);
  });
});
