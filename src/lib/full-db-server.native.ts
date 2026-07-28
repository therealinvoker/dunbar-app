import * as Network from 'expo-network';
import TcpSocket from 'react-native-tcp-socket';

import {
  buildFullDbDeepLink,
  buildHttpResponseHead,
  buildSyncDevicesDeepLink,
  byteLengthUtf8,
  type ConvergeCoords,
  generateToken,
  parseConvergeParams,
  planLanResponse,
} from './full-db-wire';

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
    let raw = '';
    // `data` is a Buffer-like chunk at runtime; String() decodes the (ASCII) request headers without
    // needing Node's Buffer type in the RN tsconfig.
    socket.on('data', (data: string | Uint8Array) => {
      raw += typeof data === 'string' ? data : String(data);
      // Wait for the full header block before deciding.
      if (!raw.includes('\r\n\r\n') && !raw.includes('\n\n')) return;
      const plan = planLanResponse(raw, token);
      if (plan.kind === 'fulldb') {
        // Read the DB bytes LIVE per request (a fresh consistent snapshot), never a value frozen at
        // server start — so a peer converging AFTER this device merged pulls the post-merge union.
        let body: Uint8Array;
        try {
          body = opts.getBytes();
        } catch {
          socket.write(buildHttpResponseHead(500, 0));
          socket.destroy();
          return;
        }
        socket.write(buildHttpResponseHead(200, body.length));
        socket.write(body);
      } else if (plan.kind === 'suppressed') {
        const json = opts.getSuppressedJson ? opts.getSuppressedJson() : '{"v":1,"suppressed":[]}';
        // Byte length (UTF-8) may exceed String length, but the list is ASCII-ish (keys are
        // normalized) and small; use the string length as the Content-Length for this spike wire.
        socket.write(buildHttpResponseHead(200, json.length, 'application/json; charset=utf-8'));
        socket.write(json);
      } else if (plan.kind === 'snapshot') {
        const json = opts.getSnapshotJson ? opts.getSnapshotJson() : '{"v":1,"people":[]}';
        // Names/notes can carry multi-byte UTF-8, so send the true BYTE length (not String length),
        // otherwise the peer truncates a snapshot whose characters exceed its code-unit count.
        const byteLen = byteLengthUtf8(json);
        socket.write(buildHttpResponseHead(200, byteLen, 'application/json; charset=utf-8'));
        socket.write(json);
      } else if (plan.kind === 'converge') {
        // A peer that merged the union is asking us to pull it back. Ack 200 right away, then run the
        // convergence pull off the socket so this device also lands on the union.
        const merger = parseConvergeParams(raw);
        const ok = merger != null && !!opts.onConverge;
        const okBody = ok ? '{"ok":true}' : '{"ok":false}';
        socket.write(buildHttpResponseHead(ok ? 200 : 400, byteLengthUtf8(okBody), 'application/json; charset=utf-8'));
        socket.write(okBody);
        if (merger && opts.onConverge) opts.onConverge(merger);
      } else {
        socket.write(buildHttpResponseHead(plan.status, 0));
      }
      socket.destroy();
    });
    socket.on('error', () => {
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
