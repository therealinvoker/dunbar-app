/// <reference types="jest" />

import {
  buildImportHistoryRows,
  DEVICE_SYNC_SOURCE,
  describeSyncDelta,
  historyExpanderLabel,
  type ImportHistoryEvent,
  importEventSummary,
  importEventTitle,
  importSourceLabel,
  isDeviceSyncEvent,
  snapshotCounts,
  syncDelta,
} from './import-history';

const syncEvent = (id: string, over: Partial<ImportHistoryEvent> = {}): ImportHistoryEvent => ({
  id,
  source: DEVICE_SYNC_SOURCE,
  createdAt: 1_000,
  addedCount: 0,
  updatedCount: null,
  touchpointsAdded: 0,
  circlesAdded: 0,
  peerLabel: 'your Mac',
  ...over,
});

const importEvent = (id: string, source: string, over: Partial<ImportHistoryEvent> = {}): ImportHistoryEvent => ({
  id,
  source,
  createdAt: 1_000,
  addedCount: null,
  updatedCount: null,
  ...over,
});

/** Just the sources of the rendered event rows, in order. */
const sourcesOf = (rows: ReturnType<typeof buildImportHistoryRows<ImportHistoryEvent>>): string[] =>
  rows.filter((r) => r.kind === 'event').map((r) => (r.kind === 'event' ? r.event.source : ''));

const moreRow = (rows: ReturnType<typeof buildImportHistoryRows<ImportHistoryEvent>>) =>
  rows.find((r) => r.kind === 'more');

describe('syncDelta', () => {
  it('should report the change in each count rather than the totals', () => {
    const before = { people: new Array(4214), circles: new Array(8), touchpoints: new Array(5142) };
    const after = { people: new Array(4215), circles: new Array(8), touchpoints: new Array(5787) };

    const delta = syncDelta(before, after);

    expect(delta).toEqual({ people: 1, circles: 0, touchpoints: 645 });
  });

  it('should treat a missing table on either side as zero rows', () => {
    const counts = snapshotCounts({ people: [{}, {}] });
    const delta = syncDelta(undefined, { people: [{}], circles: [], touchpoints: [{}, {}] });

    expect(counts).toEqual({ people: 2, circles: 0, touchpoints: 0 });
    expect(delta).toEqual({ people: 1, circles: 0, touchpoints: 2 });
  });

  it('should report a negative delta when the union absorbed local duplicates', () => {
    const before = { people: new Array(10), circles: new Array(8), touchpoints: new Array(100) };
    const after = { people: new Array(9), circles: new Array(8), touchpoints: new Array(100) };

    const delta = syncDelta(before, after);

    expect(delta.people).toBe(-1);
  });
});

describe('describeSyncDelta', () => {
  it('should match the desktop toast phrasing for a typical sync', () => {
    const body = describeSyncDelta({ people: 1, circles: 0, touchpoints: 645 });

    expect(body).toBe('1 person added · 645 new touchpoints');
  });

  it('should omit every count that did not move', () => {
    const peopleOnly = describeSyncDelta({ people: 1, circles: 0, touchpoints: 0 });
    const touchpointsOnly = describeSyncDelta({ people: 0, circles: 0, touchpoints: 645 });
    const circlesOnly = describeSyncDelta({ people: 0, circles: 2, touchpoints: 0 });

    expect(peopleOnly).toBe('1 person added');
    expect(touchpointsOnly).toBe('645 new touchpoints');
    expect(circlesOnly).toBe('2 circles added');
  });

  it('should say "Already up to date" when the sync changed nothing', () => {
    const body = describeSyncDelta({ people: 0, circles: 0, touchpoints: 0 });

    expect(body).toBe('Already up to date');
  });

  it('should keep thousands separators on a large delta', () => {
    const body = describeSyncDelta({ people: 3333, circles: 0, touchpoints: 1_233_567 });

    expect(body).toBe('3,333 people added · 1,233,567 new touchpoints');
  });

  it('should degrade a shrinking count into honest English, never a negative number', () => {
    const body = describeSyncDelta({ people: -1, circles: 0, touchpoints: -645 });

    expect(body).toBe('1 person removed · 645 fewer touchpoints');
  });
});

describe('importEventTitle / importEventSummary', () => {
  it('should name the peer device on a sync row', () => {
    const title = importEventTitle(syncEvent('a', { peerLabel: 'your Mac' }));

    expect(title).toBe('Synced with your Mac');
  });

  it('should fall back to a plain label when the sync recorded no peer', () => {
    const title = importEventTitle(syncEvent('a', { peerLabel: null }));

    expect(title).toBe('Device sync');
  });

  it('should render a sync summary as deltas', () => {
    const summary = importEventSummary(
      syncEvent('a', { addedCount: 1, touchpointsAdded: 645, circlesAdded: 0 }),
    );

    expect(summary).toBe('1 person added · 645 new touchpoints');
  });

  it('should keep the existing added/updated wording for a content import', () => {
    const title = importEventTitle(importEvent('b', 'meta'));
    const summary = importEventSummary(importEvent('b', 'meta', { addedCount: 42, updatedCount: 3 }));

    expect(title).toBe('Instagram & Facebook');
    expect(summary).toBe('42 added · 3 updated');
  });

  it('should omit the summary for a content import with no known counts', () => {
    const summary = importEventSummary(importEvent('c', 'contacts'));

    expect(summary).toBeNull();
  });

  it('should distinguish a sync from a content import', () => {
    const sync = isDeviceSyncEvent(syncEvent('a'));
    const contacts = isDeviceSyncEvent(importEvent('b', 'contacts'));
    const unknown = importSourceLabel('carrier-pigeon');

    expect(sync).toBe(true);
    expect(contacts).toBe(false);
    expect(unknown).toBe('Carrier-pigeon');
  });
});

