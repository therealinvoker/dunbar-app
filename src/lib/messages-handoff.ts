import { importSpreadsheetPeople } from '@/data/repository';
import { parseCsvText } from '@/lib/import-file';
import { rescoreInBackground } from '@/lib/scoring';

/** Deep-link params from `dunbar://import?host=…&port=…&token=…`. */
export type HandoffParams = {
  host?: string;
  port?: string;
  token?: string;
};

export type HandoffResult = {
  /** new people created */
  added: number;
  /** existing people whose signals (messages / last contact) changed */
  updated: number;
};

/** How long to wait for the Mac helper before giving up (ms). */
const FETCH_TIMEOUT_MS = 15_000;

/**
 * Human-readable failure reasons surfaced to the import screen. Thrown as the
 * `message` of a plain `Error` so the UI can show them verbatim.
 */
export const HandoffError = {
  badLink: 'That QR link was incomplete — try scanning it again.',
  unreachable:
    "Couldn't reach your Mac — make sure both devices are on the same Wi-Fi and the helper is still running.",
  forbidden: 'That link has expired or was already used — run the helper again for a fresh QR.',
  http: "Your Mac responded but the export couldn't be read — run the helper again.",
  empty: 'That export was empty — no people to import.',
} as const;

/**
 * Build the helper URL from the deep-link params, per the shared contract:
 * `http://<host>:<port>/messages.csv?token=<TOKEN>`. The token is
 * URL-encoded so unusual characters survive the query string.
 */
export function buildMessagesUrl({ host, port, token }: HandoffParams): string {
  if (!host || !port || !token) throw new Error(HandoffError.badLink);
  return `http://${host}:${port}/messages.csv?token=${encodeURIComponent(token)}`;
}

/**
 * Fetch the CSV the Mac helper is serving on the LAN, parse it through the
 * existing spreadsheet pipeline, and import the people. Triggers a background
 * rescore when anything changed. The helper is single-use (it dies after one
 * successful fetch), so this is expected to run exactly once per QR scan.
 */
export async function importMessagesFromMac(params: HandoffParams): Promise<HandoffResult> {
  const url = buildMessagesUrl(params);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'text/csv' },
      signal: controller.signal,
    });
  } catch {
    // Abort, DNS, connection refused, off-network, etc. all land here.
    throw new Error(HandoffError.unreachable);
  } finally {
    clearTimeout(timeout);
  }

  if (response.status === 403) throw new Error(HandoffError.forbidden);
  if (!response.ok) throw new Error(HandoffError.http);

  const text = await response.text();
  const rows = parseCsvText(text);
  if (rows.length === 0) throw new Error(HandoffError.empty);

  const { added, updated } = await importSpreadsheetPeople(rows);
  if (added > 0 || updated > 0) rescoreInBackground();

  return { added, updated };
}
