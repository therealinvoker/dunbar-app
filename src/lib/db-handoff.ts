import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { expoDb } from '@/data/db';
import { isDeviceLocalSettingKey } from '@/data/device-local-settings';
import { bumpVersion, runWhileApplyingSyncSnapshot } from '@/data/store';

import { notePerf } from '@/lib/undo-debug';

import type { FullDbServerHandle } from './full-db-server.native';
import { clientIdentityHeaders } from './client-identity';
import { noteLocalDatabaseReplaced } from './local-db-generation';
import { syncDebugHeaders } from './sync-debug-header';
import { mergeDatabases, type CircleResolution, type DbSnapshot, type MergeResult } from './db-merge';
import {
  base64ToBytes,
  buildConvergeUrl,
  buildFullDbDeepLink,
  buildFullDbUrl,
  buildSyncDigestUrl,
  buildSyncSnapshotUrl,
  type ConvergeCoords,
  FULL_DB_PATH,
  isRoutableIPv4,
  looksLikeSqlite,
  parseSnapshotDigest,
  type PushAckContributionRow,
  serializeSuppressedIdentities,
  snapshotDigest,
  type SuppressedIdentityWire,
} from './full-db-wire';
import {
  applyMergedSnapshot,
  parseSnapshotPayload,
  readLocalSnapshot,
  readLocalSnapshotJson,
} from './sync-devices';

/**
 * Phase 2 — full-DB sync (phone ↔ desktop), PHONE side.
 *
 * The peers mirror an ENTIRE database. This module:
 *   - produces a CONSISTENT snapshot of the live `dunbar.db` and reads its bytes, so the native LAN
 *     server ({@link startFullDbServer}) can SERVE them at `GET /db.sqlite?token=…`; and
 *   - INGESTS a database pulled from a peer ({@link ingestFullDbFromLan}) — fetch the bytes, install
 *     them over the live DB file, and reload so `createSchema()`/migrations re-run on the new data.
 *
 * It is the counterpart to the message-CSV handoff (`messages-handoff.ts`), which stays unchanged —
 * full-DB uses a DISTINCT endpoint (`/db.sqlite`) + a `mode=fulldb` flag on the QR so the old path
 * keeps working.
 *
 * OTA-safety:
 *   - Snapshotting (`VACUUM INTO`), reading bytes, and INSTALLING pulled bytes are pure SQLite +
 *     expo-file-system → OTA-safe (no native rebuild).
 *   - SERVING bytes over the LAN needs an HTTP/TCP server, so it lives in the native-only
 *     `full-db-server.native.ts` (react-native-tcp-socket + expo-network) and requires a custom dev
 *     client / EAS rebuild — NOT OTA-safe. Metro swaps in a web stub for the desktop bundle.
 */

const DATABASE_NAME = 'dunbar.db';

/** Re-exported so existing importers keep working (definitions now live in the pure wire module). */
export { FULL_DB_PATH, buildFullDbDeepLink };
export type { FullDbServerHandle };

