/// <reference types="jest" />
import { Buffer } from 'buffer';

import {
  base64ToBytes,
  snapshotDigest,
  buildConvergeContributionsUrl,
  buildFullDbUrl,
  buildHttpResponseHead,
  buildPushRequestHead,
  buildSyncDevicesDeepLink,
  buildFullDbDeepLink,
  parseImportUniversalLink,
  IMPORT_UNIVERSAL_LINK,
  buildSyncDigestUrl,
  buildSyncSnapshotUrl,
  byteLengthUtf8,
  FULL_DB_PATH,
  generateToken,
  looksLikeSqlite,
  parseConvergeContributionsBody,
  parseHttpRequestBody,
  parseHttpResponseBody,
  parsePushAck,
  parseRequestTarget,
  parseSnapshotDigest,
  parseSuppressedIdentities,
  SNAPSHOT_DIGEST_VERSION,
  SYNC_DIGEST_PATH,
  planFullDbResponse,
  planLanResponse,
  serializeConvergeContributions,
  serializeSuppressedIdentities,
  SUPPRESSED_PATH,
  SYNC_CONVERGE_CONTRIB_PATH,
  SYNC_CONVERGE_PATH,
  SYNC_SNAPSHOT_PATH,
  buildConvergeUrl,
  parseConvergeParams,
  parseHostsParam,
  isRoutableIPv4,
  pickServiceAddress,
  pickSyncService,
  serviceTokenMatches,
  SYNC_MDNS_FULLTYPE,
  SYNC_MDNS_PROTOCOL,
  SYNC_MDNS_SERVICE_TYPE,
} from './full-db-wire';

/** Bytes beginning with the SQLite magic header. */
function sqliteBytes(size = 32): Uint8Array {
  const magic = 'SQLite format 3\u0000';
  const buf = new Uint8Array(size);
  for (let i = 0; i < magic.length; i += 1) buf[i] = magic.charCodeAt(i);
  return buf;
}

