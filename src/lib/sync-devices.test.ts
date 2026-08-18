import type { CircleKey } from '@/constants/theme';
import * as schema from '@/data/schema';
import type { PersonRow, SuppressedIdentityRow } from '@/data/schema';

import { type DbSnapshot, mergeDatabases } from './db-merge';
import { planUpsert } from './snapshot-upsert';
import {
  orphanCirclePersonIds,
  parseSnapshotPayload,
  peerNeedsOurSnapshot,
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

/**
 * WIRE-LEVEL guard for the restore-beats-tombstone rule (`resolveHiddenState` + the tombstone sweep in
 * `db-merge.ts`).
 *
 * `db-merge.test.ts` already proves the RULE against hand-built snapshots, but every one of those
 * fixtures is a plain in-memory object: nothing there exercises the hops the rule actually depends on
 * in production — serialize (`toSnapshotPayload` → `JSON.stringify`, what the desktop's
 * `readSnapshotJson()` mirrors), parse (`parseSnapshotPayload`), merge, then WRITE
 * (`applyMergedSnapshot`'s prepared upsert). `restored_at` is the single value keeping a deliberately
 * restored person visible against a suppression list that is grow-only ACROSS devices — it can never be
 * deleted, only outranked — so if the stamp were dropped at any hop the peer would see only the
 * tombstone and hide someone the user brought back, permanently and unresolvably. These tests pin every
 * hop end to end so a change to the envelope, the parser, or the upsert generator fails here instead of
 * silently burying a friend.
 */
describe('restore-vs-tombstone across the sync wire', () => {
  const NOW = 1_700_000_000_000;
  const DAY = 24 * 60 * 60 * 1000;

  const person = (over: Partial<PersonRow> = {}): PersonRow =>
    ({
      id: 'p1',
      name: 'Test Person',
      initials: 'TP',
      circle: 'friends' as CircleKey,
      cadence: 'Weekly',
      channelLabel: '',
      email: 'restored@example.com',
      phone: null,
      photoUri: null,
      photoThumb: null,
      emailCount: 0,
      messageCount: 0,
      inContacts: 0,
      score: 0,
      circleLocked: 0,
      circleUpdatedAt: null,
      // Deliberately NOT `NOW`, so the restore stamp is the only field carrying that value and the
      // upsert-binding assertion below can count it unambiguously.
      lastContactAt: NOW - DAY,
      contactAnchorReal: 0,
      anchorPhaseZero: 0,
      note: null,
      noteTone: null,
      preferredTextChannel: null,
      contactNote: null,
      mailingAddress: null,
      linkedinUrl: null,
      birthdayMonth: null,
      birthdayDay: null,
      birthdayYear: null,
      snoozedUntil: null,
      repsTexts: 0,
      repsCalls: 0,
      repsInPerson: 0,
      source: 'contacts',
      hidden: 0,
      hiddenAt: null,
      restoredAt: null,
      createdAt: NOW - 30 * DAY,
      enteredNewAt: null,
      infoUpdatedAt: null,
      infoRequestAnsweredAt: null,
      addedLat: null,
      addedLng: null,
      demotedLastContactAt: null,
      demotedAnchorPhaseZero: null,
      manualEditedAt: null,
      ...over,
    }) as PersonRow;

  const tombstone = (createdAt: number): SuppressedIdentityRow =>
    ({ key: 'email:restored@example.com', kind: 'email', createdAt }) as SuppressedIdentityRow;

  const snapshot = (over: Partial<DbSnapshot> = {}): DbSnapshot =>
    ({ ...emptySnapshot, ...over }) as DbSnapshot;

  /** Exactly what a peer does: serialize the snapshot to the `/sync-snapshot.json` body and read it back. */
  const overTheWire = (snap: DbSnapshot): DbSnapshot =>
    parseSnapshotPayload(JSON.stringify(toSnapshotPayload(snap)));

  it('should keep a person whose restore is NEWER than the tombstone visible after a wire round-trip', () => {
    // The peer holds the deletion (stale hidden row + the tombstone it can never drop); this device
    // holds the restore. The restore is the later intent, so the union must keep them visible.
    const local = snapshot({
      people: [person({ hidden: 0, hiddenAt: null, restoredAt: NOW })],
    });
    const remote = snapshot({
      people: [person({ hidden: 1, hiddenAt: NOW - 10 * DAY, restoredAt: null })],
      suppressed: [tombstone(NOW - 10 * DAY)],
    });

    const merged = mergeDatabases(overTheWire(local), overTheWire(remote)).merged.people[0];

    expect(merged.hidden).toBe(0);
    // The stamp itself must survive too — a merged row that lost it would be re-hidden by the very
    // next sync, since the tombstone is still in the (grow-only) union.
    expect(merged.restoredAt).toBe(NOW);
  });

  it('should still carry the restore stamp when the merged row is written back by the apply upsert', () => {
    // `applyMergedSnapshot` upserts through `snapshot-upsert`, whose DO UPDATE SET lists ONLY the
    // columns present on the row. A merged row missing `restoredAt` would leave this device's stale
    // value in place, so the stamp must reach the SET clause with the merged value bound.
    const local = snapshot({ people: [person({ hidden: 0, hiddenAt: null, restoredAt: NOW })] });
    const remote = snapshot({
      people: [person({ hidden: 1, hiddenAt: NOW - 10 * DAY })],
      suppressed: [tombstone(NOW - 10 * DAY)],
    });
    const merged = mergeDatabases(overTheWire(local), overTheWire(remote)).merged.people[0];

    const plan = planUpsert(schema.people, 'id', merged as unknown as Record<string, unknown>);
    const restoredAtParams = plan.params.filter((p) => p === NOW);

    expect(plan.sql).toContain('"restored_at" = ?');
    // Bound twice: once in VALUES (insert) and once in DO UPDATE SET (conflict) — never a default.
    expect(restoredAtParams).toHaveLength(2);
  });

  it('should converge on a second wire round-trip (re-serving the union cannot re-hide them)', () => {
    // Both devices end up serving the union. Feeding it back through the envelope must reach the same
    // answer, or the pair would oscillate between visible and hidden on every call-home.
    const local = snapshot({ people: [person({ hidden: 0, hiddenAt: null, restoredAt: NOW })] });
    const remote = snapshot({
      people: [person({ hidden: 1, hiddenAt: NOW - 10 * DAY })],
      suppressed: [tombstone(NOW - 10 * DAY)],
    });
    const union = mergeDatabases(overTheWire(local), overTheWire(remote)).merged;

    const reMerged = mergeDatabases(overTheWire(union), overTheWire(union)).merged.people[0];

    expect(reMerged.hidden).toBe(0);
    expect(reMerged.restoredAt).toBe(NOW);
  });

  it('should still hide a person whose tombstone is NEWER than the restore (control)', () => {
    // The deletion is the later intent. The wire hops must not soften a genuine delete.
    const local = snapshot({
      people: [person({ hidden: 0, hiddenAt: null, restoredAt: NOW - 10 * DAY })],
    });
    const remote = snapshot({ suppressed: [tombstone(NOW)] });

    const merged = mergeDatabases(overTheWire(local), overTheWire(remote)).merged.people[0];

    expect(merged.hidden).toBe(1);
  });

  it('should still hide a person with NO restore stamp on the wire at all (control)', () => {
    // The fail-safe branch, and the only one a peer predating `restored_at` can reach: an absent field
    // must read as "no restore on record" and leave the tombstone in charge.
    const legacy = person({ hidden: 0, hiddenAt: null });
    delete (legacy as Partial<PersonRow>).restoredAt;
    const local = snapshot({ people: [legacy] });
    const remote = snapshot({ suppressed: [tombstone(NOW - 10 * DAY)] });

    const merged = mergeDatabases(overTheWire(local), overTheWire(remote)).merged.people[0];

    expect(merged.hidden).toBe(1);
  });
});

describe('per-device settings survive a body that omits them', () => {
  /**
   * The load-bearing property behind excluding per-device keys from the snapshot body: because both ends now
   * filter them out of what they SERVE, each side receives a `settings` list missing rows it holds itself.
   * `mergeSettings` must therefore ADD local-only keys, not merely prefer them on a collision — otherwise
   * the merge would delete this device's own cursors and `hasSnapshotDelta` would report a difference on
   * every pass, re-pulling ~23.9MB forever.
   */
  const wireBody = (settings: { key: string; value: string }[]): DbSnapshot =>
    parseSnapshotPayload(
      JSON.stringify(toSnapshotPayload({ ...emptySnapshot, settings } as DbSnapshot)),
    );

  it('should keep a local-only per-device key through a merge with a body that lacks it', () => {
    const local = wireBody([
      { key: 'theme_pref', value: 'dark' },
      { key: 'info_requests_last_pull', value: '1770000000000' },
      { key: 'cal_last_import_diag', value: '{"at":"2026-08-05T19:00:00.000Z"}' },
    ]);
    // What the peer actually serves now that it filters: the shared row, and none of ours.
    const remote = wireBody([{ key: 'theme_pref', value: 'dark' }]);

    const merged = mergeDatabases(local, remote).merged;

    expect(merged.settings.map((row) => row.key).sort()).toEqual([
      'cal_last_import_diag',
      'info_requests_last_pull',
      'theme_pref',
    ]);
  });

  it('should never adopt a peer cursor for a key this device already holds', () => {
    // Belt-and-braces for a peer on an OLDER bundle that still sends its cursors: the merge resolves
    // settings local-wins, so this device keeps its own reading even then. That local-wins rule is also why
    // omitting the rows costs nothing — the peer was always going to discard them.
    const local = wireBody([{ key: 'app_run_count', value: '427' }]);
    const legacyPeer = wireBody([{ key: 'app_run_count', value: '9999' }]);

    const merged = mergeDatabases(local, legacyPeer).merged;

    expect(merged.settings).toEqual([{ key: 'app_run_count', value: '427' }]);
  });
});

describe('peerNeedsOurSnapshot', () => {
  // The predicate the paired call-home's return leg is gated on. Driven through the REAL merge and a
  // REAL wire round-trip wherever the answer depends on either, because both are where the traps live:
  // the merge rebuilds rows with the full column set (so a hand-built partial row would answer
  // "differs" for reasons production never sees) and the wire strips the per-device settings.
  const NOW = 1_700_000_000_000;

  const person = (over: Partial<PersonRow> = {}): PersonRow =>
    ({
      id: 'p1',
      name: 'Test Person',
      initials: 'TP',
      circle: 'friends' as CircleKey,
      cadence: 'Weekly',
      channelLabel: '',
      email: null,
      phone: null,
      photoUri: null,
      photoThumb: null,
      emailCount: 0,
      messageCount: 0,
      inContacts: 0,
      score: 0,
      circleLocked: 0,
      circleUpdatedAt: null,
      lastContactAt: NOW,
      contactAnchorReal: 0,
      anchorPhaseZero: 0,
      note: null,
      noteTone: null,
      preferredTextChannel: null,
      contactNote: null,
      mailingAddress: null,
      linkedinUrl: null,
      birthdayMonth: null,
      birthdayDay: null,
      birthdayYear: null,
      snoozedUntil: null,
      repsTexts: 0,
      repsCalls: 0,
      repsInPerson: 0,
      source: 'manual',
      hidden: 0,
      hiddenAt: null,
      restoredAt: null,
      createdAt: NOW,
      enteredNewAt: null,
      infoUpdatedAt: null,
      infoRequestAnsweredAt: null,
      infoFieldsUpdatedAt: null,
      addedLat: null,
      addedLng: null,
      demotedLastContactAt: null,
      demotedAnchorPhaseZero: null,
      manualEditedAt: null,
      ...over,
    }) as PersonRow;

  const snap = (over: Partial<DbSnapshot> = {}): DbSnapshot =>
    ({ ...emptySnapshot, ...over }) as DbSnapshot;

  /** Exactly what a peer serves + what we parse back — the shape `remote` really arrives in. */
  const overTheWire = (s: DbSnapshot): DbSnapshot =>
    parseSnapshotPayload(JSON.stringify(toSnapshotPayload(s)));

  it('should be FALSE when the change came entirely from the desktop (the union IS what it served)', () => {
    // The case the gate exists for. We pulled the desktop's snapshot, the union equals it, and pushing
    // our whole database back would carry nothing the desktop lacks.
    const local = snap({ people: [person()] });
    const remote = overTheWire(snap({ people: [person(), person({ id: 'p2', name: 'Bo' })] }));
    const { merged } = mergeDatabases(local, remote);

    expect(peerNeedsOurSnapshot(remote, merged)).toBe(false);
  });

  it('should be TRUE when the union holds a row the desktop lacks', () => {
    const local = snap({ people: [person(), person({ id: 'p2', name: 'Bo' })] });
    const remote = overTheWire(snap({ people: [person()] }));
    const { merged } = mergeDatabases(local, remote);

    expect(peerNeedsOurSnapshot(remote, merged)).toBe(true);
  });

  it('should be TRUE when both sides changed (the union is new to the desktop too)', () => {
    const local = snap({ people: [person(), person({ id: 'p2', name: 'Bo' })] });
    const remote = overTheWire(snap({ people: [person(), person({ id: 'p3', name: 'Cy' })] }));
    const { merged } = mergeDatabases(local, remote);

    expect(peerNeedsOurSnapshot(remote, merged)).toBe(true);
  });

  it('should be TRUE when a row the desktop HAS was edited here (same id, newer content)', () => {
    // Membership alone is not enough — a rename/circle move keeps every id and still has to cross.
    const local = snap({
      people: [person({ name: 'Renamed Here', manualEditedAt: JSON.stringify({ name: NOW + 1 }) })],
    });
    const remote = overTheWire(snap({ people: [person()] }));
    const { merged } = mergeDatabases(local, remote);

    expect(peerNeedsOurSnapshot(remote, merged)).toBe(true);
  });

  it('should IGNORE our per-device settings, which the desktop structurally cannot hold', () => {
    // The trap that would have made the gate useless. `remote` was parsed from a body the desktop had
    // already stripped of per-device keys, while the union carries OUR unfiltered cursors — so an
    // unfiltered comparison reports a difference on every single pass and nothing is ever skipped.
    const local = snap({
      people: [person()],
      settings: [
        { key: 'theme_pref', value: 'dark' },
        { key: 'info_requests_last_pull', value: '1770000000000' },
      ],
    });
    const remote = overTheWire(snap({ people: [person()], settings: [{ key: 'theme_pref', value: 'dark' }] }));
    const { merged } = mergeDatabases(local, remote);

    // The union really does still carry the per-device row (it must — nothing may delete it locally)…
    expect(merged.settings.map((row) => row.key).sort()).toEqual([
      'info_requests_last_pull',
      'theme_pref',
    ]);
    // …yet the desktop needs nothing, because that row was never going to cross.
    expect(peerNeedsOurSnapshot(remote, merged)).toBe(false);
  });

  it('should still catch a SHARED settings change (the filter drops per-device keys, not all of them)', () => {
    const local = snap({ people: [person()], settings: [{ key: 'theme_pref', value: 'light' }] });
    const remote = overTheWire(snap({ people: [person()], settings: [{ key: 'theme_pref', value: 'dark' }] }));
    const { merged } = mergeDatabases(local, remote);

    expect(peerNeedsOurSnapshot(remote, merged)).toBe(true);
  });

  it('should catch a personTags-only difference — the table hasSnapshotDelta forgets', () => {
    // This predicate guards an UPLOAD, so a table it omits is a table whose local edits never reach the
    // desktop. `hasSnapshotDelta` does not compare `personTags`; that gap must not be replicated here.
    const tag = {
      id: 'tag1',
      personId: 'p1',
      tag: 'guitar',
      normalizedKey: 'guitar',
      source: 'manual',
      createdAt: NOW,
    };
    const local = snap({ people: [person()], personTags: [tag] });
    const remote = overTheWire(snap({ people: [person()] }));
    const { merged } = mergeDatabases(local, remote);

    expect(peerNeedsOurSnapshot(remote, merged)).toBe(true);
  });

  it('should treat an ABSENT optional table and an empty one as the same thing', () => {
    // An older peer omits an additive table entirely. That is not a difference an upload could fix.
    const withEmpty = snap({ people: [person()], relationships: [], personTags: [] });
    const legacy = snap({ people: [person()] });
    delete (legacy as Partial<DbSnapshot>).relationships;
    delete (legacy as Partial<DbSnapshot>).personTags;

    expect(peerNeedsOurSnapshot(legacy, withEmpty)).toBe(false);
  });

  it('should be blind to COLUMN order, so a JSON-parsed row and a merge-built row compare equal', () => {
    // One side of this comparison comes back from `JSON.parse` and the other is built by the merge, so
    // their key insertion order can differ for identical rows. An order-sensitive compare (e.g.
    // `JSON.stringify(a) !== JSON.stringify(b)`) would report every row as changed and the gate would
    // never skip anything.
    const rows = [
      { key: 'b', value: '2' },
      { key: 'a', value: '1' },
    ];
    const reordered = rows.map((row) => ({ value: row.value, key: row.key }));

    expect(
      peerNeedsOurSnapshot(
        snap({ settings: rows as DbSnapshot['settings'] }),
        snap({ settings: reordered as DbSnapshot['settings'] }),
      ),
    ).toBe(false);
  });

  it('should treat null and an absent column as the same value (a JSON round-trip drops undefined)', () => {
    const withNull = snap({ settings: [{ key: 'a', value: null }] as unknown as DbSnapshot['settings'] });
    const withAbsent = snap({ settings: [{ key: 'a' }] as unknown as DbSnapshot['settings'] });

    expect(peerNeedsOurSnapshot(withNull, withAbsent)).toBe(false);
  });
});