/** Strip the `file://` scheme expo-file-system URIs carry — SQLite `VACUUM INTO` wants a bare path. */
function toFsPath(uri: string): string {
  return uri.replace(/^file:\/\//, '');
}

/**
 * Absolute filesystem URI of the live expo-sqlite database. expo-sqlite stores databases under a
 * `SQLite/` subdirectory of the app's document directory.
 */
export function getDatabaseFilePath(): string {
  return new File(new Directory(Paths.document, 'SQLite'), DATABASE_NAME).uri;
}

/**
 * Write a transactionally-consistent snapshot of the live DB to the cache directory using SQLite
 * `VACUUM INTO`. This produces a fresh, defragmented copy even if a write is in flight, so we never
 * serve a torn file. Returns the snapshot's `file://` URI.
 *
 * Native only — on web/desktop the sql.js host owns the DB directly and serves its own export.
 */
export function snapshotDatabase(): string {
  if (Platform.OS === 'web') {
    throw new Error('Full-DB snapshot is a native-only operation (the desktop owns its own DB).');
  }
  if (!expoDb) throw new Error('No database is open to snapshot.');
  const dest = new File(Paths.cache, `dunbar-fulldb-${Date.now()}.sqlite`);
  // VACUUM INTO takes an implicit read transaction, so the copy is a consistent point-in-time image.
  const startedAt = Date.now();
  expoDb.execSync(`VACUUM INTO '${toFsPath(dest.uri)}'`);
  // The first of the three phases that make up the push's synchronous block (VACUUM → read → upload).
  // Debug-gated inside `notePerf`, so this ships dark like every other probe.
  notePerf(`sync vacuum ${Date.now() - startedAt}ms`);
  return dest.uri;
}

/**
 * Take a fresh snapshot and read it back as base64 — the wire form a native LAN server would send as
 * the `/db.sqlite` body. OTA-safe. Callers should delete the snapshot afterwards (best-effort).
 */
export function readDatabaseSnapshotBase64(): { base64: string; snapshotUri: string } {
  const snapshotUri = snapshotDatabase();
  const base64 = new File(snapshotUri).base64Sync();
  return { base64, snapshotUri };
}

/**
 * The byte-returning reads expo-file-system's native `File` exposes (`bytes`/`bytesSync`, present since
 * SDK 54). Typed as OPTIONAL and feature-detected at the call site rather than called directly, because
 * this module ships over the air: a JS bundle can be newer than the NATIVE binary it runs against, and
 * an older binary's `File` simply has no such method — calling it unconditionally would turn every push
 * on that build into a hard failure. Absent → the base64 path below still works, exactly as before.
 */
type ByteReadableFile = { bytes?: () => Promise<Uint8Array>; bytesSync?: () => Uint8Array };

/**
 * Read a snapshot file's raw bytes, preferring the native byte-returning read.
 *
 * The base64 route this replaces was pure overhead: the whole database came back as a base64 STRING
 * (~1.37× the file — ~27MB of JS string for a 20MB DB) only to be decoded straight back to the bytes the
 * native side already had, so a push allocated the payload three times over (native buffer → JS string →
 * `Uint8Array`) and spent the decode on the JS thread. `bytesSync()` hands back the buffer directly.
 * Kept as a fallback for the OTA-vs-native skew described on {@link ByteReadableFile}.
 */
function readSnapshotFileBytes(snapshotUri: string): Uint8Array {
  const file = new File(snapshotUri) as File & ByteReadableFile;
  const startedAt = Date.now();
  if (typeof file.bytesSync === 'function') {
    const bytes = file.bytesSync();
    notePerf(`sync read bytesSync ${bytes.length}B ${Date.now() - startedAt}ms`);
    return bytes;
  }
  const bytes = base64ToBytes(file.base64Sync());
  notePerf(`sync read base64 ${bytes.length}B ${Date.now() - startedAt}ms`);
  return bytes;
}

/** Snapshot + read raw bytes — what the native LAN server writes as the response body. */
export function readDatabaseSnapshotBytes(): { bytes: Uint8Array; snapshotUri: string } {
  const snapshotUri = snapshotDatabase();
  return { bytes: readSnapshotFileBytes(snapshotUri), snapshotUri };
}

/**
 * As {@link readDatabaseSnapshotBytes}, but broken into awaitable phases so the ~20MB serialization
 * doesn't run as ONE uninterrupted block on the JS thread.
 *
 * Two distinct wins, both scheduling-only — the same bytes are produced from the same snapshot:
 *   • `opts.yield` releases the thread between the VACUUM and the read, so a tap queued during the first
 *     phase is serviced before the second begins instead of waiting out both.
 *   • The ASYNC `bytes()` runs the file read on a native background queue (expo-modules dispatches
 *     `AsyncFunction` off the JS thread), so the largest phase leaves the thread entirely rather than
 *     merely being rescheduled. `bytesSync()` — same native work, on the JS thread — is the fallback.
 *
 * Used by {@link pushFullDbToPeer}, which is already async. The synchronous
 * {@link readDatabaseSnapshotBytes} stays for the LAN server's `getBytes` callback, whose contract is
 * synchronous.
 */
export async function readDatabaseSnapshotBytesAsync(
  opts: { yield?: () => Promise<void> } = {},
): Promise<{ bytes: Uint8Array; snapshotUri: string }> {
  const yieldThread = opts.yield ?? (() => Promise.resolve());
  const snapshotUri = snapshotDatabase();
  await yieldThread();
  const file = new File(snapshotUri) as File & ByteReadableFile;
  if (typeof file.bytes === 'function') {
    const startedAt = Date.now();
    const bytes = await file.bytes();
    notePerf(`sync read bytes(async) ${bytes.length}B ${Date.now() - startedAt}ms`);
    return { bytes, snapshotUri };
  }
  return { bytes: readSnapshotFileBytes(snapshotUri), snapshotUri };
}

/**
 * A cheap change-detecting fingerprint of the RELAY tables — the pooled `shared_circle_contributions`
 * and the `shared_circle_evictions` that hide them.
 *
 * These rows ride NO snapshot (they are device-local for the JSON path, by design), so the only reason
 * they reach a paired desktop at all is that `POST /sync-push` carries this device's whole database.
 * That makes them the one thing a snapshot comparison can't see, and therefore the one thing that must
 * be checked separately before a push is skipped — see the gate in `paired-callhome.ts`.
 *
 * COUNT + SUM + MAX of `updated_at` is a faithful change detector here rather than a heuristic, because
 * `updated_at` is not incidental metadata on these tables: it is the last-writer-wins discriminator
 * every insert/edit/tombstone is required to advance (see {@link upsertRelayRowLww}, whose upsert is
 * conditioned on `excluded.updated_at > …`). So any mutation moves the count or the sum. Two aggregate
 * queries over small tables — cheap enough to run on every auto-apply pass.
 *
 * Returns an empty string when there is no DB or the read fails, which the caller treats as "unknown"
 * and therefore pushes. Errors land on a wasted push, never on a skipped one.
 */
export function readRelayRowFingerprint(): string {
  const handle = expoDb as { getAllSync?: <T>(sql: string) => T[] } | null;
  const getAllSync = handle?.getAllSync;
  if (typeof getAllSync !== 'function') return '';
  try {
    const parts = LWW_PRESERVED_TABLES.map((table) => {
      const [row] = getAllSync.call(handle, `
        SELECT COUNT(*) AS n, COALESCE(SUM(updated_at), 0) AS s, COALESCE(MAX(updated_at), 0) AS m
        FROM ${table}
      `) as { n: number; s: number; m: number }[];
      return `${table}:${row?.n ?? 0}/${row?.s ?? 0}/${row?.m ?? 0}`;
    });
    return parts.join('|');
  } catch {
    return '';
  }
}

/**
 * DEV-only diagnostics: log the pooled `shared_circle_contributions` this phone is about to PUSH to the
 * desktop, broken down by `shared_circle` id, alongside the visible `shared_circles` registry (id + name)
 * — the phone's-eye-view of the payload the desktop then logs RECEIVING (`[shared-sync] incoming phone
 * db …`). Read-only, best-effort, and `__DEV__`-gated, so production + the hot push path pay nothing.
 * NOTE: unlike the desktop's immediate main-process logs, this only appears in a DEV/OTA build's JS
 * console (Metro / device logs) and needs an OTA + reload to take effect. Never throws.
 */
function logOutgoingSharedContributions(byteLength: number): void {
  if (!__DEV__) return;
  try {
    const handle = expoDb as { getAllSync?: (sql: string) => Record<string, unknown>[] } | null;
    const contribs =
      handle?.getAllSync?.(
        'SELECT shared_circle_id AS cid, COUNT(*) AS n, SUM(deleted) AS d ' +
          'FROM shared_circle_contributions GROUP BY shared_circle_id',
      ) ?? [];
    const registry = handle?.getAllSync?.('SELECT id, name FROM shared_circles') ?? [];
    const total = contribs.reduce((sum, r) => sum + Number(r.n ?? 0), 0);
    const deleted = contribs.reduce((sum, r) => sum + Number(r.d ?? 0), 0);
    const byCircle = contribs.map((r) => `${String(r.cid)}:${Number(r.n ?? 0)}`).join(', ');
    const reg = registry.map((r) => `${String(r.id)} "${String(r.name)}"`).join(', ');
    console.log(
      `[shared-sync] phone pushing db (${byteLength} bytes): ${total} contributions across ids {${byCircle}} (deleted ${deleted}); registry ${reg || '(none)'}`,
    );
  } catch {
    // Best-effort — a diagnostics hiccup must never disturb the push.
  }
}

/**
 * Read the live `suppressed_identities` list — the SMALL "permanently deleted" list the phone serves
 * at `GET /suppressed.json` so the desktop can honour the same hidden contacts WITHOUT mirroring the
 * whole DB. Pure SQLite read (OTA-safe); returns the wire rows. Empty when no DB is open.
 */
export function readSuppressedIdentities(): SuppressedIdentityWire[] {
  if (!expoDb) return [];
  const rows = expoDb.getAllSync<{ key: string; kind: string; created_at: number }>(
    'SELECT key, kind, created_at FROM suppressed_identities',
  );
  return rows.map((r) => ({ key: r.key, kind: r.kind, createdAt: r.created_at }));
}

/** The `GET /suppressed.json` response body: the live suppressed-identity list as a JSON string. */
export function readSuppressedIdentitiesJson(): string {
  return serializeSuppressedIdentities(readSuppressedIdentities());
}

// ── SYNC DEVICES (non-destructive union) ─────────────────────────────────────

/** User-facing message when neither the QR host nor an mDNS-discovered host could be reached. */
const SYNC_UNREACHABLE_MESSAGE = 'Couldn’t reach your other device — are both on the same Wi-Fi?';

/**
 * Thrown by {@link fetchSnapshotOnce} for a NETWORK-level failure (host unreachable / timed out), as
 * distinct from a 403/parse error. Lets {@link fetchRemoteSnapshot} know it may retry against an
 * mDNS-discovered host. Carries the user-facing "couldn't reach" copy so it reads correctly if it
 * escapes to the UI unchanged.
 */
class SyncUnreachableError extends Error {
  constructor() {
    super(SYNC_UNREACHABLE_MESSAGE);
    this.name = 'SyncUnreachableError';
  }
}

/**
 * One attempt to pull a peer's JSON snapshot BODY from a specific host. Deliberately returns the raw
 * text unparsed: parsing a ~23.9MB body costs real time on the JS thread, and the caller may be able to
 * skip it entirely once the body's digest proves it is one we already merged (see
 * {@link computeDeviceSyncCached}). Parsing is therefore deferred to {@link parsePulledSnapshot}.
 *
 * Deferring does not change which host wins or which errors retry: a malformed body was never retried
 * against another host (only a NETWORK failure is), so the parse error surfaces from the same host it
 * always did — just a few lines later.
 *
 * THE DEADLINE COVERS THE BODY, NOT JUST THE HEADERS. This is the pass's one multi-MB transfer — the
 * ~23.9MB snapshot — and the headers land in milliseconds while the body takes seconds. Disarming the
 * abort as soon as `fetch` resolved therefore left the expensive part of the transfer with NO deadline
 * at all: a stall after the status line (a Wi-Fi handover, the Mac's event loop blocking mid-write, a
 * half-open socket) left `res.text()` pending forever, and with it the whole call-home pass. That pass
 * holds BOTH the "Syncing…" chip and `beginPairedSync()`'s re-entry guard, so the observed symptom was
 * a phone that span its sync pill indefinitely and then refused to sync again until relaunch — every
 * later foreground bailing on `already-running`. Every sibling hop (digest probe, converge, push)
 * already bounded itself; this one is now bounded the same way. A body that fails or times out is a
 * NETWORK-level failure like any other, so it retries the next candidate / mDNS host rather than
 * aborting the walk.
 */
async function fetchSnapshotOnce(
  params: { host: string; port: number | string; token: string },
  timeoutMs: number,
): Promise<string> {
  const url = buildSyncSnapshotUrl({ host: String(params.host), port: params.port, token: params.token });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json', ...clientIdentityHeaders(), ...syncDebugHeaders() },
      });
    } catch {
      throw new SyncUnreachableError();
    }
    if (res.status === 403) throw new Error('That code expired or was already used. Create a new one.');
    if (!res.ok) throw new Error(`Your other device responded ${res.status}.`);
    try {
      return await res.text();
    } catch {
      throw new SyncUnreachableError();
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Parse a pulled body, raising the same user-facing error the inline parse used to raise. */
function parsePulledSnapshot(text: string): DbSnapshot {
  try {
    return parseSnapshotPayload(text);
  } catch {
    throw new Error('That response wasn’t a Dunbar sync snapshot.');
  }
}

/** mDNS discovery signature — injectable so the fallback is unit-testable without the native module. */
export type DiscoverSyncHost = (
  token: string,
  timeoutMs: number,
) => Promise<{ host: string; port: number } | null>;

/**
 * Default discovery: lazily load the platform-resolved `mdns-discovery` module (native browses
 * Bonjour; the `.web.ts` stub returns null) and never throw — discovery is a best-effort fallback, so
 * a missing native module (Expo Go / not rebuilt) simply means "no fallback".
 */
const defaultDiscoverSyncHost: DiscoverSyncHost = async (token, timeoutMs) => {
  if (Platform.OS === 'web') return null;
  try {
    const mod = require('./mdns-discovery') as typeof import('./mdns-discovery.native');
    return await mod.discoverSyncHost({ token, timeoutMs });
  } catch {
    return null;
  }
};

/**
 * Fetch a peer's JSON sync snapshot over the LAN (`GET /sync-snapshot.json?token=…`) and parse it into
 * a {@link DbSnapshot}. Plain JSON (no SQLite engine needed), so it runs on any platform.
 *
 * REACHABILITY FALLBACK (in order): the QR/deep-link `host` is only the Mac's BEST-guess LAN IPv4,
 * which can still be a VPN/Docker/`utun` address the phone can't route to. When the direct pull fails
 * at the network level we:
 *   1. try each ADDITIONAL candidate from the QR's `hosts` list (same port/token) — the Mac binds
 *      `0.0.0.0`, so any reachable interface IP hits the same server; first one that answers wins; then
 *   2. browse mDNS for the Mac's `_dunbarsync._tcp` service (matched by this session's token) and retry
 *      against its REAL address.
 * The QR host stays the primary/fast path; candidates + mDNS engage ONLY on a network failure.
 *
 * `opts.onResolved` reports the coords the snapshot was actually fetched from (QR host, a candidate, or
 * the discovered one) so callers can address the convergence return hop at the reachable host too. 403
 * / parse errors are NOT retried (the peer answered — it just refused/spoke gibberish).
 */
export async function fetchRemoteSnapshotText(
  params: { host: string; port: number | string; token: string; hosts?: string[] },
  timeoutMs = 30000,
  opts: {
    discover?: DiscoverSyncHost;
    discoverTimeoutMs?: number;
    onResolved?: (coords: { host: string; port: number | string; token: string }) => void;
  } = {},
): Promise<string> {
  const discover = opts.discover ?? defaultDiscoverSyncHost;
  const primary = String(params.host);
  const token = String(params.token);
  const tried = new Set<string>();

  // 1) Primary QR host — the fast/happy path.
  tried.add(primary);
  try {
    const text = await fetchSnapshotOnce(params, timeoutMs);
    opts.onResolved?.({ host: primary, port: params.port, token });
    return text;
  } catch (err) {
    if (!(err instanceof SyncUnreachableError)) throw err;
  }

  // 2) Additional candidate hosts from the QR `hosts` list (routable IPv4 only, primary excluded).
  const candidates = (Array.isArray(params.hosts) ? params.hosts : []).filter(
    (h) => isRoutableIPv4(h) && !tried.has(h),
  );
  for (const host of candidates) {
    if (tried.has(host)) continue;
    tried.add(host);
    const retry = { host, port: params.port, token };
    try {
      const text = await fetchSnapshotOnce(retry, timeoutMs);
      opts.onResolved?.(retry);
      return text;
    } catch (err) {
      // A network miss on one candidate just means "try the next". A definitive answer (403/garbage)
      // is the same server refusing/misspeaking on every interface, so surface it.
      if (!(err instanceof SyncUnreachableError)) throw err;
    }
  }

  // 3) mDNS browse — resolve the Mac's REAL address for this session's token. Wider window than before
  // (5s was too tight for browse + resolve on iOS); JS-only, no native change.
  const discovered = await discover(token, opts.discoverTimeoutMs ?? 8000);
  const isNewHost =
    discovered != null &&
    !tried.has(discovered.host) &&
    (discovered.host !== primary || String(discovered.port) !== String(params.port));
  if (discovered && isNewHost) {
    const retry = { host: discovered.host, port: discovered.port, token };
    const text = await fetchSnapshotOnce(retry, timeoutMs);
    opts.onResolved?.(retry);
    return text;
  }
  throw new Error(SYNC_UNREACHABLE_MESSAGE);
}

/**
 * Default per-attempt timeout for the digest PROBE. Much tighter than the snapshot fetch's 30s because a
 * probe is a ~90-byte response from a server that either answers immediately or isn't there — and because
 * the probe is pure upside: when it doesn't answer in time we fall through to the full fetch, which does
 * its own patient retry walk (candidates → mDNS) and owns the honest "couldn't reach" reporting. Keeping
 * this short bounds what an unreachable Mac costs us for having tried.
 */
const DIGEST_PROBE_TIMEOUT_MS = 4000;

/** One attempt to read a peer's snapshot digest from a specific host. Null = learned nothing. */
async function fetchDigestOnce(
  params: { host: string; port: number | string; token: string },
  timeoutMs: number,
): Promise<string | null> {
  const url = buildSyncDigestUrl({ host: String(params.host), port: params.port, token: params.token });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json', ...clientIdentityHeaders(), ...syncDebugHeaders() },
    });
    // A 404 is the expected answer from a desktop predating the route, and a 403/500 is a peer that
    // answered but can't help. All of them mean the same thing here: no digest, do the full pass.
    if (!res.ok) return null;
    return parseSnapshotDigest(await res.text());
  } catch {
    // Network failure / abort — indistinguishable from "not there" as far as the probe cares.
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * PROBE a peer for the digest of the snapshot it would serve, WITHOUT downloading that snapshot — the
 * transport half of making an unchanged sync nearly free (see `SYNC_DIGEST_PATH` in `full-db-wire.ts`).
 *
 * Best-effort by construction: returns null for anything other than a peer that answered with a digest it
 * vouches for. Never throws, so a caller can always fall through to the full fetch — which is why this
 * doesn't need (and deliberately skips) the snapshot fetch's mDNS discovery leg: mDNS browse costs ~8s,
 * and the pass that follows a null probe performs the discovery anyway and refreshes the stored coords, so
 * the NEXT probe hits the freshly-learned host. Stale coords cost one full pass, then self-heal.
 *
 * Walks the primary host then any routable `hosts` candidate, in the same order and for the same reason as
 * {@link fetchRemoteSnapshotText} (the Mac binds `0.0.0.0`, so any reachable interface IP reaches the same
 * server). The FIRST host to hand back a usable digest wins and is reported as `resolved`, so the caller
 * can refresh its stored coords off a probe-only pass.
 */
export async function fetchRemoteSnapshotDigest(
  params: { host: string; port: number | string; token: string; hosts?: string[] },
  opts: { timeoutMs?: number } = {},
): Promise<{ digest: string; resolved: ResolvedCoords } | null> {
  const timeoutMs = opts.timeoutMs ?? DIGEST_PROBE_TIMEOUT_MS;
  const primary = String(params.host);
  const token = String(params.token);
  if (!primary) return null;
  const candidates = (Array.isArray(params.hosts) ? params.hosts : []).filter(
    (h) => isRoutableIPv4(h) && h !== primary,
  );
  for (const host of [primary, ...candidates]) {
    const coords = { host, port: params.port, token };
    const digest = await fetchDigestOnce(coords, timeoutMs);
    if (digest !== null) return { digest, resolved: coords };
  }
  return null;
}

/**
 * Default deadline for the REACHABILITY probe. A tighter sibling of {@link DIGEST_PROBE_TIMEOUT_MS}
 * (4000ms): that probe waits for the peer to serialize + hand back a real digest, whereas this one only
 * asks "did a server answer AT ALL?", so it can afford to be shorter. Kept short on purpose — the whole
 * point of the pre-check is to learn "nobody's home" in ~3s instead of paying the full ~38s walk
 * (30s dead-IP snapshot fetch + 8s mDNS browse) before discovering the same thing.
 */
export const DESKTOP_REACHABILITY_TIMEOUT_MS = 3000;

/**
 * One reachability attempt against a specific host. Returns true when the socket connected AND a server
 * spoke — for ANY HTTP status, including 403/404 — and false ONLY on a network-level failure (DNS/connect
 * refused/reset), an abort, or the deadline elapsing.
 *
 * CRITICAL distinction from {@link fetchDigestOnce}: that one collapses a 404/403 into `null` because it
 * cares whether a USABLE DIGEST came back. For REACHABILITY that would be wrong — a live-but-old desktop
 * that predates `/sync-digest.json` answers 404, yet it is very much present and syncable. So here we do
 * NOT read or parse the body at all; the mere fact that `fetch` RESOLVED (rather than rejected) is proof a
 * server produced a status line. `fetch` rejects only for network-level failures and aborts, which is
 * exactly the "absent" signal we want.
 *
 * The deadline covers "connected but no HTTP within timeoutMs": a captive portal that accepts the TCP
 * connection but never sends a response leaves the `fetch` promise pending until the AbortController fires,
 * so it counts as UNREACHABLE. This is deliberately a fetch-with-deadline, not a connect-only check.
 */
async function probeHostReachableOnce(
  params: { host: string; port: number | string; token: string },
  timeoutMs: number,
): Promise<boolean> {
  const url = buildSyncDigestUrl({ host: String(params.host), port: params.port, token: params.token });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Any resolved response — even 403/404 — proves the far end is a live server. We never inspect the
    // body, so an old desktop without the digest route still reads as reachable.
    await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json', ...clientIdentityHeaders(), ...syncDebugHeaders() },
    });
    return true;
  } catch {
    // Network failure / abort / deadline — nobody answered in time, so treat the desktop as absent.
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * REACHABILITY PRE-CHECK for the paired call-home: is a paired desktop actually on the network right now?
 * A cheap, SHORT-deadline ({@link DESKTOP_REACHABILITY_TIMEOUT_MS}) hit of the digest route at the primary
 * host (+ any routable `hosts` candidate — the Mac binds `0.0.0.0`, so any reachable interface IP reaches
 * the same server). Returns the coords that answered so the caller can hand them straight to the full sync
 * and avoid re-paying discovery.
 *
 * REACHABLE = ANY HTTP response, including 403/404 (see {@link probeHostReachableOnce}); ABSENT = a
 * network-level failure/abort/timeout. This is why it CANNOT reuse {@link fetchDigestOnce}: that collapses
 * a 404 into `null` and would misclassify a live-but-old desktop as absent.
 *
 * On a direct-host miss it falls back to the EXISTING mDNS browse (`discover`, ~8000ms) so a desktop whose
 * IP changed since it was paired is still found; a resolved mDNS host — matched by this session's token —
 * is itself proof the desktop is present + advertising, so it is returned as reachable without a further
 * round trip (and the full sync then refreshes the stored coords off it, so the move self-heals).
 *
 * Returns `{ resolved }` when reachable, or null when absent after both the direct probe and the mDNS
 * fallback. Never throws: like the digest probe it is pure upside, so the caller can always fall through.
 */
export async function probeDesktopReachable(
  params: { host: string; port: number | string; token: string; hosts?: string[] },
  opts: { timeoutMs?: number; discover?: DiscoverSyncHost; discoverTimeoutMs?: number } = {},
): Promise<{ resolved: ResolvedCoords } | null> {
  const timeoutMs = opts.timeoutMs ?? DESKTOP_REACHABILITY_TIMEOUT_MS;
  const primary = String(params.host);
  const token = String(params.token);
  const tried = new Set<string>();

  // 1) Direct probe — primary host then any routable candidate, in the same order/reason as the snapshot
  //    fetch and digest probe. The FIRST host that answers (any HTTP status) wins.
  const candidates = (Array.isArray(params.hosts) ? params.hosts : []).filter(
    (h) => isRoutableIPv4(h) && h !== primary,
  );
  for (const host of [primary, ...candidates]) {
    if (!host || tried.has(host)) continue;
    tried.add(host);
    const coords = { host, port: params.port, token };
    if (await probeHostReachableOnce(coords, timeoutMs)) return { resolved: coords };
  }

  // 2) mDNS fallback — the paired Mac's IP may have changed. A hit resolves its REAL address for this
  //    session's token, which is affirmative proof it is present; return those coords so the full sync
  //    addresses (and re-stores) the fresh host without re-running discovery itself.
  const discover = opts.discover ?? defaultDiscoverSyncHost;
  const discovered = await discover(token, opts.discoverTimeoutMs ?? 8000);
  if (discovered && !tried.has(discovered.host)) {
    return { resolved: { host: discovered.host, port: discovered.port, token } };
  }
  return null;
}

/** {@link fetchRemoteSnapshotText} + parse — the pulled peer snapshot as row arrays. */
export async function fetchRemoteSnapshot(
  params: { host: string; port: number | string; token: string; hosts?: string[] },
  timeoutMs = 30000,
  opts: {
    discover?: DiscoverSyncHost;
    discoverTimeoutMs?: number;
    onResolved?: (coords: { host: string; port: number | string; token: string }) => void;
  } = {},
): Promise<DbSnapshot> {
  return parsePulledSnapshot(await fetchRemoteSnapshotText(params, timeoutMs, opts));
}

/**
 * Compute the non-destructive union of this device with a peer: pull the peer's snapshot, read the
 * local one, and run the pure {@link mergeDatabases}. Returns the {@link MergeResult} (merged snapshot
 * + circle conflicts to resolve + stats) WITHOUT touching the local DB — the caller resolves any
 * conflicts, then calls {@link applyDeviceSync} to commit. `remote` is returned so a resolution pass
 * can re-merge without re-fetching.
 */
export async function computeDeviceSync(
  params: { host: string; port: number | string; token: string; hosts?: string[] },
  opts: { timeoutMs?: number } = {},
): Promise<{
  result: MergeResult;
  remote: DbSnapshot;
  local: DbSnapshot;
  /**
   * The coords the remote snapshot was actually pulled from — the QR host, or the mDNS-discovered one
   * when the QR host was unreachable. Callers use it to address the convergence return hop at the same
   * reachable host. Defaults to the passed params (injected/desktop path).
   */
  resolved: { host: string; port: number | string; token: string };
  /**
   * Digest of the EXACT `/sync-snapshot.json` body this pull consumed — the same value the desktop's
   * `/sync-digest.json` reports and {@link computeDeviceSyncCached} records as `synced.digest`. Returned
   * so a fresh pairing can seed the call-home probe with a like-for-like digest (see
   * `seedMergedDigestForFreshPair` in `paired-callhome.ts`); a later probe can then MATCH it and skip
   * the full pull when the Mac hasn't moved.
   */
  digest: string;
}> {
  // DESKTOP-AS-PULLER: the Electron app view can't CORS-fetch the phone's LAN server, so the desktop's
  // main process pulls the snapshot over Node and hands it to the app view on `__dunbarSyncRemoteJson`.
  // When present we merge THAT instead of fetching. On the phone (native scan) it's absent, so we pull
  // the peer directly as before.
  const injected = (globalThis as { __dunbarSyncRemoteJson?: string }).__dunbarSyncRemoteJson;
  let resolved = { host: String(params.host), port: params.port, token: String(params.token) };
  // Keep the RAW body text (not just the parsed snapshot) so we can digest the exact bytes the peer
  // served — parsing loses the byte form the digest is defined over.
  const text =
    typeof injected === 'string' && injected.length > 0
      ? injected
      : await fetchRemoteSnapshotText(params, opts.timeoutMs, {
          onResolved: (coords) => {
            resolved = coords;
          },
        });
  const remote = parsePulledSnapshot(text);
  const digest = snapshotDigest(text);
  const local = readLocalSnapshot();
  return { result: mergeDatabases(local, remote), remote, local, resolved, digest };
}

/** The coords a snapshot was actually pulled from (QR host, a candidate, or the mDNS-discovered one). */
export type ResolvedCoords = { host: string; port: number | string; token: string };

/**
 * A call-home pull that may SHORT-CIRCUIT. `unchanged` means the peer's payload is byte-identical to one
 * this device already merged, so nothing below the fetch was computed. `skippedTransfer` additionally says
 * the payload was never even DOWNLOADED — the peer named its digest over the cheap probe (see
 * {@link fetchRemoteSnapshotDigest}) and we stopped there.
 */
export type CachedDeviceSync =
  | { unchanged: true; digest: string; resolved: ResolvedCoords; skippedTransfer: boolean }
  | {
      unchanged: false;
      digest: string;
      resolved: ResolvedCoords;
      result: MergeResult;
      remote: DbSnapshot;
      local: DbSnapshot;
    };

/** Digest-probe signature — injectable so the short-circuit is testable without a live desktop. */
export type SnapshotDigestProbe = typeof fetchRemoteSnapshotDigest;

/**
 * {@link computeDeviceSync} with an UNCHANGED-PAYLOAD early-out, for the repeating background
 * call-home (the manual/QR flows keep using `computeDeviceSync`, which always does the full pass).
 *
 * The phone calls home on every foreground. When the Mac's database hasn't moved since the last pass,
 * the pulled body is byte-for-byte what we merged last time, and the whole pipeline below the fetch —
 * parse a ~23.9MB JSON, read the entire local DB into row arrays, run the union merge, diff it against
 * local — is provably wasted: it can only conclude "no delta". `opts.knownDigest` lets the caller name
 * the payload it last merged; when the digest matches we return immediately.
 *
 * TWO ways that match can be established, cheapest first:
 *   1. PROBE ({@link fetchRemoteSnapshotDigest}) — ask the Mac to NAME the digest of the snapshot it would serve. A
 *      ~90-byte round trip, so an unchanged pass never touches the ~23.9MB body at all. Best-effort: a
 *      desktop without the route, an unreachable host, or a Mac that would have to serialize to answer all
 *      yield nothing and we continue to (2). This is the whole point of the probe — its failure mode is
 *      the pre-probe behaviour, so it can only ever cost one wasted round trip.
 *   2. FETCH + digest — pull the body and digest it, as before. Still worth doing: it skips the parse,
 *      local read, merge and diff, and it's what repopulates the desktop's digest cache so the NEXT pass
 *      can take route (1).
 *
 * The digest alone is NOT sufficient to skip work — an unchanged REMOTE says nothing about LOCAL edits
 * made since. The caller is responsible for pairing it with a local-change check before trusting the
 * short-circuit, and for only offering `knownDigest` while that check holds (see `paired-callhome.ts`).
 * That contract is unchanged by the probe: the probe can only fire when a `knownDigest` was offered, so
 * the set of passes that skip is exactly the set that already skipped — we've made those passes cheaper,
 * not made more of them skip. In particular nothing here can skip an UPLOAD the caller would otherwise
 * have made.
 */
export async function computeDeviceSyncCached(
  params: { host: string; port: number | string; token: string; hosts?: string[] },
  opts: {
    timeoutMs?: number;
    knownDigest?: string;
    /** Digest probe; injectable for tests. Defaults to the real `/sync-digest.json` walk. */
    probe?: SnapshotDigestProbe;
    /** Per-host timeout for the probe (defaults to {@link DIGEST_PROBE_TIMEOUT_MS}). */
    probeTimeoutMs?: number;
    /**
     * Release the JS thread between the heavy SYNCHRONOUS phases of a CHANGED sync (digest, parse,
     * local read, merge). Without it those four steps run as ONE uninterrupted block after the
     * awaited fetch — on a production DB that's the ~0.5–1s stretch during which React Native can't
     * paint a frame or service a queued tap, which is what makes the app "feel blocked while syncing".
     * A `setTimeout(0)` yield between them lets RN dispatch a pending touch and paint the "Syncing…"
     * chip BETWEEN phases. PURELY a scheduling change — no data moves and no merge/apply semantics
     * change (each phase still runs to completion, in the same order, on the same inputs). Injected
     * only by the background call-home (`paired-callhome.ts`); the manual/QR and desktop-as-puller
     * paths pass none and stay fully synchronous, so every existing caller and test is unaffected.
     * Skipped entirely on the digest-probe short-circuit, which does none of this work.
     */
    yield?: () => Promise<void>;
  } = {},
): Promise<CachedDeviceSync> {
  // DESKTOP-AS-PULLER: same injected-JSON path computeDeviceSync honours (see its comment).
  const injected = (globalThis as { __dunbarSyncRemoteJson?: string }).__dunbarSyncRemoteJson;
  const hasInjected = typeof injected === 'string' && injected.length > 0;
  let resolved: ResolvedCoords = {
    host: String(params.host),
    port: params.port,
    token: String(params.token),
  };

  // (1) CHEAP PATH — only worth a round trip when the caller has a digest to compare against, and
  // meaningless against an injected body (the desktop-as-puller already holds the payload locally).
  if (opts.knownDigest !== undefined && !hasInjected) {
    const probe = opts.probe ?? fetchRemoteSnapshotDigest;
    let probed: Awaited<ReturnType<SnapshotDigestProbe>> = null;
    try {
      probed = await probe(params, { timeoutMs: opts.probeTimeoutMs });
    } catch {
      // The real probe never throws; belt-and-braces so an OPTIMISATION can never be the thing that fails
      // a sync. Falling through costs one wasted round trip.
      probed = null;
    }
    if (probed !== null && probed.digest === opts.knownDigest) {
      // The Mac vouches that the body it would serve is the one we already merged. Nothing was
      // downloaded, parsed, read, merged or pushed.
      return { unchanged: true, digest: probed.digest, resolved: probed.resolved, skippedTransfer: true };
    }
  }

  // (2) FULL FETCH — the pre-probe path, unchanged.
  const text = hasInjected
    ? (injected as string)
    : await fetchRemoteSnapshotText(params, opts.timeoutMs, {
        onResolved: (coords) => {
          resolved = coords;
        },
      });

  // Yield BEFORE each heavy synchronous phase (see `opts.yield`) so the JS thread can paint / service
  // a queued tap between them instead of hashing → parsing → reading → merging as one long block.
  const yieldThread = opts.yield;

  if (yieldThread) await yieldThread();
  const digest = snapshotDigest(text);
  if (opts.knownDigest !== undefined && opts.knownDigest === digest) {
    return { unchanged: true, digest, resolved, skippedTransfer: false };
  }

  if (yieldThread) await yieldThread();
  const remote = parsePulledSnapshot(text);
  if (yieldThread) await yieldThread();
  const local = readLocalSnapshot();
  if (yieldThread) await yieldThread();
  return { unchanged: false, digest, resolved, result: mergeDatabases(local, remote), remote, local };
}

/**
 * Re-run the union with the user's circle-conflict choices and COMMIT it to the local DB. Returns the
 * final {@link MergeResult}. After this, the local device holds the full union; the peer converges by
 * pulling this device's now-merged snapshot (served under the same session).
 */
export function applyDeviceSync(
  local: DbSnapshot,
  remote: DbSnapshot,
  resolution?: CircleResolution,
): MergeResult {
  const result = mergeDatabases(local, remote, resolution);
  applyMergedSnapshot(result.merged);
  return result;
}

/**
 * PURE half of {@link applyDeviceSync}: compute the union (merged snapshot + circle conflicts + stats)
 * WITHOUT touching the local DB. Cheap CPU-only work. Split out so the UI can read the resulting stats
 * and advance to the "combined" summary on the next frame BEFORE paying for the heavy local commit;
 * {@link commitDeviceSync} then applies the same merged snapshot after paint.
 */
export function computeDeviceMerge(
  local: DbSnapshot,
  remote: DbSnapshot,
  resolution?: CircleResolution,
): MergeResult {
  return mergeDatabases(local, remote, resolution);
}

/**
 * COMMIT half of {@link applyDeviceSync}: write an already-computed merged snapshot to the live local
 * DB. This is the heavy synchronous SQLite transaction (one upsert per row over the whole union), so
 * callers run it AFTER the optimistic UI advance (post-paint) rather than blocking the tap on it.
 */
export function commitDeviceSync(merged: DbSnapshot): void {
  const startedAt = Date.now();
  applyMergedSnapshot(merged);
  // Row counts alongside the span, because "the apply was slow" and "the apply had a lot to write" are
  // different findings and a capture that only has the duration can't tell them apart. Debug-gated.
  notePerf(
    `sync apply ${Date.now() - startedAt}ms people=${merged.people.length} touchpoints=${merged.touchpoints.length}`,
  );
}

/**
 * Pull the union from the MERGER and apply it to THIS device — the passive-peer half of the
 * closed-loop handshake. Called when the merger triggers our `/sync-converge`. Re-merges (rather than
 * blind-replaces) so it stays non-destructive even against concurrent local edits; because the merger
 * pinned every resolved circle (`circleLocked=1`), this second pass has NO open conflicts (the pinned
 * side auto-wins), so it applies without asking. Idempotent: re-running lands on the same union.
 */
export async function convergeFromMerger(
  merger: ConvergeCoords,
  opts: { timeoutMs?: number } = {},
): Promise<MergeResult> {
  const { local, remote } = await computeDeviceSync(
    { host: String(merger.host), port: merger.port, token: String(merger.token) },
    opts,
  );
  return applyDeviceSync(local, remote);
}

/**
 * Merger → peer: ask the peer to converge by calling `GET /sync-converge` on its LAN server, passing
 * back this device's own coords so the peer can pull our union. Fire-and-forget by nature (the peer
 * pulls async); resolves true on a 2xx ack, false otherwise, and never throws so a convergence hiccup
 * can't break the merger's own (already-applied) result.
 */
export async function requestPeerConverge(
  peer: ConvergeCoords,
  self: ConvergeCoords,
  timeoutMs = 15000,
): Promise<boolean> {
  const url = buildConvergeUrl(peer, self);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // Log the trigger (host/port + whether a ctoken is present — never the raw token) so the phone's
  // Metro/device log proves it actually called the desktop's /sync-converge and with what coords.
  console.log(
    `[sync] peer converge → ${peer.host}:${peer.port}/sync-converge · self=${self.host}:${self.port} · ctoken=${self.token ? 'present' : 'MISSING'}`,
  );
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json', ...clientIdentityHeaders(), ...syncDebugHeaders() },
    });
    // Surface the converge ack — OK or not — so a "combined here but not there" outcome isn't invisible.
    // The caller still degrades gracefully (guides the user to finish on the peer) if it's not OK.
    if (res.ok) {
      console.log(`[sync] peer converge ack ${res.status} from ${peer.host}:${peer.port}`);
    } else {
      console.warn(`[sync] peer converge returned non-OK ${res.status} from ${peer.host}:${peer.port}`);
    }
    return res.ok;
  } catch (err) {
    // Never throw (a converge hiccup must not undo the already-applied local union), but DON'T stay
    // silent: log so a genuinely failed return hop is diagnosable instead of vanishing.
    console.warn(`[sync] peer converge request FAILED to ${peer.host}:${peer.port}`, err);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Merger → peer: DURABLE converge return-leg. PUSH this device's whole (already-merged) DB to the peer
 * via `POST /sync-push` — an OUTBOUND transfer that finishes INSIDE the active call-home, so it isn't
 * exposed to the iOS suspension that kills the inbound pull (the desktop reaching back into the phone's
 * ephemeral server). Reads the live consistent bytes exactly like the server body, then hands them to
 * the native push client. Resolves true when the peer hydrated (2xx); returns false — never throws —
 * when the peer predates the route (404) or the push fails, so the caller can cleanly fall back to
 * {@link requestPeerConverge}'s pull without disturbing the merger's already-applied local union.
 */
export async function pushFullDbToPeer(
  peer: ConvergeCoords,
  opts: { timeoutMs?: number; yield?: () => Promise<void> } = {},
): Promise<boolean> {
  const { pushFullDb } = require('./full-db-server') as typeof import('./full-db-server.native');
  let bytes: Uint8Array;
  try {
    // Serialized in awaitable phases (see readDatabaseSnapshotBytesAsync) so the VACUUM and the ~20MB
    // read don't hold the JS thread as one block while the user is looking at the app.
    bytes = (await readDatabaseSnapshotBytesAsync({ yield: opts.yield })).bytes;
  } catch (err) {
    console.warn('[sync] push: could not read local DB bytes — falling back to pull', err);
    return false;
  }
  // DEV-only: surface the phone's-eye-view of the pooled contributions this push carries (needs an OTA
  // + reload to appear; the desktop logs the SAME payload immediately on receipt). Never disturbs the push.
  logOutgoingSharedContributions(bytes.length);
  const uploadStartedAt = Date.now();
  try {
    const { status, contributions } = await pushFullDb({
      host: String(peer.host),
      port: peer.port,
      token: String(peer.token),
      bytes,
      timeoutMs: opts.timeoutMs,
    });
    notePerf(`sync upload ${bytes.length}B ${Date.now() - uploadStartedAt}ms`);
    console.log(`[sync] push → ${peer.host}:${peer.port}/sync-push OK (${status}) · ${bytes.length} bytes`);
    // DURABLE RETURN LEG: apply the desktop's post-merge pooled contributions the ack just carried back
    // (see applyIncomingSharedContributions) — otherwise this device is left with only its own pre-push
    // rows even though the desktop's merge produced a larger union (see module docs above).
    applyIncomingSharedContributions(contributions);
    return true;
  } catch (err) {
    const code = (err as { code?: string })?.code;
    notePerf(`sync upload ${bytes.length}B ${Date.now() - uploadStartedAt}ms (failed)`);
    console.warn(
      `[sync] push → ${peer.host}:${peer.port}/sync-push failed (${code ?? 'ERR'}) — falling back to pull`,
      err,
    );
    return false;
  }
}

/**
 * Start the phone's "Sync devices" LAN server (NATIVE-ONLY). Serves the live JSON snapshot + full DB +
 * suppressed list under one one-time token, advertises a `mode=syncdevices` deep link, and — when a
 * peer that merged the union calls back on `/sync-converge` — pulls that union so THIS phone converges
 * too. Returns the handle (host/port/token/deepLink/stop) so the screen can show a copyable link.
 */
export function startSyncDevicesServer(
  opts: { onConverged?: () => void; onConvergeError?: (err: unknown) => void } = {},
): Promise<FullDbServerHandle> {
  const { startFullDbServer: start } = require('./full-db-server') as typeof import('./full-db-server.native');
  return start({
    getBytes: () => readDatabaseSnapshotBytes().bytes,
    getSuppressedJson: () => readSuppressedIdentitiesJson(),
    getSnapshotJson: () => readLocalSnapshotJson(),
    deepLinkMode: 'syncdevices',
    onConverge: (merger) => {
      void (async () => {
        try {
          await convergeFromMerger(merger);
          opts.onConverged?.();
        } catch (err) {
          opts.onConvergeError?.(err);
        }
      })();
    },
  });
}

// ── INGEST (pull a peer's whole DB onto this device) ─────────────────────────

/**
 * Fetch a peer's full database over the LAN (`GET /db.sqlite?token=…`). Validates the response is a
 * real SQLite file before returning its bytes. Throws readable, user-facing errors on
 * timeout/403/non-OK/garbage.
 */
export async function fetchFullDbBytes(
  params: { host: string; port: number | string; token: string },
  timeoutMs = 30000,
): Promise<Uint8Array> {
  const url = buildFullDbUrl({ host: String(params.host), port: params.port, token: params.token });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/octet-stream', ...clientIdentityHeaders(), ...syncDebugHeaders() },
    });
  } catch {
    throw new Error('Couldn’t reach your other device — are both on the same Wi-Fi?');
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 403) throw new Error('That code expired or was already used. Create a new one.');
  if (!res.ok) throw new Error(`Your other device responded ${res.status}.`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!looksLikeSqlite(bytes)) throw new Error('That response wasn’t a Dunbar database.');
  return bytes;
}

