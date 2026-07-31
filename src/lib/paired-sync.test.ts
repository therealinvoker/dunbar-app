/// <reference types="jest" />

// Pure decision + delta layer for the paired call-home — no DB, no network, no live peer. The module
// only type-imports `DbSnapshot`, so nothing is stubbed here.

import type { DbSnapshot } from './db-merge';
import {
  beginPairedSync,
  decideSyncAction,
  endPairedSync,
  hasEnrichmentDelta,
  hasSnapshotDelta,
  isPairedSyncing,
} from './paired-sync';

/** A minimal empty snapshot with every table present. */
const emptySnapshot = (): DbSnapshot => ({
  people: [],
  suppressed: [],
  touchpoints: [],
  circles: [],
  settings: [],
  contactPoints: [],
  relationships: [],
});

const person = (id: string, extra: Record<string, unknown> = {}) =>
  ({ id, name: id, circle: 'inner', ...extra }) as unknown as DbSnapshot['people'][number];

const relationship = (id: string) =>
  ({ id, personId: 'p1', name: id, normalizedName: id, relationship: 'friend' }) as unknown as NonNullable<
    DbSnapshot['relationships']
  >[number];

describe('decideSyncAction — selective-apply decision (prompt vs. auto)', () => {
  it('should do nothing when the delta is empty (silent), regardless of pairing', () => {
    const paired = decideSyncAction({ paired: true, emptyDelta: true, hasConflicts: false, hasEnrichment: false });
    const unpaired = decideSyncAction({ paired: false, emptyDelta: true, hasConflicts: true, hasEnrichment: true });

    expect(paired).toBe('noop');
    expect(unpaired).toBe('noop');
  });

  it('should show the FULL preview when un-paired / first run and the delta is non-empty', () => {
    const decision = decideSyncAction({ paired: false, emptyDelta: false, hasConflicts: false, hasEnrichment: false });

    expect(decision).toBe('full-preview');
  });

  it('should auto-apply silently when paired, non-empty, and no human decision is needed', () => {
    const decision = decideSyncAction({ paired: true, emptyDelta: false, hasConflicts: false, hasEnrichment: false });

    expect(decision).toBe('auto-apply');
  });

  it('should route to the conflict resolver when paired and circle-structure conflicts exist', () => {
    const decision = decideSyncAction({ paired: true, emptyDelta: false, hasConflicts: true, hasEnrichment: false });

    expect(decision).toBe('prompt-conflicts');
  });

  it('should route to the enrichment review when paired with enrichment and no conflicts', () => {
    const decision = decideSyncAction({ paired: true, emptyDelta: false, hasConflicts: false, hasEnrichment: true });

    expect(decision).toBe('prompt-enrichment');
  });

  it('should prioritise circle conflicts over enrichment when both are present', () => {
    const decision = decideSyncAction({ paired: true, emptyDelta: false, hasConflicts: true, hasEnrichment: true });

    expect(decision).toBe('prompt-conflicts');
  });
});

describe('hasSnapshotDelta — does applying the merge change anything locally', () => {
  it('should be false when the merged union equals local (already up to date)', () => {
    const local = { ...emptySnapshot(), people: [person('p1'), person('p2')] };
    const merged = { ...emptySnapshot(), people: [person('p2'), person('p1')] }; // order-independent

    const changed = hasSnapshotDelta(local, merged);

    expect(changed).toBe(false);
  });

  it('should be true when the merge adds a new row', () => {
    const local = { ...emptySnapshot(), people: [person('p1')] };
    const merged = { ...emptySnapshot(), people: [person('p1'), person('p2')] };

    const changed = hasSnapshotDelta(local, merged);

    expect(changed).toBe(true);
  });

  it('should be true when the merge changes an existing row', () => {
    const local = { ...emptySnapshot(), people: [person('p1', { circle: 'inner' })] };
    const merged = { ...emptySnapshot(), people: [person('p1', { circle: 'close' })] };

    const changed = hasSnapshotDelta(local, merged);

    expect(changed).toBe(true);
  });

  it('should detect a change in a keyed (non-id) table like settings', () => {
    const local = { ...emptySnapshot(), settings: [{ key: 'theme', value: 'light' }] };
    const merged = { ...emptySnapshot(), settings: [{ key: 'theme', value: 'dark' }] };

    const changed = hasSnapshotDelta(local, merged);

    expect(changed).toBe(true);
  });
});

describe('hasEnrichmentDelta — incoming Assistant family/relationship rows', () => {
  it('should be true when the merge brings a relationship id local did not have', () => {
    const local = { ...emptySnapshot(), relationships: [relationship('rel_a')] };
    const merged = { ...emptySnapshot(), relationships: [relationship('rel_a'), relationship('rel_b')] };

    const enriched = hasEnrichmentDelta(local, merged);

    expect(enriched).toBe(true);
  });

  it('should be false when no new relationship rows arrive', () => {
    const local = { ...emptySnapshot(), relationships: [relationship('rel_a')] };
    const merged = { ...emptySnapshot(), relationships: [relationship('rel_a')] };

    const enriched = hasEnrichmentDelta(local, merged);

    expect(enriched).toBe(false);
  });
});

describe('echo/loop guard', () => {
  afterEach(() => {
    endPairedSync();
  });

  it('should let the first pass begin, then block a re-entrant pass until it ends', () => {
    const first = beginPairedSync();
    const second = beginPairedSync();

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(isPairedSyncing()).toBe(true);

    endPairedSync();

    expect(isPairedSyncing()).toBe(false);
    expect(beginPairedSync()).toBe(true);
  });
});