describe('full-db-wire — push request head', () => {
  it('should carry the client identity header so the desktop can log which bundle pushed', () => {
    const head = buildPushRequestHead({
      host: '192.168.1.9',
      port: 62348,
      token: 'secret',
      contentLength: 17,
      client: 'p=ios; app=1.3.1; ota=embedded',
    });

    expect(head).toContain('X-Dunbar-Client: p=ios; app=1.3.1; ota=embedded\r\n');
  });

  it('should carry the sync-debug header so the desktop can log what moved the phone gate', () => {
    const head = buildPushRequestHead({
      host: '192.168.1.9',
      port: 62348,
      token: 'secret',
      contentLength: 17,
      syncDebug: 'fg=2; def=0; gate=withheld; job=autoSyncContacts:2',
    });

    expect(head).toContain('X-Dunbar-Sync-Debug: fg=2; def=0; gate=withheld; job=autoSyncContacts:2\r\n');
  });

  it('should omit the sync-debug header in a build without the debug flag', () => {
    const head = buildPushRequestHead({ host: 'h', port: 1, token: 't', contentLength: 0, syncDebug: '' });

    expect(head).not.toContain('X-Dunbar-Sync-Debug');
  });

  it('should strip CR/LF from the sync-debug value so it cannot split the raw request head', () => {
    const head = buildPushRequestHead({
      host: 'h',
      port: 1,
      token: 't',
      contentLength: 0,
      syncDebug: 'fg=2\r\nContent-Length: 999',
    });

    expect(head).toContain('X-Dunbar-Sync-Debug: fg=2Content-Length: 999\r\n');
    expect(head.split('\r\n').filter((line) => line.startsWith('Content-Length:'))).toEqual([
      'Content-Length: 0',
    ]);
  });

  it('should carry both headers together on a diagnostic build push', () => {
    const head = buildPushRequestHead({
      host: 'h',
      port: 1,
      token: 't',
      contentLength: 4,
      client: 'p=ios; ota=embedded',
      syncDebug: 'fg=0; def=0; gate=armed',
    });

    expect(head).toContain('X-Dunbar-Client: p=ios; ota=embedded\r\n');
    expect(head).toContain('X-Dunbar-Sync-Debug: fg=0; def=0; gate=armed\r\n');
  });

  it('should omit the identity header entirely when there is no value', () => {
    // An absent header is the desktop's "old bundle" signal, so a blank one must never be sent in its
    // place — the two must stay distinguishable.
    const head = buildPushRequestHead({ host: 'h', port: 1, token: 't', contentLength: 0, client: '' });

    expect(head).not.toContain('X-Dunbar-Client');
  });

  it('should strip CR/LF from the identity so it cannot split the raw request head', () => {
    // This head is concatenated straight onto a TCP socket, so an embedded newline would forge headers.
    const head = buildPushRequestHead({
      host: 'h',
      port: 1,
      token: 't',
      contentLength: 0,
      client: 'p=ios\r\nContent-Length: 999',
    });

    expect(head).toContain('X-Dunbar-Client: p=iosContent-Length: 999\r\n');
    // The forged text survives as inert characters INSIDE the identity value; what matters is that it
    // never became a header line of its own, so the real Content-Length is still the only one.
    expect(head.split('\r\n').filter((line) => line.startsWith('Content-Length:'))).toEqual([
      'Content-Length: 0',
    ]);
  });
});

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
  it('should build an https://thedunbar.app/import universal link with mode=syncdevices', () => {
    const link = buildSyncDevicesDeepLink({ host: '10.0.0.2', port: 5051, token: 'tok' });

    // Universal link (not the legacy dunbar:// scheme) so a no-app scan degrades gracefully.
    expect(link).toBe('https://thedunbar.app/import?host=10.0.0.2&port=5051&token=tok&mode=syncdevices');
  });

  it('should build the full-DB link on the same universal-link contract with mode=fulldb', () => {
    const link = buildFullDbDeepLink({ host: '192.168.1.5', port: 8080, token: 'tok-123' });
    const q = new URLSearchParams(link.split('?')[1]);

    expect(link.startsWith(`${IMPORT_UNIVERSAL_LINK}?`)).toBe(true);
    expect(link.startsWith('https://thedunbar.app/import?')).toBe(true);
    expect(q.get('mode')).toBe('fulldb');
    expect(q.get('host')).toBe('192.168.1.5');
    expect(q.get('port')).toBe('8080');
    expect(q.get('token')).toBe('tok-123');
  });

  it('should append a hosts= candidate list when provided (host kept for back-compat)', () => {
    const link = buildSyncDevicesDeepLink({
      host: '192.168.1.9',
      port: 5051,
      token: 'tok',
      hosts: ['192.168.1.9', '10.0.0.5'],
    });
    const q = new URLSearchParams(link.split('?')[1]);

    expect(link.startsWith('https://thedunbar.app/import?')).toBe(true);
    expect(q.get('host')).toBe('192.168.1.9');
    expect(q.get('hosts')).toBe('192.168.1.9,10.0.0.5');
  });

  it('should build the snapshot URL with the endpoint and encoded token', () => {
    const url = buildSyncSnapshotUrl({ host: '10.0.0.2', port: 5051, token: 'a/b' });

    expect(url).toBe(`http://10.0.0.2:5051${SYNC_SNAPSHOT_PATH}?token=a%2Fb`);
  });
});

