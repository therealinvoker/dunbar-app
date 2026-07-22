/**
 * Phase 2 — full-DB sync WIRE helpers (pure, dependency-free).
 *
 * This module holds the request/response + encoding logic shared by BOTH the OTA-safe pieces in
 * `db-handoff.ts` and the native LAN server in `full-db-server.native.ts`. Keeping it free of any
 * native module (`react-native-tcp-socket`, `expo-network`) or `expo-file-system` import means it is
 * fully web-safe and directly unit-testable, and it breaks the import cycle between the handoff module
 * and the platform-resolved server module.
 */

/** Distinct full-DB endpoint the phone server exposes (kept in sync with dunbar-desktop's dbSync). */
export const FULL_DB_PATH = '/db.sqlite';

/** The 16-byte magic header every SQLite database file begins with ("SQLite format 3\0"). */
const SQLITE_MAGIC = 'SQLite format 3\u0000';

/** True when `bytes` begins with the SQLite file magic — a cheap guard against serving/installing junk. */
export function looksLikeSqlite(bytes: Uint8Array): boolean {
  if (bytes.length < SQLITE_MAGIC.length) return false;
  for (let i = 0; i < SQLITE_MAGIC.length; i += 1) {
    if (bytes[i] !== SQLITE_MAGIC.charCodeAt(i)) return false;
  }
  return true;
}

/** Build the LAN URL the desktop/phone fetches the full DB from. */
export function buildFullDbUrl(params: { host: string; port: number | string; token: string }): string {
  const { host, port, token } = params;
  return `http://${host}:${port}${FULL_DB_PATH}?token=${encodeURIComponent(token)}`;
}

/**
 * Build the QR/deep-link the phone shows for a full-DB handoff. Reuses the existing
 * `dunbar://import?host&port&token` contract and adds `mode=fulldb` so the peer knows to pull the
 * whole database from `/db.sqlite` instead of importing a message CSV.
 */
export function buildFullDbDeepLink(params: { host: string; port: number | string; token: string }): string {
  const { host, port, token } = params;
  const q = new URLSearchParams({ host, port: String(port), token, mode: 'fulldb' });
  return `dunbar://import?${q.toString()}`;
}

/** Parse the method, path, and query from a raw HTTP request's request-line (first line). */
export function parseRequestTarget(raw: string): {
  method: string;
  path: string;
  query: URLSearchParams;
} {
  const firstLine = raw.split(/\r?\n/, 1)[0] ?? '';
  const [rawMethod = '', target = ''] = firstLine.split(' ');
  const qIndex = target.indexOf('?');
  const path = qIndex === -1 ? target : target.slice(0, qIndex);
  const query = new URLSearchParams(qIndex === -1 ? '' : target.slice(qIndex + 1));
  return { method: rawMethod.toUpperCase(), path, query };
}

/** HTTP status the phone server should return for a raw request, given the expected one-time token. */
export function planFullDbResponse(raw: string, token: string): { status: number; serveBytes: boolean } {
  const { method, path, query } = parseRequestTarget(raw);
  if (method !== 'GET') return { status: 405, serveBytes: false };
  if (path !== FULL_DB_PATH) return { status: 404, serveBytes: false };
  if (!token || query.get('token') !== token) return { status: 403, serveBytes: false };
  return { status: 200, serveBytes: true };
}

const REASONS: Record<number, string> = {
  200: 'OK',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  500: 'Internal Server Error',
};

/** Build a minimal HTTP/1.1 response head (headers + blank line), ready to write before the body. */
export function buildHttpResponseHead(status: number, contentLength: number): string {
  const reason = REASONS[status] ?? 'Error';
  const contentType = status === 200 ? 'application/octet-stream' : 'text/plain; charset=utf-8';
  return [
    `HTTP/1.1 ${status} ${reason}`,
    `Content-Type: ${contentType}`,
    `Content-Length: ${contentLength}`,
    'Connection: close',
    '',
    '',
  ].join('\r\n');
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Decode standard base64 to bytes WITHOUT relying on `atob`/`Buffer` (neither is guaranteed under
 * Hermes). Used to turn the snapshot's base64 (from expo-file-system `base64Sync`) into the raw bytes
 * the LAN server writes.
 */
export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const len = Math.floor((clean.length * 3) / 4);
  const out = new Uint8Array(len);
  let outIndex = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64_CHARS.indexOf(clean[i]);
    const c1 = B64_CHARS.indexOf(clean[i + 1]);
    const c2 = B64_CHARS.indexOf(clean[i + 2]);
    const c3 = B64_CHARS.indexOf(clean[i + 3]);
    const triple = (c0 << 18) | (c1 << 12) | ((c2 & 63) << 6) | (c3 & 63);
    if (outIndex < len) out[outIndex++] = (triple >> 16) & 0xff;
    if (c2 !== -1 && outIndex < len) out[outIndex++] = (triple >> 8) & 0xff;
    if (c3 !== -1 && outIndex < len) out[outIndex++] = triple & 0xff;
  }
  return out;
}

/** A URL-safe-ish random hex token for the one-time LAN handshake (spike-grade; not for auth secrets). */
export function generateToken(bytes = 16): string {
  const buf = new Uint8Array(bytes);
  const g = globalThis as unknown as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } };
  if (g.crypto && typeof g.crypto.getRandomValues === 'function') {
    g.crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < bytes; i += 1) buf[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}