// ── RELAY-ONLY REGISTRY + CONTRIBUTION PRESERVATION (across a full-DB replace) ─
// `shared_circles` + `shared_circle_members` are this device's LOCAL relay state — the circle content
// KEY (`circleKey`, stored nowhere else) plus the membership the shared-circles sync needs. They are
// DELIBERATELY excluded from the device-sync snapshot (see `readLocalSnapshot`), yet a full-DB replace
// (`installDatabaseBytes`, the `mode=fulldb` mirror) swaps in the PEER's whole DB — whose copy of these
// tables is the peer's own rows, not ours. Without preservation the peer's bytes clobber this device's
// registry while the `shared_circle_for:*` mapping (carried in the synced `settings`) survives, so the
// board keeps a column marked "shared" whose registry + key are gone. We snapshot the registry BEFORE
// the swap and re-assert it AFTER (reopening the freshly-installed file), mirroring the desktop's
// `hydrateFromBytes` — so a full-DB replace treats these relay-only tables as device-local, exactly as
// the JSON snapshot does.
// `shared_circle_op_cursors` is this device's PER-DEVICE relay-consumption watermark (see the table's
// docs in `data/schema.ts`) — like the registry it is relay state this device owns, never crosses to the
// peer, and must survive a full-DB replace that swaps in the peer's bytes. Preserved LOCAL-WINS with the
// registry so a full-DB adopt keeps THIS device's cursors rather than the peer's; a circle newly adopted
// from the peer simply has no cursor row here, so `getOpCursor` reads 0 and re-pulls the whole op log.
// `shared_circle_outbox` is this device's queue of relay ops it has committed locally but not yet had
// ACKED (see the table's docs in `data/schema.ts`). It is per-device by construction — the peer never
// owed those sends — and losing it to a byte-swap would silently strip the retry from every change made
// while offline, re-opening the exact non-propagation the outbox exists to close. Preserved LOCAL-WINS
// with the registry, and idempotent on a self round-trip.
const RELAY_REGISTRY_TABLES = [
  'shared_circles',
  'shared_circle_members',
  'shared_circle_op_cursors',
  'shared_circle_outbox',
] as const;

