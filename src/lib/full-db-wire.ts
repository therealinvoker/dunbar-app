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

/**
 * The UNIVERSAL-LINK base for the QR/deep-link a device shows for a handoff (pairing/sync + full-DB).
 *
 * We emit an `https://thedunbar.app/import?…` universal link rather than the old `dunbar://import?…`
 * custom scheme so a scan with the phone's Camera degrades gracefully: iOS opens the Dunbar app
 * DIRECTLY when it's installed (via the site's AASA, see dunbar-website), or falls back to Safari →
 * the `/import` landing page → the App Store when it isn't — instead of the dead-end "no app can open
 * this link" error the custom scheme produced. The query params (host/port/token/mode/hosts) are
 * IDENTICAL to the old form, and {@link parseImportUniversalLink} + the app's `/import` route still
 * accept the legacy `dunbar://import?…` link for older desktops/phones. Kept byte-for-byte in sync
 * with dunbar-desktop's `lib/dbServe.js` (`IMPORT_UNIVERSAL_LINK`).
 */
export const IMPORT_UNIVERSAL_LINK = 'https://thedunbar.app/import';

/**
 * Small, dedicated endpoint the phone server exposes ALONGSIDE `/db.sqlite`, serving ONLY the
 * `suppressed_identities` list as JSON (kept in sync with dunbar-desktop's dbSync). Lets the desktop
 * pull the phone's "permanently deleted" list WITHOUT mirroring the whole database, so desktop
 * imports/display honour the same hidden contacts. Guarded by the SAME one-time token as `/db.sqlite`.
 */
export const SUPPRESSED_PATH = '/suppressed.json';

/**
 * Endpoint the device serves for the non-destructive "Sync devices" union. Returns the WHOLE database
 * as a JSON {@link https://…|snapshot} ({people, suppressed, touchpoints, circles, settings}) rather
 * than raw SQLite bytes, so the peer can read it into row arrays and run the pure union merge without
 * a second SQLite engine (works identically on the phone and inside the desktop app view). Guarded by
 * the SAME one-time token as the other endpoints. Kept in sync with dunbar-desktop's dbSync.
 */
export const SYNC_SNAPSHOT_PATH = '/sync-snapshot.json';

/**
 * UNCHANGED-SYNC PROBE the DESKTOP serves alongside {@link SYNC_SNAPSHOT_PATH}: a tiny metadata endpoint
 * answering "what is the digest of the snapshot you would serve right now?".
 *
 * The phone calls home on every foreground and, when nothing moved on either side, already throws the
 * whole ~23.9MB body away after digesting it (see {@link snapshotDigest} and `computeDeviceSyncCached`).
 * Learning the digest FIRST — from a ~90-byte response — lets it skip the transfer entirely.
 *
 * Body shape: `{ dv: number, v: number, digest: string | null }` (see {@link parseSnapshotDigest}), where
 * a null digest means "I'd have to serialize the whole snapshot to answer, so don't wait on me" — the
 * peer then does the ordinary full fetch. Guarded by the SAME one-time token as the other endpoints. A
 * desktop predating the route answers 404, which the probe treats identically to a null digest. Kept in
 * sync with dunbar-desktop's `lib/dbServe.js`.
 */
export const SYNC_DIGEST_PATH = '/sync-digest.json';

/**
 * Version of the DIGEST ALGORITHM in {@link snapshotDigest} — distinct from {@link SYNC_SNAPSHOT_VERSION},
 * which versions the snapshot ENVELOPE. Every served digest carries it as `dv`, and this device only
 * trusts a digest whose `dv` matches, so two peers running different hash algorithms can never compare
 * their outputs. Bump it if {@link snapshotDigest} ever changes. Kept in lockstep with dunbar-desktop's
 * `lib/snapshotDigest.js`.
 */
export const SNAPSHOT_DIGEST_VERSION = 1;

/**
 * Convergence trigger for the CLOSED-LOOP "Sync devices" handshake. After the device that PULLED
 * computes + applies the union (the "merger"), it starts serving the union and calls this endpoint on
 * the PASSIVE peer's LAN server, passing back the merger's own coords (`host`/`port`/`ctoken`). The
 * peer then pulls the merger's full DB and adopts the union wholesale (non-destructive — the union is a
 * superset of the peer's data), so BOTH devices end at the union after one handshake. Guarded by the
 * peer's SAME one-time token (which the merger already knows from the link/QR it consumed).
 */
export const SYNC_CONVERGE_PATH = '/sync-converge';

