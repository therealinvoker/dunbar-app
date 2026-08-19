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

import { Alert, Platform } from 'react-native';

import { getSetting, recordImportEvent, resortCirclesByQuota, setSetting } from '@/data/repository';
import { requestResortPrompt } from '@/hooks/use-resort-prompt';
import { captureEvent } from '@/lib/analytics';

/**
 * The source TYPES we distinguish for "new source vs re-sync".
 *
 * Instagram is tracked as its OWN type (not folded into 'meta') so importing
 * Instagram after a Facebook/Messenger ('meta') import is correctly seen as a
 * genuinely NEW source — and prompts — instead of being silently swallowed as a
 * re-sync of the shared 'meta' type. 'meta' remains the Facebook/Messenger label.
 */
export type ImportSource =
  | 'contacts'
  | 'calendar'
  | 'spreadsheet'
  | 'whatsapp'
  | 'meta'
  | 'instagram'
  | 'imessage';

/** Human-readable names shown in the prompt body ("You added {name}."). */
const SOURCE_NAMES: Record<ImportSource, string> = {
  contacts: 'Contacts',
  calendar: 'Calendar',
  spreadsheet: 'Spreadsheet',
  whatsapp: 'WhatsApp',
  meta: 'your messages',
  instagram: 'Instagram',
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
 * Raise the "Re-sort your circles?" prompt for a newly-connected source. Yes
 * runs the quota assignment; No does nothing.
 *
 * Native uses the app's standard two-button `Alert` (Yes/No). On web/desktop,
 * react-native `Alert.alert` cannot render an actionable multi-button dialog (it
 * maps to a bare `window.alert`), and a raw `window.confirm` only offers the OS's
 * un-relabelable "Cancel"/"OK". So on web we surface the app's own themed
 * {@link ConfirmDialog} (Yes/No) via {@link requestResortPrompt}, rendered by the
 * root-mounted `<ResortPrompt />`. Kept thin so the decision logic stays testable.
 */
function promptResort(source: ImportSource): void {
  const name = SOURCE_NAMES[source];
  const title = 'Re-sort your circles?';
  const body = `You added ${name}. Re-sort your circles based on your latest interactions?`;
  if (Platform.OS === 'web') {
    requestResortPrompt({ title, message: body, onConfirm: () => void resortCirclesByQuota() });
    return;
  }
  Alert.alert(title, body, [
    { text: 'No', style: 'cancel' },
    { text: 'Yes', onPress: () => void resortCirclesByQuota() },
  ]);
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
    const firstEver = connected.length === 0;
    const alreadyConnected = connected.includes(source);
    // The single choke point every real import funnels through, so it's also the
    // one place the activation funnel's `import_completed` fires — non-PII: source
    // + counts + whether this was the user's first source ever. Best-effort.
    void captureEvent('import_completed', {
      source,
      added: counts?.added ?? 0,
      updated: counts?.updated ?? 0,
      first_source_ever: firstEver,
    });
    // Idempotent — a no-op when the source is already tracked.
    await addConnectedSource(source, connected);

    if (firstEver) {
      // First source ever: everyone is still in Network — sort once, no prompt.
      await resortCirclesByQuota();
      return;
    }

    // Prompt to re-sort when either:
    //   (a) a genuinely NEW source type was connected on top of existing ones, or
    //   (b) a re-import of an ALREADY-connected source actually brought in NEW
    //       people (e.g. re-importing an Instagram archive that adds 1,500
    //       contacts). The population changed materially, so offer the re-sort
    //       instead of silently swallowing it as a "re-sync".
    // A pure re-sync that added nobody (no `added` count) stays a silent no-op:
    // scores were recomputed upstream and circles are left exactly as they are.
    const broughtNewPeople = (counts?.added ?? 0) > 0;
    if (!alreadyConnected || broughtNewPeople) {
      promptResort(source);
    }
  } catch {
    // Best-effort: a tracking/prompt failure must never break the import.
  } finally {
    inFlight.delete(source);
  }
}