// The pooled-contribution rows (`shared_circle_contributions`) are ALSO device-local for full-DB sync
// purposes — they ride NO device-sync JSON snapshot (they're not in `DbSnapshot`), so a full-DB
// replace (the `/sync-push` return-leg, the `mode=fulldb` pull) that swaps in the PEER's whole DB
// would otherwise clobber this table with the peer's copy — dropping every contribution the peer's
// bytes lack (the exact "older/both contributions disappear after a sync" data-loss). Unlike the
// registry (which is local-wins, since it's the same participant's relay state on both devices), a
// contribution is real, per-device DATA that changes over time, so it must be UNIONED with ROW-LEVEL
// last-writer-wins by `updated_at` — keyed per row id (`<circle>:<participant>:<localContribId>`, i.e.
// per (circle, person)) — so BOTH devices' contributions survive and a row is only dropped when the
// OTHER side genuinely holds a NEWER tombstone/edit for it, never merely because it lacks the row.
const SHARED_CONTRIB_TABLE = 'shared_circle_contributions' as const;

// `shared_circle_evictions` — one member's removal of a contribution ANOTHER member contributed — is
// relay data of exactly the same kind as a contribution: it rides no JSON snapshot, it changes over
// time, and it is tombstone-able. So it gets the same ROW-LEVEL last-writer-wins union rather than the
// registry's local-wins replace: both devices' evictions survive a byte-swap, and a newer un-evict from
// the peer is never clobbered by an older local eviction. Without this a full-DB replace would resurrect
// contacts every member had already removed from the pool.
const SHARED_EVICTION_TABLE = 'shared_circle_evictions' as const;

