import {
  orphanCirclePersonIds,
  parseSnapshotPayload,
  staleIds,
  SYNC_SNAPSHOT_VERSION,
  toSnapshotPayload,
} from './sync-devices';

// sync-devices imports the SQLite-backed db at load time (no native binding under Jest). The pure
// helpers under test never touch it, so stub it to the web/no-db shape (see repository.test.ts).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const emptySnapshot = { people: [], suppressed: [], touchpoints: [], circles: [], settings: [] };

describe('toSnapshotPayload / parseSnapshotPayload', () => {
  it('should round-trip a snapshot through the versioned JSON envelope', () => {
    const snapshot = {
      ...emptySnapshot,
      settings: [{ key: 'theme', value: 'dark' }],
    };

    const relationship = {
      id: 'rel_p1_jamie_wife',
      personId: 'p1',
      name: 'Jamie',
      normalizedName: 'jamie',
      relationship: 'wife',
      relatedPersonId: null,
      birthdayMonth: null,
      birthdayDay: null,
      birthdayYear: null,
      source: 'assistant',
      createdAt: 1,
    };
    const payload = toSnapshotPayload({ ...snapshot, relationships: [relationship] });
    const parsed = parseSnapshotPayload(JSON.stringify(payload));

    expect(payload.v).toBe(SYNC_SNAPSHOT_VERSION);
    expect(parsed.settings).toEqual([{ key: 'theme', value: 'dark' }]);
    // v2 carries the relationships table through the envelope.
    expect(parsed.relationships).toEqual([relationship]);
  });

  it('should carry a LINKED relationship\u2019s relatedPersonId through the envelope', () => {
    const linked = {
      id: 'rel_a_link_b_parent',
      personId: 'a',
      name: 'Jamie',
      normalizedName: 'jamie',
      relationship: 'Parent',
      relatedPersonId: 'b',
      birthdayMonth: null,
      birthdayDay: null,
      birthdayYear: null,
      source: 'manual',
      createdAt: 1,
    };

    const parsed = parseSnapshotPayload(
      JSON.stringify(toSnapshotPayload({ ...emptySnapshot, relationships: [linked] })),
    );

    expect(parsed.relationships?.[0].relatedPersonId).toBe('b');
  });

  it('should carry the personTags table through the envelope', () => {
    const tag = {
      id: 'pt_p1_engineer',
      personId: 'p1',
      tag: 'Engineer',
      normalizedKey: 'engineer',
      source: 'linkedin',
      createdAt: 1,
    };

    const parsed = parseSnapshotPayload(
      JSON.stringify(toSnapshotPayload({ ...emptySnapshot, personTags: [tag] })),
    );

    expect(parsed.personTags).toEqual([tag]);
  });

  it('should carry the shared-circle REGISTRY + roster (key included) through the envelope for AUTO-JOIN', () => {
    const sharedCircle = {
      id: 'JwHEBsfRn1q7wx02PGUfCbKG',
      name: 'VCs',
      createdBy: 'ownerPubKey',
      createdAt: 1,
      myRole: 'owner' as const,
      circleKey: 'BASE64_CONTENT_KEY',
      opCursor: 7,
    };
    const member = {
      id: 'JwHEBsfRn1q7wx02PGUfCbKG:ownerPubKey',
      sharedCircleId: 'JwHEBsfRn1q7wx02PGUfCbKG',
      participantId: 'ownerPubKey',
      displayName: 'Owner',
      publicKey: 'ownerVerifyKey',
      role: 'owner' as const,
      status: 'active' as const,
      joinedAt: 1,
    };

    const parsed = parseSnapshotPayload(
      JSON.stringify(
        toSnapshotPayload({ ...emptySnapshot, sharedCircles: [sharedCircle], sharedCircleMembers: [member] }),
      ),
    );

    expect(parsed.sharedCircles).toEqual([sharedCircle]); // the E2E key rides the trusted channel
    expect(parsed.sharedCircleMembers).toEqual([member]);
  });

  it('should tolerate a payload missing whole tables by defaulting to empty arrays', () => {
    // A v1 peer's body has neither `relationships` nor several other tables.
    const parsed = parseSnapshotPayload(JSON.stringify({ v: 1, settings: [{ key: 'k', value: 'v' }] }));

    expect(parsed.people).toEqual([]);
    expect(parsed.touchpoints).toEqual([]);
    expect(parsed.settings).toHaveLength(1);
    // The new tables degrade to an empty list rather than crashing the merge.
    expect(parsed.relationships).toEqual([]);
    expect(parsed.personTags).toEqual([]);
    // A peer predating the shared-circle registry simply has no auto-join state to hand over.
    expect(parsed.sharedCircles).toEqual([]);
    expect(parsed.sharedCircleMembers).toEqual([]);
  });

  it('should throw on a body that is not JSON at all', () => {
    const parse = () => parseSnapshotPayload('not json');

    expect(parse).toThrow();
  });
});

describe('staleIds', () => {
  it('should return local ids absent from the merged union (absorbed duplicates)', () => {
    const stale = staleIds(['a', 'b', 'c'], ['a', 'c']);

    expect(stale).toEqual(['b']);
  });

  it('should return nothing when every local id survived the union', () => {
    const stale = staleIds(['a', 'b'], ['a', 'b', 'x']);

    expect(stale).toEqual([]);
  });
});