/**
 * Durable converge RETURN-LEG: instead of the merger asking the peer to pull its union back (a fragile
 * INBOUND connection into an app iOS may have suspended), the merger PUSHES its whole DB to the peer
 * with `POST /sync-push?token=…` — an OUTBOUND transfer that completes inside the active call-home,
 * before the OS can suspend the app. The peer hydrates the pushed bytes exactly as it would a pulled
 * converge. Guarded by the peer's SAME one-time token. An older peer without this route answers 404, so
 * the caller cleanly falls back to the {@link SYNC_CONVERGE_PATH} pull. Kept in sync with
 * dunbar-desktop's `lib/dbServe.js`.
 */
export const SYNC_PUSH_PATH = '/sync-push';

/**
 * Return-leg for the PULL-BASED converge (as opposed to {@link SYNC_PUSH_PATH}, which is the phone's
 * OWN outbound push). When the DESKTOP is the one that PULLED the phone's full DB (`GET /db.sqlite`,
 * triggered by a `/sync-converge` hit) and hydrated it, `shared_circle_contributions` gets a proper
 * row-level LWW merge on the desktop's SQLite side — but that merged, larger set has no way back down
 * to the phone (the pull is a one-way GET; the phone never sees the desktop's result). The desktop
 * closes this gap by POSTing the merged rows back to the SAME phone LAN server it just pulled from:
 * `POST /sync-converge-contributions?token=…` with a `{ contributions: [...] }` JSON body. The phone
 * applies them with the SAME row-level LWW upsert the `/sync-push` ack uses (see
 * `applyIncomingSharedContributions` in `db-handoff.ts`). Guarded by the SAME one-time token as the
 * other endpoints. Kept in sync with dunbar-desktop's `lib/dbSync.js`.
 */
export const SYNC_CONVERGE_CONTRIB_PATH = '/sync-converge-contributions';

/**
 * DNS-SD service type the DESKTOP advertises (and the phone browses for) over mDNS/Bonjour, so the
 * phone can discover the Mac's REAL reachable LAN address + port at connect time — the fallback when
 * the QR/deep-link's baked-in host is a stale/unroutable IP (VPN/Docker/`utun`). Kept byte-for-byte in
 * sync with dunbar-desktop's `lib/mdnsAdvertise.js` (`_dunbarsync._tcp`) and app.json's
 * `NSBonjourServices`.
 */
export const SYNC_MDNS_SERVICE_TYPE = 'dunbarsync';
export const SYNC_MDNS_PROTOCOL = 'tcp';
export const SYNC_MDNS_FULLTYPE = `_${SYNC_MDNS_SERVICE_TYPE}._${SYNC_MDNS_PROTOCOL}`;

/** A resolved mDNS service as surfaced by react-native-zeroconf's `resolved` event (relevant fields). */
export type DiscoveredService = {
  host?: string;
  port?: number | string;
  addresses?: string[];
  txt?: Record<string, unknown> | null;
};

/**
 * True for a routable dotted-quad IPv4 the phone can actually open an `http://host:port` socket to.
 * Rejects anything that would build a MALFORMED or unreachable URL: non-dotted-quad (IPv6 literals,
 * `.local` mDNS names), out-of-range octets, loopback (`127/8`), link-local (`169.254/16`), and
 * `0.0.0.0`. Used to vet both the QR `hosts` candidates and mDNS-resolved addresses before we fetch.
 */
export function isRoutableIPv4(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parts = value.trim().split('.');
  if (parts.length !== 4) return false;
  const octets = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (octets.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = octets;
  if (a === 0) return false; // 0.0.0.0/8 — "this host", never a peer
  if (a === 127) return false; // loopback
  if (a === 169 && b === 254) return false; // link-local
  return true;
}

/**
 * Parse the QR/deep-link `hosts=ip1,ip2,ip3` list into a de-duplicated array of routable IPv4s (order
 * preserved, best-first as the desktop ordered them). Non-routable/garbage entries are dropped so we
 * never try to fetch from an IPv6/`.local`/loopback value. Absent/empty input yields `[]` (back-compat
 * with old desktops that only emit `host=`).
 */
export function parseHostsParam(raw: string | string[] | undefined | null): string[] {
  const joined = Array.isArray(raw) ? raw.join(',') : typeof raw === 'string' ? raw : '';
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of joined.split(',')) {
    const host = part.trim();
    if (!isRoutableIPv4(host) || seen.has(host)) continue;
    seen.add(host);
    out.push(host);
  }
  return out;
}

/**
 * Pick the best routable host from a resolved mDNS service: a dotted-quad IPv4 from `addresses` (what
 * the phone can actually connect to), else the service `host` ONLY if it is itself a routable IPv4.
 * Deliberately skips IPv6 literals and `.local` names — those would build a malformed/unreliable
 * `http://host:port` URL — so a service with no usable IPv4 yields null and is ignored.
 */
