import * as Network from 'expo-network';
import TcpSocket from 'react-native-tcp-socket';

import {
  buildFullDbDeepLink,
  buildHttpResponseHead,
  buildSyncDevicesDeepLink,
  type ConvergeCoords,
  generateToken,
  parseConvergeParams,
  parseRequestTarget,
  planLanResponse,
  utf8ToBytes,
} from './full-db-wire';

/**
 * Body is written in ≤64KB slices, advancing only when each write's completion callback fires, so a
 * payload larger than the OS send buffer (~128KB) transmits IN FULL. Writing the whole multi-MB buffer
 * at once and closing immediately truncated it at the send-buffer boundary — the peer got HTTP 200 +
 * Content-Length but only ~128KB of body and hung forever waiting for the rest.
 */
const WRITE_CHUNK_BYTES = 64 * 1024;

/**
 * Phase 2 — full-DB sync, NATIVE LAN SERVER (phone → desktop OR phone → phone).
 *
 * NOT OTA-SAFE: React Native has no built-in HTTP server, so this depends on `react-native-tcp-socket`
 * and `expo-network` — both native modules. Using it requires a custom dev client / EAS rebuild (they
 * won't work in Expo Go or via an OTA JS-only update). The pure wire logic lives in `full-db-wire.ts`
 * and is unit-tested there; this file is the thin native glue. Metro resolves the `.web.ts` sibling
 * (a guarded stub) for the web/desktop bundle so these native deps never enter the web graph.
 */

export type FullDbServerHandle = {
  host: string | null;
  port: number;
  token: string;
  deepLink: string | null;
  stop: () => void;
};

/** Compact, secret-free description of a thrown value for the `[sync]` logs. */
function describe(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
}

/** Resolve this device's LAN IPv4 so the QR/deep-link points the peer at us. */
export async function resolveLanHost(): Promise<string | null> {
  try {
    const ip = await Network.getIpAddressAsync();
    return ip && ip !== '0.0.0.0' ? ip : null;
  } catch {
    return null;
  }
}

/**
 * Start a single-use LAN server that serves two GET endpoints under one one-time token:
 *   - `GET /db.sqlite?token=…`       → the whole database (`getBytes()`), binary
 *   - `GET /suppressed.json?token=…` → the deleted-identity list (`getSuppressedJson()`), JSON
 * The socket accumulates the request until the header terminator, decides via the tested
 * {@link planLanResponse}, writes the response, and closes. Resolves once listening with the
 * host/port/token and the `dunbar://…&mode=fulldb` deep link to encode into a QR.
 *
 * Every body — the full DB, the suppressed list, AND the JSON snapshot — is read LIVE per request
 * (never captured once at start). This is what keeps device-to-device convergence correct: a peer
 * that pulls `/db.sqlite` (or the snapshot) AFTER this device applied its own merge must receive the
 * POST-merge union, not a frozen pre-merge image. Freezing the DB body at server start was the
 * phone→desktop "new contact never arrives" bug — the desktop hydrated a stale snapshot taken before
 * the merge, so its people count stayed flat.
 */
