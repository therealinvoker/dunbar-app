import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { expoDb } from '@/data/db';

/**
 * Phase 2 — full-DB sync (phone → desktop), PHONE side.
 *
 * The desktop mirrors the phone's ENTIRE database. This module produces a CONSISTENT snapshot of the
 * live `dunbar.db` and reads its bytes, so a native LAN server can serve them at
 * `GET /db.sqlite?token=…` for the desktop to pull. It is the counterpart to the existing message-CSV
 * handoff (`messages-handoff.ts`), which stays unchanged — full-DB uses a DISTINCT endpoint + a
 * `mode=fulldb` flag on the QR so the old path keeps working.
 *
 * OTA-safety:
 *   - Reading the DB file path, taking a `VACUUM INTO` snapshot, and reading the bytes are all pure
 *     SQLite + expo-file-system → OTA-safe (no native rebuild needed).
 *   - Actually SERVING those bytes over the LAN needs an HTTP/TCP server in the app. React Native /
 *     Expo has no built-in server, so that step requires a native module (e.g. `react-native-tcp-
 *     socket` or `react-native-http-bridge`) and a custom dev client / rebuild — it is NOT OTA-safe.
 *     See {@link startFullDbServer}.
 */

const DATABASE_NAME = 'dunbar.db';

/** Distinct full-DB endpoint the phone server exposes (kept in sync with dunbar-desktop's dbSync). */
export const FULL_DB_PATH = '/db.sqlite';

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
  expoDb.execSync(`VACUUM INTO '${toFsPath(dest.uri)}'`);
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
 * Build the QR/deep-link the phone shows for a full-DB handoff. Reuses the existing
 * `dunbar://import?host&port&token` contract and adds `mode=fulldb` so the desktop knows to pull the
 * whole database from `/db.sqlite` instead of importing a message CSV.
 */
export function buildFullDbDeepLink(params: { host: string; port: number | string; token: string }): string {
  const { host, port, token } = params;
  const q = new URLSearchParams({
    host,
    port: String(port),
    token,
    mode: 'fulldb',
  });
  return `dunbar://import?${q.toString()}`;
}

/**
 * Start a single-use LAN server that serves the DB snapshot at `/db.sqlite?token=…`.
 *
 * NATIVE-ONLY / NOT OTA-SAFE: React Native has no built-in HTTP server. Wiring this up requires a
 * native TCP/HTTP module and a custom dev client / native rebuild. This function is intentionally a
 * guarded stub so the OTA-safe snapshot pipeline above stays usable and unit-tested today, and the
 * server can be dropped in behind the same contract when the native module is added. The desktop's
 * fetch/hydrate side (dunbar-desktop) is fully implemented and verified against a served snapshot.
 */
export function startFullDbServer(): never {
  throw new Error(
    'Serving the DB over the LAN requires a native HTTP/TCP server module (not OTA-safe). ' +
      'Add react-native-tcp-socket (or react-native-http-bridge) and a dev client, then serve the ' +
      'snapshot from readDatabaseSnapshotBase64() at /db.sqlite?token=… behind buildFullDbDeepLink().',
  );
}
