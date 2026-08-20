import * as Network from 'expo-network';
import TcpSocket from 'react-native-tcp-socket';

import { clientIdentityValue } from './client-identity';
import { syncDebugValue } from './sync-debug-header';
import {
  buildFullDbDeepLink,
  buildHttpResponseHead,
  buildPushRequestHead,
  buildSyncDevicesDeepLink,
  type ConvergeCoords,
  generateToken,
  parseConvergeContributionsBody,
  parseConvergeParams,
  parseHttpRequestBody,
  parseHttpResponseBody,
  parseHttpStatusLine,
  parsePushAck,
  planLanResponse,
  type PushAckContributionRow,
  SYNC_CONVERGE_CONTRIB_PATH,
  utf8ToBytes,
} from './full-db-wire';

/**
 * Body slice size. What makes a multi-MB body transmit IN FULL is the CONTRACT, not this number:
 * advance to the next slice only when the previous write's completion callback fires, and close only
 * after the final one. Writing the whole buffer at once and closing immediately truncated it at the
 * OS send-buffer boundary (~128KB) — the peer got HTTP 200 + Content-Length but a partial body and
 * hung forever waiting for the rest. On this path a truncated push is DATA LOSS, because the desktop
 * applies what it receives wholesale (`hydrateFromBytes`) and anything missing is deleted there.
 *
 * That callback is size-independent, which is why the slice may safely grow: on iOS
 * `GCDAsyncSocket writeData:withTimeout:-1` fires `didWriteDataWithTag:` only once the WHOLE slice has
 * reached the kernel, however many writability waits that takes, and on Android the blocking
 * `OutputStream.write(byte[])` on the write executor returns only after the same. A slow or congested
 * socket just makes the callback take longer; it never fires on a partial slice, and neither platform
 * caps a single write.
 *
 * Sized at 768KB rather than 64KB because this path is latency-bound per slice, not bandwidth-bound: a
 * 20.6MB push took 13.3s — 315 round trips at ~42ms each — while the JS cost of a slice (`Buffer.from`
 * plus the base64 encode `react-native-tcp-socket` performs before every bridge call) measures flat at
 * ~175MB/s whatever the slice size, i.e. ~120ms for the whole 20.6MB however it is cut up. The
 * per-slice bridge round trip dominates, so the fix is fewer, larger slices. 768KB is the knee: it
 * removes 91% of the round trips (316 → 27) and is the largest slice whose base64 expansion — the
 * string that actually crosses the bridge, 4/3 the byte length — still fits within 1MB. Larger slices
 * buy progressively less while doubling both the transient allocation and the contiguous JS-thread
 * block each slice costs.
 */