/** Relay tables merged row-by-row under last-writer-wins (rather than restored local-wins). */
const LWW_PRESERVED_TABLES = [SHARED_CONTRIB_TABLE, SHARED_EVICTION_TABLE] as const;

/** Relay/contribution tables snapshotted before a full-DB replace so the swap can't silently wipe them. */
const PRESERVED_TABLES = [...RELAY_REGISTRY_TABLES, ...LWW_PRESERVED_TABLES] as const;

/**
 * Pseudo-table under which this device's per-device `settings` rows are carried in a
 * {@link RegistrySnapshot}. Not a real table: `settings` is a genuinely SHARED table with a handful of
 * per-device rows in it (see `data/device-local-settings.ts`), so preserving it wholesale would strand every
 * real setting change the peer made — the preservation has to be ROW-level, keyed by the classifier.
 *
 * `readLocalSnapshotJson` already keeps these keys out of the JSON body, but a full-DB replace adopts the
 * peer's RAW BYTES, which carry the peer's whole `settings` table — so without this the byte path still
 * overwrites this device's cursors with the desktop's, which is both wrong on its own terms (this phone's
 * calendar diagnostic would describe the Mac's calendars) and re-opens the drift the body filter closes.
 * The desktop does the same thing on its side of the same swap (`restoreDeviceLocalSettings` in `appdb.js`).
 */