export function pickServiceAddress(service: DiscoveredService): string | null {
  const addresses = Array.isArray(service.addresses) ? service.addresses : [];
  const ipv4 = addresses.find((a) => isRoutableIPv4(a));
  if (ipv4) return ipv4;
  if (isRoutableIPv4(service.host)) return service.host;
  return null;
}

/** True when a resolved service's TXT record carries the one-time session token we're looking for. */
export function serviceTokenMatches(service: DiscoveredService, token: string): boolean {
  const txt = service.txt;
  if (!txt || typeof txt !== 'object') return false;
  const advertised = (txt as { token?: unknown }).token;
  return typeof advertised === 'string' && advertised.length > 0 && advertised === token;
}

/**
 * From resolved mDNS services, pick the reachable `{ host, port }` whose TXT token matches THIS
 * session's one-time token. Requiring the token match means the phone never connects to a stale or
 * foreign advertisement. Returns null when no service matches or none has a usable address/port.
 */
export function pickSyncService(
  services: DiscoveredService[],
  token: string,
): { host: string; port: number } | null {
  for (const service of services) {
    if (!serviceTokenMatches(service, token)) continue;
    const host = pickServiceAddress(service);
    const port = typeof service.port === 'number' ? service.port : Number(service.port);
    if (host && Number.isFinite(port) && port > 0) return { host, port };
  }
  return null;
}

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
 * `…/import?host&port&token` contract and adds `mode=fulldb` so the peer knows to pull the whole
 * database from `/db.sqlite` instead of importing a message CSV. Emitted as the
 * {@link IMPORT_UNIVERSAL_LINK} universal link so a no-app scan degrades gracefully (see that
 * constant); the query is unchanged, so an older peer parsing the legacy `dunbar://import?…` form
 * still works via {@link parseImportUniversalLink}.
 */
export function buildFullDbDeepLink(params: { host: string; port: number | string; token: string }): string {
  const { host, port, token } = params;
  const q = new URLSearchParams({ host, port: String(port), token, mode: 'fulldb' });
  return `${IMPORT_UNIVERSAL_LINK}?${q.toString()}`;
}

/**
 * Build the QR/deep-link for the non-destructive "Sync devices" union. Same `…/import?…` contract
 * with `mode=syncdevices`, so the peer's `/import` route pulls the JSON snapshot from
 * {@link SYNC_SNAPSHOT_PATH} and runs the union merge instead of a destructive full-DB overwrite.
 * Emitted as the {@link IMPORT_UNIVERSAL_LINK} universal link (see that constant) so scanning with
 * the Camera opens the app when installed or the App Store fallback when not.
 */
export function buildSyncDevicesDeepLink(params: {
  host: string;
  port: number | string;
  token: string;
  hosts?: string[];
}): string {
  const { host, port, token, hosts } = params;
  const q = new URLSearchParams({ host, port: String(port), token, mode: 'syncdevices' });
  if (Array.isArray(hosts) && hosts.length > 0) q.set('hosts', hosts.join(','));
  return `${IMPORT_UNIVERSAL_LINK}?${q.toString()}`;
}

/**
 * PURE: normalise an incoming `/import` deep-link / universal link into the bare in-app path
 * (`/import?<query>`) Expo Router matches, or `null` when the path is NOT an import link.
 *
 * Accepts every shape the pairing/sync + full-DB QR can arrive as, so both the new and legacy forms
 * route IDENTICALLY through the `/import` screen (which reads host/port/token/mode/hosts from the
 * query):
 *  - universal link:  `https://thedunbar.app/import?host=…&port=…&token=…&mode=syncdevices`
 *  - custom scheme:   `dunbar://import?…`, `dunbarapp://import?…`  (BACKWARD COMPAT — older desktops)
 *  - bare in-app:     `/import?…`
 *
 * The query string is preserved verbatim (params unchanged); only the scheme + host are stripped. A
 * path whose final segment isn't `import` (and any deeper path) returns `null`, so `+native-intent`
 * can route a real import link without mis-catching unrelated deep links. Mirrors the precedent set by
 * `parseFriendUpdateToken` / `parseCircleInviteToken`.
 */
