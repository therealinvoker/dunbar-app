// Native LAN server (phone side) — thin glue over react-native-tcp-socket. The pure request planning
// lives in full-db-wire.ts (tested there); here we mock the socket + network modules and drive raw HTTP
// requests through the connection handler to prove the phone serves `/sync-snapshot.json`, answers the
// closed-loop `/sync-converge`, advertises the right deep link, and rejects bad tokens/paths.

import { startFullDbServer } from './full-db-server.native';

jest.mock('expo-network', () => ({
  getIpAddressAsync: jest.fn(async () => '192.168.1.50'),
}));

type Handler = (...args: unknown[]) => void;

type FakeSocket = {
  on: (ev: string, cb: Handler) => void;
  write: (chunk: string | Uint8Array) => void;
  destroy: () => void;
  emit: (data: string) => void;
  writes: (string | Uint8Array)[];
  destroyed: boolean;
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
    destroyed: false,
    on: (ev, cb) => {
      handlers[ev] = cb;
    },
    write: (chunk) => {
      socket.writes.push(chunk);
    },
    destroy: () => {
      socket.destroyed = true;
    },
    emit: (data) => handlers.data?.(data),
  };
  return socket;
}

/** Drive one request through a fresh socket and return the head string + decoded body string. */
function request(raw: string): { head: string; body: string; destroyed: boolean } {
  const socket = makeSocket();
  connectionHandler!(socket);
  socket.emit(raw);
  const [head, ...rest] = socket.writes;
  const body = rest
    .map((w) => (typeof w === 'string' ? w : new TextDecoder().decode(w)))
    .join('');
  return { head: String(head), body, destroyed: socket.destroyed };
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
    expect(res.destroyed).toBe(true);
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
    expect(res.destroyed).toBe(true);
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