describe('full-db-wire — import link normalisation (universal + legacy custom scheme)', () => {
  it('should normalise the https universal link to the bare /import path, query preserved', () => {
    const link = 'https://thedunbar.app/import?host=10.0.0.2&port=5051&token=tok&mode=syncdevices';

    expect(parseImportUniversalLink(link)).toBe(
      '/import?host=10.0.0.2&port=5051&token=tok&mode=syncdevices',
    );
  });

  it('should STILL accept the legacy dunbar://import custom scheme identically (back-compat)', () => {
    // An older desktop/phone emits the custom scheme; it must parse to the exact same in-app path so
    // both forms drive the import screen with the same params.
    const legacy = parseImportUniversalLink('dunbar://import?host=10.0.0.2&port=5051&token=tok&mode=fulldb');
    const legacyAlt = parseImportUniversalLink('dunbarapp://import?host=10.0.0.2&port=5051&token=tok&mode=fulldb');

    expect(legacy).toBe('/import?host=10.0.0.2&port=5051&token=tok&mode=fulldb');
    expect(legacyAlt).toBe('/import?host=10.0.0.2&port=5051&token=tok&mode=fulldb');
  });

  it('should carry the hosts= candidate list through unchanged', () => {
    const link = 'https://thedunbar.app/import?host=192.168.1.9&port=5051&token=tok&mode=syncdevices&hosts=192.168.1.9,10.0.0.5';

    expect(parseImportUniversalLink(link)).toBe(
      '/import?host=192.168.1.9&port=5051&token=tok&mode=syncdevices&hosts=192.168.1.9,10.0.0.5',
    );
  });

  it('should accept a bare /import path and a query-less import link', () => {
    expect(parseImportUniversalLink('/import?token=t')).toBe('/import?token=t');
    expect(parseImportUniversalLink('https://thedunbar.app/import')).toBe('/import');
  });

  it('should return null for non-import links so they pass straight through', () => {
    expect(parseImportUniversalLink('https://thedunbar.app/friend-update/abc')).toBeNull();
    expect(parseImportUniversalLink('dunbarapp://person/42')).toBeNull();
    expect(parseImportUniversalLink('https://thedunbar.app/circle-invite/tok?x=1')).toBeNull();
    // A deeper path merely ending in the word must not match.
    expect(parseImportUniversalLink('https://thedunbar.app/foo/import')).toBeNull();
    expect(parseImportUniversalLink('')).toBeNull();
  });
});

