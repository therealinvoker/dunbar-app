// Native LAN server (phone side) — thin glue over react-native-tcp-socket. The pure request planning
// lives in full-db-wire.ts (tested there); here we mock the socket + network modules and drive raw HTTP
// requests through the connection handler to prove the phone serves `/sync-snapshot.json`, answers the
// closed-loop `/sync-converge`, advertises the right deep link, and rejects bad tokens/paths.

import { pushFullDb, startFullDbServer } from './full-db-server.native';

jest.mock('expo-network', () => ({
  getIpAddressAsync: jest.fn(async () => '192.168.1.50'),
}));

type Handler = (...args: unknown[]) => void;

/** OUTBOUND client seam for {@link pushFullDb}: the last socket `createConnection` handed back + its opts. */
type FakeClient = {
  on: (ev: string, cb: Handler) => void;
  write: (chunk: string | Uint8Array, encoding?: unknown, cb?: (err?: Error) => void) => void;
  destroy: () => void;
  emit: (ev: string, arg?: unknown) => void;
  writes: (string | Uint8Array)[];
  destroyCalls: number;
  failNextWrite?: Error;
  /** Congested-socket mode: hold each write's completion callback here instead of firing it inline. */
  deferWrites?: boolean;
  pending: ((err?: Error) => void)[];
};
let lastClient: FakeClient | null = null;
let lastConnectOpts: { host?: string; port?: number } | null = null;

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
  /** Congested-socket mode: parked write completion callbacks (see {@link makeSocket}). */
  pending: WriteCb[];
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
    // OUTBOUND client for the durable push. Real RN fires 'connect' on a LATER tick (after the socket is
    // returned), so we defer connectCb with setTimeout(0) — the connect callback then sees the assigned
    // `socket` const. Built inline (no out-of-scope helper) to satisfy jest's mock-factory guard.
    createConnection: (opts: { host?: string; port?: number }, connectCb?: () => void) => {
      const handlers: Record<string, Handler> = {};
      const client: FakeClient = {
        writes: [],
        destroyCalls: 0,
        pending: [],
        on: (ev, cb) => {
          handlers[ev] = cb;
        },
        // Mirror the server's backpressure model: the write completion callback fires once the bytes are
        // taken, and pushFullDb pumps the NEXT chunk from it — so the whole body flushes before we read.
        // With `deferWrites` the callback is parked in `pending` instead, modelling a congested socket
        // where native has NOT yet taken the slice (see the congestion test below).
        write: (chunk, _encoding, cb) => {
          client.writes.push(chunk);
          const err = client.failNextWrite;
          client.failNextWrite = undefined;
          if (typeof cb !== 'function') return;
          if (client.deferWrites && !err) {
            client.pending.push(cb);
            return;
          }
          cb(err);
        },
        destroy: () => {
          client.destroyCalls += 1;
        },
        emit: (ev, arg) => handlers[ev]?.(arg),
      };
      lastClient = client;
      lastConnectOpts = opts;
      setTimeout(() => connectCb?.(), 0);
      return client;
    },
  },
}));

/** Let the deferred connect fire (a setTimeout(0) scheduled BEFORE this one) + its synchronous writes. */
const flushConnect = () => new Promise((r) => setTimeout(r, 0));

