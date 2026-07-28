// Native LAN server (phone side) — thin glue over react-native-tcp-socket. The pure request planning
// lives in full-db-wire.ts (tested there); here we mock the socket + network modules and drive raw HTTP
// requests through the connection handler to prove the phone serves `/sync-snapshot.json`, answers the
// closed-loop `/sync-converge`, advertises the right deep link, and rejects bad tokens/paths.

import { startFullDbServer } from './full-db-server.native';

jest.mock('expo-network', () => ({
  getIpAddressAsync: jest.fn(async () => '192.168.1.50'),
}));

type Handler = (...args: unknown[]) => void;

type WriteCb = (err?: Error) => void;
type FakeSocket = {
  on: (ev: string, cb: Handler) => void;
  write: (chunk: string | Uint8Array, encoding?: unknown, cb?: WriteCb) => void;
  end: (chunk?: string | Uint8Array) => void;
  destroy: () => void;
  emit: (data: string) => void;
  writes: (string | Uint8Array)[];
  closed: boolean;
  endCalls: number;
  destroyCalls: number;
};

let connectionHandler: ((socket: FakeSocket) => void) | null = null;

jest.mock('react-native-tcp-socket', () => ({
  __esModule: true,
  default: {
    createServer: (handler: (socket: FakeSocket) => void) => {
      connectionHandler = handler;
      return {
        on: jest.fn(),
        listen: (_opts: unknown, cb: () => void) => cb(),
        address: () => ({ port: 54321 }),
        close: jest.fn(),
      };
    },
  },
}));

function makeSocket(): FakeSocket {
  const handlers: Record<string, Handler> = {};
  const socket: FakeSocket = {
    writes: [],
    closed: false,
    endCalls: 0,
    destroyCalls: 0,
    on: (ev, cb) => {
      handlers[ev] = cb;
    },
    // Mirror react-native-tcp-socket's `write(buffer, encoding, cb)`: the completion callback fires once
    // the native side has taken the bytes. The server pumps the NEXT chunk from this callback, so the
    // whole (possibly multi-MB) body flushes before we close — modelling real backpressure.
    write: (chunk, _encoding, cb) => {
      socket.writes.push(chunk);
      if (typeof cb === 'function') cb();
    },
    // The socket is half-closed only AFTER the final chunk flushed; never a bare `destroy()` mid-body.
    end: (chunk) => {
      if (chunk !== undefined) socket.writes.push(chunk);
      socket.endCalls += 1;
      socket.closed = true;
    },
    destroy: () => {
      socket.destroyCalls += 1;
      socket.closed = true;
    },
    emit: (data) => handlers.data?.(data),
  };
  return socket;
}

type RequestResult = {
  head: string;
  body: string;
  closed: boolean;
  endCalls: number;
  destroyCalls: number;
  chunkCount: number;
};

/** Drive one request through a fresh socket and return the head string + decoded body string. */
function request(raw: string): RequestResult {
  const socket = makeSocket();
  connectionHandler!(socket);
  socket.emit(raw);
  const [head, ...rest] = socket.writes;
  const body = rest
    .map((w) => (typeof w === 'string' ? w : new TextDecoder().decode(w)))
    .join('');
  return {
    head: String(head),
    body,
    closed: socket.closed,
    endCalls: socket.endCalls,
    destroyCalls: socket.destroyCalls,
    chunkCount: rest.length,
  };
}

afterEach(() => {
  connectionHandler = null;
});

