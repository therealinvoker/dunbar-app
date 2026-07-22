/// <reference types="jest" />
import {
  base64ToBytes,
  buildFullDbUrl,
  buildHttpResponseHead,
  FULL_DB_PATH,
  generateToken,
  looksLikeSqlite,
  parseRequestTarget,
  planFullDbResponse,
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