const DEVICE_LOCAL_SETTINGS_KEY = '__device_local_settings' as const;

type RegistrySnapshot = Record<string, Record<string, unknown>[]>;

/**
 * Bring a freshly-installed PEER database forward far enough to accept this device's preserved rows.
 * Only the relay-side additions matter here — everything else is re-applied by `createSchema()` on the
 * reload that follows — and every statement is an idempotent no-op against an up-to-date peer.
 * Best-effort per statement so an unexpected failure degrades to "that row can't be restored" rather
 * than "nothing can".
 */
function ensureSchemaForRestore(handle: { runSync: (sql: string, params?: unknown[]) => unknown }): void {
  const statements = [
    `CREATE TABLE IF NOT EXISTS shared_circle_outbox (
       id TEXT PRIMARY KEY NOT NULL,
       shared_circle_id TEXT NOT NULL,
       kind TEXT NOT NULL,
       subject_id TEXT NOT NULL,
       updated_at INTEGER NOT NULL,
       created_at INTEGER NOT NULL
     )`,
    `CREATE TABLE IF NOT EXISTS shared_circle_evictions (
       id TEXT PRIMARY KEY NOT NULL,
       shared_circle_id TEXT NOT NULL,
       contributor_id TEXT NOT NULL,
       target_contribution_id TEXT NOT NULL,
       updated_at INTEGER NOT NULL,
       revoked INTEGER NOT NULL DEFAULT 0
     )`,
    'ALTER TABLE shared_circle_contributions ADD COLUMN re_added_at INTEGER',
  ];
  for (const sql of statements) {
    try {
      handle.runSync(sql);
    } catch {
      // Already present (the ALTER is the common case) — nothing to do.
    }
  }
}

/** Read this device's relay-only registry + contribution rows before the swap drops them. [] per table on any error. */
function snapshotRelayRegistry(): RegistrySnapshot {
  const snapshot: RegistrySnapshot = {};
  const handle = expoDb as { getAllSync?: (sql: string) => Record<string, unknown>[] } | null;
  for (const table of PRESERVED_TABLES) {
    try {
      snapshot[table] = handle?.getAllSync?.(`SELECT * FROM ${table}`) ?? [];
    } catch {
      // A fresh/unseeded DB may not have the table yet — treat as an empty registry.
      snapshot[table] = [];
    }
  }
  // Row-level, not table-level — see DEVICE_LOCAL_SETTINGS_KEY.
  try {
    const rows = handle?.getAllSync?.('SELECT key, value FROM settings') ?? [];
    snapshot[DEVICE_LOCAL_SETTINGS_KEY] = rows.filter(
      (row) => typeof row.key === 'string' && isDeviceLocalSettingKey(row.key),
    );
  } catch {
    snapshot[DEVICE_LOCAL_SETTINGS_KEY] = [];
  }
  return snapshot;
}

/**
 * Re-assert a snapshotted registry over the freshly-installed DB (LOCAL-WINS UNION): restore every row
 * the peer's bytes dropped, keep any the peer additionally carried, overwrite a row present on both with
 * THIS device's copy (INSERT OR REPLACE), and prune any `shared_circle_for:*` mapping now left without a
 * registry row. ALSO unions this device's pooled `shared_circle_contributions` back over the peer's
 * bytes, but with ROW-LEVEL last-writer-wins (a strictly-newer `updated_at` wins) rather than local-wins,
 * so both devices' contributions survive and a newer remote edit/tombstone is never clobbered by an older
 * local row. Reopens the newly-written file via a fresh synchronous handle (the module `expoDb` was
 * closed by {@link installDatabaseBytes}, and the reload reopens later) and closes it again. Best-effort
 * and idempotent; a no-op when the registry was empty, so the common (no shared circles) path never
 * pays for a reopen. Native-only.
 */
