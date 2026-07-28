/**
 * Import-history presentation: how a row in Settings ▸ Import history reads, and how the
 * frequent device-sync rows are folded away so they can't bury the user's real imports.
 *
 * Pure by design — no DB handle, no React, no platform APIs — so every rule here is unit-testable
 * on its own and the Settings screen stays a thin renderer. The DB write lives in
 * `sync-history.ts`; the row shape it writes lives in `import_events` (see `data/schema.ts`).
 *
 * The delta copy deliberately MIRRORS the desktop's post-sync toast (`dunbar-desktop/lib/syncNotify.js`)
 * so the same sync reads identically in both places — "1 person added · 645 new touchpoints". That
 * wording is a DELTA (what this sync changed), never a before→after total: a summary that reported
 * totals previously misled the user into thinking a sync had invented thousands of rows.
 */

/**
 * The `import_events.source` value for a completed device-to-device sync, kept distinct from the
 * {@link import('@/lib/circle-resort').ImportSource} content sources ('contacts' | 'calendar' | …).
 * A sync is not a connectable source — it brings the SAME user's data across from their other
 * device — so it never enters the connected-sources set or the re-sort prompt.
 */
export const DEVICE_SYNC_SOURCE = 'device-sync';

/**
 * Hard cap on how many history rows render by default, across EVERY entry type. The history is a
 * short preview by default and the expander reveals the rest.
 */
export const MAX_DEFAULT_HISTORY_ROWS = 4;

/**
 * Of those {@link MAX_DEFAULT_HISTORY_ROWS}, how many may be device syncs. Syncs happen far more
 * often than content imports, so without this sub-cap a few minutes of syncing would fill the entire
 * default view and hide every genuine Contacts / Calendar / Spreadsheet import behind the expander.
 */
export const MAX_DEFAULT_SYNC_ROWS = 3;

/** Row counts of the tables a device sync unions, on one side of the merge. */
export type SyncCounts = { people: number; circles: number; touchpoints: number };

/** Signed change in each count across a sync (`after - before`). Negative means the union shrank. */
export type SyncDelta = SyncCounts;

/**
 * Anything shaped enough to count: the sync snapshots (`DbSnapshot`) satisfy this structurally, so
 * this module never has to import from `db-merge.ts` and stays decoupled from the merge's evolution.
 * Every array is optional because callers (and older payloads) may omit a table entirely.
 */
export type CountableSnapshot = {
  people?: readonly unknown[];
  circles?: readonly unknown[];
  touchpoints?: readonly unknown[];
};

/** The subset of an `import_events` row the history UI renders. */
export type ImportHistoryEvent = {
  id: string;
  source: string;
  createdAt: number;
  addedCount: number | null;
  updatedCount: number | null;
  touchpointsAdded?: number | null;
  circlesAdded?: number | null;
  peerLabel?: string | null;
};

const trunc = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) ? Math.trunc(n) : 0);

/**
 * Thousands separators without `Intl` (`4213` → `"4,213"`). Done with a regex rather than
 * `toLocaleString` so the copy is byte-identical on Hermes, node and jsdom-free Jest, where `Intl`
 * availability and default locale otherwise vary.
 */