const WRITE_CHUNK_BYTES = 768 * 1024;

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
  /**
   * PULL-BASED converge RETURN-LEG: fired when the desktop — having pulled + hydrated our `/db.sqlite`
   * via `/sync-converge` — POSTs its merged `shared_circle_contributions` rows back to
   * `POST /sync-converge-contributions` on this SAME server instance. Apply them with the same
   * row-level LWW union the `/sync-push` ack uses (see `applyIncomingSharedContributions`). Absent ⇒
   * the route 404s; the desktop's post then just fails (best-effort — it never undoes the desktop's
   * own already-applied converge).
   */
  onContributions?: (rows: PushAckContributionRow[]) => void;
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
      // Wait for the full header block — AND, for a request carrying a body (Content-Length), the full
      // body too — before deciding. A plain GET has no body, so this resolves as soon as the header
      // terminator is seen, exactly as before this POST route existed.
      const parsedReq = parseHttpRequestBody(raw);
      if (!parsedReq) return;
      handled = true;
      const { method, path, query, body } = parsedReq;
      if (method === 'POST' && path === SYNC_CONVERGE_CONTRIB_PATH) {
        const tokenOk = !!token && query.get('token') === token;
        console.log(
          `[sync] phone LAN <- POST ${path} from ${remote} · tokenOk=${tokenOk} · handler=${opts.onContributions ? 'yes' : 'NO'}`,
        );
        if (!tokenOk || !opts.onContributions) {
          const errBody = utf8ToBytes('{"ok":false}');
          send(
            buildHttpResponseHead(tokenOk ? 404 : 403, errBody.length, 'application/json; charset=utf-8'),
            errBody,
            path,
          );
          return;
        }
        const rows = parseConvergeContributionsBody(body);
        try {
          opts.onContributions(rows);
        } catch (err) {
          console.warn(`[sync] onContributions handler threw for ${remote}: ${describe(err)}`);
        }
        console.log(`[sync] phone LAN <- POST ${path} applied ${rows.length} contribution row(s) from ${remote}`);
        const okBody = utf8ToBytes('{"ok":true}');
        send(buildHttpResponseHead(200, okBody.length, 'application/json; charset=utf-8'), okBody, path);
        return;
      }
      const plan = planLanResponse(raw, token);
      console.log(`[sync] phone LAN <- ${method} ${path} from ${remote} · plan=${plan.kind} status=${plan.status}`);
      if (plan.kind === 'fulldb') {
        // Read the DB bytes LIVE per request (a fresh consistent snapshot), never a value frozen at
        // server start — so a peer converging AFTER this device merged pulls the post-merge union.
        let dbBytes: Uint8Array;
        const t0 = Date.now();
        try {
          dbBytes = opts.getBytes();
        } catch (err) {
          console.warn(`[sync] phone LAN /db.sqlite getBytes FAILED for ${remote}: ${describe(err)}`);
          send(buildHttpResponseHead(500, 0), null, '/db.sqlite');
          return;
        }
        console.log(`[sync] phone LAN /db.sqlite getBytes produced ${dbBytes.length} bytes in ${Date.now() - t0}ms`);
        send(buildHttpResponseHead(200, dbBytes.length), dbBytes, '/db.sqlite');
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

/**
 * Outcome of a full-DB PUSH: the peer's HTTP status, plus any pooled `shared_circle_contributions`
 * rows the peer's ack carried back (the DURABLE return leg — see `parsePushAck`). `contributions` is
 * always an array (empty when the peer reported none or predates this ack shape). `code` on a
 * rejection distinguishes fallbackable failures.
 */
export type PushResult = { status: number; contributions: PushAckContributionRow[] };

/** Error thrown by {@link pushFullDb}, tagged so the caller can tell "peer too old" from a real failure. */
export type PushError = Error & {
  /** `EUNSUPPORTED` (peer 404 — no push route → fall back to pull), `EHTTP` (other non-2xx), else socket code. */
  code?: string;
  status?: number;
};

/**
 * Phase 2 — full-DB sync, NATIVE OUTBOUND PUSH (phone → desktop). The DURABLE converge return-leg: the
 * phone opens an OUTBOUND connection to the desktop and `POST`s its whole (already-merged) DB to
 * `/sync-push`, so the transfer completes INSIDE the active call-home — before iOS can suspend the app —
 * instead of relying on the desktop reaching back into the phone's ephemeral server (the leg that goes
 * dark when the app backgrounds). Reuses the SAME token + the SAME backpressure-gated chunked writer as
 * the inbound server so a multi-MB body transmits in full without outrunning the OS send buffer.
 *
 * Resolves with the peer's 2xx status once the desktop has hydrated. Rejects (never hangs) on a socket
 * error, a non-2xx status, or the overall timeout; a 404 is tagged `code:'EUNSUPPORTED'` so an older
 * desktop without the route triggers a clean fallback to the legacy pull rather than a hard failure.
 *
 * NOT OTA-SAFE to introduce the dependency, but `react-native-tcp-socket` is ALREADY linked (the inbound
 * server uses it), so calling its CLIENT API here is pure JS and ships in an OTA.
 */
export async function pushFullDb(opts: {
  host: string;
  port: number | string;
  token: string;
  bytes: Uint8Array;
  /** Overall deadline for connect + upload + the peer's hydrate response. Generous for a multi-MB LAN push. */
  timeoutMs?: number;
}): Promise<PushResult> {
  const host = opts.host;
  const port = typeof opts.port === 'number' ? opts.port : Number(opts.port);
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const total = opts.bytes.length;
  const head = buildPushRequestHead({
    host,
    port,
    token: opts.token,
    contentLength: total,
    client: clientIdentityValue(),
    // Debug-gated and empty in a normal build, so the head is byte-identical to today unless the
    // `DUNBAR_DEBUG` flag was compiled in.
    syncDebug: syncDebugValue(),
  });

  return new Promise<PushResult>((resolve, reject) => {
    let settled = false;
    let responseRaw = '';
    let timer: ReturnType<typeof setTimeout> | null = null;
    const startedAt = Date.now();

    const cleanup = (socket: { destroy?: () => void }) => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      try {
        socket.destroy?.();
      } catch {
        // already gone
      }
    };
    const fail = (socket: { destroy?: () => void }, err: PushError) => {
      if (settled) return;
      settled = true;
      cleanup(socket);
      reject(err);
    };
    const succeed = (socket: { destroy?: () => void }, status: number, body: string) => {
      if (settled) return;
      settled = true;
      cleanup(socket);
      // DURABLE RETURN LEG: parse the desktop's post-merge `shared_circle_contributions` rows out of
      // the ack body (see `parsePushAck`) — this is what lets the desktop's larger merged set (rows
      // from other contributors this device never pushed) reach the phone. An older desktop's bare
      // `{"ok":true}` (or a parse hiccup) degrades to an empty array, never throwing.
      const { contributions } = parsePushAck(body);
      console.log(
        `[sync] phone -> /sync-push ${total} bytes to ${host}:${port} → ${status} in ${Date.now() - startedAt}ms` +
          (contributions.length > 0 ? ` · received ${contributions.length} contribution row(s) back` : ''),
      );
      resolve({ status, contributions });
    };

    const socket = TcpSocket.createConnection({ host, port }, () => {
      // Connected — write the head, then stream the body in WRITE_CHUNK_BYTES slices, advancing only on
      // each write's completion callback (backpressure) so a multi-MB push never outruns the send buffer.
      let offset = 0;
      const pump = (err?: Error): void => {
        if (settled) return;
        if (err) {
          fail(socket, err as PushError);
          return;
        }
        if (offset >= total) return; // body fully written — await the peer's response
        const next = Math.min(offset + WRITE_CHUNK_BYTES, total);
        const chunk = opts.bytes.subarray(offset, next);
        offset = next;
        socket.write(chunk, undefined, pump);
      };
      socket.write(head, undefined, (err?: Error) => {
        if (err) {
          fail(socket, err as PushError);
          return;
        }
        pump();
      });
    });

    timer = setTimeout(() => {
      const err: PushError = new Error(`push timed out after ${timeoutMs}ms`);
      err.code = 'ETIMEDOUT';
      fail(socket, err);
    }, timeoutMs);

    socket.on('data', (data: string | Uint8Array) => {
      responseRaw += typeof data === 'string' ? data : String(data);
      // Gate on the FULL body (byte-accurate via Content-Length), not just the status-line: the ack
      // may now carry a JSON array of contribution rows, so resolving on the first visible status-line
      // (the pre-existing behaviour) would hand `succeed` a truncated body on a multi-chunk response.
      const parsed = parseHttpResponseBody(responseRaw);
      if (!parsed) return; // headers or body not fully arrived yet — wait for the next chunk
      const { status, body } = parsed;
      if (status >= 200 && status < 300) {
        succeed(socket, status, body);
      } else {
        const err: PushError = new Error(`push rejected: HTTP ${status}`);
        // 404 ⇒ the peer predates the push route → fall back to the pull; any other non-2xx is a real failure.
        err.code = status === 404 ? 'EUNSUPPORTED' : 'EHTTP';
        err.status = status;
        console.warn(`[sync] phone -> /sync-push rejected by ${host}:${port} → HTTP ${status}`);
        fail(socket, err);
      }
    });
    socket.on('error', (err: unknown) => {
      fail(socket, err instanceof Error ? (err as PushError) : new Error(describe(err)));
    });
    socket.on('close', () => {
      if (settled) return;
      // Fallback for a response whose body never satisfied parseHttpResponseBody's Content-Length gate
      // (e.g. a bare error status with no length header) — use whatever's parseable, body best-effort.
      const parsed = parseHttpResponseBody(responseRaw);
      const status = parsed ? parsed.status : parseHttpStatusLine(responseRaw);
      if (status != null && status >= 200 && status < 300) succeed(socket, status, parsed ? parsed.body : '');
      else fail(socket, new Error('push connection closed before a response'));
    });
  });
}