function restoreRelayRegistry(snapshot: RegistrySnapshot): void {
  const hasRegistry = RELAY_REGISTRY_TABLES.some((t) => (snapshot[t]?.length ?? 0) > 0);
  const hasContribs = LWW_PRESERVED_TABLES.some((t) => (snapshot[t]?.length ?? 0) > 0);
  const hasDeviceLocal = (snapshot[DEVICE_LOCAL_SETTINGS_KEY]?.length ?? 0) > 0;
  // Reopen ONLY when there's something to preserve — the common (no shared circles) path never pays
  // for a reopen. Contributions count too: a device can hold pooled rows even without a registry row. So do
  // per-device settings, which every device that has ever launched holds at least one of (`app_run_count`),
  // so in practice this now always reopens — cheap next to the ~23.9MB write that just happened.
  if (!hasRegistry && !hasContribs && !hasDeviceLocal) return;
  try {
    const { openDatabaseSync } = require('@/data/native-sqlite') as typeof import('@/data/native-sqlite');
    const fresh = openDatabaseSync('dunbar.db') as unknown as {
      runSync: (sql: string, params?: unknown[]) => unknown;
      getAllSync?: (sql: string) => Record<string, unknown>[];
      closeSync?: () => void;
    };
    try {
      // SCHEMA-FORWARD FIRST. This runs on the PEER's freshly-installed bytes, BEFORE the reload
      // re-runs `createSchema()`, so a peer on an older build can hand us a DB that simply has no
      // `shared_circle_outbox` table and no `shared_circle_contributions.re_added_at` column. Without
      // this the very first restore INSERT would throw and abort the whole preservation — taking the
      // contribution union down with it, which is precisely the data loss this function exists to
      // prevent. Both statements are idempotent no-ops on an up-to-date peer.
      ensureSchemaForRestore(fresh);
      for (const table of RELAY_REGISTRY_TABLES) {
        for (const row of snapshot[table] ?? []) {
          const cols = Object.keys(row);
          if (cols.length === 0) continue;
          const placeholders = cols.map(() => '?').join(', ');
          try {
            fresh.runSync(
              `INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`,
              cols.map((c) => row[c]),
            );
          } catch {
            // Best-effort per row — one unrestorable row must not abort adopting the peer's DB.
          }
        }
      }
      // SHARED→PERSONAL CONVERSION: bump `updated_at` on the circles whose shared mapping is about to
      // be pruned (they revert to plain personal circles) so the reverted circle's live edit time beats
      // a STALE peer tombstone on the next device-sync — otherwise a locked personal-circle move made on
      // another device can be orphaned to Network (see resolveCircleRegistry in db-merge.ts). Runs BEFORE
      // the DELETE, while the `shared_circle_for:*` rows still name the keys. Mirrors the desktop's
      // pruneOrphanedSharedCircleMappings. Idempotent: after the DELETE a re-run matches nothing.
      const now = Date.now();
      fresh.runSync(
        'UPDATE circles SET updated_at = ? WHERE key IN (' +
          "SELECT substr(key, length('shared_circle_for:') + 1) FROM settings " +
          "WHERE key LIKE 'shared_circle_for:%' AND value NOT IN (SELECT id FROM shared_circles))",
        [now],
      );
      // Write an un-share TOMBSTONE (stamped now) for each orphaned mapping BEFORE deleting it, so the
      // un-share PROPAGATES and is comparable by last-write-wins (mergeSettings in db-merge.ts) instead
      // of vanishing as a silent hard-delete that a peer just re-adds. Grow-only + idempotent. Mirrors
      // the desktop's pruneOrphanedSharedCircleMappings.
      fresh.runSync(
        'INSERT INTO settings (key, value) ' +
          "SELECT 'shared_circle_for_tomb:' || substr(key, length('shared_circle_for:') + 1), ? " +
          "FROM settings WHERE key LIKE 'shared_circle_for:%' AND value NOT IN (SELECT id FROM shared_circles) " +
          'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        [String(now)],
      );
      // Drop the companion share-at stamp for those same (now un-shared) circle keys.
      fresh.runSync(
        "DELETE FROM settings WHERE key LIKE 'shared_circle_for_at:%' AND " +
          "substr(key, length('shared_circle_for_at:') + 1) IN (" +
          "SELECT substr(key, length('shared_circle_for:') + 1) FROM settings " +
          "WHERE key LIKE 'shared_circle_for:%' AND value NOT IN (SELECT id FROM shared_circles))",
      );
      // Drop mappings whose shared circle has no registry row (already-diverged cleanup + a mapping that
      // rode the snapshot onto a device with no matching registry). Kept if a row was just restored.
      fresh.runSync(
        "DELETE FROM settings WHERE key LIKE 'shared_circle_for:%' AND value NOT IN (SELECT id FROM shared_circles)",
      );
      // UNION this device's pooled contributions back over the peer's bytes with ROW-LEVEL
      // last-writer-wins (see SHARED_CONTRIB_TABLE): INSERT the row when the peer's bytes lack it,
      // and on an id collision OVERWRITE only when THIS device's row is strictly newer
      // (`excluded.updated_at > existing.updated_at`). So both devices' contributions survive, a
      // newer remote edit/tombstone is never clobbered by an older local row, and a re-sync is
      // idempotent (equal stamps → no-op). Runs LAST so a restored registry is already in place.
      for (const row of snapshot[SHARED_CONTRIB_TABLE] ?? []) {
        upsertContributionRowLww(fresh, row);
      }
      // Evictions ride the same rule (see SHARED_EVICTION_TABLE) but need no id canonicalization —
      // they were minted circle-scoped from the start.
      for (const row of snapshot[SHARED_EVICTION_TABLE] ?? []) {
        upsertRelayRowLww(fresh, SHARED_EVICTION_TABLE, row, String(row.id ?? ''));
      }
      // Put THIS device's per-device cursors back and drop the peer's. Not a local-wins union like the
      // registry: a peer's cursor is not the same state seen from another device, it is a reading of a source
      // this device does not have, so keeping one where we hold no value of our own would be adopting a
      // meaningless number. Hence DELETE across the whole classified key space first (which is why it can't
      // be a `key IN (…)` over our own rows — the prefix family has no fixed key list), then re-insert ours.
      // Leaves these rows EXACTLY as they were, which is what the body filter assumes.
      for (const row of fresh.getAllSync?.('SELECT key FROM settings') ?? []) {
        const key = row.key;
        if (typeof key === 'string' && isDeviceLocalSettingKey(key)) {
          fresh.runSync('DELETE FROM settings WHERE key = ?', [key]);
        }
      }
      for (const row of snapshot[DEVICE_LOCAL_SETTINGS_KEY] ?? []) {
        fresh.runSync('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [
          row.key,
          row.value,
        ]);
      }
    } finally {
      fresh.closeSync?.();
    }
  } catch {
    // Best-effort — a preservation hiccup must not break adopting the peer's DB.
  }
}

/**
 * Row-level last-writer-wins upsert of ONE `shared_circle_contributions` row via any `runSync`-capable
 * handle: INSERT the row if its (canonicalized) id is absent, and on a collision OVERWRITE only when
 * `row.updated_at` is strictly newer than what's already there. Shared by {@link restoreRelayRegistry}
 * (re-asserting THIS device's pre-swap snapshot over a freshly-installed peer DB) and
 * {@link applyIncomingSharedContributions} (applying rows the desktop's `/sync-push` ack just handed
 * back) — the two places this device's pooled contributions ever get merged with a peer's. Best-effort
 * per row; a malformed row (missing `id`/`updated_at`) or a thrown `runSync` is swallowed so one bad
 * row can't abort the rest.
 */
function upsertContributionRowLww(
  handle: { runSync: (sql: string, params?: unknown[]) => unknown },
  row: Record<string, unknown>,
): void {
  const cols = Object.keys(row);
  if (cols.length === 0 || !cols.includes('updated_at') || !cols.includes('id')) return;
  // Canonicalize the id to the circle-scoped Case-B form (`<circle>:<pid>:<local>`) BEFORE re-inserting,
  // mirroring the SCOPE_SHARED_CONTRIBUTION_IDS migration. A row carrying the legacy `<pid>:<local>`
  // form would otherwise resurrect an id the local schema's migration already rewrote — a duplicate.
  const circleId = typeof row.shared_circle_id === 'string' ? row.shared_circle_id : '';
  const rawId = String(row.id);
  const scopedId = circleId && !rawId.startsWith(`${circleId}:`) ? `${circleId}:${rawId}` : rawId;
  upsertRelayRowLww(handle, SHARED_CONTRIB_TABLE, row, scopedId);
}

/**
 * The table-agnostic core of {@link upsertContributionRowLww}: INSERT `row` into `table` under the
 * given `id`, and on a collision overwrite ONLY when the incoming `updated_at` is strictly newer.
 * Shared by the pooled contributions and the evictions that hide them, both of which converge on the
 * same rule. Best-effort per row (a missing `id`/`updated_at`, or a thrown `runSync`, is swallowed).
 */
