/// <reference types="jest" />

// Pure decision + delta layer for the paired call-home — no DB, no network, no live peer. The module
// only type-imports `DbSnapshot`, so nothing is stubbed here.

import type { CircleConflict, DbSnapshot } from './db-merge';
import {
  beginPairedSync,
  decideSyncAction,
  endPairedSync,
  hasBlockingCircleConflict,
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

const personTag = (id: string, tag: string) =>
  ({
    id,
    personId: 'p1',
    tag,
    normalizedKey: tag.toLowerCase(),
    source: null,
    createdAt: 1,
  }) as unknown as NonNullable<DbSnapshot['personTags']>[number];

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

  it('should surface a paired conflict EVEN when the delta is empty (a true conflict is never a silent noop)', () => {
    // A both-sides-pinned disagreement that the deterministic merge resolves back to the local circle
    // has an empty delta, but it must STILL prompt — the conflict check runs before the empty-delta
    // short-circuit. This is the regression the reorder fixes.
    const decision = decideSyncAction({ paired: true, emptyDelta: true, hasConflicts: true, hasEnrichment: false });

    expect(decision).toBe('prompt-conflicts');
  });
});

describe('hasBlockingCircleConflict — which disagreements need a human', () => {
  const conflict = (over: Partial<CircleConflict>): CircleConflict =>
    ({
      key: 'k',
      name: 'Sam',
      localCircle: 'inner',
      remoteCircle: 'friends',
      locked: null,
      suggested: null,
      ...over,
    }) as CircleConflict;

  it('should be false with no conflicts at all', () => {
    const blocking = hasBlockingCircleConflict([]);

    expect(blocking).toBe(false);
  });

  it('should NOT block a one-sided move (exactly one side pinned → auto-resolves to the mover)', () => {
    const remoteMove = conflict({ locked: 'remote', suggested: 'remote' });
    const localMove = conflict({ locked: 'local', suggested: 'local' });

    const remoteBlocking = hasBlockingCircleConflict([remoteMove]);
    const localBlocking = hasBlockingCircleConflict([localMove]);

    expect(remoteBlocking).toBe(false);
    expect(localBlocking).toBe(false);
  });

  it('should block a both-sides-pinned disagreement (a true user-vs-user conflict)', () => {
    const bothPinned = conflict({ locked: 'both', suggested: null });

    const blocking = hasBlockingCircleConflict([bothPinned]);

    expect(blocking).toBe(true);
  });

  it('should block a neither-pinned auto-score divergence (the user should confirm)', () => {
    const neitherPinned = conflict({ locked: null, suggested: null });

    const blocking = hasBlockingCircleConflict([neitherPinned]);

    expect(blocking).toBe(true);
  });

  it('should block when ANY conflict in the set is blocking, even alongside auto-resolvable ones', () => {
    const oneSided = conflict({ key: 'a', locked: 'remote', suggested: 'remote' });
    const bothPinned = conflict({ key: 'b', locked: 'both', suggested: null });

    const blocking = hasBlockingCircleConflict([oneSided, bothPinned]);

    expect(blocking).toBe(true);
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

  it('should treat a newly-adopted shared circle as a delta so an AUTO-JOIN-only sync is not silently dropped as noop', () => {
    // The auto-join case: the phone already has the mapping + contributions, so the ONLY change from the
    // sync is the merge adopting the shared_circles registry (+ key). If this didn't count as a delta,
    // decideSyncAction would return 'noop' and the phone would never auto-join.
    const sharedCircle = {
      id: 'JwHEBsfRn1q7wx02PGUfCbKG',
      name: 'VCs',
      createdBy: 'k',
      createdAt: 1,
      myRole: 'owner',
      circleKey: 'K',
      opCursor: 0,
    } as unknown as NonNullable<DbSnapshot['sharedCircles']>[number];
    const local = { ...emptySnapshot(), sharedCircles: [] };
    const merged = { ...emptySnapshot(), sharedCircles: [sharedCircle] };

    const changed = hasSnapshotDelta(local, merged);

    expect(changed).toBe(true);
  });

  it('should treat a newly-adopted shared circle MEMBER as a delta too', () => {
    const member = {
      id: 'c:pk',
      sharedCircleId: 'c',
      participantId: 'pk',
      displayName: 'X',
      publicKey: 'pk',
      role: 'member',
      status: 'active',
      joinedAt: 1,
    } as unknown as NonNullable<DbSnapshot['sharedCircleMembers']>[number];
    const local = { ...emptySnapshot(), sharedCircleMembers: [] };
    const merged = { ...emptySnapshot(), sharedCircleMembers: [member] };

    const changed = hasSnapshotDelta(local, merged);

    expect(changed).toBe(true);
  });

  it('should treat an incoming person tag as a delta so a TAGS-ONLY sync is not silently dropped as noop', () => {
    // `person_tags` rides the snapshot, `db-merge` unions it and `applyMergedSnapshot` writes it — but
    // this comparison used to omit the table, so a pass whose ONLY incoming change was a tag read as an
    // empty delta and resolved to `noop`. Nothing is committed on that branch (the merge is a dry run),
    // and the pass then memoises the digest as merged, so the tag was stranded until the desktop's
    // snapshot moved for some unrelated reason.
    const local = { ...emptySnapshot(), personTags: [] };
    const merged = { ...emptySnapshot(), personTags: [personTag('pt1', 'Climbing')] };

    const changed = hasSnapshotDelta(local, merged);

    expect(changed).toBe(true);
  });

  it('should treat an EDITED person tag as a delta (same id, different content)', () => {
    const local = { ...emptySnapshot(), personTags: [personTag('pt1', 'Climbing')] };
    const merged = { ...emptySnapshot(), personTags: [personTag('pt1', 'Bouldering')] };

    const changed = hasSnapshotDelta(local, merged);

    expect(changed).toBe(true);
  });

  it('should be EMPTY when the person tags are unchanged (order-independent)', () => {
    // The other half of the short-circuit: adding the table must not make an idle pass read as changed,
    // which would auto-apply and re-push on every foreground.
    const tags = [personTag('pt1', 'Climbing'), personTag('pt2', 'Rowing')];
    const local = { ...emptySnapshot(), personTags: tags };
    const merged = { ...emptySnapshot(), personTags: [tags[1], tags[0]] };

    const changed = hasSnapshotDelta(local, merged);

    expect(changed).toBe(false);
  });

  it('should be EMPTY when the merge preserved our per-device keys the peer body omitted', () => {
    // The one failure that would make the body exclusion worse than useless. Both ends now filter per-device
    // keys out of the snapshot they serve, so each side receives a `settings` list that lacks rows it holds
    // itself. As long as the merge preserves those local-only rows (it does — `unionByKey` ADDS local rows
    // rather than only preferring them on collision, proven against the real merge in `sync-devices.test.ts`)
    // the delta must read empty. If it didn't, every pass would auto-apply and push ~23.9MB forever: the exact
    // shape of the `contact_points` re-mint bug, arrived at from the other direction.
    const settings = [
      { key: 'theme_pref', value: 'dark' },
      { key: 'info_requests_last_pull', value: '1770000000000' },
      { key: 'cal_last_import_diag', value: '{"at":"2026-08-05T19:00:00.000Z"}' },
    ];
    const local = { ...emptySnapshot(), settings };
    const merged = { ...emptySnapshot(), settings: [...settings] };

    const changed = hasSnapshotDelta(local, merged);

    expect(changed).toBe(false);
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