describe('orphanCirclePersonIds', () => {
  it('should flag people whose circle is MISSING or TOMBSTONED in the merged registry', () => {
    const people = [
      { id: 'a', circle: 'inner' }, // live → kept
      { id: 'b', circle: 'work' }, // tombstoned → orphan
      { id: 'c', circle: 'ghost' }, // missing entirely → orphan
      { id: 'd', circle: 'network' }, // live → kept
    ];
    const circles = [
      { key: 'inner', deletedAt: null },
      { key: 'work', deletedAt: 1700000000000 },
      { key: 'network', deletedAt: null },
    ];

    const orphans = orphanCirclePersonIds(people, circles);

    expect(orphans).toEqual(['b', 'c']);
  });

  it('should return nothing when every person points at a live circle', () => {
    const people = [
      { id: 'a', circle: 'inner' },
      { id: 'b', circle: 'network' },
    ];
    const circles = [
      { key: 'inner', deletedAt: null },
      { key: 'network', deletedAt: null },
    ];

    const orphans = orphanCirclePersonIds(people, circles);

    expect(orphans).toEqual([]);
  });

  it('should orphan a circle_locked person sitting in a tombstoned circle', () => {
    // The lock protects a manual placement from AUTO-SORTING; it cannot protect against the circle
    // ceasing to exist. Leaving a locked person pinned to a dead key stranded them off every board
    // (the Andrew Lugsdin case) and kept the tombstoned circle looking referenced, so both the
    // locked and unlocked referent are repointed. Only a move stamped AFTER the tomb is exempt —
    // that case revives the circle in resolveCircleRegistry (covered by the next test).
    const people = [
      { id: 'locked', circle: 'vcs', circleLocked: 1, circleUpdatedAt: null },
      { id: 'loose', circle: 'vcs', circleLocked: 0, circleUpdatedAt: null },
    ];
    const circles = [{ key: 'vcs', deletedAt: 1785534916398 }];

    const orphans = orphanCirclePersonIds(people, circles);

    expect(orphans).toEqual(['locked', 'loose']);
  });

  it('should orphan a circle_locked person whose move predates the tombstone (Andrew Lugsdin)', () => {
    // Exact production shape from the phone backup: locked, and still pointing at the older "Test"
    // circle that was deleted AFTER his last manual move — so nothing revives it and he must move.
    const people = [
      {
        id: 'contact_DA45B3AD-0032-4926-B392-4FF25B22E30B:ABPerson',
        circle: 'circle_1785870634824_06w53',
        circleLocked: 1,
        circleUpdatedAt: 1785877055131,
      },
    ];
    const circles = [{ key: 'circle_1785870634824_06w53', deletedAt: 1785877362045 }];

    const orphans = orphanCirclePersonIds(people, circles);

    expect(orphans).toEqual(['contact_DA45B3AD-0032-4926-B392-4FF25B22E30B:ABPerson']);
  });

  it('should NOT orphan a circle_locked person whose move is stamped AFTER the tombstone', () => {
    // The revive case: a move newer than the tomb resurrects the circle in resolveCircleRegistry, so
    // the person is already headed for a LIVE circle. Repointing them would undo that deliberate move.
    const people = [{ id: 'pinned', circle: 'vcs', circleLocked: 1, circleUpdatedAt: 1785600000000 }];
    const circles = [{ key: 'vcs', deletedAt: 1785534916398 }];

    const orphans = orphanCirclePersonIds(people, circles);

    expect(orphans).toEqual([]);
  });

  it('should NOT orphan a person whose move is stamped AFTER the tombstone', () => {
    const people = [
      { id: 'newer', circle: 'vcs', circleLocked: 0, circleUpdatedAt: 1785862950447 }, // move newer than delete
      { id: 'older', circle: 'vcs', circleLocked: 0, circleUpdatedAt: 1785000000000 }, // move older than delete
    ];
    const circles = [{ key: 'vcs', deletedAt: 1785534916398 }];

    const orphans = orphanCirclePersonIds(people, circles);

    expect(orphans).toEqual(['older']); // the stale-stamped referent still repoints, the newer one stays
  });

  it('should NOT orphan a person moved onto a brand-new LIVE circle (VCs→Test, real keys)', () => {
    // Real investigation shape: a friend moved VCs→Test on the desktop. On the phone the Test circle key
    // is LIVE in the merged registry, so the moved person must stay in Test — never repointed to Network.
    const people = [
      { id: 'contact_2201279F-0C86-4C86-93FB-3A25290C2371', circle: 'circle_1785870634824_06w53', circleLocked: 1, circleUpdatedAt: 1785873789892 },
    ];
    const circles = [
      { key: 'circle_1785263029695_0dgbp', deletedAt: null }, // VCs (live)
      { key: 'circle_1785870634824_06w53', deletedAt: null }, // Test (live)
      { key: 'circle_1785534912115_dkj9m', deletedAt: 1785534916398 }, // old deleted "Test" (different key)
    ];

    const orphans = orphanCirclePersonIds(people, circles);

    expect(orphans).toEqual([]); // the person stays in the live Test circle
  });

  it('should still orphan a person whose circle key is ABSENT from the registry entirely', () => {
    const people = [{ id: 'ghost', circle: 'gone', circleLocked: 1, circleUpdatedAt: 9999999999999 }];
    const circles = [{ key: 'network', deletedAt: null }];

    const orphans = orphanCirclePersonIds(people, circles);

    expect(orphans).toEqual(['ghost']); // a missing circle row is a genuine orphan even if locked/stamped
  });
});