function upsertRelayRowLww(
  handle: { runSync: (sql: string, params?: unknown[]) => unknown },
  table: string,
  row: Record<string, unknown>,
  id: string,
): void {
  const cols = Object.keys(row);
  if (cols.length === 0 || !cols.includes('updated_at') || !cols.includes('id') || !id) return;
  const placeholders = cols.map(() => '?').join(', ');
  const updates = cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ');
  try {
    handle.runSync(
      `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders}) ` +
        `ON CONFLICT(id) DO UPDATE SET ${updates} ` +
        `WHERE excluded.updated_at > ${table}.updated_at`,
      cols.map((c) => (c === 'id' ? id : row[c])),
    );
  } catch {
    // Best-effort per row — one malformed row must not abort the rest.
  }
}

/**
 * Apply the desktop's post-merge `shared_circle_contributions` rows returned in the `/sync-push`
 * acknowledgement (the DURABLE return leg — see {@link pushFullDbToPeer} and `parsePushAck` in
 * `full-db-wire.ts`) onto THIS device's LIVE database, with the SAME row-level last-writer-wins union
 * {@link restoreRelayRegistry} applies across a full-DB replace: insert a row this device lacks, and on
 * an id collision overwrite ONLY when the incoming row is strictly newer.
 *
 * This closes the propagation gap: after a push, only the tables riding the lightweight JSON snapshot
 * (people/circles/touchpoints/settings, merged by `commitDeviceSync`) converged bidirectionally —
 * `shared_circle_contributions` rides NO snapshot (it's device-local for that path, by design), so the
 * desktop's larger merged pool (rows from OTHER contributors this device never pushed) had no way back
 * down. Unlike {@link restoreRelayRegistry}, this writes through the LIVE `expoDb` handle directly (no
 * reopen) — the push doesn't swap the local DB, so the module-level handle is already open. Best-effort:
 * a closed/missing DB or an empty `rows` list is a silent no-op, never a throw.
 *
 * SUPPRESSED like the snapshot apply. These rows arrive FROM the peer as the RETURN LEG of a sync this
 * device just ran — they are the sync's own convergence write, not a local user edit, so they must not
 * advance the store's user-data version. Both return legs land here (the `/sync-push` ack in
 * {@link pushFullDbToPeer} and the pull-based `/sync-converge-contributions` POST wired in
 * {@link startFullDbServer}), and both run AFTER `applyMergedSnapshot` has closed its own
 * `runWhileApplyingSyncSnapshot` scope — so without this wrapper every pass ended by bumping
 * `getUserDataVersion()` past the value the paired call-home had just paired its digest with, the
 * `lastMergedVersion === versionBefore` gate never held again, and the phone re-pulled the whole ~23.9MB
 * snapshot forever instead of probing `/sync-digest.json`. A genuine LOCAL contribution edit is made
 * outside this scope and still counts. UI notifications are NOT suppressed, so screens still refresh.
 */
export function applyIncomingSharedContributions(rows: PushAckContributionRow[]): void {
  if (rows.length === 0) return;
  const handle = expoDb as { runSync?: (sql: string, params?: unknown[]) => unknown } | null;
  if (!handle || typeof handle.runSync !== 'function') return;
  runWhileApplyingSyncSnapshot(
    () => {
      for (const row of rows) {
        upsertContributionRowLww(handle as { runSync: (sql: string, params?: unknown[]) => unknown }, row);
      }
    },
    // One row per contribution, declared so the scope's accounting doesn't depend on `total_changes()`
    // being usable on this platform (see `withSuppressionScope` in `data/store.ts`).
    rows.length,
  );
  // The native change listener (enableChangeListener: true) fires per-row on a real device, but bump
  // explicitly too (mirrors paired-desktop.ts) so the "shared circles" screens refresh even in a host
  // without that listener wired (e.g. the desktop's own sql.js-backed app view, if it ever pushes).
  bumpVersion();
}

/**
 * Install pulled bytes as the live database file. Closes the current expo-sqlite handle, removes any
 * WAL/SHM sidecars (so a stale journal can't be replayed over the new file), and writes the bytes to
 * the canonical DB path. A reload (see {@link ingestFullDbFromLan}) then reopens on the new file and
 * re-runs `createSchema()`/migrations. Native-only.
 *
 * Preserves the relay-only registry (`shared_circles`/`shared_circle_members`) across the swap so a
 * genuinely-shared circle keeps its registry + `circleKey`, and prunes any stale `shared_circle_for:*`
 * mapping — see {@link RELAY_REGISTRY_TABLES}. The registry snapshot is read BEFORE the handle closes.
 *
 * Announces the swap through {@link noteLocalDatabaseReplaced} so module-scoped caches keyed to the OLD
 * database are void from here on. In practice {@link ingestFullDbFromLan} reloads the bundle immediately
 * after, which would clear them anyway — but that is a property of the caller, not of this function: a
 * reload that fails or is injected (tests, a deferred restart) leaves this process holding a swapped
 * database and live caches describing the previous one. Stating it here makes the guarantee belong to
 * the swap itself.
 *
 * Ordered after the two validation guards, which throw without touching anything, and before the first
 * irreversible step — so the announcement covers every path that actually modifies the file.
 */
export function installDatabaseBytes(bytes: Uint8Array): void {
  if (Platform.OS === 'web') throw new Error('Full-DB ingest is a native-only operation.');
  if (!looksLikeSqlite(bytes)) throw new Error('Refusing to install non-SQLite bytes as the database.');
  noteLocalDatabaseReplaced();
  const registrySnapshot = snapshotRelayRegistry();
  try {
    (expoDb as { closeSync?: () => void } | null)?.closeSync?.();
  } catch {
    // Best-effort — the reload reopens the DB cleanly regardless of close state.
  }
  const base = getDatabaseFilePath();
  for (const suffix of ['-wal', '-shm']) {
    try {
      const side = new File(base + suffix);
      if (side.exists) side.delete();
    } catch {
      // Sidecar may not exist; ignore.
    }
  }
  const target = new File(base);
  try {
    if (target.exists) target.delete();
  } catch {
    // Fall through to (re)create + write.
  }
  target.create({ intermediates: true });
  target.write(bytes);
  // Re-assert this device's relay registry over the just-installed peer DB (local-wins union) and prune
  // stale shared-circle mappings. No-op when there was no registry (the common path).
  restoreRelayRegistry(registrySnapshot);
}

export type IngestResult = { bytes: number };

/**
 * Pull a peer's whole database over the LAN, install it, and reload so the app reopens on the new file
 * and re-runs `createSchema()`/migrations (upgrading a slightly-older schema). One-directional
 * (peer → this device). Native-only. Pass `opts.reload` in tests to avoid the real bundle reload.
 */
export async function ingestFullDbFromLan(
  params: { host: string; port: number | string; token: string },
  opts: { reload?: () => Promise<void>; timeoutMs?: number } = {},
): Promise<IngestResult> {
  if (Platform.OS === 'web') throw new Error('Full-DB ingest is a native-only operation.');
  const bytes = await fetchFullDbBytes(params, opts.timeoutMs);
  installDatabaseBytes(bytes);
  await (opts.reload ?? reloadApp)();
  return { bytes: bytes.length };
}

async function reloadApp(): Promise<void> {
  // Reopen the DB on the freshly-installed file and re-run createSchema()/migrations by reloading the
  // JS bundle. expo-updates is already a dependency and web-safe; lazy-required so unit tests that
  // inject their own reload never touch it.
  const Updates = require('expo-updates') as { reloadAsync: () => Promise<void> };
  await Updates.reloadAsync();
}

// ── SERVE (native-only; platform-resolved) ───────────────────────────────────

/**
 * Start a single-use LAN server that serves a fresh, consistent snapshot at `/db.sqlite?token=…`.
 * NATIVE-ONLY / NOT OTA-SAFE — needs react-native-tcp-socket + expo-network (a dev client / EAS
 * rebuild). The platform-resolved `.web.ts` stub throws on the desktop bundle (the Electron shell
 * serves its own DB instead). Lazy-required so the native modules never load in web/tests unless this
 * is actually called on a device.
 */
export function startFullDbServer(
  opts: { host?: string | null; port?: number; token?: string } = {},
): Promise<FullDbServerHandle> {
  const { startFullDbServer: start } = require('./full-db-server') as typeof import('./full-db-server.native');
  return start({
    getBytes: () => readDatabaseSnapshotBytes().bytes,
    // Served at `GET /suppressed.json` under the same one-time token, so the desktop can pull the
    // deleted-identity list without the whole DB. Read live per request (never a stale capture).
    getSuppressedJson: () => readSuppressedIdentitiesJson(),
    // Served at `GET /sync-snapshot.json` for the non-destructive "Sync devices" union. Read live per
    // request so a peer that pulls AFTER this device applied its own merge converges to the union.
    getSnapshotJson: () => readLocalSnapshotJson(),
    // PULL-BASED converge RETURN-LEG: this is the server BOTH `paired-callhome.ts`'s pull fallback and
    // `import.tsx`'s manual scan stand up before triggering the desktop's `/sync-converge`. When the
    // desktop pulls + hydrates our `/db.sqlite` there, `shared_circle_contributions` gets a proper
    // row-level LWW merge on ITS SQLite side — a merged set this device (which only served its
    // PRE-merge bytes) never saw. The desktop POSTs that merged set back to THIS SAME server instance
    // at `/sync-converge-contributions`; apply it with the same union `/sync-push`'s ack uses. Closes
    // the gap left by a pull, which (unlike a push) has no return leg of its own.
    onContributions: (rows) => applyIncomingSharedContributions(rows),
    ...opts,
  });
}
