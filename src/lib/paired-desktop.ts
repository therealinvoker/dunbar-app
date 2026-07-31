/**
 * Paired-desktop record — the phone's memory of the one Mac it "calls home" to on open.
 *
 * A SINGLETON local record (`id = 'desktop'`): storing the peer so the phone can reconnect over the
 * LAN without re-scanning a QR each time. Typed read/write/clear helpers over the `paired_desktop`
 * table (see `data/schema.ts` + `data/ddl.ts`).
 *
 * CRITICAL — never synced: this record is NOT part of the `DbSnapshot` (`readLocalSnapshot` in
 * `sync-devices.ts` never reads this table), exactly like `import_events`. It is a per-device pairing
 * fact and must never cross a sync. The stored `token` is the same spike-grade LAN bearer token the QR
 * already carries — kept ON-DEVICE only.
 *
 * Uses the raw `expoDb` client directly (like `readSuppressedIdentities` in `db-handoff.ts`) rather
 * than Drizzle, so it stays a tiny, dependency-light module that degrades to a no-op / null when no DB
 * is open (web with no host client, or Jest without the stubbed client).
 */

import { expoDb } from '@/data/db';
import { bumpVersion } from '@/data/store';

/** The constant singleton primary key — one phone pairs with one Mac. */
export const PAIRED_DESKTOP_ID = 'desktop';

/** Default human label for the paired peer, matching the DDL column default. */
export const DEFAULT_PEER_LABEL = 'your Mac';

/** The typed paired-desktop record as the app reads it. */
export type PairedDesktop = {
  id: string;
  /** the desktop's last-known reachable LAN host; null until a connect resolves one */
  lastKnownHost: string | null;
  /** the desktop's last-known LAN port; null until a connect resolves one */
  lastKnownPort: number | null;
  /** the shared LAN token used to pair (same one the QR carried) — on-device only */
  token: string;
  /** human label for the peer shown in Settings */
  peerLabel: string;
  /** epoch ms the pairing was established */
  pairedAt: number;
  /** epoch ms of the most recent successful call-home connect; null until the first */
  lastSyncedAt: number | null;
};

/** The fields a caller supplies when persisting a new pairing (written automatically on a successful connect). */
export type PairInput = {
  host?: string | null;
  port?: number | string | null;
  token: string;
  peerLabel?: string;
  /** epoch ms; defaults to now. Injectable so tests are deterministic. */
  pairedAt?: number;
};

/** Raw DB row shape (snake_case columns) as SQLite returns it. */
type PairedDesktopDbRow = {
  id: string;
  last_known_host: string | null;
  last_known_port: number | null;
  token: string;
  peer_label: string;
  paired_at: number;
  last_synced_at: number | null;
};

/** Coerce a host/port pair to a nullable numeric port (QR params arrive as strings). */
function toPort(port: number | string | null | undefined): number | null {
  if (port === null || port === undefined || port === '') return null;
  const n = typeof port === 'number' ? port : Number(port);
  return Number.isFinite(n) ? n : null;
}

/**
 * Read the singleton paired-desktop record, or null when the phone isn't paired (or no DB is open).
 * Maps the snake_case row to the typed camelCase {@link PairedDesktop}.
 */
export function readPairedDesktop(): PairedDesktop | null {
  if (!expoDb) return null;
  const rows = expoDb.getAllSync<PairedDesktopDbRow>(
    'SELECT id, last_known_host, last_known_port, token, peer_label, paired_at, last_synced_at ' +
      'FROM paired_desktop WHERE id = ? LIMIT 1',
    [PAIRED_DESKTOP_ID],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    lastKnownHost: row.last_known_host ?? null,
    lastKnownPort: row.last_known_port ?? null,
    token: row.token,
    peerLabel: row.peer_label ?? DEFAULT_PEER_LABEL,
    pairedAt: row.paired_at,
    lastSyncedAt: row.last_synced_at ?? null,
  };
}

/** True when the phone currently remembers a paired desktop (drives auto call-home on open). */
export function isPaired(): boolean {
  return readPairedDesktop() !== null;
}

/**
 * Persist (or replace) the singleton pairing. Called automatically once a device connect+converge
 * succeeds (no separate opt-in) — pairing IS the connect. Idempotent upsert on the constant id, so
 * re-pairing just refreshes the record. Bumps the reactive store so the Settings status row updates.
 * No-op without a DB.
 */
export function writePairedDesktop(input: PairInput): void {
  if (!expoDb) return;
  const pairedAt = input.pairedAt ?? Date.now();
  expoDb.runSync(
    'INSERT INTO paired_desktop (id, last_known_host, last_known_port, token, peer_label, paired_at, last_synced_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(id) DO UPDATE SET last_known_host = excluded.last_known_host, ' +
      'last_known_port = excluded.last_known_port, token = excluded.token, peer_label = excluded.peer_label, ' +
      'paired_at = excluded.paired_at, last_synced_at = excluded.last_synced_at',
    [
      PAIRED_DESKTOP_ID,
      input.host ?? null,
      toPort(input.port),
      input.token,
      input.peerLabel ?? DEFAULT_PEER_LABEL,
      pairedAt,
      // A fresh pairing established via a just-completed sync IS a successful connect.
      pairedAt,
    ],
  );
  bumpVersion();
}

/**
 * Refresh the stored host/port + `last_synced_at` after a SUCCESSFUL call-home connect. No-op when the
 * phone isn't paired (never resurrects a forgotten pairing) or when no DB is open. Keeps the record
 * pointing at the reachable coords the snapshot was actually pulled from, so the next open reconnects
 * fast without falling back to mDNS.
 */
export function updatePairedDesktopConnection(coords: {
  host?: string | null;
  port?: number | string | null;
  syncedAt?: number;
}): void {
  if (!expoDb) return;
  if (!isPaired()) return;
  const syncedAt = coords.syncedAt ?? Date.now();
  expoDb.runSync(
    'UPDATE paired_desktop SET last_known_host = ?, last_known_port = ?, last_synced_at = ? WHERE id = ?',
    [coords.host ?? null, toPort(coords.port), syncedAt, PAIRED_DESKTOP_ID],
  );
  bumpVersion();
}

/**
 * FORGET the pairing (Settings ▸ Unpair). Stops the phone auto-calling-home on open. Bumps the
 * reactive store so the Settings status row reverts to "Not paired". No-op without a DB.
 */
export function clearPairedDesktop(): void {
  if (!expoDb) return;
  expoDb.runSync('DELETE FROM paired_desktop WHERE id = ?', [PAIRED_DESKTOP_ID]);
  bumpVersion();
}
