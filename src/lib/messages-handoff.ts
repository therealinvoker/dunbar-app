import { importSpreadsheetPeople, recomputeAllScores } from '@/data/repository';
import { notifyImportComplete } from '@/lib/circle-resort';
import { parseCsvText } from '@/lib/import-file';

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
  return importCsvText(text);
}

/**
 * Parse a Messages/WhatsApp CSV (the same shape the Mac helper produces) and import it through the
 * spreadsheet pipeline, triggering a background rescore + circle re-sort when anything changed.
 *
 * Split out from {@link importMessagesFromMac} so the DESKTOP can reuse the EXACT same import path
 * without the LAN fetch: on Dunbar Desktop the Electron shell reads this Mac's sources directly and
 * hands the resulting CSV text straight to this function (over the guest→host bridge), rather than
 * serving it to a phone. Native/phone still fetches over the LAN then calls this. No forked logic.
 */
export async function importCsvText(text: string): Promise<HandoffResult> {
  const rows = parseCsvText(text);
  if (rows.length === 0) throw new Error(HandoffError.empty);

  const { added, updated } = await importSpreadsheetPeople(rows);
  if (added > 0 || updated > 0) {
    // Best-effort: the import itself already succeeded, so a scoring/sort hiccup
    // must not surface as an import failure. Recompute scores FIRST, then run the
    // circle-assignment decision so the rank/quota sort ranks people on their
    // real closeness scores. Without this seam, Messages-onboarded people were
    // left stranded in the "Network" circle (cadence "Never") and never surfaced
    // in Today. First source ever → auto-sort (no prompt); Messages added on top
    // of an existing source → the "Re-sort your circles?" prompt; a re-sync of an
    // already-connected source → a silent no-op (deduped inside).
    try {
      await recomputeAllScores();
      await notifyImportComplete('imessage', { added, updated });
    } catch {
      // Swallow — scoring/sorting is a best-effort follow-up to a done import.
    }
  }

  return { added, updated };
}