export function parseImportUniversalLink(path: string): string | null {
  if (typeof path !== 'string' || !path) return null;
  const withoutScheme = path.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
  const [beforeHash] = withoutScheme.split('#');
  const qIndex = beforeHash.indexOf('?');
  const pathPart = qIndex === -1 ? beforeHash : beforeHash.slice(0, qIndex);
  const queryPart = qIndex === -1 ? '' : beforeHash.slice(qIndex + 1);
  const segments = pathPart.split('/').filter(Boolean);
  // Real import links are either `[import]` (custom-scheme / bare) or `[host, import]` (universal),
  // so require `import` to be the last segment of an at-most-two-segment path — this rejects unrelated
  // links (e.g. `.../friend-update/import`) that merely happen to end in the word.
  if (segments.length === 0 || segments.length > 2) return null;
  if (segments[segments.length - 1] !== 'import') return null;
  return queryPart ? `/import?${queryPart}` : '/import';
}

/** Build the LAN URL a peer fetches the JSON sync snapshot from. */
export function buildSyncSnapshotUrl(params: { host: string; port: number | string; token: string }): string {
  const { host, port, token } = params;
  return `http://${host}:${port}${SYNC_SNAPSHOT_PATH}?token=${encodeURIComponent(token)}`;
}

/** Build the LAN URL the phone probes for the peer's snapshot digest (`/sync-digest.json`). */
export function buildSyncDigestUrl(params: { host: string; port: number | string; token: string }): string {
  const { host, port, token } = params;
  return `http://${host}:${port}${SYNC_DIGEST_PATH}?token=${encodeURIComponent(token)}`;
}

/**
 * Parse a `/sync-digest.json` body into a usable digest, or null when there ISN'T one to trust.
 *
 * DELIBERATELY paranoid, in one direction only: this value gates skipping a real sync, so every doubtful
 * input — malformed JSON, a non-object root, a digest that isn't a non-empty string, an explicit
 * `digest: null` ("I'd have to serialize to know"), or a `dv` from a peer running a DIFFERENT digest
 * algorithm than {@link SNAPSHOT_DIGEST_VERSION} — collapses to null. Null means "learned nothing", and
 * the caller then does the ordinary full fetch, i.e. exactly what it did before this endpoint existed.
 * The function can therefore only ever cost an unnecessary transfer, never a skipped update.
 *
 * `v` (the snapshot envelope version) is intentionally NOT required to match: a digest describes the exact
 * bytes the peer would serve, so it stays comparable across envelope versions. A peer that upgraded serves
 * a different body, which digests differently, so the comparison fails and we transfer — no gate needed.
 */
export function parseSnapshotDigest(text: string): string | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof json !== 'object' || json === null) return null;
  const { dv, digest } = json as { dv?: unknown; digest?: unknown };
  if (dv !== SNAPSHOT_DIGEST_VERSION) return null;
  if (typeof digest !== 'string' || digest === '') return null;
  return digest;
}

/** Build the LAN URL the merger POSTs its full DB to on the peer (`/sync-push`). */
export function buildPushUrl(params: { host: string; port: number | string; token: string }): string {
  const { host, port, token } = params;
  return `http://${host}:${port}${SYNC_PUSH_PATH}?token=${encodeURIComponent(String(token))}`;
}

/** Header name carrying this device's bundle identity — mirrors `client-identity.ts`'s constant. */
const CLIENT_IDENTITY_HEADER = 'X-Dunbar-Client';

/** Header name carrying the debug-gated sync diagnostic — mirrors `sync-debug-header.ts`'s constant. */
const SYNC_DEBUG_HEADER = 'X-Dunbar-Sync-Debug';

/**
 * Make one caller-supplied header value safe to concatenate onto the raw request head. Anything that
 * isn't a string collapses to `''` (omitted); CR/LF is removed rather than escaped, because this string
 * is written straight onto a socket and a newline would split the head into a second, bogus request.
 */
function headerValue(raw: string | null | undefined): string {
  return typeof raw === 'string' ? raw.replace(/[\r\n]/g, '').trim() : '';
}

/**
 * Build the HTTP/1.1 request head (request-line + headers + blank line) for the outbound full-DB PUSH,
 * ready to write on a raw socket before streaming the binary body. `Connection: close` so the peer's
 * response ends cleanly at EOF; the token rides the query string exactly as the GET routes expect.
 *
 * `client` carries the bundle identity the desktop logs (see `client-identity.ts`) and `syncDebug` the
 * debug-gated `userDataVersion` diagnostic (see `sync-debug-header.ts`). Both are PARAMETERS rather than
 * calls into those modules because this file is deliberately dependency-free (see the module header) —
 * the native push client supplies them. Both values are CRLF-stripped here as well as at the source:
 * this head is raw string concatenation onto a socket, so a newline slipping through would split the
 * request rather than merely produce an odd header. Each is omitted entirely when empty, so an
 * unidentified push looks the same to the desktop as one from an old bundle, and a push from a build
 * without the debug flag carries no diagnostic rather than an empty one.
 */