export async function startFullDbServer(opts: {
  getBytes: () => Uint8Array;
  getSuppressedJson?: () => string;
  getSnapshotJson?: () => string;
  /**
   * Which deep link to advertise: `fulldb` (destructive mirror, default) or `syncdevices` (the
   * non-destructive union). Set to `syncdevices` for the phone "Sync devices" server screen.
   */
  deepLinkMode?: 'fulldb' | 'syncdevices';
  /**
   * Closed-loop callback: fired when a peer that merged the union calls `GET /sync-converge` on us,
   * passing back its own LAN coords. The handler pulls the merger's union and adopts it so THIS device
   * converges too. The socket is answered 200 immediately; the pull runs async.
   */
  onConverge?: (merger: ConvergeCoords) => void;
  host?: string | null;
  port?: number;
  token?: string;
}): Promise<FullDbServerHandle> {
  const token = opts.token ?? generateToken();
  const host = opts.host ?? (await resolveLanHost());
  const buildDeepLink =
    opts.deepLinkMode === 'syncdevices' ? buildSyncDevicesDeepLink : buildFullDbDeepLink;

  const server = TcpSocket.createServer((socket) => {
    const s = socket as typeof socket & { remoteAddress?: string; remotePort?: number };
    const remote = s.remoteAddress ? `${s.remoteAddress}:${s.remotePort ?? '?'}` : '?';
    let raw = '';
    let handled = false;

    /**
     * Send an HTTP response WITHOUT truncating large bodies. Writes the head, then the body in
     * {@link WRITE_CHUNK_BYTES} slices, advancing only when the previous write's completion callback
     * fires (react-native-tcp-socket resolves it off the native `written` event — backpressure). The
     * socket is half-closed (`end()` → FIN) only AFTER the final chunk flushes; it is NEVER `destroy()`d
     * with data still buffered, which is what capped the payload at the OS send buffer (~128KB).
     */
    const send = (head: string, body: Uint8Array | null, label: string): void => {
      const startedAt = Date.now();
      const total = body ? body.length : 0;
      socket.write(head);
      if (!body || total === 0) {
        socket.end();
        console.log(`[sync] phone LAN -> ${label} ${total}/${total} bytes to ${remote} in ${Date.now() - startedAt}ms`);
        return;
      }
      let offset = 0;
      const pump = (err?: Error): void => {
        if (err) {
          console.warn(`[sync] phone LAN -> ${label} write FAILED after ${offset}/${total} bytes to ${remote}: ${describe(err)}`);
          try {
            socket.destroy();
          } catch {
            // already gone
          }
          return;
        }
        if (offset >= total) {
          socket.end();
          console.log(`[sync] phone LAN -> ${label} ${offset}/${total} bytes to ${remote} in ${Date.now() - startedAt}ms`);
          return;
        }
        const next = Math.min(offset + WRITE_CHUNK_BYTES, total);
        const chunk = body.subarray(offset, next);
        offset = next;
        // Advance on the write completion callback (native confirmed the bytes) — this is the gate that
        // guarantees we don't close before the whole body flushed.
        socket.write(chunk, undefined, pump);
      };
      pump();
    };

    // `data` is a Buffer-like chunk at runtime; String() decodes the (ASCII) request headers without
    // needing Node's Buffer type in the RN tsconfig.
    socket.on('data', (data: string | Uint8Array) => {
      if (handled) return;
      raw += typeof data === 'string' ? data : String(data);
      // Wait for the full header block before deciding.
      if (!raw.includes('\r\n\r\n') && !raw.includes('\n\n')) return;
      handled = true;
      const { method, path } = parseRequestTarget(raw);
      const plan = planLanResponse(raw, token);
      console.log(`[sync] phone LAN <- ${method} ${path} from ${remote} · plan=${plan.kind} status=${plan.status}`);
      if (plan.kind === 'fulldb') {
        // Read the DB bytes LIVE per request (a fresh consistent snapshot), never a value frozen at
        // server start — so a peer converging AFTER this device merged pulls the post-merge union.
        let body: Uint8Array;
        const t0 = Date.now();
        try {
          body = opts.getBytes();
        } catch (err) {
          console.warn(`[sync] phone LAN /db.sqlite getBytes FAILED for ${remote}: ${describe(err)}`);
          send(buildHttpResponseHead(500, 0), null, '/db.sqlite');
          return;
        }
        console.log(`[sync] phone LAN /db.sqlite getBytes produced ${body.length} bytes in ${Date.now() - t0}ms`);
        send(buildHttpResponseHead(200, body.length), body, '/db.sqlite');
      } else if (plan.kind === 'suppressed') {
        const json = opts.getSuppressedJson ? opts.getSuppressedJson() : '{"v":1,"suppressed":[]}';
        const bytes = utf8ToBytes(json);
        send(buildHttpResponseHead(200, bytes.length, 'application/json; charset=utf-8'), bytes, '/suppressed.json');
      } else if (plan.kind === 'snapshot') {
        const json = opts.getSnapshotJson ? opts.getSnapshotJson() : '{"v":1,"people":[]}';
        // Names/notes can carry multi-byte UTF-8, so send the true BYTE length (not String length),
        // otherwise the peer truncates a snapshot whose characters exceed its code-unit count.
        const bytes = utf8ToBytes(json);
        send(buildHttpResponseHead(200, bytes.length, 'application/json; charset=utf-8'), bytes, '/sync-snapshot.json');
      } else if (plan.kind === 'converge') {
        // A peer that merged the union is asking us to pull it back. Ack right away, then run the
        // convergence pull off the socket so this device also lands on the union.
        const merger = parseConvergeParams(raw);
        const ok = merger != null && !!opts.onConverge;
        const okBody = utf8ToBytes(ok ? '{"ok":true}' : '{"ok":false}');
        send(buildHttpResponseHead(ok ? 200 : 400, okBody.length, 'application/json; charset=utf-8'), okBody, '/sync-converge');
        if (merger && opts.onConverge) opts.onConverge(merger);
      } else {
        send(buildHttpResponseHead(plan.status, 0), null, `${method} ${path}`);
      }
    });
    socket.on('close', () => {
      console.log(`[sync] phone LAN socket closed for ${remote}`);
    });
    socket.on('error', (err: unknown) => {
      console.warn(`[sync] phone LAN socket error for ${remote}: ${describe(err)}`);
      try {
        socket.destroy();
      } catch {
        // socket already gone
      }
    });
  });

  const port: number = await new Promise((resolve, reject) => {
    server.on('error', reject);
    // 0.0.0.0 so peers on the LAN (not just localhost) can reach us; port 0 lets the OS pick a free one.
    server.listen({ port: opts.port ?? 0, host: '0.0.0.0' }, () => {
      const addr = server.address();
      resolve(addr && typeof addr === 'object' && addr.port ? addr.port : (opts.port ?? 0));
    });
  });

  return {
    host,
    port,
    token,
    deepLink: host ? buildDeepLink({ host, port, token }) : null,
    stop: () => {
      try {
        server.close();
      } catch {
        // server already closed
      }
    },
  };
}