function formatCount(n: number): string {
  return String(Math.abs(trunc(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * "1 person" / "4,213 people" — a formatted MAGNITUDE plus the matching noun form. The caller supplies
 * the direction word ("added" / "removed"), so this can never emit "-5 people".
 */
function countNoun(n: number, singular: string, plural: string): string {
  const v = Math.abs(trunc(n));
  return `${formatCount(v)} ${v === 1 ? singular : plural}`;
}

/**
 * Per-metric copy for a CHANGED count, in the order the summary reads. `lost` exists only so a union
 * that somehow shrinks (dedupe absorbing local duplicates does exactly this) degrades into honest
 * English instead of a negative number.
 */
const DELTA_COPY: {
  key: keyof SyncDelta;
  gained: (n: number) => string;
  lost: (n: number) => string;
}[] = [
  {
    key: 'people',
    gained: (n) => `${countNoun(n, 'person', 'people')} added`,
    lost: (n) => `${countNoun(n, 'person', 'people')} removed`,
  },
  {
    key: 'circles',
    gained: (n) => `${countNoun(n, 'circle', 'circles')} added`,
    lost: (n) => `${countNoun(n, 'circle', 'circles')} removed`,
  },
  {
    key: 'touchpoints',
    gained: (n) => countNoun(n, 'new touchpoint', 'new touchpoints'),
    lost: (n) => countNoun(n, 'fewer touchpoint', 'fewer touchpoints'),
  },
];

/** Row counts of a snapshot, tolerating any missing table as zero. */
export function snapshotCounts(snapshot: CountableSnapshot | null | undefined): SyncCounts {
  return {
    people: snapshot?.people?.length ?? 0,
    circles: snapshot?.circles?.length ?? 0,
    touchpoints: snapshot?.touchpoints?.length ?? 0,
  };
}

/**
 * What a sync CHANGED on this device: a straight `after - before` of the same whole-table row counts,
 * with no clamping or smoothing — exactly the arithmetic the desktop toast does. `before` is the
 * pre-merge LOCAL snapshot and `after` is the merged union that was applied, so this is the honest
 * delta to this device's database (and can legitimately be negative when dedupe absorbed duplicates).
 */
export function syncDelta(
  before: CountableSnapshot | null | undefined,
  after: CountableSnapshot | null | undefined,
): SyncDelta {
  const from = snapshotCounts(before);
  const to = snapshotCounts(after);
  return {
    people: to.people - from.people,
    circles: to.circles - from.circles,
    touchpoints: to.touchpoints - from.touchpoints,
  };
}

/**
 * One phrase per CHANGED count, joined with the app's "·" separator — "1 person added · 645 new
 * touchpoints". Counts that didn't move contribute nothing, so a sync that changed nothing reads
 * "Already up to date" rather than a string of zeroes.
 */
export function describeSyncDelta(delta: SyncDelta): string {
  const segments = DELTA_COPY.reduce<string[]>((acc, metric) => {
    const n = trunc(delta[metric.key]);
    if (n > 0) acc.push(metric.gained(n));
    else if (n < 0) acc.push(metric.lost(n));
    return acc;
  }, []);
  return segments.length > 0 ? segments.join(' · ') : 'Already up to date';
}

/**
 * Friendly labels for the `source` recorded on each import event. `meta` covers the
 * Instagram/Facebook/Messenger archive import, which stores a single 'meta' source, so it reads as
 * the pair. Unknown/legacy sources fall back to a capitalized form.
 */
const IMPORT_SOURCE_LABELS: Record<string, string> = {
  contacts: 'Contacts',
  calendar: 'Calendar',
  spreadsheet: 'Spreadsheet',
  whatsapp: 'WhatsApp',
  meta: 'Instagram & Facebook',
  imessage: 'Messages',
  [DEVICE_SYNC_SOURCE]: 'Device sync',
};

export function importSourceLabel(source: string): string {
  return IMPORT_SOURCE_LABELS[source] ?? source.charAt(0).toUpperCase() + source.slice(1);
}

/** True when this row records a device-to-device sync rather than a content import. */
export function isDeviceSyncEvent(event: Pick<ImportHistoryEvent, 'source'>): boolean {
  return event.source === DEVICE_SYNC_SOURCE;
}

/**
 * The row's headline. A sync names the device it combined with when we know it ("Synced with your
 * Mac"), which is the fact that distinguishes one sync row from the next; without it, it falls back
 * to the plain source label.
 */
export function importEventTitle(event: ImportHistoryEvent): string {
  if (isDeviceSyncEvent(event)) {
    const peer = event.peerLabel?.trim();
    return peer ? `Synced with ${peer}` : importSourceLabel(event.source);
  }
  return importSourceLabel(event.source);
}

/**
 * Compact "N added · M updated" summary for a CONTENT import, dropping any zero or unknown (NULL)
 * count. Returns null when neither count is known/non-zero (e.g. contacts/calendar imports that
 * don't cheaply produce counts), so the row can show just the source + time.
 */
function importCountSummary(added: number | null, updated: number | null): string | null {
  const parts: string[] = [];
  if (typeof added === 'number' && added > 0) parts.push(`${added} added`);
  if (typeof updated === 'number' && updated > 0) parts.push(`${updated} updated`);
  return parts.length ? parts.join(' · ') : null;
}

/**
 * The row's sub-line. Sync rows render the same delta phrasing as the desktop toast; content imports
 * keep the existing "N added · M updated" form (and omit it entirely when the path knew no counts).
 */
export function importEventSummary(event: ImportHistoryEvent): string | null {
  if (isDeviceSyncEvent(event)) {
    return describeSyncDelta({
      people: trunc(event.addedCount),
      circles: trunc(event.circlesAdded),
      touchpoints: trunc(event.touchpointsAdded),
    });
  }
  return importCountSummary(event.addedCount, event.updatedCount);
}

/** A rendered line in the history: either an event, or the expand/collapse control. */
export type ImportHistoryRow<T> =
  | { kind: 'event'; event: T }
  | { kind: 'more'; hidden: number };

/**
 * Pick the rows the collapsed history shows, newest first, under TWO limits:
 *
 *   1. at most {@link MAX_DEFAULT_HISTORY_ROWS} rows in total, of any type; and
 *   2. of those, at most {@link MAX_DEFAULT_SYNC_ROWS} device syncs.
 *
 * Within the limits, RECENCY WINS: the list is already most-recent-first, and this walks it in that
 * order taking everything it is allowed to take.
 *
 * The two limits interact in exactly one interesting way, and it is deliberate. When the newest rows
 * are all syncs, the sync sub-cap makes the walk SKIP the surplus ones and carry on scanning, so the
 * remaining slots go to the next content imports however old they are. A user with three syncs today
 * and a Contacts import from three months ago therefore sees that Contacts row rather than a fourth
 * near-identical sync — which is the whole point of the sub-cap. Strict recency would have shown the
 * fourth sync and hidden every real import, so promoting the older content row is the useful reading
 * rather than the mechanical one.
 *
 * The other consequence: when there is nothing BUT syncs, the sync sub-cap binds before the total
 * does, so the collapsed view shows three rows rather than four. That is correct — the fourth slot
 * exists for a non-sync row, and there isn't one.
 *
 * Order is never rearranged and rows are never regrouped by type. Chronology is what makes this log
 * legible ("did the spreadsheet import land before or after that sync?") and is exactly what made it
 * worth keeping the rows in the first place.
 */
function collapsedHistory<T extends { source: string }>(
  events: readonly T[],
  maxRows: number,
  maxSyncRows: number,
): T[] {
  const visible: T[] = [];
  let syncs = 0;
  for (const event of events) {
    if (visible.length >= maxRows) break;
    if (event.source === DEVICE_SYNC_SOURCE) {
      // Over the sync sub-cap: skip this one but keep scanning, so the slot can go to a content
      // import further down rather than being spent on another sync.
      if (syncs >= maxSyncRows) continue;
      syncs += 1;
    }
    visible.push(event);
  }
  return visible;
}

/**
 * Fold the history down to the rows Settings should render, plus the expand/collapse control when
 * anything is held back. See {@link collapsedHistory} for the selection rule.
 *
 * The control renders as the LAST row of the card in both states. With a four-row preview the list
 * reads as "the most recent handful, and there's more" — the conventional shape for a truncated
 * list — and a fixed trailing position means the control doesn't jump when the user toggles it.
 *
 * `hidden` always counts EVERY entry the collapsed view leaves out, of any type, so the copy can say
 * exactly what expanding will reveal. Expanding shows the full list in its true chronological order.
 *
 * Nothing is ever dropped from the database — this is purely what gets rendered.
 */
export function buildImportHistoryRows<T extends { source: string }>(
  events: readonly T[],
  {
    expanded = false,
    maxRows = MAX_DEFAULT_HISTORY_ROWS,
    maxSyncRows = MAX_DEFAULT_SYNC_ROWS,
  }: { expanded?: boolean; maxRows?: number; maxSyncRows?: number } = {},
): ImportHistoryRow<T>[] {
  const collapsed = collapsedHistory(events, maxRows, maxSyncRows);
  const hidden = events.length - collapsed.length;
  const shown = expanded ? events : collapsed;
  const rows: ImportHistoryRow<T>[] = shown.map((event) => ({ kind: 'event', event }));
  if (hidden > 0) rows.push({ kind: 'more', hidden });
  return rows;
}

/**
 * Copy for the expander. Collapsed states how many entries expanding would reveal, so the choice is
 * informed rather than a blind "show all"; expanded keeps the same count so it reads as a straight
 * toggle back. Doubles as the accessibility label, which is why it names both the action and the
 * quantity in full.
 */
export function historyExpanderLabel(hidden: number, expanded: boolean): string {
  const noun = hidden === 1 ? 'entry' : 'entries';
  return expanded ? `Hide ${hidden} ${noun}` : `Show ${hidden} more ${noun}`;
}