export function buildPushRequestHead(params: {
  host: string;
  port: number | string;
  token: string;
  contentLength: number;
  client?: string | null;
  syncDebug?: string | null;
}): string {
  const { host, port, token, contentLength, client, syncDebug } = params;
  const identity = headerValue(client);
  const debug = headerValue(syncDebug);
  return [
    `POST ${SYNC_PUSH_PATH}?token=${encodeURIComponent(String(token))} HTTP/1.1`,
    `Host: ${host}:${port}`,
    'Content-Type: application/octet-stream',
    `Content-Length: ${contentLength}`,
    ...(identity ? [`${CLIENT_IDENTITY_HEADER}: ${identity}`] : []),
    ...(debug ? [`${SYNC_DEBUG_HEADER}: ${debug}`] : []),
    'Connection: close',
    '',
    '',
  ].join('\r\n');
}

/**
 * Parse the numeric status code from a raw HTTP response's status-line (first line), e.g. `HTTP/1.1 200
 * OK` → 200. Returns null when the buffer doesn't yet contain a parseable status-line, so the push
 * client can wait for more bytes. Pure + dependency-free (mirrors {@link parseRequestTarget}).
 */
export function parseHttpStatusLine(raw: string): number | null {
  const firstLine = raw.split(/\r?\n/, 1)[0] ?? '';
  const match = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/.exec(firstLine);
  return match ? Number(match[1]) : null;
}

/**
 * Parse a (possibly still-arriving) raw HTTP response into its status + body, gated on a
 * case-insensitive `Content-Length` header measured in UTF-8 BYTES (via {@link byteLengthUtf8}, not
 * JS string length — a body with multi-byte characters, e.g. an accented contributor name, would
 * otherwise never satisfy a naive `.length` comparison). Returns null while the header block or that
 * many body bytes haven't fully arrived yet, so a chunked client (the push socket) can keep waiting
 * for the next `data` event instead of acting on a truncated body. When no `Content-Length` header is
 * present, resolves as soon as the status-line is visible (best-effort, mirrors the pre-existing
 * status-only behaviour for routes — e.g. a bare 403/404 — that omit an explicit length).
 */
export function parseHttpResponseBody(raw: string): { status: number; body: string } | null {
  const crlfEnd = raw.indexOf('\r\n\r\n');
  const boundary = crlfEnd !== -1 ? crlfEnd : raw.indexOf('\n\n');
  if (boundary === -1) return null; // headers not fully arrived yet
  const sepLen = crlfEnd !== -1 ? 4 : 2;
  const headerBlock = raw.slice(0, boundary);
  const status = parseHttpStatusLine(headerBlock);
  if (status == null) return null;
  const bodySoFar = raw.slice(boundary + sepLen);
  const lenMatch = /^content-length:\s*(\d+)\s*$/im.exec(headerBlock);
  if (!lenMatch) return { status, body: bodySoFar }; // no length to gate on — best-effort
  const expectedBytes = Number(lenMatch[1]);
  if (byteLengthUtf8(bodySoFar) < expectedBytes) return null; // wait for the rest of the body
  return { status, body: bodySoFar };
}

/**
 * Parse a (possibly still-arriving) raw HTTP REQUEST into its method/path/query + body, gated on a
 * case-insensitive `Content-Length` header measured in UTF-8 bytes — the REQUEST-side mirror of
 * {@link parseHttpResponseBody}. Returns null while the header block, or (when a length is declared)
 * that many body bytes, haven't fully arrived — so the native LAN server (which accumulates raw socket
 * `data` events) can keep waiting before dispatching a route that carries a body (e.g. the converge
 * contributions POST). A plain GET has no `Content-Length`, so it resolves as soon as the header
 * terminator is seen — unchanged from the pre-existing header-only dispatch.
 */
export function parseHttpRequestBody(
  raw: string,
): { method: string; path: string; query: URLSearchParams; body: string } | null {
  const crlfEnd = raw.indexOf('\r\n\r\n');
  const boundary = crlfEnd !== -1 ? crlfEnd : raw.indexOf('\n\n');
  if (boundary === -1) return null; // headers not fully arrived yet
  const sepLen = crlfEnd !== -1 ? 4 : 2;
  const headerBlock = raw.slice(0, boundary);
  const { method, path, query } = parseRequestTarget(headerBlock);
  const bodySoFar = raw.slice(boundary + sepLen);
  const lenMatch = /^content-length:\s*(\d+)\s*$/im.exec(headerBlock);
  if (!lenMatch) return { method, path, query, body: bodySoFar }; // no length to gate on — best-effort
  const expectedBytes = Number(lenMatch[1]);
  if (byteLengthUtf8(bodySoFar) < expectedBytes) return null; // wait for the rest of the body
  return { method, path, query, body: bodySoFar };
}