function makeSocket({ deferWrites = false }: { deferWrites?: boolean } = {}): FakeSocket {
  const handlers: Record<string, Handler> = {};
  const socket: FakeSocket = {
    writes: [],
    closed: false,
    endCalls: 0,
    destroyCalls: 0,
    pending: [],
    on: (ev, cb) => {
      handlers[ev] = cb;
    },
    // Mirror react-native-tcp-socket's `write(buffer, encoding, cb)`: the completion callback fires once
    // the native side has taken the bytes. The server pumps the NEXT chunk from this callback, so the
    // whole (possibly multi-MB) body flushes before we close — modelling real backpressure. `deferWrites`
    // parks the callback instead, so a test can hold a slice mid-flight the way a congested socket does.
    write: (chunk, _encoding, cb) => {
      socket.writes.push(chunk);
      if (typeof cb !== 'function') return;
      if (deferWrites) socket.pending.push(cb);
      else cb();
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
  lastClient = null;
  lastConnectOpts = null;
});

/** Total byte length across the streamed body writes (skips the head at index 0). */
function bodyBytesWritten(writes: (string | Uint8Array)[]): number {
  return writes.slice(1).reduce((n, w) => n + (typeof w === 'string' ? w.length : w.length), 0);
}

/** A real measured phone→desktop payload (20.6MB), so the slice-count guards use a true-to-life size. */
const REAL_PUSH_BYTES = 20_664_320;

/**
 * Ceiling asserted on ONE write, not the tuned slice size itself — the guard should survive retuning
 * and only fail on a regression to "write the whole body in one call". 1MB is the budget the slice is
 * sized against: `react-native-tcp-socket` base64-encodes every slice before the bridge call, so the
 * string that actually crosses is 4/3 the byte length (see WRITE_CHUNK_BYTES).
 */
const MAX_BRIDGE_SLICE_BYTES = 1024 * 1024;

/** Round trips the 64KB slice cost for {@link REAL_PUSH_BYTES}; the whole point of the change is to be far under. */
const SLICES_AT_64KB = Math.ceil(REAL_PUSH_BYTES / (64 * 1024));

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

  it('holds one slice in flight and closes only after the last callback, on a CONGESTED socket', async () => {
    // The slice size was raised from 64KB, so re-prove the property that makes ANY slice size safe:
    // the pump is gated on the write completion callback, not on the clock or the slice count. Here
    // native never takes a slice until the test says so — the shape of a slow/congested socket. Two
    // invariants must hold at every step: exactly ONE write outstanding (never pipelined ahead of an
    // unacknowledged slice) and NEVER an `end()` while bytes are still owed. The second is the one
    // that caused real data loss: closing early truncates the body, and the desktop hydrates what it
    // received wholesale, deleting whatever never arrived.
    const big = new Uint8Array(REAL_PUSH_BYTES).fill(7);
    await startFullDbServer({
      getBytes: () => big,
      getSnapshotJson: () => '{"v":1,"people":[]}',
      token: 'secret',
      host: '192.168.1.50',
    });

    const socket = makeSocket({ deferWrites: true });
    connectionHandler!(socket);
    socket.emit('GET /db.sqlite?token=secret HTTP/1.1\r\nHost: x\r\n\r\n');

    let slices = 0;
    while (socket.pending.length > 0) {
      expect(socket.pending).toHaveLength(1); // strictly serialized — one unacknowledged slice at a time
      expect(socket.endCalls).toBe(0); // and never half-closed with body still owed
      socket.pending.shift()!();
      if (++slices > 10_000) throw new Error('pump never drained');
    }

    expect(bodyBytesWritten(socket.writes)).toBe(REAL_PUSH_BYTES); // FULL body, nothing truncated
    expect(socket.endCalls).toBe(1);
    expect(socket.destroyCalls).toBe(0);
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

describe('startFullDbServer — POST /sync-converge-contributions (pull-based converge return leg)', () => {
  /** Build a raw POST request carrying a JSON body, with an accurate Content-Length. */
  function postRequest(path: string, token: string, payload: unknown): string {
    const body = JSON.stringify(payload);
    return (
      `POST ${path}?token=${token} HTTP/1.1\r\n` +
      `Content-Type: application/json\r\n` +
      `Content-Length: ${body.length}\r\n\r\n${body}`
    );
  }

  it('applies the desktop-delivered merged rows via onContributions and acks 200', async () => {
    const received: unknown[] = [];
    await startFullDbServer({
      getBytes: () => new Uint8Array([1]),
      getSnapshotJson: () => '{"v":1,"people":[]}',
      onContributions: (rows) => received.push(...rows),
      token: 'secret',
      host: '192.168.1.50',
    });

    const rows = [
      { id: 'vcs:peer:friendA', shared_circle_id: 'vcs', updated_at: 300 },
      { id: 'vcs:peer:friendB', shared_circle_id: 'vcs', updated_at: 400 },
    ];
    const res = request(postRequest('/sync-converge-contributions', 'secret', { contributions: rows }));

    expect(res.head).toContain('200');
    expect(res.body).toContain('"ok":true');
    expect(received).toEqual(rows);
  });

  it('assembles a POST body split across multiple socket chunks before dispatching', async () => {
    const received: unknown[] = [];
    await startFullDbServer({
      getBytes: () => new Uint8Array([1]),
      getSnapshotJson: () => '{"v":1,"people":[]}',
      onContributions: (rows) => received.push(...rows),
      token: 'secret',
      host: '192.168.1.50',
    });

    const rows = [{ id: 'vcs:peer:friendA', shared_circle_id: 'vcs', updated_at: 300 }];
    const raw = postRequest('/sync-converge-contributions', 'secret', { contributions: rows });
    const splitAt = Math.floor(raw.length / 2);

    const socket = makeSocket();
    connectionHandler!(socket);
    socket.emit(raw.slice(0, splitAt));
    expect(socket.writes.length).toBe(0); // must not dispatch on a partial body

    socket.emit(raw.slice(splitAt));

    expect(String(socket.writes[0])).toContain('200');
    expect(received).toEqual(rows);
  });

  it('rejects a wrong token (403) and never calls onContributions', async () => {
    const onContributions = jest.fn();
    await startFullDbServer({
      getBytes: () => new Uint8Array([1]),
      getSnapshotJson: () => '{"v":1,"people":[]}',
      onContributions,
      token: 'secret',
      host: '192.168.1.50',
    });

    const res = request(postRequest('/sync-converge-contributions', 'nope', { contributions: [] }));

    expect(res.head).toContain('403');
    expect(onContributions).not.toHaveBeenCalled();
  });

  it('answers 404 when no onContributions handler is wired (older/unrelated server instance)', async () => {
    await startFullDbServer({
      getBytes: () => new Uint8Array([1]),
      getSnapshotJson: () => '{"v":1,"people":[]}',
      token: 'secret',
      host: '192.168.1.50',
    });

    const res = request(postRequest('/sync-converge-contributions', 'secret', { contributions: [] }));

    expect(res.head).toContain('404');
  });

  it('does not disturb the existing GET routes (fulldb still serves after the POST route is wired)', async () => {
    await startFullDbServer({
      getBytes: () => new Uint8Array([1, 2, 3]),
      getSnapshotJson: () => '{"v":1,"people":[]}',
      onContributions: () => {},
      token: 'secret',
      host: '192.168.1.50',
    });

    const res = request('GET /db.sqlite?token=secret HTTP/1.1\r\nHost: x\r\n\r\n');

    expect(res.head).toContain('200');
    expect(res.head).toContain('Content-Length: 3');
    expect(res.body.length).toBe(3);
  });
});

describe('pushFullDb (native OUTBOUND)', () => {
  it('POSTs the whole DB in backpressure-gated chunks and resolves on a 2xx response', async () => {
    // A multi-MB body (intentionally NOT a chunk multiple) must flush in FULL, streamed across many
    // writes — the same discipline the inbound server proves, now for the outbound push.
    const bytes = new Uint8Array(3 * 1024 * 1024 + 777).fill(9);

    const p = pushFullDb({ host: '10.0.0.9', port: 5051, token: 'secret', bytes });
    await flushConnect();
    const client = lastClient!;

    expect(lastConnectOpts).toEqual({ host: '10.0.0.9', port: 5051 });
    expect(String(client.writes[0])).toContain('POST /sync-push?token=secret HTTP/1.1');
    expect(String(client.writes[0])).toContain(`Content-Length: ${bytes.length}`);
    expect(client.writes.length).toBeGreaterThan(2); // head + many body chunks (streamed, not one write)
    expect(bodyBytesWritten(client.writes)).toBe(bytes.length); // FULL body, no truncation

    client.emit('data', 'HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\n{"ok":true}');
    const result = await p;

    expect(result.status).toBe(200);
    expect(result.contributions).toEqual([]); // bare ack — nothing to apply back
    expect(client.destroyCalls).toBeGreaterThan(0); // socket cleaned up after success
  });

  it('sends a real 20.6MB payload in few large slices, none over the 1MB bridge budget', async () => {
    // The perf intent, pinned as an invariant rather than as the exact tuned constant: a real payload
    // must cost FAR fewer bridge round trips than the 64KB slice did (that is the whole change — the
    // path is latency-bound per slice), while no single write balloons into "send it all at once",
    // which is the shape that truncated the body historically.
    const bytes = new Uint8Array(REAL_PUSH_BYTES).fill(9);

    const p = pushFullDb({ host: '10.0.0.9', port: 5051, token: 'secret', bytes });
    await flushConnect();
    const client = lastClient!;
    const body = client.writes.slice(1);

    expect(bodyBytesWritten(client.writes)).toBe(REAL_PUSH_BYTES); // FULL body, no truncation
    expect(Math.max(...body.map((w) => w.length))).toBeLessThanOrEqual(MAX_BRIDGE_SLICE_BYTES);
    expect(body.length).toBeLessThan(SLICES_AT_64KB / 4); // materially fewer round trips than 64KB cost
    expect(body.length).toBeGreaterThan(1); // …but still streamed, never one giant write

    client.emit('data', 'HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\n{"ok":true}');
    await expect(p).resolves.toMatchObject({ status: 200 });
  });

  it('writes the next slice only once the previous one is acknowledged, on a CONGESTED socket', async () => {
    // Push-side twin of the server's congestion test. This is the leg where truncation means DATA LOSS
    // (the desktop hydrates the received bytes wholesale), and it has its own pump, so it needs its own
    // proof that the larger slice is still gated on the completion callback rather than racing ahead.
    const bytes = new Uint8Array(REAL_PUSH_BYTES).fill(3);

    const p = pushFullDb({ host: 'h', port: 1, token: 't', bytes });
    lastClient!.deferWrites = true; // native takes nothing until this test lets it
    await flushConnect();
    const client = lastClient!;

    expect(client.writes).toHaveLength(1); // only the head went out; the body waits on its callback

    let slices = 0;
    while (client.pending.length > 0) {
      expect(client.pending).toHaveLength(1); // never more than one unacknowledged slice in flight
      client.pending.shift()!();
      if (++slices > 10_000) throw new Error('pump never drained');
    }

    expect(bodyBytesWritten(client.writes)).toBe(REAL_PUSH_BYTES);

    client.emit('data', 'HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\n{"ok":true}');
    await expect(p).resolves.toMatchObject({ status: 200 });
  });

  it('resolves with the desktop post-merge contribution rows carried in the ack (durable return leg)', async () => {
    const p = pushFullDb({ host: 'h', port: 1, token: 't', bytes: new Uint8Array([1]) });
    await flushConnect();

    const rows = [
      { id: 'vcs:peer:friendA', shared_circle_id: 'vcs', updated_at: 300 },
      { id: 'vcs:peer:friendB', shared_circle_id: 'vcs', updated_at: 400 },
    ];
    const ackBody = JSON.stringify({ ok: true, contributions: rows });
    lastClient!.emit('data', `HTTP/1.1 200 OK\r\nContent-Length: ${ackBody.length}\r\n\r\n${ackBody}`);

    const result = await p;

    expect(result.status).toBe(200);
    expect(result.contributions).toEqual(rows);
  });

  it('waits for the FULL ack body across multiple chunks before resolving (Content-Length gated)', async () => {
    const p = pushFullDb({ host: 'h', port: 1, token: 't', bytes: new Uint8Array([1]) });
    await flushConnect();

    const rows = [{ id: 'vcs:peer:friendA', shared_circle_id: 'vcs', updated_at: 300 }];
    const ackBody = JSON.stringify({ ok: true, contributions: rows });
    const head = `HTTP/1.1 200 OK\r\nContent-Length: ${ackBody.length}\r\n\r\n`;
    const splitAt = Math.floor(ackBody.length / 2);

    // First chunk carries the headers + only half the body — must NOT resolve yet.
    lastClient!.emit('data', head + ackBody.slice(0, splitAt));
    let settled = false;
    void p.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    // Second chunk completes the body — now it resolves with the full, correctly-parsed rows.
    lastClient!.emit('data', ackBody.slice(splitAt));
    const result = await p;

    expect(result.contributions).toEqual(rows);
  });

  it('degrades an older desktop bare `{"ok":true}` ack to an empty contributions array', async () => {
    const p = pushFullDb({ host: 'h', port: 1, token: 't', bytes: new Uint8Array([1]) });
    await flushConnect();

    lastClient!.emit('data', 'HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\n{"ok":true}');
    const result = await p;

    expect(result.contributions).toEqual([]);
  });

  it('rejects when the socket errors, so the caller falls back to the pull', async () => {
    const p = pushFullDb({ host: 'h', port: 1, token: 't', bytes: new Uint8Array([1, 2, 3]) });
    await flushConnect();

    lastClient!.emit('error', new Error('ECONNREFUSED'));

    await expect(p).rejects.toThrow('ECONNREFUSED');
  });

  it('rejects a 404 with code EUNSUPPORTED so an older desktop cleanly triggers the pull fallback', async () => {
    const p = pushFullDb({ host: 'h', port: 1, token: 't', bytes: new Uint8Array([1]) });
    await flushConnect();

    lastClient!.emit('data', 'HTTP/1.1 404 Not Found\r\n\r\n');

    await expect(p).rejects.toMatchObject({ code: 'EUNSUPPORTED', status: 404 });
  });

  it('rejects a non-2xx (500) as a real failure (code EHTTP)', async () => {
    const p = pushFullDb({ host: 'h', port: 1, token: 't', bytes: new Uint8Array([1]) });
    await flushConnect();

    lastClient!.emit('data', 'HTTP/1.1 500 Internal Server Error\r\n\r\n{"ok":false}');

    await expect(p).rejects.toMatchObject({ code: 'EHTTP', status: 500 });
  });

  it('rejects when a body write fails mid-transfer (never hangs)', async () => {
    const p = pushFullDb({ host: 'h', port: 1, token: 't', bytes: new Uint8Array(200_000).fill(1) });
    // Fail the very first write (the head) — set before the deferred connect fires the writes. The
    // rejection lands during the connect tick, so attach the expectation NOW (before yielding) to catch
    // it rather than leaving it momentarily unhandled.
    lastClient!.failNextWrite = new Error('EPIPE broken pipe');

    await expect(p).rejects.toThrow('EPIPE');
  });

  it('rejects when the connection closes before any response arrives', async () => {
    const p = pushFullDb({ host: 'h', port: 1, token: 't', bytes: new Uint8Array([1]) });
    await flushConnect();

    lastClient!.emit('close');

    await expect(p).rejects.toThrow('closed before a response');
  });
});

type ConvergeArg = { host: string; port: number | string; token: string };
