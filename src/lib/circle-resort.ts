/**
 * Connected-source tracking + the "re-sort your circles?" prompt.
 *
 * Every real import funnels through {@link notifyImportComplete} once its import
 * has finished (and scores were recomputed). This module remembers which SOURCE
 * TYPES have ever been connected (persisted as a small JSON set in settings) so
 * it can tell three cases apart:
 *
 *   1. FIRST source ever connected  → run the rank/quota sort ONCE, no prompt
 *      (matches "first import: everyone lands in Network, then sort once").
 *   2. A NEW source type connected later → show the "Re-sort your circles?"
 *      prompt; the user chooses Re-sort (runs the quota sort) or Not now (no-op).
 *   3. RE-SYNCING an already-connected source → do nothing (scores already
 *      recomputed upstream; circles are left exactly as they are).
 *
 * The quota sort itself lives in the repository (`resortCirclesByQuota`) so it
 * runs against the on-device DB; this module only decides WHEN it runs and
 * surfaces the prompt.
 */

import { Alert } from 'react-native';

import { getSetting, recordImportEvent, resortCirclesByQuota, setSetting } from '@/data/repository';

/** The source TYPES we distinguish for "new source vs re-sync". */
export type ImportSource =
  | 'contacts'
  | 'calendar'
  | 'spreadsheet'
  | 'whatsapp'
  | 'meta'
  | 'imessage';

/** Human-readable names shown in the prompt body ("You added {name}."). */
const SOURCE_NAMES: Record<ImportSource, string> = {
  contacts: 'Contacts',
  calendar: 'Calendar',
  spreadsheet: 'Spreadsheet',
  whatsapp: 'WhatsApp',
  meta: 'your messages',
  imessage: 'Messages',
};

/** Settings key holding the JSON array of source types connected at least once. */
export const CONNECTED_SOURCES_KEY = 'connected_sources';

/**
 * Guard against processing the same source twice concurrently (e.g. the calendar
 * importer runs many bounded steps): the first call for a source claims it until
 * it has finished persisting, so a racing sibling call sees it and bails.
 */
const inFlight = new Set<ImportSource>();

/** Read the persisted set of connected source types (empty when unset/corrupt). */
export async function getConnectedSources(): Promise<ImportSource[]> {
  try {
    const raw = await getSetting(CONNECTED_SOURCES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s): s is ImportSource => typeof s === 'string') as ImportSource[];
  } catch {
    return [];
  }
}

/** Persist `source` into the connected-sources set (idempotent). */
async function addConnectedSource(source: ImportSource, existing: ImportSource[]): Promise<void> {
  if (existing.includes(source)) return;
  await setSetting(CONNECTED_SOURCES_KEY, JSON.stringify([...existing, source]));
}

/**
 * Raise the "Re-sort your circles?" prompt for a newly-connected source. Re-sort
 * runs the quota assignment; Not now does nothing. Kept as a thin `Alert` wrapper
 * (matching the app's other confirm dialogs) so the decision logic stays testable.
 */
function promptResort(source: ImportSource): void {
  const name = SOURCE_NAMES[source];
  Alert.alert(
    'Re-sort your circles?',
    `You added ${name}. Re-sort your circles based on your latest interactions?`,
    [
      { text: 'Not now', style: 'cancel' },
      { text: 'Re-sort', onPress: () => void resortCirclesByQuota() },
    ],
  );
}

/** Best-effort added/updated counts an import path can supply for the history log. */
export type ImportCounts = { added?: number; updated?: number };

/**
 * Call once when a source's import has completed (after scores were recomputed).
 * Decides between the first-import auto-sort, the new-source prompt, and a silent
 * re-sync (see the module doc). Best-effort: never throws into the import path.
 *
 * ALSO the single funnel every real import passes through, so it's the one hook
 * that logs the import into the `import_events` history (Settings ▸ Import
 * history). `counts` are recorded when the caller knows them (e.g. the
 * spreadsheet pipeline returns added vs updated); paths that can't cheaply
 * produce counts omit them and the row is logged with just the source + time.
 */
export async function notifyImportComplete(
  source: ImportSource,
  counts?: ImportCounts,
): Promise<void> {
  if (inFlight.has(source)) return;
  inFlight.add(source);
  try {
    // Log every completed import (including plain re-syncs) so the history is a
    // faithful record; guarded by `inFlight` above so one completion = one row.
    await recordImportEvent({ source, added: counts?.added, updated: counts?.updated });
    const connected = await getConnectedSources();
    // Already connected → a plain re-sync: recompute happened upstream, leave
    // circles untouched and never prompt.
    if (connected.includes(source)) return;

    const firstEver = connected.length === 0;
    await addConnectedSource(source, connected);

    if (firstEver) {
      // First source ever: everyone is still in Network — sort once, no prompt.
      await resortCirclesByQuota();
      return;
    }
    // A genuinely new source added on top of existing ones → offer to re-sort.
    promptResort(source);
  } catch {
    // Best-effort: a tracking/prompt failure must never break the import.
  } finally {
    inFlight.delete(source);
  }
}