/** One raw `shared_circle_contributions` row echoed verbatim (snake_case SQL columns) over the wire. */
export type PushAckContributionRow = Record<string, unknown>;

/** The parsed `/sync-push` acknowledgement body: the ok signal plus any returned contribution rows. */
export type PushAck = { ok: boolean; contributions: PushAckContributionRow[] };

/**
 * Parse the `/sync-push` acknowledgement body. The DURABLE return leg (see `pushFullDb` in
 * `full-db-server.native.ts`): on success the desktop's ack now carries its post-merge pooled
 * `shared_circle_contributions` (see dunbar-desktop's `appdb.readSharedCircleContributionsWire` +
 * `lib/dbServe.js`) so the phone — which only pushed its OWN pre-merge rows — receives the desktop's
 * larger merged set too. Tolerant: malformed JSON, a non-object body, or a non-array `contributions`
 * field all degrade to `{ ok: false, contributions: [] }` rather than throwing, so a hiccup on this
 * leg can never break the push itself (the push already durably delivered this device's own data).
 */
export function parsePushAck(raw: string): PushAck {
  try {
    const json = JSON.parse(raw) as { ok?: unknown; contributions?: unknown };
    const ok = json.ok === true;
    const contributions = Array.isArray(json.contributions)
      ? json.contributions.filter(
          (row): row is PushAckContributionRow => typeof row === 'object' && row !== null,
        )
      : [];
    return { ok, contributions };
  } catch {
    return { ok: false, contributions: [] };
  }
}

/** Build the LAN URL the desktop POSTs the merged converge contributions to, on the phone server it just pulled from. */
export function buildConvergeContributionsUrl(params: {
  host: string;
  port: number | string;
  token: string;
}): string {
  const { host, port, token } = params;
  return `http://${host}:${port}${SYNC_CONVERGE_CONTRIB_PATH}?token=${encodeURIComponent(String(token))}`;
}

/** Serialize the merged `shared_circle_contributions` rows into the `/sync-converge-contributions` POST body. */
export function serializeConvergeContributions(rows: PushAckContributionRow[]): string {
  return JSON.stringify({ contributions: rows });
}

/**
 * Parse the `/sync-converge-contributions` POST body into rows, tolerant of malformed JSON or a
 * missing/non-array `contributions` field — both degrade to `[]` rather than throwing, mirroring
 * {@link parsePushAck}'s tolerance. Used by the phone's native LAN server to read the desktop's
 * pull-based-converge return-leg payload.
 */
export function parseConvergeContributionsBody(raw: string): PushAckContributionRow[] {
  try {
    const json = JSON.parse(raw) as { contributions?: unknown };
    return Array.isArray(json.contributions)
      ? json.contributions.filter(
          (row): row is PushAckContributionRow => typeof row === 'object' && row !== null,
        )
      : [];
  } catch {
    return [];
  }
}

/** The merger's own LAN coords, sent to the peer's `/sync-converge` so it can pull the union back. */
export type ConvergeCoords = { host: string; port: number | string; token: string };

/**
 * Build the URL the merger calls on the PEER's server to close the loop:
 * `GET http://<peerHost>:<peerPort>/sync-converge?token=<peerToken>&host=<mergerHost>&port=<mergerPort>&ctoken=<mergerToken>`.
 * Authenticated by the peer's token (`peer.token`); carries the merger's coords so the peer knows
 * where to pull the union from.
 */
export function buildConvergeUrl(peer: ConvergeCoords, merger: ConvergeCoords): string {
  const q = new URLSearchParams({
    token: String(peer.token),
    host: String(merger.host),
    port: String(merger.port),
    ctoken: String(merger.token),
  });
  return `http://${peer.host}:${peer.port}${SYNC_CONVERGE_PATH}?${q.toString()}`;
}

/**
 * Parse the merger's coords out of a `/sync-converge` request's query (`host`/`port`/`ctoken`). Returns
 * null when any field is missing so the peer can reject an incomplete trigger rather than pull garbage.
 */
