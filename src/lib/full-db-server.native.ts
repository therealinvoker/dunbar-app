import * as Network from 'expo-network';
import TcpSocket from 'react-native-tcp-socket';

import {
  buildFullDbDeepLink,
  buildHttpResponseHead,
  generateToken,
  planFullDbResponse,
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
 * Start a single-use LAN server that serves `getBytes()` at `GET /db.sqlite?token=…`. The socket
 * accumulates the request until the header terminator, decides the status via the tested
 * {@link planFullDbResponse}, writes the response, and closes. Resolves once listening with the
 * host/port/token and the `dunbar://…&mode=fulldb` deep link to encode into a QR.
 */
export async function startFullDbServer(opts: {
  getBytes: () => Uint8Array;
  host?: string | null;
  port?: number;
  token?: string;
}): Promise<FullDbServerHandle> {
  const token = opts.token ?? generateToken();
  const host = opts.host ?? (await resolveLanHost());
  const body = opts.getBytes();

  const server = TcpSocket.createServer((socket) => {
    let raw = '';
    // `data` is a Buffer-like chunk at runtime; String() decodes the (ASCII) request headers without
    // needing Node's Buffer type in the RN tsconfig.
    socket.on('data', (data: string | Uint8Array) => {
      raw += typeof data === 'string' ? data : String(data);
      // Wait for the full header block before deciding.
      if (!raw.includes('\r\n\r\n') && !raw.includes('\n\n')) return;
      const plan = planFullDbResponse(raw, token);
      if (plan.serveBytes) {
        socket.write(buildHttpResponseHead(200, body.length));
        socket.write(body);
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
    deepLink: host ? buildFullDbDeepLink({ host, port, token }) : null,
    stop: () => {
      try {
        server.close();
      } catch {
        // server already closed
      }
    },
  };
}