describe('startFullDbServer (native)', () => {
  it('serves the JSON snapshot for GET /sync-snapshot.json and advertises the syncdevices deep link', async () => {
    const snap = '{"v":1,"people":[{"id":"p1","name":"Ada"}]}';
    const handle = await startFullDbServer({
      getBytes: () => new Uint8Array([1, 2, 3]),
      getSnapshotJson: () => snap,
      deepLinkMode: 'syncdevices',
      token: 'secret',
      host: '192.168.1.50',
    });

    const res = request('GET /sync-snapshot.json?token=secret HTTP/1.1\r\nHost: x\r\n\r\n');

    expect(handle.deepLink).toContain('mode=syncdevices');
    expect(handle.deepLink).toContain('token=secret');
    expect(res.head).toContain('200');
    expect(res.head).toContain('application/json');
    expect(res.body).toBe(snap);
    expect(res.closed).toBe(true);
  });

  it('serves a /db.sqlite body LARGER than the OS send buffer completely (bytes === Content-Length)', async () => {
    // THE key regression guard for the phone→desktop "GET /db.sqlite truncates at ~128KB then HANGS"
    // bug: the old server wrote the whole buffer once and closed immediately, so only what fit in the
    // kernel send buffer (~128KB) went out. The peer got HTTP 200 + full Content-Length but a truncated
    // body and hung. A body several MB long — far past any send buffer — must arrive in FULL, chunked
    // across many writes, closing only after the last chunk flushed (end once, never a mid-body destroy).
    const bigLen = 3 * 1024 * 1024 + 12_345; // multi-MB, intentionally NOT a chunk multiple
    const big = new Uint8Array(bigLen).fill(7);
    await startFullDbServer({
      getBytes: () => big,
      getSnapshotJson: () => '{"v":1,"people":[]}',
      token: 'secret',
      host: '192.168.1.50',
    });

    const res = request('GET /db.sqlite?token=secret HTTP/1.1\r\nHost: x\r\n\r\n');

    expect(res.head).toContain('200');
    expect(res.head).toContain(`Content-Length: ${bigLen}`);
    expect(res.body.length).toBe(bigLen); // FULL body delivered — no truncation
    expect(res.chunkCount).toBeGreaterThan(1); // streamed in slices, honoring backpressure
    expect(res.endCalls).toBe(1);
    expect(res.destroyCalls).toBe(0);
  });

  it('serves a multi-MB /sync-snapshot.json completely too (both large-body endpoints stream)', async () => {
    // Both large-body endpoints truncated identically in the field, so both must stream in full.
    const snap = `{"v":1,"note":"${'x'.repeat(2 * 1024 * 1024)}"}`;
    await startFullDbServer({
      getBytes: () => new Uint8Array([1]),
      getSnapshotJson: () => snap,
      deepLinkMode: 'syncdevices',
      token: 'secret',
      host: '192.168.1.50',
    });

    const res = request('GET /sync-snapshot.json?token=secret HTTP/1.1\r\nHost: x\r\n\r\n');

    expect(res.head).toContain('200');
    expect(res.head).toContain(`Content-Length: ${snap.length}`);
    expect(res.body).toBe(snap);
    expect(res.destroyCalls).toBe(0);
  });

  it('serves GET /db.sqlite from a LIVE per-request read, not a value frozen at server start', async () => {
    // Regression guard for the phone→desktop "new contact never arrives" bug: the served DB body must
    // reflect the DB at REQUEST time (post-merge), not a snapshot captured when the server started.
    let version = 0;
    await startFullDbServer({
      // A different byte on each call — the merge/convergence writes land AFTER the server starts, so a
      // capture-once server would keep serving the first value and a converging peer would miss them.
      getBytes: () => new Uint8Array([++version]),
      getSnapshotJson: () => '{"v":1,"people":[]}',
      token: 'secret',
      host: '192.168.1.50',
    });

    const first = request('GET /db.sqlite?token=secret HTTP/1.1\r\nHost: x\r\n\r\n');
    const second = request('GET /db.sqlite?token=secret HTTP/1.1\r\nHost: x\r\n\r\n');

    expect(first.head).toContain('200');
    expect(first.body).toBe('\u0001');
    expect(second.body).toBe('\u0002');
  });

  it('answers GET /db.sqlite with 500 when the live read throws (no frozen fallback)', async () => {
    await startFullDbServer({
      getBytes: () => {
        throw new Error('snapshot failed');
      },
      getSnapshotJson: () => '{"v":1,"people":[]}',
      token: 'secret',
      host: '192.168.1.50',
    });

    const res = request('GET /db.sqlite?token=secret HTTP/1.1\r\nHost: x\r\n\r\n');

    expect(res.head).toContain('500');
    expect(res.closed).toBe(true);
  });

  it('acks GET /sync-converge and fires onConverge with the merger coords', async () => {
    const merger: ConvergeArg[] = [];
    await startFullDbServer({
      getBytes: () => new Uint8Array([1]),
      getSnapshotJson: () => '{"v":1,"people":[]}',
      deepLinkMode: 'syncdevices',
      onConverge: (m) => merger.push(m),
      token: 'secret',
      host: '192.168.1.50',
    });

    const res = request(
      'GET /sync-converge?token=secret&host=10.0.0.2&port=5051&ctoken=mtok HTTP/1.1\r\n\r\n',
    );

    expect(res.head).toContain('200');
    expect(res.body).toContain('"ok":true');
    expect(merger).toEqual([{ host: '10.0.0.2', port: '5051', token: 'mtok' }]);
  });

  it('answers /sync-converge with ok:false (400) when no onConverge handler is wired', async () => {
    await startFullDbServer({
      getBytes: () => new Uint8Array([1]),
      getSnapshotJson: () => '{"v":1,"people":[]}',
      token: 'secret',
      host: '192.168.1.50',
    });

    const res = request(
      'GET /sync-converge?token=secret&host=10.0.0.2&port=5051&ctoken=mtok HTTP/1.1\r\n\r\n',
    );

    expect(res.head).toContain('400');
    expect(res.body).toContain('"ok":false');
  });

  it('rejects a wrong token (403) and an unknown path (404) without serving the snapshot', async () => {
    await startFullDbServer({
      getBytes: () => new Uint8Array([1]),
      getSnapshotJson: () => '{"v":1,"people":[{"id":"p1"}]}',
      deepLinkMode: 'syncdevices',
      token: 'secret',
      host: '192.168.1.50',
    });

    const badToken = request('GET /sync-snapshot.json?token=nope HTTP/1.1\r\n\r\n');
    const badPath = request('GET /nope?token=secret HTTP/1.1\r\n\r\n');

    expect(badToken.head).toContain('403');
    expect(badToken.body).toBe('');
    expect(badPath.head).toContain('404');
  });
});

type ConvergeArg = { host: string; port: number | string; token: string };