export function parseConvergeParams(raw: string): ConvergeCoords | null {
  const { query } = parseRequestTarget(raw);
  const host = query.get('host') ?? '';
  const port = query.get('port') ?? '';
  const token = query.get('ctoken') ?? '';
  if (!host || !port || !token) return null;
  return { host, port, token };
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

/** What kind of body the LAN server should serve for a request (or an error status). */
export type LanServeKind = 'fulldb' | 'suppressed' | 'snapshot' | 'converge' | 'none';

/**
 * Generalized request planner for the phone's LAN server, which now answers TWO GET endpoints under
 * the same one-time token:
 *  - `GET /db.sqlite`      → `kind: 'fulldb'`      (the whole database, binary)
 *  - `GET /suppressed.json`→ `kind: 'suppressed'`  (just the deleted-identity list, JSON)
 * Anything else is an error (`kind: 'none'`) with the appropriate status. Keeping this pure keeps the
 * native socket glue trivial and unit-testable. {@link planFullDbResponse} is retained for callers
 * that only care about the full-DB path.
 */
export function planLanResponse(raw: string, token: string): { status: number; kind: LanServeKind } {
  const { method, path, query } = parseRequestTarget(raw);
  if (method !== 'GET') return { status: 405, kind: 'none' };
  if (
    path !== FULL_DB_PATH &&
    path !== SUPPRESSED_PATH &&
    path !== SYNC_SNAPSHOT_PATH &&
    path !== SYNC_CONVERGE_PATH
  ) {
    return { status: 404, kind: 'none' };
  }
  if (!token || query.get('token') !== token) return { status: 403, kind: 'none' };
  const kind: LanServeKind =
    path === SUPPRESSED_PATH
      ? 'suppressed'
      : path === SYNC_SNAPSHOT_PATH
        ? 'snapshot'
        : path === SYNC_CONVERGE_PATH
          ? 'converge'
          : 'fulldb';
  return { status: 200, kind };
}

const REASONS: Record<number, string> = {
  200: 'OK',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  500: 'Internal Server Error',
};

/**
 * Build a minimal HTTP/1.1 response head (headers + blank line), ready to write before the body.
 * `contentType` overrides the default (octet-stream for 200, text/plain otherwise) — used to serve
 * the suppressed-identity list as `application/json`.
 */
export function buildHttpResponseHead(
  status: number,
  contentLength: number,
  contentType?: string,
): string {
  const reason = REASONS[status] ?? 'Error';
  const resolvedType =
    contentType ?? (status === 200 ? 'application/octet-stream' : 'text/plain; charset=utf-8');
  return [
    `HTTP/1.1 ${status} ${reason}`,
    `Content-Type: ${resolvedType}`,
    `Content-Length: ${contentLength}`,
    'Connection: close',
    '',
    '',
  ].join('\r\n');
}

/**
 * UTF-8 byte length of a string WITHOUT relying on `Buffer`/`TextEncoder` (neither guaranteed under
 * Hermes). Used to set an accurate `Content-Length` for JSON bodies that may contain multi-byte
 * characters (names/notes), so the peer never truncates a snapshot whose char count < byte count.
 */
export function byteLengthUtf8(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      // High surrogate — a 4-byte code point paired with the following low surrogate.
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Encode a string to UTF-8 bytes WITHOUT relying on `TextEncoder`/`Buffer` (neither guaranteed under
 * Hermes). Pairs with {@link byteLengthUtf8} (same surrogate handling), so the returned array's length
 * always equals `byteLengthUtf8(str)`. Used to turn JSON response bodies into bytes so the LAN server
 * can chunk them on exact byte boundaries (never splitting a multi-byte character across two writes).
 */
export function utf8ToBytes(str: string): Uint8Array {
  const out = new Uint8Array(byteLengthUtf8(str));
  let pos = 0;
  for (let i = 0; i < str.length; i += 1) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      out[pos++] = code;
    } else if (code < 0x800) {
      out[pos++] = 0xc0 | (code >> 6);
      out[pos++] = 0x80 | (code & 0x3f);
    } else if (code >= 0xd800 && code <= 0xdbff) {
      // High surrogate — combine with the following low surrogate into one 4-byte code point.
      const lo = str.charCodeAt(i + 1);
      code = 0x10000 + ((code - 0xd800) << 10) + (lo - 0xdc00);
      i += 1;
      out[pos++] = 0xf0 | (code >> 18);
      out[pos++] = 0x80 | ((code >> 12) & 0x3f);
      out[pos++] = 0x80 | ((code >> 6) & 0x3f);
      out[pos++] = 0x80 | (code & 0x3f);
    } else {
      out[pos++] = 0xe0 | (code >> 12);
      out[pos++] = 0x80 | ((code >> 6) & 0x3f);
      out[pos++] = 0x80 | (code & 0x3f);
    }
  }
  return out;
}

/** One `suppressed_identities` row on the wire (phone → desktop). Mirrors the table columns. */
export type SuppressedIdentityWire = { key: string; kind: string; createdAt: number };