describe('buildImportHistoryRows', () => {
  it('should show everything with no expand control when the history fits the default view', () => {
    const events = [syncEvent('s1'), importEvent('i1', 'contacts'), syncEvent('s2')];

    const rows = buildImportHistoryRows(events);

    expect(sourcesOf(rows)).toEqual([DEVICE_SYNC_SOURCE, 'contacts', DEVICE_SYNC_SOURCE]);
    expect(moreRow(rows)).toBeUndefined();
  });

  it('should show no expand control for exactly four entries including three syncs', () => {
    const events = [syncEvent('s1'), syncEvent('s2'), syncEvent('s3'), importEvent('i1', 'contacts')];

    const rows = buildImportHistoryRows(events);

    expect(rows).toHaveLength(4);
    expect(moreRow(rows)).toBeUndefined();
  });

  it('should cap the default view at four rows across all entry types', () => {
    const events = [
      importEvent('i1', 'contacts'),
      importEvent('i2', 'calendar'),
      importEvent('i3', 'spreadsheet'),
      importEvent('i4', 'whatsapp'),
      importEvent('i5', 'meta'),
      importEvent('i6', 'imessage'),
    ];

    const rows = buildImportHistoryRows(events);
    const hidden = moreRow(rows);

    expect(sourcesOf(rows)).toEqual(['contacts', 'calendar', 'spreadsheet', 'whatsapp']);
    expect(hidden).toEqual({ kind: 'more', hidden: 2 });
  });

  it('should never let syncs take more than three of the four default rows', () => {
    // Five syncs are newer than every import, but the fourth slot is reserved for a content row.
    const events = [
      syncEvent('s1'),
      syncEvent('s2'),
      syncEvent('s3'),
      syncEvent('s4'),
      syncEvent('s5'),
      importEvent('i1', 'contacts'),
      importEvent('i2', 'calendar'),
    ];

    const rows = buildImportHistoryRows(events);
    const hidden = moreRow(rows);

    expect(sourcesOf(rows)).toEqual([
      DEVICE_SYNC_SOURCE,
      DEVICE_SYNC_SOURCE,
      DEVICE_SYNC_SOURCE,
      'contacts',
    ]);
    expect(hidden).toEqual({ kind: 'more', hidden: 3 });
  });

  it('should promote an older content import over a surplus sync so a real import stays visible', () => {
    // The only non-sync row is ancient, but showing it beats showing a fourth near-identical sync.
    const events = [
      syncEvent('s1', { createdAt: 9_000 }),
      syncEvent('s2', { createdAt: 8_000 }),
      syncEvent('s3', { createdAt: 7_000 }),
      syncEvent('s4', { createdAt: 6_000 }),
      importEvent('i1', 'contacts', { createdAt: 10 }),
    ];

    const rows = buildImportHistoryRows(events);
    const ids = rows.filter((r) => r.kind === 'event').map((r) => (r.kind === 'event' ? r.event.id : ''));

    expect(ids).toEqual(['s1', 's2', 's3', 'i1']);
  });

  it('should show only three rows when the history is nothing but syncs', () => {
    const events = [syncEvent('s1'), syncEvent('s2'), syncEvent('s3'), syncEvent('s4'), syncEvent('s5')];

    const rows = buildImportHistoryRows(events);
    const hidden = moreRow(rows);

    expect(rows.filter((r) => r.kind === 'event')).toHaveLength(3);
    expect(hidden).toEqual({ kind: 'more', hidden: 2 });
  });

  it('should reveal every entry in chronological order once expanded', () => {
    const events = [
      syncEvent('s1'),
      syncEvent('s2'),
      syncEvent('s3'),
      syncEvent('s4'),
      importEvent('i1', 'contacts'),
      importEvent('i2', 'calendar'),
    ];

    const rows = buildImportHistoryRows(events, { expanded: true });
    const ids = rows.filter((r) => r.kind === 'event').map((r) => (r.kind === 'event' ? r.event.id : ''));

    expect(ids).toEqual(['s1', 's2', 's3', 's4', 'i1', 'i2']);
  });

  it('should keep the control, and its hidden count, in the expanded state', () => {
    const events = [syncEvent('s1'), syncEvent('s2'), syncEvent('s3'), syncEvent('s4'), syncEvent('s5')];

    const rows = buildImportHistoryRows(events, { expanded: true });
    const hidden = moreRow(rows);

    expect(hidden).toEqual({ kind: 'more', hidden: 2 });
  });

  it('should place the control last so it does not move when toggled', () => {
    const events = [syncEvent('s1'), syncEvent('s2'), syncEvent('s3'), syncEvent('s4'), syncEvent('s5')];

    const collapsed = buildImportHistoryRows(events);
    const expanded = buildImportHistoryRows(events, { expanded: true });

    expect(collapsed[collapsed.length - 1].kind).toBe('more');
    expect(expanded[expanded.length - 1].kind).toBe('more');
  });

  it('should produce no rows at all for an empty history', () => {
    const rows = buildImportHistoryRows([]);

    expect(rows).toEqual([]);
  });
});

describe('historyExpanderLabel', () => {
  it('should state how many entries expanding would reveal', () => {
    const label = historyExpanderLabel(12, false);

    expect(label).toBe('Show 12 more entries');
  });

  it('should keep the count when expanded so it reads as a toggle back', () => {
    const label = historyExpanderLabel(12, true);

    expect(label).toBe('Hide 12 entries');
  });

  it('should use the singular noun for a single hidden entry', () => {
    const collapsed = historyExpanderLabel(1, false);
    const expanded = historyExpanderLabel(1, true);

    expect(collapsed).toBe('Show 1 more entry');
    expect(expanded).toBe('Hide 1 entry');
  });
});