describe('full-db-wire — routable IPv4 + hosts list parsing', () => {
  it('should accept dotted-quad LAN IPv4s and reject non-routable / non-IPv4 values', () => {
    expect(isRoutableIPv4('192.168.1.20')).toBe(true);
    expect(isRoutableIPv4('10.0.0.5')).toBe(true);
    expect(isRoutableIPv4('203.0.113.7')).toBe(true); // public but syntactically routable

    expect(isRoutableIPv4('127.0.0.1')).toBe(false); // loopback
    expect(isRoutableIPv4('169.254.1.1')).toBe(false); // link-local
    expect(isRoutableIPv4('0.0.0.0')).toBe(false);
    expect(isRoutableIPv4('macbook.local')).toBe(false);
    expect(isRoutableIPv4('fe80::1')).toBe(false);
    expect(isRoutableIPv4('999.1.1.1')).toBe(false);
    expect(isRoutableIPv4(undefined)).toBe(false);
  });

  it('should parse hosts= into a de-duplicated list of routable IPv4s, dropping garbage', () => {
    const parsed = parseHostsParam('192.168.1.9, 10.0.0.5 ,192.168.1.9,169.254.1.1,fe80::1,macbook.local');

    expect(parsed).toEqual(['192.168.1.9', '10.0.0.5']);
  });

  it('should return [] for an absent or empty hosts param (old-desktop back-compat)', () => {
    expect(parseHostsParam(undefined)).toEqual([]);
    expect(parseHostsParam('')).toEqual([]);
    expect(parseHostsParam(null)).toEqual([]);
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

  // Node's encoder is the independent oracle for the hand-rolled decoder below (imported explicitly:
  // this suite runs without Node globals in scope).
  it('should decode every byte value and every padding length exactly', () => {
    // The decoder is hand-rolled (no `atob`/`Buffer` under Hermes) and was rewritten to use a lookup
    // table instead of `indexOf`. Cover all 256 byte values at all three residues mod 3, so any
    // regression in the table, the bit packing, or the padding handling shows up here.
    const mismatches: string[] = [];
    for (let length = 1; length <= 3; length += 1) {
      for (let start = 0; start < 256; start += 1) {
        const original = Uint8Array.from({ length }, (_, i) => (start + i) % 256);
        const encoded = Buffer.from(original).toString('base64');

        const decoded = base64ToBytes(encoded);

        if (Buffer.compare(Buffer.from(decoded), Buffer.from(original)) !== 0) {
          mismatches.push(`len ${length} start ${start}: ${encoded}`);
        }
      }
    }

    expect(mismatches).toEqual([]);
  });

  it('should ignore whitespace and padding the way the wire format allows', () => {
    const decoded = base64ToBytes('QkFT\nRTY0\r\n==');

    expect(Buffer.from(decoded).toString()).toBe('BASE64');
  });
});

describe('full-db-wire — snapshot digest (unchanged-payload short-circuit)', () => {
  it('should return the same digest for the same payload', () => {
    const payload = JSON.stringify({ v: 4, people: [{ id: 'p1', name: 'Alex' }] });

    const first = snapshotDigest(payload);
    const second = snapshotDigest(payload);

    expect(first).toBe(second);
  });

  it('should change when any single character changes', () => {
    // The digest gates whether a sync is skipped entirely, so a one-character edit anywhere in a
    // realistic body must be visible.
    const base = JSON.stringify({ v: 4, people: [{ id: 'p1', name: 'Alex', circle: 'inner' }] });
    const digests = new Set<string>();
    for (let i = 0; i < base.length; i += 1) {
      const mutated = `${base.slice(0, i)}${base[i] === 'x' ? 'y' : 'x'}${base.slice(i + 1)}`;
      digests.add(snapshotDigest(mutated));
    }

    expect(digests.has(snapshotDigest(base))).toBe(false);
    expect(digests.size).toBe(base.length);
  });

  it('should distinguish payloads that differ only in length', () => {
    const shorter = snapshotDigest('{"people":[]}');
    const longer = snapshotDigest('{"people":[]} ');

    expect(shorter).not.toBe(longer);
  });

  it('should distinguish a reordering of the same characters', () => {
    const a = snapshotDigest('{"a":1,"b":2}');
    const b = snapshotDigest('{"b":2,"a":1}');

    expect(a).not.toBe(b);
  });
});

// The digest is a CROSS-REPO CONTRACT: this device compares a digest the Mac computed with one it computed
// itself and concludes "identical body, skip the ~17.7MB transfer". If the two implementations drift the
// optimisation silently stops working, so both suites pin the algorithm against the SAME vectors — this
// array and `DIGEST_VECTORS` in dunbar-desktop's `test/snapshotDigest.test.js`. Keep them identical: add a
// vector here, add it there.
//
// Non-ASCII and an astral-plane grapheme (an emoji ZWJ sequence, i.e. surrogate pairs) are included
// deliberately, because both sides must iterate UTF-16 CODE UNITS over the DECODED string. Hashing utf8
// bytes on one side and code units on the other agrees for pure ASCII and diverges the moment a real
// contact has an accent in their name.
/** [body, expected digest] — MUST match dunbar-desktop's `DIGEST_VECTORS` byte-for-byte. */
const DIGEST_VECTORS: [string, string][] = [
  ['', '811c9dc5-9e3779b9-0'],
  ['{}', '5465b825-4c6d42b9-2'],
  ['{"v":4,"people":[],"suppressed":[],"touchpoints":[],"circles":[],"settings":[]}', 'cc8a2690-a4f93054-4f'],
  ['{"v":4,"people":[{"id":"p1","name":"Zoë Ångström","circle":"inner"}]}', 'e6b6e659-11df329d-45'],
  ['{"v":4,"people":[{"id":"p1","name":"Ada 👩‍💻 Lovelace"}]}', 'bcd91149-44997bc5-3a'],
];

describe('full-db-wire — digest probe wire (unchanged-sync transfer skip)', () => {
  it('should reproduce the shared cross-repo digest vectors', () => {
    const digests = DIGEST_VECTORS.map(([body]) => snapshotDigest(body));

    const expected = DIGEST_VECTORS.map(([, digest]) => digest);

    expect(digests).toEqual(expected);
  });

  it('should build the probe URL with an escaped token', () => {
    const url = buildSyncDigestUrl({ host: '10.0.0.2', port: 5051, token: 'a/b' });

    expect(url).toBe(`http://10.0.0.2:5051${SYNC_DIGEST_PATH}?token=a%2Fb`);
  });

  it('should accept a digest from a peer running the same digest algorithm', () => {
    const body = JSON.stringify({ dv: SNAPSHOT_DIGEST_VERSION, v: 4, digest: 'cafe-babe-10' });

    const digest = parseSnapshotDigest(body);

    expect(digest).toBe('cafe-babe-10');
  });

  it('should accept a digest regardless of the peer\u2019s snapshot ENVELOPE version', () => {
    // A digest describes the exact bytes the peer would serve, so it stays comparable across envelope
    // versions: a peer that upgraded serves a different body, which digests differently, so the comparison
    // simply fails and we transfer. Gating on `v` would only lose the optimisation for no safety gain.
    const older = parseSnapshotDigest(JSON.stringify({ dv: SNAPSHOT_DIGEST_VERSION, v: 1, digest: 'a-b-1' }));
    const newer = parseSnapshotDigest(JSON.stringify({ dv: SNAPSHOT_DIGEST_VERSION, v: 99, digest: 'a-b-1' }));

    expect(older).toBe('a-b-1');
    expect(newer).toBe('a-b-1');
  });

  it('should refuse every input it cannot vouch for, so an unusable probe costs a transfer and never a skipped sync', () => {
    const cases: [string, string][] = [
      ['not json at all', 'garbage'],
      ['an HTML error page', '<html>404</html>'],
      ['a JSON null root', 'null'],
      ['a JSON array root', '[]'],
      ['an empty object', '{}'],
      // "I would have to serialize the whole snapshot to answer" — the desktop's honest "don't know".
      ['an explicit null digest', JSON.stringify({ dv: SNAPSHOT_DIGEST_VERSION, v: 4, digest: null })],
      ['an empty-string digest', JSON.stringify({ dv: SNAPSHOT_DIGEST_VERSION, v: 4, digest: '' })],
      ['a non-string digest', JSON.stringify({ dv: SNAPSHOT_DIGEST_VERSION, v: 4, digest: 12345 })],
      ['a missing dv', JSON.stringify({ v: 4, digest: 'a-b-1' })],
      // A peer running a DIFFERENT hash: its digest is not comparable with ours, so it must be ignored.
      ['a future digest-algorithm version', JSON.stringify({ dv: SNAPSHOT_DIGEST_VERSION + 1, v: 4, digest: 'a-b-1' })],
      ['a string dv', JSON.stringify({ dv: String(SNAPSHOT_DIGEST_VERSION), v: 4, digest: 'a-b-1' })],
    ];

    const trusted = cases.filter(([, body]) => parseSnapshotDigest(body) !== null).map(([label]) => label);

    expect(trusted).toEqual([]);
  });

  it('should expose a digest-algorithm version distinct from the snapshot envelope version', () => {
    const digestVersion = SNAPSHOT_DIGEST_VERSION;
    const probePath = SYNC_DIGEST_PATH;

    expect(digestVersion).toBe(1);
    expect(probePath).toBe('/sync-digest.json');
  });
});

describe('full-db-wire — mDNS discovery selection', () => {
  it('should compose the DNS-SD service type the phone browses for', () => {
    const type = SYNC_MDNS_SERVICE_TYPE;
    const protocol = SYNC_MDNS_PROTOCOL;
    const fullType = SYNC_MDNS_FULLTYPE;

    expect(type).toBe('dunbarsync');
    expect(protocol).toBe('tcp');
    expect(fullType).toBe('_dunbarsync._tcp');
  });

  it('should prefer a dotted-quad IPv4 address over the service host', () => {
    const address = pickServiceAddress({
      host: 'macbook.local',
      addresses: ['fe80::1', '192.168.1.20'],
    });

    expect(address).toBe('192.168.1.20');
  });

  it('should skip a .local host / IPv6-only service (would build a malformed or unreliable URL)', () => {
    const dotLocal = pickServiceAddress({ host: 'macbook.local', addresses: ['fe80::1'] });
    const ipv6Only = pickServiceAddress({ host: 'fe80::1', addresses: ['fe80::1'] });

    expect(dotLocal).toBeNull();
    expect(ipv6Only).toBeNull();
  });

  it('should accept the service host only when it is itself a routable IPv4', () => {
    const address = pickServiceAddress({ host: '192.168.1.30', addresses: ['fe80::1'] });

    expect(address).toBe('192.168.1.30');
  });

  it('should return null when a service exposes no usable address', () => {
    const address = pickServiceAddress({ addresses: [] });

    expect(address).toBeNull();
  });

  it('should match a service only when its TXT token equals the session token', () => {
    const matches = serviceTokenMatches({ txt: { token: 'abc', v: '1' } }, 'abc');
    const mismatches = serviceTokenMatches({ txt: { token: 'zzz' } }, 'abc');
    const noTxt = serviceTokenMatches({ txt: null }, 'abc');

    expect(matches).toBe(true);
    expect(mismatches).toBe(false);
    expect(noTxt).toBe(false);
  });

  it('should pick the token-matched service host+port and ignore stale/foreign advertisements', () => {
    const services = [
      { host: 'other.local', addresses: ['10.9.9.9'], port: 1111, txt: { token: 'stale' } },
      { host: 'mac.local', addresses: ['192.168.1.20'], port: 5051, txt: { token: 'live' } },
    ];

    const picked = pickSyncService(services, 'live');

    expect(picked).toEqual({ host: '192.168.1.20', port: 5051 });
  });

  it('should coerce a string port and reject a service with no valid port', () => {
    const stringPort = pickSyncService(
      [{ addresses: ['192.168.1.20'], port: '5051' as unknown as number, txt: { token: 't' } }],
      't',
    );
    const noPort = pickSyncService([{ addresses: ['192.168.1.20'], txt: { token: 't' } }], 't');

    expect(stringPort).toEqual({ host: '192.168.1.20', port: 5051 });
    expect(noPort).toBeNull();
  });

  it('should return null when no advertised service carries the session token', () => {
    const picked = pickSyncService(
      [{ host: 'mac.local', addresses: ['192.168.1.20'], port: 5051, txt: { token: 'other' } }],
      'wanted',
    );

    expect(picked).toBeNull();
  });
});

describe('full-db-wire — /sync-push acknowledgement (durable return leg)', () => {
  it('should parse a bare-ack HTTP response (older desktop, no contributions)', () => {
    const raw = 'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\n\r\n{"ok":true}';

    const parsed = parseHttpResponseBody(raw);

    expect(parsed).toEqual({ status: 200, body: '{"ok":true}' });
  });

  it('should wait for the rest of the body when Content-Length says more bytes are coming', () => {
    const raw = 'HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\n{"ok":true,"contributions":[';

    const parsed = parseHttpResponseBody(raw);

    expect(parsed).toBeNull();
  });

  it('should return null while the header block itself has not fully arrived', () => {
    const parsed = parseHttpResponseBody('HTTP/1.1 200 OK\r\nContent-Length: 12\r\n');

    expect(parsed).toBeNull();
  });

  it('should parse the full ack once Content-Length bytes have all arrived, even split across chunks', () => {
    const body = JSON.stringify({ ok: true, contributions: [{ id: 'c1', updated_at: 5 }] });
    const raw = `HTTP/1.1 200 OK\r\nContent-Length: ${byteLengthUtf8(body)}\r\n\r\n${body}`;

    const parsed = parseHttpResponseBody(raw);

    expect(parsed).toEqual({ status: 200, body });
  });

  it('should extract ok+contributions from a well-formed ack body', () => {
    const rows = [
      { id: 'circle:pid:1', shared_circle_id: 'circle', updated_at: 5 },
      { id: 'circle:pid:2', shared_circle_id: 'circle', updated_at: 7 },
    ];

    const ack = parsePushAck(JSON.stringify({ ok: true, contributions: rows }));

    expect(ack).toEqual({ ok: true, contributions: rows });
  });

  it('should degrade a bare `{"ok":true}` ack to an empty contributions array', () => {
    const ack = parsePushAck('{"ok":true}');

    expect(ack).toEqual({ ok: true, contributions: [] });
  });

  it('should drop non-object entries from a malformed contributions array', () => {
    const ack = parsePushAck(JSON.stringify({ ok: true, contributions: [{ id: 'ok' }, 'not-a-row', 42, null] }));

    expect(ack).toEqual({ ok: true, contributions: [{ id: 'ok' }] });
  });

  it('should degrade unparseable JSON to a failed, empty ack instead of throwing', () => {
    const ack = parsePushAck('not json at all');

    expect(ack).toEqual({ ok: false, contributions: [] });
  });
});

describe('full-db-wire — /sync-converge-contributions (pull-based converge return leg)', () => {
  it('should build the LAN URL with the endpoint and encoded token', () => {
    const url = buildConvergeContributionsUrl({ host: '192.168.1.20', port: 5051, token: 'a b/c' });

    expect(url).toBe(`http://192.168.1.20:5051${SYNC_CONVERGE_CONTRIB_PATH}?token=a%20b%2Fc`);
  });

  it('should round-trip merged contribution rows through serialize + parse', () => {
    const rows = [
      { id: 'circle:pid:1', shared_circle_id: 'circle', updated_at: 5 },
      { id: 'circle:pid:2', shared_circle_id: 'circle', updated_at: 7 },
    ];

    const body = serializeConvergeContributions(rows);
    const parsed = parseConvergeContributionsBody(body);

    expect(JSON.parse(body)).toEqual({ contributions: rows });
    expect(parsed).toEqual(rows);
  });

  it('should drop non-object entries and degrade a missing/non-array field to []', () => {
    const withGarbage = parseConvergeContributionsBody(
      JSON.stringify({ contributions: [{ id: 'ok' }, 'not-a-row', 42, null] }),
    );
    const missingField = parseConvergeContributionsBody(JSON.stringify({ ok: true }));
    const badJson = parseConvergeContributionsBody('not json at all');

    expect(withGarbage).toEqual([{ id: 'ok' }]);
    expect(missingField).toEqual([]);
    expect(badJson).toEqual([]);
  });
});

describe('full-db-wire — parseHttpRequestBody (native LAN server request parsing)', () => {
  it('should resolve a bodyless GET as soon as the header terminator arrives', () => {
    const parsed = parseHttpRequestBody('GET /db.sqlite?token=secret HTTP/1.1\r\nHost: x\r\n\r\n');

    expect(parsed).toEqual({
      method: 'GET',
      path: '/db.sqlite',
      query: new URLSearchParams('token=secret'),
      body: '',
    });
  });

  it('should return null while the header block has not fully arrived', () => {
    const parsed = parseHttpRequestBody('POST /sync-converge-contributions?token=secret HTTP/1.1\r\nContent-Length: 20\r\n');

    expect(parsed).toBeNull();
  });

  it('should wait for the full Content-Length body across multiple chunks before resolving', () => {
    const fullBody = JSON.stringify({ contributions: [{ id: 'c1', updated_at: 5 }] });
    const head = `POST /sync-converge-contributions?token=secret HTTP/1.1\r\nContent-Length: ${byteLengthUtf8(fullBody)}\r\n\r\n`;
    const half = Math.floor(fullBody.length / 2);

    const partial = parseHttpRequestBody(head + fullBody.slice(0, half));
    const complete = parseHttpRequestBody(head + fullBody);

    expect(partial).toBeNull();
    expect(complete).toEqual({
      method: 'POST',
      path: '/sync-converge-contributions',
      query: new URLSearchParams('token=secret'),
      body: fullBody,
    });
  });
});