/** Body shape served at `GET /suppressed.json` — a versioned envelope around the row list. */
export type SuppressedIdentitiesPayload = { v: 1; suppressed: SuppressedIdentityWire[] };

/** Serialize suppressed-identity rows into the `/suppressed.json` body. */
export function serializeSuppressedIdentities(rows: SuppressedIdentityWire[]): string {
  const payload: SuppressedIdentitiesPayload = { v: 1, suppressed: rows };
  return JSON.stringify(payload);
}

/**
 * Parse a `/suppressed.json` body into rows, tolerant of a bare array root or a `{ suppressed: [...] }`
 * envelope, and skipping any malformed entry. Never throws — a bad body yields an empty list so a
 * sync hiccup can't crash the caller. `createdAt` defaults to 0 when absent/non-numeric.
 */
export function parseSuppressedIdentities(text: string): SuppressedIdentityWire[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const list = Array.isArray(json)
    ? json
    : Array.isArray((json as { suppressed?: unknown })?.suppressed)
      ? (json as { suppressed: unknown[] }).suppressed
      : [];
  const out: SuppressedIdentityWire[] = [];
  for (const entry of list) {
    const key = (entry as { key?: unknown })?.key;
    const kind = (entry as { kind?: unknown })?.kind;
    if (typeof key !== 'string' || key === '' || typeof kind !== 'string' || kind === '') continue;
    const rawCreated = (entry as { createdAt?: unknown })?.createdAt;
    const createdAt = typeof rawCreated === 'number' && Number.isFinite(rawCreated) ? rawCreated : 0;
    out.push({ key, kind, createdAt });
  }
  return out;
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Reverse lookup for {@link base64ToBytes}, indexed by char code (-1 = not a base64 character).
 *
 * The decoder used to call `B64_CHARS.indexOf(...)` once per character. On the sync PUSH leg that runs
 * over a ~22MB base64 string (the 17MB database as `base64Sync` returns it), i.e. ~22 million linear
 * scans of a 64-character string — a quarter-second of dead JS on a fast desktop, and several times
 * that on Hermes, blocking the thread while the phone prepares its outbound DB. A 128-entry table
 * turns each lookup into one array read. Identical output, including for the malformed/padded input
 * the scan below already tolerated.
 */
const B64_LOOKUP = (() => {
  const table = new Int8Array(128).fill(-1);
  for (let i = 0; i < B64_CHARS.length; i += 1) table[B64_CHARS.charCodeAt(i)] = i;
  return table;
})();

/** Index of a base64 character, or -1 for padding/garbage — the table-driven `indexOf` equivalent. */
function b64Index(str: string, at: number): number {
  const code = str.charCodeAt(at);
  // NaN (past the end) and any code ≥ 128 fall through to -1, matching `indexOf`'s miss.
  return code < 128 ? B64_LOOKUP[code] : -1;
}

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
    const c0 = b64Index(clean, i);
    const c1 = b64Index(clean, i + 1);
    const c2 = b64Index(clean, i + 2);
    const c3 = b64Index(clean, i + 3);
    const triple = (c0 << 18) | (c1 << 12) | ((c2 & 63) << 6) | (c3 & 63);
    if (outIndex < len) out[outIndex++] = (triple >> 16) & 0xff;
    if (c2 !== -1 && outIndex < len) out[outIndex++] = (triple >> 8) & 0xff;
    if (c3 !== -1 && outIndex < len) out[outIndex++] = triple & 0xff;
  }
  return out;
}

/**
 * Content digest of a raw `/sync-snapshot.json` body, used to recognise a payload the phone has
 * ALREADY merged so a repeat call-home can skip parsing, reading the local DB, merging, and pushing.
 *
 * Two independent 32-bit FNV-1a-style accumulators over ONE pass, concatenated to 64 bits. Deliberately
 * not a cryptographic hash — this guards a performance short-circuit against accidental collision, not
 * an adversary (the payload already arrived over the trusted, token-guarded LAN channel). A 64-bit
 * space makes a false "unchanged" (which would skip a real update until the next genuine change)
 * vanishingly unlikely, while costing ~16ms on a 23.9MB body: less than the merge + delta scan it avoids.
 *
 * `Math.imul` keeps the multiply in 32-bit integer space under Hermes instead of drifting into floats.
 */
export function snapshotDigest(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ code, 0x85ebca6b);
  }
  // Length is folded in too, so a same-hash body of a different size can never match.
  return `${(h1 >>> 0).toString(16)}-${(h2 >>> 0).toString(16)}-${text.length.toString(16)}`;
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
