import type { CircleKey } from '@/constants/theme';
import type {
  CircleRow,
  PersonRow,
  PersonTagRow,
  RelationshipRow,
  SettingRow,
  SharedCircleMemberRow,
  SharedCircleRow,
  SuppressedIdentityRow,
  TouchpointRow,
} from '@/data/schema';
import { relationshipId } from '@/data/repository';
import {
  CIRCLE_RESOLUTION_ALL,
  type CircleResolution,
  type DbSnapshot,
  mergeDatabases,
  mergeSharedCircleMembers,
  mergeSharedCircles,
  NOTE_MERGE_SEPARATOR,
  resolveCircleRegistry,
  resolveHiddenState,
} from './db-merge';
import { orphanCirclePersonIds } from './sync-devices';

// The merge engine reuses pure identity/merge primitives from the repository, which imports the
// SQLite-backed db at load time (no native binding under Jest). The primitives never touch the db,
// so stub it to the web/no-db shape — matching the pattern in repository.test.ts. Hoisted above the
// imports by babel so it's in place before the module graph loads.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const NOW = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

function person(over: Partial<PersonRow> = {}): PersonRow {
  return {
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
    createdAt: NOW - 30 * DAY,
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
  };
}

function touchpoint(over: Partial<TouchpointRow> = {}): TouchpointRow {
  return {
    id: 't1',
    personId: 'p1',
    kind: 'Texted',
    channel: null,
    detail: '',
    occurredAt: NOW,
    source: 'manual',
    location: null,
    title: null,
    description: null,
    demotedAt: null,
    ...over,
  };
}

function suppressed(over: Partial<SuppressedIdentityRow> = {}): SuppressedIdentityRow {
  // `reason` defaults to 'delete' to match how a wire-parsed peer row (which
  // omits the local-only column) lands after `parseSuppressedIdentities`.
  return { key: 'email:x@y.com', kind: 'email', createdAt: NOW, reason: 'delete', ...over };
}

function relationship(over: Partial<RelationshipRow> = {}): RelationshipRow {
  return {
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
    createdAt: NOW,
    ...over,
  };
}

function personTag(over: Partial<PersonTagRow> = {}): PersonTagRow {
  return {
    id: 'pt_p1_engineer',
    personId: 'p1',
    tag: 'Engineer',
    normalizedKey: 'engineer',
    source: null,
    createdAt: NOW,
    ...over,
  };
}

function circleRow(over: Partial<CircleRow> = {}): CircleRow {
  return {
    key: 'friends',
    label: 'Friends',
    shortLabel: 'Fr',
    position: 2,
    color: null,
    tint: null,
    cadenceDays: 30,
    softLimit: null,
    isBuiltin: 1,
    isTerminal: 0,
    createdAt: NOW,
    updatedAt: null,
    deletedAt: null,
    ...over,
  };
}

function setting(over: Partial<SettingRow> = {}): SettingRow {
  return { key: 'k', value: 'v', ...over };
}

function snapshot(over: Partial<DbSnapshot> = {}): DbSnapshot {
  return {
    people: [],
    suppressed: [],
    touchpoints: [],
    circles: [],
    settings: [],
    ...over,
  };
}

describe('mergeDatabases — brand-new circle propagation (Problem B regression)', () => {
  it("should carry a brand-new desktop circle into the merged snapshot as a LIVE row (with an unrelated older same-label DELETED circle present)", () => {
    // End-to-end proof through the FULL union (not just resolveCircleRegistry): the phone (local) pulls
    // the desktop (remote) snapshot that contains a NEW live "Test" circle plus an OLD deleted "Test"
    // under a different key. applyMergedSnapshot upserts `merged.circles` verbatim, so if the new circle
    // is in the merged snapshot LIVE, the phone will hold it after apply.
    const OLD_DEL = circleRow({
      key: 'circle_1785534912115_dkj9m',
      label: 'Test',
      shortLabel: 'Test',
      position: 6,
      isBuiltin: 0,
      createdAt: 1785534912115,
      updatedAt: 1785534916398,
      deletedAt: 1785534916398,
    });
    const NEW_LIVE = circleRow({
      key: 'circle_1785870634824_06w53',
      label: 'Test',
      shortLabel: 'Test',
      position: 6,
      isBuiltin: 0,
      createdAt: 1785870634824,
      updatedAt: 1785870634824,
      deletedAt: null,
    });
    const local = snapshot({ circles: [circleRow({ key: 'inner', position: 0 }), OLD_DEL] });
    const remote = snapshot({ circles: [circleRow({ key: 'inner', position: 0 }), OLD_DEL, NEW_LIVE] });

    const { merged } = mergeDatabases(local, remote);
    const newRow = merged.circles.find((cRow) => cRow.key === 'circle_1785870634824_06w53');

    expect(newRow).toBeDefined();
    expect(newRow?.deletedAt).toBeNull(); // LIVE in the merged snapshot the phone commits
    expect(newRow?.label).toBe('Test');
  });
});

describe('mergeDatabases — cross-device circle MOVE propagation (VCs→Test, real data)', () => {
  // Exact production shape from the live investigation: a friend the user moved VCs→Test on the DESKTOP.
  // The desktop stamped the move (circle_updated_at + circle_locked=1); the phone still holds the older
  // VCs assignment (also locked, older stamp). The phone (local) merging the desktop (remote) snapshot
  // MUST resolve the person to Test by last-write-wins — never keep the stale VCs, never prompt, never
  // orphan them to Network. Both circle keys are live on both sides (the phone already has the Test key).
  const VCS_KEY = 'circle_1785263029695_0dgbp' as CircleKey;
  const TEST_KEY = 'circle_1785870634824_06w53' as CircleKey;
  const OLD_TEST_DEL_KEY = 'circle_1785534912115_dkj9m';
  const RYAN_ID = 'contact_2201279F-0C86-4C86-93FB-3A25290C2371';
  const PHONE_MOVE_TS = 1785869694961; // phone: moved to VCs at 18:54 (older)
  const DESKTOP_MOVE_TS = 1785873789892; // desktop: moved to Test at 20:03 (newer → wins)

  const liveCircles = (): CircleRow[] => [
    circleRow({ key: 'inner', label: 'Inner', shortLabel: 'In', position: 0, isBuiltin: 1 }),
    circleRow({ key: VCS_KEY, label: 'VCs', shortLabel: 'VCs', position: 6, isBuiltin: 0, updatedAt: 1785534916398 }),
    circleRow({ key: TEST_KEY, label: 'Test', shortLabel: 'Test', position: 7, isBuiltin: 0, updatedAt: 1785870634824 }),
    // The unrelated OLD deleted "Test" (same label, different key) is present on both — must not interfere.
    circleRow({ key: OLD_TEST_DEL_KEY, label: 'Test', shortLabel: 'Test', position: 6, isBuiltin: 0, updatedAt: 1785534916398, deletedAt: 1785534916398 }),
    circleRow({ key: 'network', label: 'Network', shortLabel: 'Net', position: 8, isTerminal: 1, isBuiltin: 1 }),
  ];

  it('moves the person to Test on the phone (desktop stamp is newer) — silently, no conflict', () => {
    const phoneLocal = snapshot({
      people: [person({ id: RYAN_ID, name: 'Ryan', circle: VCS_KEY, circleLocked: 1, circleUpdatedAt: PHONE_MOVE_TS })],
      circles: liveCircles(),
    });
    const desktopRemote = snapshot({
      people: [person({ id: RYAN_ID, name: 'Ryan', circle: TEST_KEY, circleLocked: 1, circleUpdatedAt: DESKTOP_MOVE_TS })],
      circles: liveCircles(),
    });

    const { merged, conflicts } = mergeDatabases(phoneLocal, desktopRemote);
    const ryan = merged.people.find((p) => p.id === RYAN_ID);
    const testCircle = merged.circles.find((c) => c.key === TEST_KEY);

    // LWW: the newer desktop move wins → the phone adopts Test, carrying the winning stamp + lock.
    expect(ryan?.circle).toBe(TEST_KEY);
    expect(ryan?.circleLocked).toBe(1);
    expect(ryan?.circleUpdatedAt).toBe(DESKTOP_MOVE_TS);
    // A one-sided (both-locked, stamps-differ) move is decided by LWW WITHOUT surfacing a conflict, so
    // the paired call-home auto-applies it (no prompt, and it is a real delta, not a noop).
    expect(conflicts).toHaveLength(0);
    // The Test circle stays LIVE in the merged registry, so applyMergedSnapshot won't orphan Ryan.
    expect(testCircle?.deletedAt).toBeNull();
  });

  it('is symmetric — whichever side is local, the newer Test move wins (devices converge)', () => {
    const phoneSide = person({ id: RYAN_ID, name: 'Ryan', circle: VCS_KEY, circleLocked: 1, circleUpdatedAt: PHONE_MOVE_TS });
    const desktopSide = person({ id: RYAN_ID, name: 'Ryan', circle: TEST_KEY, circleLocked: 1, circleUpdatedAt: DESKTOP_MOVE_TS });
    const withPeople = (p: PersonRow) => snapshot({ people: [p], circles: liveCircles() });

    const phoneLocal = mergeDatabases(withPeople(phoneSide), withPeople(desktopSide)).merged.people[0];
    const desktopLocal = mergeDatabases(withPeople(desktopSide), withPeople(phoneSide)).merged.people[0];

    expect(phoneLocal.circle).toBe(TEST_KEY);
    expect(desktopLocal.circle).toBe(TEST_KEY);
  });
});

describe('mergeDatabases — union & dedupe', () => {
  it('should union people that exist on only one side', () => {
    const local = snapshot({ people: [person({ id: 'a', email: 'a@x.com' })] });
    const remote = snapshot({ people: [person({ id: 'b', email: 'b@x.com' })] });

    const result = mergeDatabases(local, remote);

    const ids = result.merged.people.map((p) => p.id).sort();

    expect(ids).toEqual(['a', 'b']);
    expect(result.stats.peopleAdded).toBe(2);
    expect(result.stats.peopleDeduped).toBe(0);
  });

  it('should carry a manually-added local-only contact into the union so it reaches the peer', () => {
    // Regression for phone→desktop sync: a contact just added on the phone (source manual, no
    // phone/email, a `manual_…` id) must appear in the merged union the peer pulls — otherwise the
    // desktop hydrates a DB missing it and its people count stays flat.
    const local = snapshot({
      people: [
        person({ id: 'seed', email: 'seed@x.com' }),
        person({ id: 'manual_1700_abc', name: 'Phone Newbie', source: 'manual', email: null, phone: null }),
      ],
    });
    const remote = snapshot({ people: [person({ id: 'seed', email: 'seed@x.com' })] });

    const result = mergeDatabases(local, remote);

    const ids = result.merged.people.map((p) => p.id).sort();

    expect(ids).toContain('manual_1700_abc');
    expect(result.merged.people).toHaveLength(2);
  });

  it('should count only REMOTE-only people as imported (not local-only) for the summary', () => {
    // a = both sides (enriched), b = local-only (already here), c & d = remote-only (new imports).
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' }), person({ id: 'b', email: 'b@x.com' })],
    });
    const remote = snapshot({
      people: [
        person({ id: 'a', email: 'a@x.com' }),
        person({ id: 'c', email: 'c@x.com' }),
        person({ id: 'd', email: 'd@x.com' }),
      ],
    });

    const result = mergeDatabases(local, remote);

    expect(result.stats.peopleImported).toBe(2); // c + d, NOT the local-only b
    expect(result.stats.peopleDeduped).toBe(1); // a, enriched from both sides
    expect(result.stats.peopleAdded).toBe(3); // b + c + d (one-sided groups, either direction)
  });

  it('should report zero imported when the remote adds no new people', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' }), person({ id: 'b', email: 'b@x.com' })],
    });
    const remote = snapshot({ people: [person({ id: 'a', email: 'a@x.com' })] });

    const result = mergeDatabases(local, remote);

    expect(result.stats.peopleImported).toBe(0);
    expect(result.stats.peopleDeduped).toBe(1);
  });

  it('should dedupe the same person by shared email, never creating a duplicate', () => {
    const local = snapshot({ people: [person({ id: 'a1', email: 'sam@x.com', name: 'Sam' })] });
    const remote = snapshot({ people: [person({ id: 'a2', email: 'SAM@x.com', name: 'Sam Rivera' })] });

    const result = mergeDatabases(local, remote);

    expect(result.merged.people).toHaveLength(1);
    expect(result.stats.peopleDeduped).toBe(1);
    // Most complete name is kept.
    expect(result.merged.people[0].name).toBe('Sam Rivera');
  });

  it('should dedupe by shared phone key across country-code differences', () => {
    const local = snapshot({ people: [person({ id: 'a', phone: '+1 604 239 5733' })] });
    const remote = snapshot({ people: [person({ id: 'b', phone: '6042395733' })] });

    const result = mergeDatabases(local, remote);

    expect(result.merged.people).toHaveLength(1);
  });

  it('should dedupe by matching deterministic id even with no phone/email', () => {
    const local = snapshot({ people: [person({ id: 'imp_sam', name: 'Sam' })] });
    const remote = snapshot({ people: [person({ id: 'imp_sam', name: 'Sam' })] });

    const result = mergeDatabases(local, remote);

    expect(result.merged.people).toHaveLength(1);
  });

  it('should keep two different same-name people with no strong key apart', () => {
    const local = snapshot({ people: [person({ id: 'a', name: 'John Smith' })] });
    const remote = snapshot({ people: [person({ id: 'b', name: 'John Smith' })] });

    const result = mergeDatabases(local, remote);

    expect(result.merged.people).toHaveLength(2);
  });
});

describe('mergeDatabases — field merge precedence', () => {
  it('should take the max message count and backfill empty contact fields', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', messageCount: 3, phone: null, mailingAddress: null })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', messageCount: 9, phone: '+15551230000', mailingAddress: '1 Main St' })],
    });

    const merged = mergeDatabases(local, remote).merged.people[0];

    expect(merged.messageCount).toBe(9);
    expect(merged.phone).toBe('+15551230000');
    expect(merged.mailingAddress).toBe('1 Main St');
  });

  describe('inline photo thumbnail', () => {
    const THUMB = 'data:image/jpeg;base64,AAAA';

    it('should take a thumbnail the remote side has and the local side lacks', () => {
      const local = snapshot({ people: [person({ id: 'a', email: 'a@x.com', photoThumb: null })] });
      const remote = snapshot({ people: [person({ id: 'a', email: 'a@x.com', photoThumb: THUMB })] });

      const merged = mergeDatabases(local, remote).merged.people[0];

      // The whole point: a desktop holds no image files and can't encode one,
      // so it has to be able to inherit the phone's thumbnail.
      expect(merged.photoThumb).toBe(THUMB);
    });

    it('should keep a thumbnail the local side has and the remote side lacks', () => {
      const local = snapshot({ people: [person({ id: 'a', email: 'a@x.com', photoThumb: THUMB })] });
      const remote = snapshot({ people: [person({ id: 'a', email: 'a@x.com', photoThumb: null })] });

      const merged = mergeDatabases(local, remote).merged.people[0];

      // Present beats absent on EITHER side — unlike a note or a photo choice,
      // a derived thumbnail carries no user intent for recency to arbitrate.
      expect(merged.photoThumb).toBe(THUMB);
    });

    it('should let a real thumbnail beat the other device\u2019s failed attempt', () => {
      const local = snapshot({ people: [person({ id: 'a', email: 'a@x.com', photoThumb: '' })] });
      const remote = snapshot({ people: [person({ id: 'a', email: 'a@x.com', photoThumb: THUMB })] });

      const merged = mergeDatabases(local, remote).merged.people[0];

      expect(merged.photoThumb).toBe(THUMB);
    });

    it('should leave both sides without a thumbnail alone', () => {
      const local = snapshot({ people: [person({ id: 'a', email: 'a@x.com', photoThumb: null })] });
      const remote = snapshot({ people: [person({ id: 'a', email: 'a@x.com', photoThumb: null })] });

      const merged = mergeDatabases(local, remote).merged.people[0];

      expect(merged.photoThumb).toBeNull();
    });

    it('should keep the fresher thumbnail when both sides encoded one', () => {
      const local = snapshot({
        people: [person({ id: 'a', email: 'a@x.com', photoThumb: 'data:old', infoUpdatedAt: NOW - 5 * DAY })],
      });
      const remote = snapshot({
        people: [person({ id: 'a', email: 'a@x.com', photoThumb: 'data:new', infoUpdatedAt: NOW })],
      });

      const merged = mergeDatabases(local, remote).merged.people[0];

      expect(merged.photoThumb).toBe('data:new');
    });
  });

  it('should keep the newest REAL contact anchor and never demote real to placeholder', () => {
    const older = NOW - 10 * DAY;
    const newer = NOW - 2 * DAY;
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', lastContactAt: newer, contactAnchorReal: 1 })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', lastContactAt: NOW, contactAnchorReal: 0 })],
    });

    const merged = mergeDatabases(local, remote).merged.people[0];

    expect(merged.contactAnchorReal).toBe(1);
    expect(merged.lastContactAt).toBe(newer);
    expect(merged.lastContactAt).not.toBe(older);
  });

  it('should prefer the fresher side when both have a different single-valued field', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', mailingAddress: 'Old Rd', infoUpdatedAt: NOW - 5 * DAY })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', mailingAddress: 'New Ave', infoUpdatedAt: NOW })],
    });

    const merged = mergeDatabases(local, remote).merged.people[0];

    expect(merged.mailingAddress).toBe('New Ave');
  });

  it('should backfill an empty linkedin_url from the other side (fill-empty) without clobbering a set one', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', linkedinUrl: null })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', linkedinUrl: 'linkedin.com/in/ada' })],
    });

    const merged = mergeDatabases(local, remote).merged.people[0];

    expect(merged.linkedinUrl).toBe('linkedin.com/in/ada');
  });

  it('should keep the fresher linkedin_url when both sides differ (never silently mixes)', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', linkedinUrl: 'linkedin.com/in/old', infoUpdatedAt: NOW - 5 * DAY })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', linkedinUrl: 'linkedin.com/in/new', infoUpdatedAt: NOW })],
    });

    const merged = mergeDatabases(local, remote).merged.people[0];

    expect(merged.linkedinUrl).toBe('linkedin.com/in/new');
  });

  it('should preserve BOTH notes by concatenation when both differ, and count it', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', contactNote: 'Local note', infoUpdatedAt: NOW - 5 * DAY })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', contactNote: 'Remote note', infoUpdatedAt: NOW })],
    });

    const result = mergeDatabases(local, remote);
    const merged = result.merged.people[0];

    expect(merged.contactNote).toBe(`Remote note${NOTE_MERGE_SEPARATOR}Local note`);
    expect(result.stats.notesConcatenated).toBe(1);
  });

  it('should keep a single note without concatenation when only one side has it', () => {
    const local = snapshot({ people: [person({ id: 'a', email: 'a@x.com', contactNote: 'Only note' })] });
    const remote = snapshot({ people: [person({ id: 'a', email: 'a@x.com', contactNote: null })] });

    const result = mergeDatabases(local, remote);

    expect(result.merged.people[0].contactNote).toBe('Only note');
    expect(result.stats.notesConcatenated).toBe(0);
  });
});

describe('mergeDatabases — the "Updated" pill stamp survives a sync', () => {
  it('should keep the NEWEST info-fields stamp when two devices disagree', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', infoFieldsUpdatedAt: NOW - 5 * DAY })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', infoFieldsUpdatedAt: NOW })],
    });

    const result = mergeDatabases(local, remote);

    expect(result.merged.people[0].infoFieldsUpdatedAt).toBe(NOW);
  });

  it('should adopt a stamp held by only ONE side', () => {
    // A friend answering on the phone must still badge on the Mac after the next sync — without this
    // the stamp would be dropped on whichever device did not receive the answer.
    const local = snapshot({ people: [person({ id: 'a', email: 'a@x.com', infoFieldsUpdatedAt: null })] });
    const remote = snapshot({ people: [person({ id: 'a', email: 'a@x.com', infoFieldsUpdatedAt: NOW })] });

    const result = mergeDatabases(local, remote);

    expect(result.merged.people[0].infoFieldsUpdatedAt).toBe(NOW);
  });

  it('should stay independent of the broader surfacing stamp', () => {
    // The two columns answer different questions, so a fresh `infoUpdatedAt` on one side must not
    // manufacture a badge stamp that nobody wrote.
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', infoUpdatedAt: NOW, infoFieldsUpdatedAt: null })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', infoUpdatedAt: NOW, infoFieldsUpdatedAt: null })],
    });

    const result = mergeDatabases(local, remote);

    expect(result.merged.people[0].infoUpdatedAt).toBe(NOW);
    expect(result.merged.people[0].infoFieldsUpdatedAt).toBeNull();
  });
});

describe('mergeDatabases — suppression union (ignore deleted)', () => {
  it('should union both suppression lists', () => {
    const local = snapshot({ suppressed: [suppressed({ key: 'email:a@x.com' })] });
    const remote = snapshot({ suppressed: [suppressed({ key: 'phone:5551230000', kind: 'phone' })] });

    const result = mergeDatabases(local, remote);
    const keys = result.merged.suppressed.map((s) => s.key).sort();

    expect(keys).toEqual(['email:a@x.com', 'phone:5551230000']);
  });

  it('should hide anyone deleted on EITHER device after the merge', () => {
    // Local kept this person; remote had deleted them (in its suppression list).
    const local = snapshot({ people: [person({ id: 'a', email: 'gone@x.com', hidden: 0 })] });
    const remote = snapshot({ suppressed: [suppressed({ key: 'email:gone@x.com' })] });

    const merged = mergeDatabases(local, remote).merged.people[0];

    expect(merged.hidden).toBe(1);
  });
});

describe('resolveHiddenState', () => {
  it('should keep someone visible when neither device hid them', () => {
    const state = resolveHiddenState(false, null, null);

    expect(state).toBe(0);
  });

  it('should hide when there is no restore on record', () => {
    // The fail-safe, and the ONLY branch data from a peer predating `restored_at`
    // can reach. Absent evidence of a deliberate restore, a deletion wins exactly
    // as it always did.
    const undated = resolveHiddenState(true, null, null);
    const dated = resolveHiddenState(true, NOW - DAY, null);

    expect(undated).toBe(1);
    expect(dated).toBe(1);
  });

  it('should let a dated restore beat an UNDATED deletion', () => {
    // `hidden = 1` with no stamp predates the `hidden_at` column, so it also
    // predates any `restored_at`, which could only have been written later.
    const state = resolveHiddenState(true, null, NOW);

    expect(state).toBe(0);
  });

  it('should let whichever the user did LAST win', () => {
    const restoredLater = resolveHiddenState(true, NOW - DAY, NOW);
    const deletedLater = resolveHiddenState(true, NOW, NOW - DAY);

    expect(restoredLater).toBe(0);
    expect(deletedLater).toBe(1);
  });

  it('should resolve an exact tie toward hidden', () => {
    const state = resolveHiddenState(true, NOW, NOW);

    expect(state).toBe(1);
  });

  it('should be symmetric: the same inputs decide regardless of which side supplied them', () => {
    // Convergence depends on this. Both devices fold `hidden` with OR and both
    // stamps with max, so each computes identical arguments; the body is then
    // pure arithmetic. Swapping the roles of the two stamps must therefore be the
    // only thing that can change the answer.
    const aThenB = resolveHiddenState(true, Math.max(NOW - DAY, NOW - 2 * DAY), NOW);
    const bThenA = resolveHiddenState(true, Math.max(NOW - 2 * DAY, NOW - DAY), NOW);

    expect(aThenB).toBe(bThenA);
  });
});

describe('mergeDatabases — restore vs deletion across devices', () => {
  /**
   * THE safety property. The user has ~4,200 people, ~180 of them deliberately
   * hidden over a long period, and most predate any timestamp column. A rule that
   * is too permissive would flood the app with hundreds of contacts they removed
   * on purpose — a far worse bug than the one the time-aware merge fixes.
   *
   * Every one of these carries NO restore stamp, which is the whole point: that
   * is what real long-hidden rows look like, and it must remain the hidden case.
   */
  it('should NOT resurrect a large population of long-hidden people with no restore stamp', () => {
    const HIDDEN_COUNT = 180;
    const hiddenPeople = Array.from({ length: HIDDEN_COUNT }, (_, i) =>
      person({
        id: `hidden_${i}`,
        name: `Hidden Person ${i}`,
        email: `hidden${i}@x.com`,
        hidden: 1,
        // A realistic spread: most removed long ago with no stamp at all (they
        // predate `hidden_at`), some with one.
        hiddenAt: i % 3 === 0 ? NOW - (i + 1) * DAY : null,
        restoredAt: null,
      }),
    );
    const tombstones = hiddenPeople.map((p) =>
      suppressed({ key: `email:${p.email}`, createdAt: NOW - 400 * DAY }),
    );
    const visiblePeople = Array.from({ length: 20 }, (_, i) =>
      person({ id: `ok_${i}`, name: `Visible ${i}`, email: `ok${i}@x.com`, hidden: 0 }),
    );

    const local = snapshot({ people: [...hiddenPeople, ...visiblePeople], suppressed: tombstones });
    const remote = snapshot({ people: [...hiddenPeople, ...visiblePeople], suppressed: tombstones });

    const { merged } = mergeDatabases(local, remote);
    const resurrected = merged.people.filter((p) => p.id.startsWith('hidden_') && p.hidden === 0);
    const stillVisible = merged.people.filter((p) => p.id.startsWith('ok_') && p.hidden === 0);

    expect(resurrected).toEqual([]);
    expect(stillVisible).toHaveLength(20);
  });

  it('should not resurrect long-hidden people when only ONE side still knows they are hidden', () => {
    // The asymmetric case: a peer that somehow dropped the rows entirely. The
    // surviving side's `hidden = 1` must still carry, since neither side offers
    // any restore evidence.
    const hidden = Array.from({ length: 50 }, (_, i) =>
      person({ id: `h_${i}`, email: `h${i}@x.com`, hidden: 1, hiddenAt: null, restoredAt: null }),
    );

    const { merged } = mergeDatabases(snapshot({ people: hidden }), snapshot());
    const resurrected = merged.people.filter((p) => p.hidden === 0);

    expect(resurrected).toEqual([]);
  });

  /**
   * THE non-convergence regression. The reported symptom: one device deleted a
   * person (dropping the row AND writing a suppression tombstone) while the peer
   * still holds that person as a live, VISIBLE row, so every sync churned
   * `people N→N-x · circleSig changed` and never settled. A UNION that revived
   * the peer's visible row would oscillate forever. This proves the tombstone
   * wins AND — critically — that the result is STABLE when re-merged against the
   * side that STILL has the person visible (what actually happens next sync): the
   * person stays a single HIDDEN row, the count does not grow, and nobody flips
   * back to visible. That stability is exactly "both sides converge and stop
   * re-pushing", i.e. the digest fast-path is no longer defeated.
   */
  it('should CONVERGE (not oscillate) when one side deleted a person the other still holds visible', () => {
    // Device A (e.g. desktop) deleted the person: the row is physically GONE and a
    // suppression tombstone records the intent. Device B (e.g. phone) still has the
    // same identity as a live, visible row (no tombstone).
    const deleter = snapshot({ suppressed: [suppressed({ key: 'email:churn@x.com' })] });
    const keeper = snapshot({
      people: [person({ id: 'churn', name: 'Churn Person', email: 'churn@x.com', hidden: 0 })],
    });

    // First sync: the tombstone must win — the person survives as a single HIDDEN row.
    const first = mergeDatabases(deleter, keeper).merged;
    const afterFirst = first.people.filter((p) => p.email === 'churn@x.com');

    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0].hidden).toBe(1);
    expect(first.people.filter((p) => p.hidden === 0)).toEqual([]);

    // Next sync: re-merge the converged output against the side that STILL holds the
    // person VISIBLE with NO tombstone of its own. A revival here is the oscillation
    // bug. The person must remain one hidden row — no revival, no count growth.
    const second = mergeDatabases(
      snapshot({ people: first.people, suppressed: first.suppressed }),
      keeper,
    ).merged;
    const afterSecond = second.people.filter((p) => p.email === 'churn@x.com');

    expect(afterSecond).toHaveLength(1);
    expect(afterSecond[0].hidden).toBe(1);
    expect(second.people).toHaveLength(first.people.length);
    expect(second.people.filter((p) => p.hidden === 0)).toEqual([]);
  });

  it('should keep a restored person visible against a peer that still has them hidden', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', hidden: 0, hiddenAt: null, restoredAt: NOW })],
    });
    const remote = snapshot({
      people: [
        person({ id: 'a', email: 'a@x.com', hidden: 1, hiddenAt: NOW - DAY, restoredAt: null }),
      ],
      suppressed: [suppressed({ key: 'email:a@x.com', createdAt: NOW - DAY })],
    });

    const merged = mergeDatabases(local, remote).merged.people[0];

    expect(merged.hidden).toBe(0);
  });

  it('should let a genuinely NEWER deletion beat an earlier restore', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', hidden: 0, hiddenAt: null, restoredAt: NOW - DAY })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', hidden: 1, hiddenAt: NOW, restoredAt: NOW - DAY })],
    });

    const merged = mergeDatabases(local, remote).merged.people[0];

    expect(merged.hidden).toBe(1);
  });

  it('should let a tombstone NEWER than the restore re-hide the person', () => {
    // A re-deletion recorded only as a tombstone (e.g. reaching this device from a
    // third source) still wins if it happened after the restore.
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', hidden: 0, hiddenAt: null, restoredAt: NOW - DAY })],
    });
    const remote = snapshot({ suppressed: [suppressed({ key: 'email:a@x.com', createdAt: NOW })] });

    const merged = mergeDatabases(local, remote).merged.people[0];

    expect(merged.hidden).toBe(1);
  });

  it('should be order-independent: swapping local and remote gives the same answer', () => {
    const restored = person({ id: 'a', email: 'a@x.com', hidden: 0, hiddenAt: null, restoredAt: NOW });
    const stale = person({ id: 'a', email: 'a@x.com', hidden: 1, hiddenAt: NOW - DAY });
    const withRestore = snapshot({ people: [restored] });
    const withDeletion = snapshot({
      people: [stale],
      suppressed: [suppressed({ key: 'email:a@x.com', createdAt: NOW - DAY })],
    });

    const forward = mergeDatabases(withRestore, withDeletion).merged.people[0];
    const backward = mergeDatabases(withDeletion, withRestore).merged.people[0];

    expect(forward.hidden).toBe(backward.hidden);
    expect(forward.hiddenAt).toBe(backward.hiddenAt);
    expect(forward.restoredAt).toBe(backward.restoredAt);
  });

  it('should not oscillate when the same merge runs twice', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', hidden: 0, hiddenAt: null, restoredAt: NOW })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', hidden: 1, hiddenAt: NOW - DAY })],
      suppressed: [suppressed({ key: 'email:a@x.com', createdAt: NOW - DAY })],
    });

    const first = mergeDatabases(local, remote).merged;
    const second = mergeDatabases(first, first).merged;

    expect(first.people[0].hidden).toBe(0);
    expect(second.people[0].hidden).toBe(0);
  });
});

describe('mergeDatabases — degradation against a peer predating restored_at', () => {
  /**
   * An older desktop web build sends rows with no `restored_at` (and possibly no
   * `hidden_at`) at all. The requirement is strictly one-directional: such a peer
   * may leave someone hidden who should be visible, but must NEVER make someone
   * visible who should be hidden.
   */
  const oldPeerRow = (over: Partial<PersonRow> = {}): PersonRow => {
    const row = person({ id: 'a', email: 'a@x.com', ...over });
    // Model the wire shape of a build that has neither column.
    delete (row as Partial<PersonRow>).hiddenAt;
    delete (row as Partial<PersonRow>).restoredAt;
    return row;
  };

  it('should keep the person hidden when the OLD peer is the one holding the deletion', () => {
    const local = snapshot({ people: [person({ id: 'a', email: 'a@x.com', hidden: 0 })] });
    const remote = snapshot({ people: [oldPeerRow({ hidden: 1 })] });

    const merged = mergeDatabases(local, remote).merged.people[0];

    expect(merged.hidden).toBe(1);
  });

  it('should write null rather than undefined for the stamps an old peer never sent', () => {
    // A row that only the old peer has forms a one-row group, which never enters
    // the field-merge loop — it must still come out as a clean, writable row.
    const merged = mergeDatabases(snapshot(), snapshot({ people: [oldPeerRow({ hidden: 0 })] }))
      .merged.people[0];

    expect(merged.hiddenAt).toBeNull();
    expect(merged.restoredAt).toBeNull();
  });

  it('should keep the person hidden when the OLD peer holds a visible row and we hold the deletion', () => {
    // The mirror direction. The old peer's visible row carries no restore stamp,
    // so it cannot outrank our deletion.
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', hidden: 1, hiddenAt: NOW - DAY })],
    });
    const remote = snapshot({ people: [oldPeerRow({ hidden: 0 })] });

    const merged = mergeDatabases(local, remote).merged.people[0];

    expect(merged.hidden).toBe(1);
  });

  it('should still honour OUR restore when the old peer only supplies a stale deletion', () => {
    // The new side has real evidence; the old side has none. Our stamped restore
    // is allowed to win, which is the whole point of the column.
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', hidden: 0, hiddenAt: null, restoredAt: NOW })],
    });
    const remote = snapshot({ people: [oldPeerRow({ hidden: 1 })] });

    const merged = mergeDatabases(local, remote).merged.people[0];

    expect(merged.hidden).toBe(0);
  });
});

describe('mergeDatabases — circle conflict detection & resolution', () => {
  const twoSides = (localCircle: CircleKey, remoteCircle: CircleKey, over: Partial<PersonRow> = {}) => ({
    local: snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: localCircle, ...over })] }),
    remote: snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: remoteCircle, ...over })] }),
  });

  it('should NOT flag a conflict when circles agree', () => {
    const { local, remote } = twoSides('friends', 'friends');

    const result = mergeDatabases(local, remote);

    expect(result.conflicts).toHaveLength(0);
  });

  it('should flag a conflict when the same person is in different circles', () => {
    const { local, remote } = twoSides('close', 'network');

    const result = mergeDatabases(local, remote);

    expect(result.conflicts).toHaveLength(1);
    const [c] = result.conflicts;

    expect(c.localCircle).toBe('close');
    expect(c.remoteCircle).toBe('network');
    expect(c.suggested).toBeNull();
  });

  it('should SURFACE a one-side-locked disagreement (seeded to the pinned side), not hide it', () => {
    const local = snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: 'close', circleLocked: 1 })] });
    const remote = snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: 'network', circleLocked: 0 })] });

    const result = mergeDatabases(local, remote);

    // It's a REAL, resolvable conflict now — the resolver will show it, seeded to the pinned (local)
    // side. The deterministic default still keeps the pinned side until the user says otherwise.
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].suggested).toBe('local');
    expect(result.conflicts[0].locked).toBe('local');
    expect(result.merged.people[0].circle).toBe('close');
    expect(result.merged.people[0].circleLocked).toBe(1);
  });

  it('should apply a user resolution and pin the chosen circle', () => {
    const { local, remote } = twoSides('close', 'network');
    const first = mergeDatabases(local, remote);
    const resolution: CircleResolution = { [first.conflicts[0].key]: 'remote' };

    const result = mergeDatabases(local, remote, resolution);

    expect(result.conflicts).toHaveLength(0);
    expect(result.merged.people[0].circle).toBe('network');
    expect(result.merged.people[0].circleLocked).toBe(1);
  });

  it('should surface a both-locked conflict and fall back to the innermost until resolved', () => {
    const local = snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: 'network', circleLocked: 1 })] });
    const remote = snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: 'close', circleLocked: 1 })] });

    const result = mergeDatabases(local, remote);

    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].locked).toBe('both');
    // Innermost (close) wins the interim fallback so we never demote a pinned person.
    expect(result.merged.people[0].circle).toBe('close');
  });

  it('should SURFACE a person the OTHER device pinned so "use this device for all" can act on it', () => {
    // REGRESSION for "the circle resolver never appeared": the remote (desktop) had the person PINNED
    // in `network` while local (phone) has an unlocked `close`. This used to auto-resolve to the pinned
    // remote side and was NEVER surfaced — so with every disagreement hidden the resolver didn't render,
    // and "use this device for all" couldn't touch it. It must now be a visible, resolvable conflict.
    const local = snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: 'close', circleLocked: 0 })] });
    const remote = snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: 'network', circleLocked: 1 })] });

    const surfaced = mergeDatabases(local, remote);
    const forced = mergeDatabases(local, remote, { [CIRCLE_RESOLUTION_ALL]: 'local' });

    // Now surfaced (not hidden), seeded to the pinned (remote) side; the deterministic default is still
    // the remote circle until the user chooses otherwise — so accepting matches the prior behavior.
    expect(surfaced.conflicts).toHaveLength(1);
    expect(surfaced.conflicts[0].suggested).toBe('remote');
    expect(surfaced.merged.people[0].circle).toBe('network');
    // Global "use THIS device for all": the local (phone) circle wins despite the remote pin, and is
    // pinned so a later re-sort can't undo it.
    expect(forced.conflicts).toHaveLength(0);
    expect(forced.merged.people[0].circle).toBe('close');
    expect(forced.merged.people[0].circleLocked).toBe(1);
  });

  it('should report circle-outcome stats for the always-on sync summary', () => {
    const local = snapshot({
      people: [
        person({ id: 'a', email: 'a@x.com', circle: 'close', circleLocked: 1 }), // differs, pinned local
        person({ id: 'b', email: 'b@x.com', circle: 'friends' }), // agrees → not a difference
      ],
    });
    const remote = snapshot({
      people: [
        person({ id: 'a', email: 'a@x.com', circle: 'network', circleLocked: 0 }),
        person({ id: 'b', email: 'b@x.com', circle: 'friends' }),
      ],
    });

    const kept = mergeDatabases(local, remote);
    const fromOther = mergeDatabases(local, remote, { [CIRCLE_RESOLUTION_ALL]: 'remote' });

    // Default keeps the pinned local side → one difference, kept here.
    expect(kept.stats.circleDifferences).toBe(1);
    expect(kept.stats.circlesKeptLocal).toBe(1);
    expect(kept.stats.circlesFromRemote).toBe(0);
    // "Use for all → Other device" flips the same difference to the remote side.
    expect(fromOther.stats.circlesFromRemote).toBe(1);
    expect(fromOther.stats.circlesKeptLocal).toBe(0);
  });

  it('should let a per-person pick override the GLOBAL default (mix bulk + one tweak)', () => {
    const local = snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: 'close' })] });
    const remote = snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: 'network' })] });
    const first = mergeDatabases(local, remote);
    const key = first.conflicts[0].key;

    // Global says "use local" but this one person is individually pinned to remote → remote wins here.
    const result = mergeDatabases(local, remote, { [CIRCLE_RESOLUTION_ALL]: 'local', [key]: 'remote' });

    expect(result.conflicts).toHaveLength(0);
    expect(result.merged.people[0].circle).toBe('network');
  });

  it('should make the CHOSEN device grouping win in the union the desktop then hydrates (end-to-end)', () => {
    // Phone (A/local) has the person in `close`; desktop (B/remote) pinned them in `network`. The user
    // syncs on the phone and chooses "use this device for all". The phone's UNION — which the desktop
    // adopts verbatim via full-DB hydrate (a byte replace, NOT a re-merge) — must carry the phone's
    // circle. Choosing the other side instead flips the result, proving the choice controls what lands.
    const phone = snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: 'close', circleLocked: 0 })] });
    const desktop = snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: 'network', circleLocked: 1 })] });

    const useMobile = mergeDatabases(phone, desktop, { [CIRCLE_RESOLUTION_ALL]: 'local' });
    const useDesktop = mergeDatabases(phone, desktop, { [CIRCLE_RESOLUTION_ALL]: 'remote' });

    // The phone's union (what the desktop hydrates) reflects the chosen device, pinned so a later
    // re-sort can't undo it. The desktop, hydrating this union, ends up with the SAME circle.
    expect(useMobile.merged.people[0].circle).toBe('close');
    expect(useMobile.merged.people[0].circleLocked).toBe(1);
    expect(useDesktop.merged.people[0].circle).toBe('network');
    // Re-applying the same choice is idempotent (deterministic convergence) — no drift on re-sync.
    const again = mergeDatabases(useMobile.merged, desktop, { [CIRCLE_RESOLUTION_ALL]: 'local' });
    expect(again.merged.people[0].circle).toBe('close');
  });

  it('should keep the SAME union of circle definitions across every structure choice (non-destructive)', () => {
    // The upfront "keep this phone's / the other device's / per-person" choice only changes each
    // person's ASSIGNMENT — never which circles exist. Each device has a circle the other lacks
    // (`book-club` local, `work` remote); the union must survive all three choices identically.
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', circle: 'close' })],
      circles: [circleRow({ key: 'close', label: 'Close' }), circleRow({ key: 'book-club', label: 'Book Club' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', circle: 'network' })],
      circles: [circleRow({ key: 'network', label: 'Network' }), circleRow({ key: 'work', label: 'Work' })],
    });
    const first = mergeDatabases(local, remote);
    const perPerson: CircleResolution = { [first.conflicts[0].key]: 'remote' };

    const keepLocal = mergeDatabases(local, remote, { [CIRCLE_RESOLUTION_ALL]: 'local' });
    const keepRemote = mergeDatabases(local, remote, { [CIRCLE_RESOLUTION_ALL]: 'remote' });
    const decidePerPerson = mergeDatabases(local, remote, perPerson);

    const defs = (r: typeof keepLocal) =>
      r.merged.circles.map((circ) => `${circ.key}:${circ.label}`).sort();
    const expected = ['book-club:Book Club', 'close:Close', 'network:Network', 'work:Work'];

    const keepLocalDefs = defs(keepLocal);
    const keepRemoteDefs = defs(keepRemote);
    const perPersonDefs = defs(decidePerPerson);

    // Identical circle DEFINITIONS regardless of the choice; only the person's assignment differs.
    expect(keepLocalDefs).toEqual(expected);
    expect(keepRemoteDefs).toEqual(expected);
    expect(perPersonDefs).toEqual(expected);
    expect(keepLocal.merged.people[0].circle).toBe('close');
    expect(keepRemote.merged.people[0].circle).toBe('network');
  });
});

describe('mergeDatabases — intake ("New") is the lowest-priority placement', () => {
  const NETWORK = 'network' as CircleKey;
  const NEW = 'new' as CircleKey;

  // Same person on the two devices: sorted into a REAL circle on one side, sitting in the
  // intake ("New") circle on the other. This is the reported bug's shape — a long-lived
  // `network` contact whose freshly-detected twin was filed into intake, then recognized as
  // the SAME identity by the union. `realOn` places the real side on local vs remote so the
  // same disagreement is proven in BOTH sync orientations (convergence).
  const realVsIntake = (
    realOn: 'local' | 'remote',
    over: { real?: Partial<PersonRow>; intake?: Partial<PersonRow> } = {},
  ) => {
    const realRow = person({ id: 'a', email: 'a@x.com', circle: NETWORK, ...over.real });
    const intakeRow = person({ id: 'a', email: 'a@x.com', circle: NEW, ...over.intake });
    return realOn === 'local'
      ? { local: snapshot({ people: [realRow] }), remote: snapshot({ people: [intakeRow] }) }
      : { local: snapshot({ people: [intakeRow] }), remote: snapshot({ people: [realRow] }) };
  };

  it('should keep the REAL circle when the intake side is LOCKED and the real side is not (the exact bug)', () => {
    // Undecidable by timestamp (both NULL), and the intake side is the LOCKED one — the branch
    // that used to pick the pinned side and drag the contact back into "New".
    const { local, remote } = realVsIntake('local', {
      real: { circleLocked: 0 },
      intake: { circleLocked: 1 },
    });

    const result = mergeDatabases(local, remote);
    const survivor = result.merged.people[0];

    expect(survivor.circle).toBe('network');
    expect(result.conflicts).toHaveLength(0);
  });

  it('should keep the REAL circle regardless of orientation (remote is the real side)', () => {
    const { local, remote } = realVsIntake('remote', {
      real: { circleLocked: 0 },
      intake: { circleLocked: 1 },
    });

    const survivor = mergeDatabases(local, remote).merged.people[0];

    expect(survivor.circle).toBe('network');
  });

  it('should keep the REAL circle even when the intake side carries a NEWER stamp', () => {
    // A newer intake stamp must not out-vote a real placement — intake is lowest priority.
    const { local, remote } = realVsIntake('local', {
      real: { circleUpdatedAt: NOW - 10 * DAY },
      intake: { circleUpdatedAt: NOW },
    });

    const survivor = mergeDatabases(local, remote).merged.people[0];

    expect(survivor.circle).toBe('network');
  });

  it('should carry the real side lock+stamp and surface NO conflict', () => {
    const REAL_TS = NOW - 5 * DAY;
    const { local, remote } = realVsIntake('local', {
      real: { circleLocked: 1, circleUpdatedAt: REAL_TS },
      intake: { circleLocked: 1 },
    });

    const result = mergeDatabases(local, remote);
    const survivor = result.merged.people[0];

    expect(survivor.circleLocked).toBe(1);
    expect(survivor.circleUpdatedAt).toBe(REAL_TS);
    expect(result.stats.circleDifferences).toBe(0);
  });

  it('should leave an auto-sorted (unlocked) real placement UNPINNED', () => {
    const { local, remote } = realVsIntake('local', {
      real: { circleLocked: 0, circleUpdatedAt: null },
      intake: { circleLocked: 1 },
    });

    const survivor = mergeDatabases(local, remote).merged.people[0];

    expect(survivor.circleLocked).toBe(0);
  });

  it('should converge on the real circle when the merge is re-run (idempotent)', () => {
    const { local, remote } = realVsIntake('local', {
      real: { circleLocked: 0 },
      intake: { circleLocked: 1 },
    });

    const first = mergeDatabases(local, remote).merged;
    const second = mergeDatabases(first, remote).merged;

    expect(second.people[0].circle).toBe('network');
  });

  it('should keep createdAt=min and enteredNewAt=max while the real circle wins', () => {
    // The field-merge (createdAt = min, enteredNewAt = max) is independent of the circle
    // decision and must still hold: the survivor keeps the OLD add date and the RECENT
    // intake-entry stamp, yet lands in the real circle.
    const OLD_CREATED = NOW - 42 * DAY;
    const RECENT_ENTERED = NOW - DAY;
    const { local, remote } = realVsIntake('local', {
      real: { createdAt: OLD_CREATED, enteredNewAt: null },
      intake: { createdAt: NOW, enteredNewAt: RECENT_ENTERED },
    });

    const survivor = mergeDatabases(local, remote).merged.people[0];

    expect(survivor.circle).toBe('network');
    expect(survivor.createdAt).toBe(OLD_CREATED);
    expect(survivor.enteredNewAt).toBe(RECENT_ENTERED);
  });

  it('should leave a new-vs-new agreement in intake, with no conflict (regression guard)', () => {
    // Both sides already in intake: not a disagreement, so the intake override never fires.
    const local = snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: NEW })] });
    const remote = snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: NEW })] });

    const result = mergeDatabases(local, remote);

    expect(result.merged.people[0].circle).toBe('new');
    expect(result.conflicts).toHaveLength(0);
  });

  it('should leave real-vs-real last-write-wins UNCHANGED (regression guard)', () => {
    // No intake side involved → the existing lock/timestamp resolution still decides: the
    // newer manual move (remote) wins silently and carries its stamp.
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', circle: 'close', circleLocked: 1, circleUpdatedAt: NOW - 10 * DAY })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', circle: 'inner', circleLocked: 1, circleUpdatedAt: NOW - DAY })],
    });

    const result = mergeDatabases(local, remote);
    const survivor = result.merged.people[0];

    expect(survivor.circle).toBe('inner');
    expect(survivor.circleUpdatedAt).toBe(NOW - DAY);
    expect(result.conflicts).toHaveLength(0);
  });
});

describe('mergeDatabases — circle last-write-wins (newer manual move wins, silently)', () => {
  const MOVE_A = NOW - 10 * DAY; // older manual move
  const MOVE_B = NOW - DAY; // newer manual move

  // Same person on both devices, different circles, each a manual move (locked) at a different time.
  const movedApart = (
    localCircle: CircleKey,
    remoteCircle: CircleKey,
    localTs: number | null,
    remoteTs: number | null,
  ) => ({
    local: snapshot({
      people: [person({ id: 'a', email: 'a@x.com', circle: localCircle, circleLocked: 1, circleUpdatedAt: localTs })],
    }),
    remote: snapshot({
      people: [person({ id: 'a', email: 'a@x.com', circle: remoteCircle, circleLocked: 1, circleUpdatedAt: remoteTs })],
    }),
  });

  it('should let the NEWER local move win silently (no conflict) and carry its stamp', () => {
    const { local, remote } = movedApart('inner', 'network', MOVE_B, MOVE_A);

    const result = mergeDatabases(local, remote);
    const [survivor] = result.merged.people;

    expect(result.conflicts).toHaveLength(0);
    expect(survivor.circle).toBe('inner');
    expect(survivor.circleLocked).toBe(1);
    expect(survivor.circleUpdatedAt).toBe(MOVE_B);
  });

  it('should let the NEWER remote move win silently (no conflict) and carry its stamp', () => {
    const { local, remote } = movedApart('inner', 'network', MOVE_A, MOVE_B);

    const result = mergeDatabases(local, remote);
    const [survivor] = result.merged.people;

    expect(result.conflicts).toHaveLength(0);
    expect(survivor.circle).toBe('network');
    expect(survivor.circleLocked).toBe(1);
    expect(survivor.circleUpdatedAt).toBe(MOVE_B);
  });

  it('should let a stamped side beat a NULL (legacy) side — remote stamped wins (self-heals one-sided)', () => {
    // The important case: local is a legacy row with no stamp; the user re-moved on the desktop only.
    // The stamped side is "newest" vs the NULL side ("oldest"), so it wins with a single re-move.
    const { local, remote } = movedApart('close', 'inner', null, MOVE_A);

    const result = mergeDatabases(local, remote);
    const [survivor] = result.merged.people;

    expect(result.conflicts).toHaveLength(0);
    expect(survivor.circle).toBe('inner');
    expect(survivor.circleUpdatedAt).toBe(MOVE_A);
  });

  it('should let a stamped side beat a NULL (legacy) side — local stamped wins (other direction)', () => {
    const { local, remote } = movedApart('inner', 'close', MOVE_A, null);

    const result = mergeDatabases(local, remote);
    const [survivor] = result.merged.people;

    expect(result.conflicts).toHaveLength(0);
    expect(survivor.circle).toBe('inner');
    expect(survivor.circleUpdatedAt).toBe(MOVE_A);
  });

  it('should FALL BACK to the deterministic default (and surface a conflict) when both stamps are equal', () => {
    // Equal stamps are undecidable by recency → today's default (both locked → innermost) + a legacy
    // conflict for the resolver. Innermost of inner/network is inner.
    const { local, remote } = movedApart('network', 'inner', MOVE_A, MOVE_A);

    const result = mergeDatabases(local, remote);
    const [survivor] = result.merged.people;

    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].locked).toBe('both');
    expect(survivor.circle).toBe('inner');
  });

  it('should FALL BACK to the deterministic default (and surface a conflict) when BOTH stamps are NULL (pure legacy)', () => {
    const { local, remote } = movedApart('network', 'inner', null, null);

    const result = mergeDatabases(local, remote);

    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].locked).toBe('both');
    expect(result.merged.people[0].circle).toBe('inner');
  });

  it('should be DETERMINISTIC: A∪B yields the identical survivor whichever device runs the merge', () => {
    const { local, remote } = movedApart('inner', 'friends', MOVE_A, MOVE_B);

    const onDeviceA = mergeDatabases(local, remote);
    const onDeviceB = mergeDatabases(remote, local); // sides swapped
    const a = onDeviceA.merged.people[0];
    const b = onDeviceB.merged.people[0];

    // Byte-identical circle + stamp regardless of which side is "local" — this is what converges.
    expect(a.circle).toBe('friends');
    expect(b.circle).toBe('friends');
    expect(a.circleUpdatedAt).toBe(MOVE_B);
    expect(b.circleUpdatedAt).toBe(MOVE_B);
    expect(onDeviceA.conflicts).toHaveLength(0);
    expect(onDeviceB.conflicts).toHaveLength(0);
  });

  it('should stay idempotent: re-merging the union with the loser produces no drift', () => {
    const { local, remote } = movedApart('inner', 'network', MOVE_B, MOVE_A);

    const union = mergeDatabases(local, remote).merged;
    const resynced = mergeDatabases(union, remote);

    expect(resynced.conflicts).toHaveLength(0);
    expect(resynced.merged.people[0].circle).toBe('inner');
    expect(resynced.merged.people[0].circleUpdatedAt).toBe(MOVE_B);
  });
});

describe('mergeDatabases — circle case-3 neither-locked convergence (symmetric inner-wins)', () => {
  // The latent non-convergent hole: `circleUpdatedAt` equal/NULL on both sides AND neither side pinned
  // (legacy rows never moved since stamping shipped; auto-sorted rows, which never stamp/lock). The old
  // tail kept "local", so each device kept its own answer and the pair NEVER converged. The fix is a
  // deterministic, symmetric tiebreak (inner / lower CIRCLE_MERGE_RANK wins), left UNPINNED.
  const neitherLocked = (localCircle: CircleKey, remoteCircle: CircleKey) => ({
    local: snapshot({
      people: [person({ id: 'a', email: 'a@x.com', circle: localCircle, circleLocked: 0, circleUpdatedAt: null })],
    }),
    remote: snapshot({
      people: [person({ id: 'a', email: 'a@x.com', circle: remoteCircle, circleLocked: 0, circleUpdatedAt: null })],
    }),
  });

  it('should converge: swapping local/remote yields the IDENTICAL circle, lock, and stamp', () => {
    // Local is the OUTER circle here, so the old "keep local" would have picked `network` on this device
    // and `close` on the peer — a pair that never converged. Inner-wins picks `close` on BOTH.
    const { local, remote } = neitherLocked('network', 'close');

    const onDeviceA = mergeDatabases(local, remote).merged.people[0];
    const onDeviceB = mergeDatabases(remote, local).merged.people[0]; // sides swapped

    expect(onDeviceA.circle).toBe(onDeviceB.circle);
    expect(onDeviceA.circleLocked).toBe(onDeviceB.circleLocked);
    expect(onDeviceA.circleUpdatedAt).toBe(onDeviceB.circleUpdatedAt);
  });

  it('should pick the INNER (lower CIRCLE_MERGE_RANK) circle regardless of which side holds it', () => {
    const { local: outerLocal, remote: innerRemote } = neitherLocked('network', 'close');
    const { local: innerLocal, remote: outerRemote } = neitherLocked('close', 'network');

    const remoteInnerWins = mergeDatabases(outerLocal, innerRemote).merged.people[0];
    const localInnerWins = mergeDatabases(innerLocal, outerRemote).merged.people[0];

    expect(remoteInnerWins.circle).toBe('close');
    expect(localInnerWins.circle).toBe('close');
  });

  it('should leave the auto-resolved row UNPINNED (circleLocked 0) with a NULL stamp carried', () => {
    const { local, remote } = neitherLocked('network', 'close');

    const survivor = mergeDatabases(local, remote).merged.people[0];

    expect(survivor.circle).toBe('close');
    expect(survivor.circleLocked).toBe(0);
    expect(survivor.circleUpdatedAt).toBeNull();
  });

  it('should stay idempotent: re-merging the auto-resolved union does not flip the circle', () => {
    const { local, remote } = neitherLocked('network', 'close');

    const union = mergeDatabases(local, remote).merged;
    const resynced = mergeDatabases(union, remote).merged.people[0];
    const resyncedSwapped = mergeDatabases(remote, union).merged.people[0];

    expect(resynced.circle).toBe('close');
    expect(resynced.circleLocked).toBe(0);
    expect(resyncedSwapped.circle).toBe('close');
  });

  it('should still SURFACE the disagreement as a conflict (visibility preserved, just auto-resolved)', () => {
    const { local, remote } = neitherLocked('network', 'close');

    const result = mergeDatabases(local, remote);
    const [conflict] = result.conflicts;

    expect(result.conflicts).toHaveLength(1);
    expect(conflict.locked).toBeNull();
    expect(conflict.suggested).toBeNull();
  });
});

describe('mergeDatabases — circle choice is authoritative (Inner-on-phone vs Close-on-desktop)', () => {
  // The reported bug: a friend is INNER on the phone (local) and CLOSE on the desktop (remote); the
  // user elects to keep them in INNER during sync, but the desktop keeps CLOSE. These tests pin the
  // contract the fix depends on: the EXPLICIT CircleStructureChoice / per-person pick is authoritative
  // over the default, over a one-side lock, AND over field-merge recency — and the local↔remote mapping
  // is not inverted (asserted in BOTH directions).

  /** Phone (local) = Inner, desktop (remote) = Close, with per-side overrides. */
  const innerVsClose = (over: { local?: Partial<PersonRow>; remote?: Partial<PersonRow> } = {}) => ({
    local: snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: 'inner', ...over.local })] }),
    remote: snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: 'close', ...over.remote })] }),
  });

  it('should keep the friend in Inner when the user keeps THIS phone\u2019s grouping (structure choice)', () => {
    const { local, remote } = innerVsClose();

    const applied = mergeDatabases(local, remote, { [CIRCLE_RESOLUTION_ALL]: 'local' });

    expect(applied.merged.people[0].circle).toBe('inner');
    expect(applied.merged.people[0].circleLocked).toBe(1);
    expect(applied.conflicts).toHaveLength(0);
  });

  it('should move the friend to Close when the user keeps the OTHER device\u2019s grouping (structure choice)', () => {
    const { local, remote } = innerVsClose();

    const applied = mergeDatabases(local, remote, { [CIRCLE_RESOLUTION_ALL]: 'remote' });

    expect(applied.merged.people[0].circle).toBe('close');
    expect(applied.merged.people[0].circleLocked).toBe(1);
  });

  it('should keep Inner via a PER-PERSON pick of this device, and Close via the other device', () => {
    const { local, remote } = innerVsClose();
    const key = mergeDatabases(local, remote).conflicts[0].key;

    const keepInner = mergeDatabases(local, remote, { [key]: 'local' });
    const takeClose = mergeDatabases(local, remote, { [key]: 'remote' });

    expect(keepInner.merged.people[0].circle).toBe('inner');
    expect(takeClose.merged.people[0].circle).toBe('close');
  });

  it('should NOT invert the mapping: with the sides swapped, keeping this phone keeps Close', () => {
    // Guards against an inverted local/remote mapping — the prime suspect. Here the phone holds CLOSE
    // and the desktop holds INNER, so "keep this phone" must resolve to CLOSE (its local side), the
    // mirror image of the test above.
    const local = snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: 'close' })] });
    const remote = snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: 'inner' })] });

    const keepPhone = mergeDatabases(local, remote, { [CIRCLE_RESOLUTION_ALL]: 'local' });
    const keepOther = mergeDatabases(local, remote, { [CIRCLE_RESOLUTION_ALL]: 'remote' });

    expect(keepPhone.merged.people[0].circle).toBe('close');
    expect(keepOther.merged.people[0].circle).toBe('inner');
  });

  it('should let the explicit Inner choice BEAT the desktop having Close pinned (circleLocked)', () => {
    // The exact real-world shape: the friend is unlocked-Inner on the phone but the desktop had them
    // PINNED in Close. The default would keep the pinned (remote) Close, but the user\u2019s explicit
    // "keep this phone" must override the lock and land on Inner — pinned, so a later re-sort can\u2019t
    // undo it.
    const { local, remote } = innerVsClose({ remote: { circleLocked: 1 } });

    const surfaced = mergeDatabases(local, remote);
    const kept = mergeDatabases(local, remote, { [CIRCLE_RESOLUTION_ALL]: 'local' });

    expect(surfaced.conflicts[0].suggested).toBe('remote'); // seeds the resolver to the pinned side
    expect(kept.merged.people[0].circle).toBe('inner'); // the explicit choice wins anyway
    expect(kept.merged.people[0].circleLocked).toBe(1);
  });

  it('should honor the Inner choice even when the desktop\u2019s Close write is the FRESHER one', () => {
    // Hypothesis 2 (timestamp / last-write-wins): the desktop\u2019s Close has a newer info-update stamp
    // than the phone\u2019s Inner. Circle assignment must come from the explicit choice, NOT recency, so
    // the fresher Close must NOT override the chosen Inner.
    const { local, remote } = innerVsClose({
      local: { infoUpdatedAt: NOW - 30 * DAY },
      remote: { infoUpdatedAt: NOW },
    });

    const kept = mergeDatabases(local, remote, { [CIRCLE_RESOLUTION_ALL]: 'local' });

    expect(kept.merged.people[0].circle).toBe('inner');
  });

  it('should carry the chosen Inner verbatim through the desktop\u2019s hydrate + a re-sync (idempotent)', () => {
    // The desktop adopts the phone\u2019s union byte-for-byte (hydrate, not a re-merge), then a later
    // re-sync re-merges it. The pinned Inner must survive both hops unchanged.
    const { local, remote } = innerVsClose();

    const union = mergeDatabases(local, remote, { [CIRCLE_RESOLUTION_ALL]: 'local' }).merged;
    const resynced = mergeDatabases(union, remote, { [CIRCLE_RESOLUTION_ALL]: 'local' });

    expect(union.people[0].circle).toBe('inner');
    expect(resynced.merged.people[0].circle).toBe('inner');
  });
});

describe('mergeDatabases — touchpoints, circles, settings, convergence', () => {
  it('should union touchpoints and re-point them to the survivor id', () => {
    const local = snapshot({
      people: [person({ id: 'a1', email: 'a@x.com' })],
      touchpoints: [touchpoint({ id: 't-local', personId: 'a1' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a2', email: 'a@x.com' })],
      touchpoints: [touchpoint({ id: 't-remote', personId: 'a2' })],
    });

    const result = mergeDatabases(local, remote);
    const survivorId = result.merged.people[0].id;
    const personIds = new Set(result.merged.touchpoints.map((t) => t.personId));

    expect(result.merged.touchpoints).toHaveLength(2);
    expect([...personIds]).toEqual([survivorId]);
  });

  it('should union circles by last-write-wins and settings preferring local on a key clash', () => {
    const local = snapshot({
      // Local renamed `friends` MORE recently, so its label wins the registry merge.
      circles: [circleRow({ key: 'friends', label: 'Amigos', updatedAt: NOW })],
      settings: [setting({ key: 'theme', value: 'dark' })],
    });
    const remote = snapshot({
      circles: [
        circleRow({ key: 'work', label: 'Work' }),
        circleRow({ key: 'friends', label: 'Friends', updatedAt: NOW - DAY }),
      ],
      settings: [setting({ key: 'theme', value: 'light' }), setting({ key: 'hour', value: '9' })],
    });

    const result = mergeDatabases(local, remote);
    const circleByKey = Object.fromEntries(result.merged.circles.map((c) => [c.key, c.label]));
    const settingByKey = Object.fromEntries(result.merged.settings.map((s) => [s.key, s.value]));

    // Circles: the fresher edit wins (LWW). Settings: still local-wins on a clash.
    expect(circleByKey).toEqual({ friends: 'Amigos', work: 'Work' });
    expect(settingByKey).toEqual({ theme: 'dark', hour: '9' });
  });

  it('should converge the passive peer deterministically onto the merger-pinned circle', () => {
    // The merger resolved a close/network conflict to `network` (now pinned). The passive peer still
    // holds its OLD unlocked `close`. Re-merging the peer's old local against the merger's pinned union
    // must land DETERMINISTICALLY on `network` (pinned) — the closed-loop second hop.
    const peerOld = snapshot({ people: [person({ id: 'a', email: 'a@x.com', circle: 'close', circleLocked: 0 })] });
    const mergerUnion = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', circle: 'network', circleLocked: 1 })],
    });

    const converged = mergeDatabases(peerOld, mergerUnion);

    // The union now SURFACES this one-side-locked disagreement (seeded to the pinned merger side) rather
    // than hiding it — but the passive peer re-hydrates via `convergeFromMerger`/`applyDeviceSync`, which
    // apply `merged` directly and never prompt, so there is still no re-prompt. The default is the pinned
    // side, so the peer lands on `network` regardless.
    expect(converged.conflicts).toHaveLength(1);
    expect(converged.conflicts[0].suggested).toBe('remote');
    expect(converged.merged.people[0].circle).toBe('network');
    expect(converged.merged.people[0].circleLocked).toBe(1);
  });

  it('should be idempotent and order-independent (convergence)', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', circle: 'close' }), person({ id: 'b', phone: '+15550001111' })],
      suppressed: [suppressed({ key: 'email:gone@x.com' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', circle: 'close' }), person({ id: 'c', email: 'c@x.com' })],
    });

    const ab = mergeDatabases(local, remote);
    const ba = mergeDatabases(remote, local);

    const sortIds = (s: DbSnapshot) => s.people.map((p) => p.id).sort();

    // Same set of people regardless of which side initiates.
    expect(sortIds(ab.merged)).toEqual(sortIds(ba.merged));
    // Re-merging the merged result with either input changes nothing (idempotent).
    const again = mergeDatabases(ab.merged, remote);

    expect(sortIds(again.merged)).toEqual(sortIds(ab.merged));
    expect(again.conflicts).toHaveLength(0);
  });
});

describe('mergeDatabases — demoted anchors and tombstoned touchpoints', () => {
  const REAL_DATE = NOW - 200 * DAY;
  /** A device that has run the demote: placeholder anchor, real date stashed aside. */
  const demoted = (over: Partial<PersonRow> = {}) =>
    person({
      id: 'a',
      email: 'a@x.com',
      lastContactAt: NOW - 400 * DAY,
      createdAt: NOW - 400 * DAY,
      contactAnchorReal: 0,
      anchorPhaseZero: 0,
      demotedLastContactAt: REAL_DATE,
      demotedAnchorPhaseZero: 1,
      ...over,
    });

  it('should carry the stashed real date over from whichever device holds it', () => {
    // The desktop already ran the destructive build, so it has nothing stashed; the phone is the only
    // place the real date still exists. The survivor spread must not drop it.
    const destroyed = snapshot({ people: [person({ id: 'a', email: 'a@x.com', contactAnchorReal: 0 })] });
    const preserved = snapshot({ people: [demoted()] });

    const result = mergeDatabases(destroyed, preserved);
    const { demotedLastContactAt, demotedAnchorPhaseZero } = result.merged.people[0];

    expect(demotedLastContactAt).toBe(REAL_DATE);
    expect(demotedAnchorPhaseZero).toBe(1);
  });

  it('should keep the stash whichever way round the two devices sync', () => {
    const destroyed = snapshot({ people: [person({ id: 'a', email: 'a@x.com', contactAnchorReal: 0 })] });
    const preserved = snapshot({ people: [demoted()] });

    const forward = mergeDatabases(destroyed, preserved);
    const backward = mergeDatabases(preserved, destroyed);

    expect(forward.merged.people[0].demotedLastContactAt).toBe(REAL_DATE);
    expect(backward.merged.people[0].demotedLastContactAt).toBe(REAL_DATE);
  });

  it('should keep the newer stashed date when both devices have one', () => {
    const older = snapshot({ people: [demoted({ demotedLastContactAt: REAL_DATE - 50 * DAY })] });
    const newer = snapshot({ people: [demoted({ demotedLastContactAt: REAL_DATE })] });

    const result = mergeDatabases(older, newer);
    const { demotedLastContactAt } = result.merged.people[0];

    expect(demotedLastContactAt).toBe(REAL_DATE);
  });

  // The core item-C bug: the phone demoted the anchor (real=0, placeholder,
  // REAL_DATE stashed) but the DESKTOP peer still carries the stale REAL date as
  // a LIVE real anchor (real=1, lastContactAt=REAL_DATE). The promote-only merge
  // re-promoted the phone back to REAL_DATE every sync; the demote must now win.
  it('should NOT re-promote a demoted anchor from a peer holding the stale real date', () => {
    const placeholderAt = NOW - 400 * DAY;
    const phone = snapshot({ people: [demoted({ lastContactAt: placeholderAt, createdAt: placeholderAt })] });
    const stalePeer = snapshot({
      people: [
        person({ id: 'a', email: 'a@x.com', lastContactAt: REAL_DATE, contactAnchorReal: 1, anchorPhaseZero: 1 }),
      ],
    });

    const forward = mergeDatabases(phone, stalePeer).merged.people[0];
    const backward = mergeDatabases(stalePeer, phone).merged.people[0];

    // Both directions converge to the placeholder, never the demoted real date.
    expect(forward.contactAnchorReal).toBe(0);
    expect(forward.lastContactAt).toBe(placeholderAt);
    expect(backward.contactAnchorReal).toBe(0);
    expect(backward.lastContactAt).toBe(placeholderAt);
    // The stash is preserved so the demote stays reversible after the sync.
    expect(forward.demotedLastContactAt).toBe(REAL_DATE);
  });

  it('should tolerate a peer on a build that predates the demote columns', () => {
    // A snapshot from an older build simply has no such keys on the wire.
    const { demotedLastContactAt: _d, demotedAnchorPhaseZero: _p, ...legacyRow } = person({
      id: 'a',
      email: 'a@x.com',
    });
    const legacy = snapshot({ people: [legacyRow as PersonRow] });
    const current = snapshot({ people: [demoted()] });

    const result = mergeDatabases(legacy, current);
    const { demotedLastContactAt } = result.merged.people[0];

    expect(demotedLastContactAt).toBe(REAL_DATE);
  });

  it('should keep a tombstone that either device set, so neither resurrects the row', () => {
    // The old code DELETED the row here, the union pulled it back from the peer, and the next launch
    // deleted it again — the oscillation this whole change exists to stop.
    const tombstoned = snapshot({ touchpoints: [touchpoint({ id: 'import_a', demotedAt: NOW })] });
    const live = snapshot({ touchpoints: [touchpoint({ id: 'import_a', demotedAt: null })] });

    const forward = mergeDatabases(tombstoned, live);
    const backward = mergeDatabases(live, tombstoned);

    expect(forward.merged.touchpoints[0].demotedAt).toBe(NOW);
    expect(backward.merged.touchpoints[0].demotedAt).toBe(NOW);
  });

  it('should settle on the EARLIEST tombstone stamp so both devices compute the same row', () => {
    const earlier = snapshot({ touchpoints: [touchpoint({ id: 'import_a', demotedAt: NOW - DAY })] });
    const later = snapshot({ touchpoints: [touchpoint({ id: 'import_a', demotedAt: NOW })] });

    const forward = mergeDatabases(earlier, later);
    const backward = mergeDatabases(later, earlier);

    expect(forward.merged.touchpoints[0].demotedAt).toBe(NOW - DAY);
    expect(backward.merged.touchpoints[0].demotedAt).toBe(NOW - DAY);
  });

  it('should hold the touchpoint count steady across repeated syncs', () => {
    const tombstoned = snapshot({ touchpoints: [touchpoint({ id: 'import_a', demotedAt: NOW })] });
    const live = snapshot({ touchpoints: [touchpoint({ id: 'import_a', demotedAt: null })] });

    const first = mergeDatabases(tombstoned, live);
    const second = mergeDatabases(first.merged, live);
    const third = mergeDatabases(second.merged, first.merged);

    expect(first.stats.touchpointsMerged).toBe(1);
    expect(second.stats.touchpointsMerged).toBe(1);
    expect(third.stats.touchpointsMerged).toBe(1);
  });

  it('should leave an ordinary touchpoint un-tombstoned', () => {
    const local = snapshot({ touchpoints: [touchpoint({ id: 't1' })] });
    const remote = snapshot({ touchpoints: [touchpoint({ id: 't2' })] });

    const result = mergeDatabases(local, remote);
    const stamps = result.merged.touchpoints.map((t) => t.demotedAt);

    expect(stamps).toEqual([null, null]);
  });
});

describe('mergeDatabases — relationships (family) union', () => {
  const relIds = (s: DbSnapshot) => (s.relationships ?? []).map((r) => r.id).sort();

  it('should union a relationship that exists on only one side', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [relationship({ id: 'rel_a_jamie_wife', personId: 'a' })],
    });
    const remote = snapshot({ people: [person({ id: 'a', email: 'a@x.com' })] });

    const result = mergeDatabases(local, remote);

    expect(result.merged.relationships).toHaveLength(1);
    expect(result.merged.relationships?.[0].id).toBe('rel_a_jamie_wife');
  });

  it('should re-point a relationship to the survivor id when its person is merged away (idRemap)', () => {
    // Two rows for the same real person (deduped by email); their family must follow the survivor.
    const local = snapshot({
      people: [person({ id: 'a1', email: 'a@x.com' })],
      relationships: [relationship({ id: 'rel_a1_jamie_wife', personId: 'a1' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a2', email: 'a@x.com' })],
      relationships: [
        relationship({
          id: 'rel_a2_kid_son',
          personId: 'a2',
          name: 'Kid',
          normalizedName: 'kid',
          relationship: 'son',
        }),
      ],
    });

    const result = mergeDatabases(local, remote);
    const survivorId = result.merged.people[0].id;
    const personIds = new Set((result.merged.relationships ?? []).map((r) => r.personId));

    expect(result.merged.relationships).toHaveLength(2);
    expect([...personIds]).toEqual([survivorId]);
  });

  it('should dedupe the SAME relationship found on both devices, deterministic winner (smaller id)', () => {
    // The same person on both sides (dedup by email) independently discovered the same family member.
    const local = snapshot({
      people: [person({ id: 'a1', email: 'a@x.com' })],
      relationships: [relationship({ id: 'rel_a1_jamie_wife', personId: 'a1' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a2', email: 'a@x.com' })],
      relationships: [relationship({ id: 'rel_a2_jamie_wife', personId: 'a2' })],
    });

    const forward = mergeDatabases(local, remote);
    const backward = mergeDatabases(remote, local);

    expect(forward.merged.relationships).toHaveLength(1);
    expect(backward.merged.relationships).toHaveLength(1);
    // The lexicographically smaller id wins regardless of which side initiates → both converge.
    expect(forward.merged.relationships?.[0].id).toBe('rel_a1_jamie_wife');
    expect(backward.merged.relationships?.[0].id).toBe('rel_a1_jamie_wife');
  });

  it('should be idempotent — re-merging the merged result yields the same relationships', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [relationship({ id: 'rel_a_jamie_wife', personId: 'a' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [
        relationship({
          id: 'rel_a_kid_son',
          personId: 'a',
          name: 'Kid',
          normalizedName: 'kid',
          relationship: 'son',
        }),
      ],
    });

    const first = mergeDatabases(local, remote).merged;
    const second = mergeDatabases(first, first).merged;

    expect(relIds(first)).toEqual(['rel_a_jamie_wife', 'rel_a_kid_son']);
    expect(relIds(second)).toEqual(relIds(first));
  });

  it('should tolerate a peer predating the table (no relationships field) and preserve local rows', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [relationship({ id: 'rel_a_jamie_wife', personId: 'a' })],
    });
    // Model a v1 peer: the field is absent entirely from the wire snapshot.
    const remote: DbSnapshot = {
      people: [person({ id: 'a', email: 'a@x.com' })],
      suppressed: [],
      touchpoints: [],
      circles: [],
      settings: [],
    };

    const result = mergeDatabases(local, remote);

    // No crash, and this device's relationship survives untouched.
    expect(result.merged.relationships).toHaveLength(1);
    expect(result.merged.relationships?.[0].id).toBe('rel_a_jamie_wife');
  });

  it('should emit an empty relationships array when neither side has any (never undefined)', () => {
    const result = mergeDatabases(snapshot(), snapshot());

    expect(result.merged.relationships).toEqual([]);
  });

  // ── the collision winner is CONTENT-based, not id-based ─────────────────────────────────────────
  // The regression these pin: `relationshipId` is derived from the same (person, normalizedName,
  // relationship) triple this map is keyed on, so two devices holding the same logical row hold the
  // IDENTICAL id. The old "smaller id wins" tie-break could therefore never fire, and since local is
  // iterated first, LOCAL SILENTLY ALWAYS WON — an edit made on the peer never propagated.
  it('should adopt a birthday the PEER added to a relationship this device also has', () => {
    // Identical ids on both sides, exactly as the deterministic id generator produces them.
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [relationship({ id: 'rel_a_jamie_wife', personId: 'a' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [
        relationship({ id: 'rel_a_jamie_wife', personId: 'a', birthdayMonth: 3, birthdayDay: 2 }),
      ],
    });

    const merged = mergeDatabases(local, remote).merged.relationships?.[0];

    expect(merged?.birthdayMonth).toBe(3);
    expect(merged?.birthdayDay).toBe(2);
  });

  it('should reach the same winner whichever device initiates the merge', () => {
    const withBirthday = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [
        relationship({ id: 'rel_a_jamie_wife', personId: 'a', birthdayMonth: 3, birthdayDay: 2 }),
      ],
    });
    const without = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [relationship({ id: 'rel_a_jamie_wife', personId: 'a' })],
    });

    const forward = mergeDatabases(withBirthday, without).merged.relationships?.[0];
    const backward = mergeDatabases(without, withBirthday).merged.relationships?.[0];

    expect(forward).toEqual(backward);
    expect(forward?.birthdayMonth).toBe(3);
  });

  it('should prefer the row carrying a YEAR when both sides have the same month and day', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [
        relationship({ id: 'rel_a_jamie_wife', personId: 'a', birthdayMonth: 3, birthdayDay: 2 }),
      ],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [
        relationship({
          id: 'rel_a_jamie_wife', personId: 'a', birthdayMonth: 3, birthdayDay: 2, birthdayYear: 1988,
        }),
      ],
    });

    const merged = mergeDatabases(local, remote).merged.relationships?.[0];

    expect(merged?.birthdayYear).toBe(1988);
  });

  it('should keep a LINK rather than a birthday when only one row can survive', () => {
    // A linked row is half of a forward/reverse pair on another person's card, and a linked row's
    // birthday lives on the linked PERSON — so dropping the link loses strictly more.
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' }), person({ id: 'b', email: 'b@x.com' })],
      relationships: [
        relationship({ id: 'rel_a_jamie_wife', personId: 'a', relatedPersonId: 'b' }),
      ],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' }), person({ id: 'b', email: 'b@x.com' })],
      relationships: [
        relationship({ id: 'rel_a_jamie_wife', personId: 'a', birthdayMonth: 3, birthdayDay: 2 }),
      ],
    });

    const merged = mergeDatabases(local, remote).merged.relationships?.find((r) => r.personId === 'a');

    expect(merged?.relatedPersonId).toBe('b');
  });

  it('should stay idempotent once a peer edit has been adopted', () => {
    // The property that makes the new tie-break safe to run on every sync: re-merging the result must
    // not oscillate between the two rows.
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [relationship({ id: 'rel_a_jamie_wife', personId: 'a' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [
        relationship({ id: 'rel_a_jamie_wife', personId: 'a', birthdayMonth: 3, birthdayDay: 2 }),
      ],
    });

    const first = mergeDatabases(local, remote).merged;
    const second = mergeDatabases(first, first).merged;
    const third = mergeDatabases(second, remote).merged;

    expect(second.relationships).toEqual(first.relationships);
    expect(third.relationships).toEqual(first.relationships);
  });

  it('should still fall back to the id when two rows carry the same information', () => {
    // The pre-dedupe case the original tie-break was written for: person-scoped ids that genuinely
    // differ. Without a total order here the two devices would each keep their own copy forever.
    const local = snapshot({
      people: [person({ id: 'a1', email: 'a@x.com' })],
      relationships: [relationship({ id: 'rel_a1_jamie_wife', personId: 'a1' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a2', email: 'a@x.com' })],
      relationships: [relationship({ id: 'rel_a2_jamie_wife', personId: 'a2' })],
    });

    const forward = mergeDatabases(local, remote).merged.relationships;
    const backward = mergeDatabases(remote, local).merged.relationships;

    expect(forward).toHaveLength(1);
    expect(forward?.[0].id).toBe('rel_a1_jamie_wife');
    expect(backward?.[0].id).toBe('rel_a1_jamie_wife');
  });

  it('should carry the relatedPersonId column of a LINKED row through the union', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' }), person({ id: 'b', email: 'b@x.com' })],
      relationships: [
        relationship({ id: 'rel_a_link_b_parent', personId: 'a', relatedPersonId: 'b', relationship: 'Parent' }),
      ],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' }), person({ id: 'b', email: 'b@x.com' })],
    });

    const linked = mergeDatabases(local, remote).merged.relationships?.find((r) => r.id === 'rel_a_link_b_parent');

    expect(linked?.relatedPersonId).toBe('b');
  });

  it('should re-point a LINKED row\u2019s relatedPersonId to the survivor when the linked person merges away', () => {
    // The linked person exists as two rows (deduped by email); the link must follow the survivor id.
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' }), person({ id: 'b1', email: 'b@x.com' })],
      relationships: [
        relationship({ id: 'rel_a_link_b1_parent', personId: 'a', relatedPersonId: 'b1', relationship: 'Parent' }),
      ],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' }), person({ id: 'b2', email: 'b@x.com' })],
    });

    const result = mergeDatabases(local, remote);
    const survivorB = result.merged.people.find((p) => p.email === 'b@x.com')!.id;
    const linked = result.merged.relationships?.find((r) => r.personId !== survivorB && r.relatedPersonId != null);

    expect(linked?.relatedPersonId).toBe(survivorB);
  });

  it('should take the peer\u2019s birthday when both devices hold the SAME deterministic id', () => {
    // `relationshipId` is derived from exactly the (person, normalizedName, relationship) triple
    // this union dedupes on, so both devices compute the IDENTICAL id and the old smaller-id
    // tie-break could never fire — local always won and a birthday typed on the peer never landed.
    const sharedId = relationshipId('a', 'jamie', 'wife');
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [relationship({ id: sharedId, personId: 'a' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [
        relationship({ id: sharedId, personId: 'a', birthdayMonth: 4, birthdayDay: 12, birthdayYear: 1988 }),
      ],
    });

    const merged = mergeDatabases(local, remote).merged;

    expect(merged.relationships).toHaveLength(1);
    expect(merged.relationships?.[0]).toMatchObject({
      birthdayMonth: 4,
      birthdayDay: 12,
      birthdayYear: 1988,
    });
  });

  it('should converge on the same birthday winner whichever side initiates the sync', () => {
    const sharedId = relationshipId('a', 'jamie', 'wife');
    const bare = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [relationship({ id: sharedId, personId: 'a' })],
    });
    const edited = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [relationship({ id: sharedId, personId: 'a', birthdayMonth: 4, birthdayDay: 12 })],
    });

    const forward = mergeDatabases(bare, edited).merged;
    const backward = mergeDatabases(edited, bare).merged;

    expect(forward.relationships).toEqual(backward.relationships);
    expect(forward.relationships?.[0]).toMatchObject({ birthdayMonth: 4, birthdayDay: 12 });
  });

  it('should be idempotent across a birthday collision \u2014 re-merging the winner changes nothing', () => {
    const sharedId = relationshipId('a', 'jamie', 'wife');
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [relationship({ id: sharedId, personId: 'a' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      relationships: [relationship({ id: sharedId, personId: 'a', birthdayMonth: 4, birthdayDay: 12 })],
    });

    const first = mergeDatabases(local, remote).merged;
    const second = mergeDatabases(first, first).merged;

    expect(second.relationships).toEqual(first.relationships);
  });

  it('should take the peer\u2019s relatedPersonId when this device still holds the row unlinked', () => {
    // Linking on the peer rewrites the row under a link-keyed id but keeps the same
    // (person, normalizedName, relationship) key, so the two collide here. The LINK is structural
    // \u2014 it is half of a forward/reverse pair \u2014 so it must beat the bare free-text row.
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' }), person({ id: 'b', email: 'b@x.com' })],
      relationships: [relationship({ id: relationshipId('a', 'jamie', 'wife'), personId: 'a' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' }), person({ id: 'b', email: 'b@x.com' })],
      relationships: [relationship({ id: 'rel_a_link_b_wife', personId: 'a', relatedPersonId: 'b' })],
    });

    const merged = mergeDatabases(local, remote).merged;

    expect(merged.relationships).toHaveLength(1);
    expect(merged.relationships?.[0].relatedPersonId).toBe('b');
  });

  it('should still re-point personId and relatedPersonId through idRemap when the peer row wins', () => {
    // Both people are duplicated across the devices; the peer's row wins on content (it carries
    // the link) and must still land on the SURVIVOR ids, not the merged-away source ids.
    const local = snapshot({
      people: [person({ id: 'a1', email: 'a@x.com' }), person({ id: 'b1', email: 'b@x.com' })],
      relationships: [relationship({ id: 'rel_a_jamie_wife', personId: 'a1' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a2', email: 'a@x.com' }), person({ id: 'b2', email: 'b@x.com' })],
      relationships: [relationship({ id: 'rel_a_link_b_wife', personId: 'a2', relatedPersonId: 'b2' })],
    });

    const result = mergeDatabases(local, remote);
    const survivorA = result.merged.people.find((p) => p.email === 'a@x.com')!.id;
    const survivorB = result.merged.people.find((p) => p.email === 'b@x.com')!.id;

    expect(result.merged.relationships).toHaveLength(1);
    expect(result.merged.relationships?.[0]).toMatchObject({
      personId: survivorA,
      relatedPersonId: survivorB,
    });
  });
});

describe('mergeDatabases — person tags union', () => {
  const tagIds = (s: DbSnapshot) => (s.personTags ?? []).map((t) => t.id).sort();

  it('should union a tag that exists on only one side', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      personTags: [personTag({ id: 'pt_a_engineer', personId: 'a' })],
    });
    const remote = snapshot({ people: [person({ id: 'a', email: 'a@x.com' })] });

    const result = mergeDatabases(local, remote);

    expect(result.merged.personTags).toHaveLength(1);
    expect(result.merged.personTags?.[0].id).toBe('pt_a_engineer');
  });

  it('should re-point a tag to the survivor id when its person is merged away (idRemap)', () => {
    const local = snapshot({
      people: [person({ id: 'a1', email: 'a@x.com' })],
      personTags: [personTag({ id: 'pt_a1_engineer', personId: 'a1' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a2', email: 'a@x.com' })],
      personTags: [
        personTag({ id: 'pt_a2_investor', personId: 'a2', tag: 'Investor', normalizedKey: 'investor' }),
      ],
    });

    const result = mergeDatabases(local, remote);
    const survivorId = result.merged.people[0].id;
    const personIds = new Set((result.merged.personTags ?? []).map((t) => t.personId));

    expect(result.merged.personTags).toHaveLength(2);
    expect([...personIds]).toEqual([survivorId]);
  });

  it('should dedupe the SAME tag found on both devices, deterministic winner (smaller id)', () => {
    const local = snapshot({
      people: [person({ id: 'a1', email: 'a@x.com' })],
      personTags: [personTag({ id: 'pt_a1_engineer', personId: 'a1' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a2', email: 'a@x.com' })],
      personTags: [personTag({ id: 'pt_a2_engineer', personId: 'a2' })],
    });

    const forward = mergeDatabases(local, remote);
    const backward = mergeDatabases(remote, local);

    expect(forward.merged.personTags).toHaveLength(1);
    expect(backward.merged.personTags).toHaveLength(1);
    // The lexicographically smaller id wins regardless of initiator → both converge.
    expect(forward.merged.personTags?.[0].id).toBe('pt_a1_engineer');
    expect(backward.merged.personTags?.[0].id).toBe('pt_a1_engineer');
  });

  it('should be idempotent — re-merging the merged result yields the same tags', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      personTags: [personTag({ id: 'pt_a_engineer', personId: 'a' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      personTags: [
        personTag({ id: 'pt_a_investor', personId: 'a', tag: 'Investor', normalizedKey: 'investor' }),
      ],
    });

    const first = mergeDatabases(local, remote).merged;
    const second = mergeDatabases(first, first).merged;

    expect(tagIds(first)).toEqual(['pt_a_engineer', 'pt_a_investor']);
    expect(tagIds(second)).toEqual(tagIds(first));
  });

  it('should tolerate a peer predating the table (no personTags field) and preserve local tags', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      personTags: [personTag({ id: 'pt_a_engineer', personId: 'a' })],
    });
    // Model an older peer: the field is absent entirely from the wire snapshot.
    const remote: DbSnapshot = {
      people: [person({ id: 'a', email: 'a@x.com' })],
      suppressed: [],
      touchpoints: [],
      circles: [],
      settings: [],
    };

    const result = mergeDatabases(local, remote);

    expect(result.merged.personTags).toHaveLength(1);
    expect(result.merged.personTags?.[0].id).toBe('pt_a_engineer');
  });

  it('should emit an empty personTags array when neither side has any (never undefined)', () => {
    const result = mergeDatabases(snapshot(), snapshot());

    expect(result.merged.personTags).toEqual([]);
  });

  it('should let a higher-authority source win a same-key collision (linkedin beats meeting-guess)', () => {
    // Same person, same city (identical deterministic id) but one device flipped
    // the guess to a LinkedIn scan — the scan must win on BOTH merge directions.
    const guess = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      personTags: [
        personTag({ id: 'pt_a_vancouver', personId: 'a', tag: 'Vancouver', normalizedKey: 'vancouver', source: 'meeting-guess' }),
      ],
    });
    const scan = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      personTags: [
        personTag({ id: 'pt_a_vancouver', personId: 'a', tag: 'Vancouver', normalizedKey: 'vancouver', source: 'linkedin' }),
      ],
    });

    const forward = mergeDatabases(guess, scan).merged.personTags ?? [];
    const backward = mergeDatabases(scan, guess).merged.personTags ?? [];

    expect(forward).toHaveLength(1);
    expect(forward[0].source).toBe('linkedin');
    expect(backward[0].source).toBe('linkedin');
  });

  it('should keep the smaller-id winner when sources tie (unchanged skill-tag behavior)', () => {
    const local = snapshot({
      people: [person({ id: 'a1', email: 'a@x.com' })],
      personTags: [personTag({ id: 'pt_a1_engineer', personId: 'a1' })],
    });
    const remote = snapshot({
      people: [person({ id: 'a2', email: 'a@x.com' })],
      personTags: [personTag({ id: 'pt_a2_engineer', personId: 'a2' })],
    });

    const result = mergeDatabases(local, remote).merged.personTags ?? [];

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('pt_a1_engineer');
  });

  it('should drop a meeting-guess when the survivor has an authoritative mailing address', () => {
    const withGuess = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', mailingAddress: null })],
      personTags: [
        personTag({ id: 'pt_a_portland', personId: 'a', tag: 'Portland', normalizedKey: 'portland', source: 'meeting-guess' }),
      ],
    });
    const withAddress = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', mailingAddress: '1 Main St, Vancouver, BC' })],
    });

    const result = mergeDatabases(withGuess, withAddress).merged.personTags ?? [];

    expect(result).toEqual([]);
  });

  it('should drop a meeting-guess when the survivor also has a linkedin city (higher city signal)', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      personTags: [
        personTag({ id: 'pt_a_portland', personId: 'a', tag: 'Portland', normalizedKey: 'portland', source: 'meeting-guess' }),
      ],
    });
    const remote = snapshot({
      people: [person({ id: 'a', email: 'a@x.com' })],
      personTags: [
        personTag({ id: 'pt_a_vancouver', personId: 'a', tag: 'Vancouver', normalizedKey: 'vancouver', source: 'linkedin' }),
      ],
    });

    const result = mergeDatabases(local, remote).merged.personTags ?? [];

    expect(result).toHaveLength(1);
    expect(result[0].source).toBe('linkedin');
  });

  it('should drop a linkedin city when the survivor has an authoritative mailing address', () => {
    const withScan = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', mailingAddress: null })],
      personTags: [
        personTag({ id: 'pt_a_vancouver', personId: 'a', tag: 'Vancouver', normalizedKey: 'vancouver', source: 'linkedin' }),
      ],
    });
    const withAddress = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', mailingAddress: '1 Main St, Vancouver, BC' })],
    });

    const result = mergeDatabases(withScan, withAddress).merged.personTags ?? [];

    expect(result).toEqual([]);
  });

  it('should preserve a manual location group tag alongside a mailing address (never dropped)', () => {
    const local = snapshot({
      people: [person({ id: 'a', email: 'a@x.com', mailingAddress: '1 Main St, Vancouver' })],
      personTags: [
        personTag({ id: 'pt_a_vancouver', personId: 'a', tag: 'Vancouver', normalizedKey: 'vancouver', source: 'location' }),
      ],
    });
    const remote = snapshot({ people: [person({ id: 'a', email: 'a@x.com' })] });

    const result = mergeDatabases(local, remote).merged.personTags ?? [];

    expect(result).toHaveLength(1);
    expect(result[0].source).toBe('location');
  });
});

describe('resolveCircleRegistry — circle registry last-write-wins + soft-delete', () => {
  const byKey = (rows: CircleRow[]): Record<string, CircleRow> =>
    Object.fromEntries(rows.map((c) => [c.key, c]));

  it('should let the fresher RENAME win regardless of which side is local', () => {
    const older = circleRow({ key: 'friends', label: 'Friends', updatedAt: NOW - DAY });
    const newer = circleRow({ key: 'friends', label: 'Amigos', updatedAt: NOW });

    const localNewer = byKey(resolveCircleRegistry([newer], [older]));
    const remoteNewer = byKey(resolveCircleRegistry([older], [newer]));

    expect(localNewer.friends.label).toBe('Amigos');
    expect(remoteNewer.friends.label).toBe('Amigos');
  });

  it('should treat a NULL updatedAt as oldest so a real edit on a peer beats a legacy row', () => {
    const legacy = circleRow({ key: 'friends', label: 'Friends', updatedAt: null });
    const edited = circleRow({ key: 'friends', label: 'Amigos', updatedAt: NOW });

    const merged = byKey(resolveCircleRegistry([legacy], [edited]));

    expect(merged.friends.label).toBe('Amigos');
    expect(merged.friends.updatedAt).toBe(NOW);
  });

  it('should sync a reorder by re-sequencing to dense positions with the terminal group last', () => {
    const local = [
      circleRow({ key: 'work', label: 'Work', position: 0, updatedAt: NOW }),
      circleRow({ key: 'friends', label: 'Friends', position: 1, updatedAt: NOW - DAY }),
      circleRow({ key: 'network', label: 'Network', position: 2, isTerminal: 1 }),
    ];
    const remote = [
      circleRow({ key: 'friends', label: 'Friends', position: 0, updatedAt: NOW - DAY }),
      circleRow({ key: 'work', label: 'Work', position: 5, updatedAt: NOW - 2 * DAY }),
      circleRow({ key: 'network', label: 'Network', position: 9, isTerminal: 1 }),
    ];

    const merged = resolveCircleRegistry(local, remote);
    const positions = merged.map((c) => c.position);

    // Dense 0..n-1, and the terminal ("Network") group is pinned last.
    expect(positions).toEqual([0, 1, 2]);
    expect(merged[merged.length - 1].key).toBe('network');
  });

  it('should propagate a soft-delete tombstone and NOT resurrect it from the peer copy', () => {
    // A deleted circle stamps deletedAt = updatedAt = now; the peer still holds the old live copy.
    const deleted = circleRow({ key: 'work', label: 'Work', updatedAt: NOW, deletedAt: NOW });
    const stillLive = circleRow({ key: 'work', label: 'Work', updatedAt: NOW - DAY, deletedAt: null });

    const a = byKey(resolveCircleRegistry([deleted], [stillLive]));
    const b = byKey(resolveCircleRegistry([stillLive], [deleted]));

    // The row STAYS (needed for convergence) but is tombstoned on BOTH orderings.
    expect(a.work.deletedAt).toBe(NOW);
    expect(b.work.deletedAt).toBe(NOW);
  });

  it('should let a NEWER edit REVIVE a tombstoned circle (edit beats an older delete)', () => {
    const deletedOld = circleRow({ key: 'work', label: 'Work', updatedAt: NOW - DAY, deletedAt: NOW - DAY });
    const renamedNew = circleRow({ key: 'work', label: 'Werk', updatedAt: NOW, deletedAt: null });

    const merged = byKey(resolveCircleRegistry([deletedOld], [renamedNew]));

    expect(merged.work.deletedAt).toBeNull(); // revived
    expect(merged.work.label).toBe('Werk'); // and carries the newer edit's fields
  });

  it('should let a NEWER delete win over an older edit (delete beats an older edit)', () => {
    const renamedOld = circleRow({ key: 'work', label: 'Werk', updatedAt: NOW - DAY, deletedAt: null });
    const deletedNew = circleRow({ key: 'work', label: 'Work', updatedAt: NOW, deletedAt: NOW });

    const merged = byKey(resolveCircleRegistry([renamedOld], [deletedNew]));

    expect(merged.work.deletedAt).toBe(NOW);
  });

  it('should tombstone on a TIE between delete time and edit time (deletion is safer)', () => {
    const edited = circleRow({ key: 'work', updatedAt: NOW, deletedAt: null });
    const deleted = circleRow({ key: 'work', updatedAt: NOW, deletedAt: NOW });

    const merged = byKey(resolveCircleRegistry([edited], [deleted]));

    expect(merged.work.deletedAt).toBe(NOW);
  });

  it('should keep the earliest createdAt and the max updatedAt on the survivor', () => {
    const local = circleRow({ key: 'work', createdAt: NOW - 10 * DAY, updatedAt: NOW - DAY });
    const remote = circleRow({ key: 'work', createdAt: NOW - 5 * DAY, updatedAt: NOW });

    const merged = byKey(resolveCircleRegistry([local], [remote]));

    expect(merged.work.createdAt).toBe(NOW - 10 * DAY);
    expect(merged.work.updatedAt).toBe(NOW);
  });

  it('should ADD a brand-new LIVE circle that exists only on the source device (absent on the target)', () => {
    // Problem B regression. A new circle created on the DESKTOP (remote) is absent on the PHONE (local).
    // resolveCircleRegistry must ADD it as a LIVE row — never drop a brand-new one-sided circle.
    const NEW_TEST = circleRow({
      key: 'circle_1785870634824_06w53',
      label: 'Test',
      shortLabel: 'Test',
      position: 6,
      isBuiltin: 0,
      createdAt: 1785870634824,
      updatedAt: 1785870634824,
      deletedAt: null,
    });
    const phoneLocal = [
      circleRow({ key: 'inner', label: 'Inner', position: 0 }),
      circleRow({ key: 'network', label: 'Network', position: 1, isTerminal: 1 }),
    ];
    const desktopRemote = [...phoneLocal, NEW_TEST];

    const a = byKey(resolveCircleRegistry(phoneLocal, desktopRemote));
    const b = byKey(resolveCircleRegistry(desktopRemote, phoneLocal));

    // Present + LIVE on BOTH orderings (convergence), carrying the source fields.
    expect(a['circle_1785870634824_06w53']?.deletedAt).toBeNull();
    expect(a['circle_1785870634824_06w53']?.label).toBe('Test');
    expect(b['circle_1785870634824_06w53']?.deletedAt).toBeNull();
  });

  it('should add the NEW live circle while keeping an unrelated OLDER same-label DELETED circle tombstoned', () => {
    // Exact production shape: a LIVE new "Test" (06w53) and, sharing the same label AND position 6, an
    // OLD DELETED "Test" (dkj9m) under a DIFFERENT key. They must not interfere — different keys are
    // independent survivors: the new one lands LIVE, the old one stays tombstoned.
    const OLD_DEL = circleRow({
      key: 'circle_1785534912115_dkj9m',
      label: 'Test',
      shortLabel: 'Test',
      position: 6,
      isBuiltin: 0,
      createdAt: 1785534912115,
      updatedAt: 1785534916398,
      deletedAt: 1785534916398,
    });
    const NEW_LIVE = circleRow({
      key: 'circle_1785870634824_06w53',
      label: 'Test',
      shortLabel: 'Test',
      position: 6,
      isBuiltin: 0,
      createdAt: 1785870634824,
      updatedAt: 1785870634824,
      deletedAt: null,
    });
    // Phone already knows the old deleted one (from an earlier sync); desktop has BOTH.
    const phoneLocal = [circleRow({ key: 'inner', position: 0 }), OLD_DEL];
    const desktopRemote = [circleRow({ key: 'inner', position: 0 }), OLD_DEL, NEW_LIVE];

    const merged = byKey(resolveCircleRegistry(phoneLocal, desktopRemote));

    expect(merged['circle_1785870634824_06w53']?.deletedAt).toBeNull(); // new one is LIVE
    expect(merged['circle_1785534912115_dkj9m']?.deletedAt).toBe(1785534916398); // old one stays tombstoned
    // The new live circle renders: it survives re-sequencing as a live row with a valid dense position.
    const live = resolveCircleRegistry(phoneLocal, desktopRemote).filter((cRow) => cRow.deletedAt == null);
    const newRow = live.find((cRow) => cRow.key === 'circle_1785870634824_06w53');
    expect(newRow).toBeDefined();
    expect(newRow?.position).toBeGreaterThanOrEqual(0);
  });

  it('should be symmetric/deterministic — A\u222aB equals B\u222aA byte-for-byte', () => {
    const local = [
      circleRow({ key: 'inner', label: 'Inner', position: 0, updatedAt: NOW }),
      circleRow({ key: 'work', label: 'Work', position: 1, updatedAt: NOW - DAY }),
      circleRow({ key: 'gone', label: 'Gone', position: 2, updatedAt: NOW, deletedAt: NOW }),
      circleRow({ key: 'network', label: 'Network', position: 3, isTerminal: 1 }),
    ];
    const remote = [
      circleRow({ key: 'inner', label: 'Inner Circle', position: 0, updatedAt: NOW - 2 * DAY }),
      circleRow({ key: 'work', label: 'Work', position: 4, updatedAt: NOW - DAY }),
      circleRow({ key: 'gone', label: 'Gone', position: 9, updatedAt: NOW - DAY, deletedAt: null }),
      circleRow({ key: 'book', label: 'Book Club', position: 5, updatedAt: NOW - 3 * DAY }),
      circleRow({ key: 'network', label: 'Network', position: 7, isTerminal: 1 }),
    ];

    const ab = resolveCircleRegistry(local, remote);
    const ba = resolveCircleRegistry(remote, local);

    // Byte-identical result regardless of which side is "local" — the convergence guarantee.
    expect(ab).toEqual(ba);
    const m = byKey(ab);
    expect(m.inner.label).toBe('Inner'); // fresher rename on local wins
    expect(m.gone.deletedAt).toBe(NOW); // stays tombstoned (delete newer than the peer's edit)
  });
});

// A2 companion fix: a field the user MANUALLY edited in Dunbar must survive a device sync even when
// the peer holds a value that sits on a fresher-created / freshly-reimported row (which plain
// row-recency LWW would otherwise let win). The two rows share the person `id` (same person edited
// on one device, re-imported on the other) so they land in ONE identity group and the per-FIELD
// winner is what's under test.
describe('mergeDatabases — manual-edit protection (per-field, A2)', () => {
  const CORRECTED = '+15550001111';
  const STALE = '+15559998888';

  it('should keep a manually-edited phone over a peer\u2019s fresher re-imported value', () => {
    // Local: user corrected the phone (manual stamp), on an OLDER row.
    const local = snapshot({
      people: [
        person({
          id: 'p1',
          phone: CORRECTED,
          createdAt: NOW - 10 * DAY,
          infoUpdatedAt: null,
          manualEditedAt: JSON.stringify({ phone: NOW - 5 * DAY }),
        }),
      ],
    });
    // Remote: same person id, stale imported phone, but a FRESHER row (would win plain LWW).
    const remote = snapshot({
      people: [
        person({ id: 'p1', phone: STALE, createdAt: NOW, infoUpdatedAt: NOW, manualEditedAt: null }),
      ],
    });

    const merged = mergeDatabases(local, remote).merged.people[0];

    expect(merged.phone).toBe(CORRECTED);
  });

  it('should be symmetric — manual edit wins regardless of which side is local', () => {
    const edited = person({
      id: 'p1',
      phone: CORRECTED,
      createdAt: NOW - 10 * DAY,
      manualEditedAt: JSON.stringify({ phone: NOW - 5 * DAY }),
    });
    const reimported = person({ id: 'p1', phone: STALE, createdAt: NOW, infoUpdatedAt: NOW });

    const ab = mergeDatabases(snapshot({ people: [edited] }), snapshot({ people: [reimported] }))
      .merged.people[0];
    const ba = mergeDatabases(snapshot({ people: [reimported] }), snapshot({ people: [edited] }))
      .merged.people[0];

    expect(ab.phone).toBe(CORRECTED);
    expect(ba.phone).toBe(CORRECTED);
  });

  it('should let the LATER manual edit win when BOTH sides edited the field', () => {
    const local = snapshot({
      people: [person({ id: 'p1', phone: CORRECTED, manualEditedAt: JSON.stringify({ phone: NOW - 2 * DAY }) })],
    });
    const remote = snapshot({
      people: [person({ id: 'p1', phone: STALE, manualEditedAt: JSON.stringify({ phone: NOW }) })],
    });

    const merged = mergeDatabases(local, remote).merged.people[0];

    expect(merged.phone).toBe(STALE); // the more-recent manual edit
  });

  it('should protect a manually-renamed name from a peer\u2019s \u201cmore complete\u201d auto value', () => {
    // Without protection, isMoreCompleteName('Bob Brown', 'Bob') would replace the manual 'Bob'.
    const local = snapshot({
      people: [person({ id: 'p1', name: 'Bob', manualEditedAt: JSON.stringify({ name: NOW }) })],
    });
    const remote = snapshot({
      people: [person({ id: 'p1', name: 'Bob Brown', createdAt: NOW, infoUpdatedAt: NOW })],
    });

    const merged = mergeDatabases(local, remote).merged.people[0];

    expect(merged.name).toBe('Bob');
  });

  it('should carry the union of manual-edit stamps (latest per field) onto the survivor', () => {
    const local = snapshot({
      people: [person({ id: 'p1', manualEditedAt: JSON.stringify({ phone: NOW - 3 * DAY, name: NOW }) })],
    });
    const remote = snapshot({
      people: [person({ id: 'p1', manualEditedAt: JSON.stringify({ phone: NOW, birthday: NOW - DAY }) })],
    });

    const merged = mergeDatabases(local, remote).merged.people[0];
    const stamps = JSON.parse(merged.manualEditedAt as string) as Record<string, number>;

    expect(stamps.phone).toBe(NOW); // latest of the two phone stamps
    expect(stamps.name).toBe(NOW);
    expect(stamps.birthday).toBe(NOW - DAY);
  });

  it('should fall back to plain recency LWW when NEITHER side manually edited the field', () => {
    const local = snapshot({ people: [person({ id: 'p1', phone: CORRECTED, createdAt: NOW - 10 * DAY })] });
    const remote = snapshot({ people: [person({ id: 'p1', phone: STALE, createdAt: NOW, infoUpdatedAt: NOW })] });

    const merged = mergeDatabases(local, remote).merged.people[0];

    expect(merged.phone).toBe(STALE); // fresher row wins, exactly as before A2
  });
});

// #1 hardening bundle: a LOCKED / stamped personal-circle move must never be orphaned by a stale peer
// tombstone. Models the confirmed desktop→phone bug — a contact moved to a formerly-shared circle ("VCs")
// on desktop, whose registry `updatedAt` never got bumped on the shared→personal prune, so a stale
// phone-side tombstone (deleted_at ≥ that old edit time) would otherwise tombstone the circle and strand
// the moved contact on Network.
describe('mergeDatabases — locked/stamped move revives its target circle (no orphaning)', () => {
  // Real numbers from the confirmed bug report.
  const MOVE_TS = 1785862950447; // Andrew → VCs, circle_updated_at (locked manual move on desktop)
  const STALE_EDIT = 1785534916398; // circles.updated_at that the shared→personal prune never bumped
  const PHONE_TOMB = STALE_EDIT; // phone-side VCs tombstone deleted_at (≥ STALE_EDIT), older than the move

  const networkRow = () =>
    circleRow({ key: 'network', label: 'Network', shortLabel: 'Net', position: 4, isBuiltin: 1, isTerminal: 1 });

  // Desktop: Andrew locked+stamped into a LIVE VCs whose registry edit time is stale (never bumped).
  const desktop = (): DbSnapshot =>
    snapshot({
      people: [
        person({
          id: 'andrew',
          name: 'Andrew Lugsdin',
          email: 'andrew@x.com',
          circle: 'vcs' as CircleKey,
          circleLocked: 1,
          circleUpdatedAt: MOVE_TS,
        }),
      ],
      circles: [
        circleRow({ key: 'vcs', label: 'VCs', shortLabel: 'VCs', position: 2, isBuiltin: 0, updatedAt: STALE_EDIT, deletedAt: null }),
        networkRow(),
      ],
    });

  // Phone: same Andrew, but auto-repointed to Network (no manual stamp) and holding a VCs tombstone.
  const phone = (): DbSnapshot =>
    snapshot({
      people: [
        person({
          id: 'andrew',
          name: 'Andrew Lugsdin',
          email: 'andrew@x.com',
          circle: 'network' as CircleKey,
          circleLocked: 0,
          circleUpdatedAt: null,
        }),
      ],
      circles: [
        circleRow({ key: 'vcs', label: 'VCs', shortLabel: 'VCs', position: 2, isBuiltin: 0, updatedAt: STALE_EDIT, deletedAt: PHONE_TOMB }),
        networkRow(),
      ],
    });

  const byKey = (rows: CircleRow[]): Record<string, CircleRow> =>
    Object.fromEntries(rows.map((c) => [c.key, c]));

  it('should keep VCs LIVE and leave the moved contact in VCs (not orphaned) — desktop as local', () => {
    const result = mergeDatabases(desktop(), phone());

    const andrew = result.merged.people.find((p) => p.id === 'andrew') as PersonRow;
    const circles = byKey(result.merged.circles);
    const orphans = orphanCirclePersonIds(result.merged.people, result.merged.circles);

    expect(andrew.circle).toBe('vcs'); // the locked, newer move wins the person's circle
    expect(circles.vcs.deletedAt).toBeNull(); // the tombstone is revived by the newer move
    expect(orphans).toEqual([]); // so nothing is repointed to Network
  });

  it('should converge identically with the phone as local (both devices land the contact in VCs)', () => {
    const desktopLocal = mergeDatabases(desktop(), phone());
    const phoneLocal = mergeDatabases(phone(), desktop());

    const andrewFromPhone = phoneLocal.merged.people.find((p) => p.id === 'andrew') as PersonRow;
    const circlesFromPhone = byKey(phoneLocal.merged.circles);
    const orphansFromPhone = orphanCirclePersonIds(phoneLocal.merged.people, phoneLocal.merged.circles);

    expect(andrewFromPhone.circle).toBe('vcs');
    expect(circlesFromPhone.vcs.deletedAt).toBeNull();
    expect(orphansFromPhone).toEqual([]);
    // Byte-identical circle registries regardless of which side is "local" — the convergence guarantee.
    expect(phoneLocal.merged.circles).toEqual(desktopLocal.merged.circles);
  });

  it('should STILL tombstone a genuinely deleted circle whose only referent is stale + unlocked (regression)', () => {
    const DEL = NOW; // the circle was deleted on the phone at NOW
    const local = snapshot({
      circles: [
        circleRow({ key: 'book', label: 'Book Club', shortLabel: 'Bk', position: 2, isBuiltin: 0, updatedAt: NOW - 2 * DAY, deletedAt: null }),
        networkRow(),
      ],
    });
    const remote = snapshot({
      people: [
        // Only referent: an UNLOCKED person whose last move predates the deletion (stale) — must not revive.
        person({
          id: 'bob',
          email: 'bob@x.com',
          circle: 'book' as CircleKey,
          circleLocked: 0,
          circleUpdatedAt: DEL - DAY,
        }),
      ],
      circles: [
        circleRow({ key: 'book', label: 'Book Club', shortLabel: 'Bk', position: 2, isBuiltin: 0, updatedAt: DEL, deletedAt: DEL }),
        networkRow(),
      ],
    });

    const result = mergeDatabases(local, remote);

    const circles = byKey(result.merged.circles);
    const orphans = orphanCirclePersonIds(result.merged.people, result.merged.circles);

    expect(circles.book.deletedAt).toBe(DEL); // stays tombstoned — no surviving newer/locked referent
    expect(orphans).toEqual(['bob']); // and its stale referent is repointed to Network, exactly as before
  });
});

// Shared↔personal status of a circle must converge across devices via last-write-wins over the
// `shared_circle_for*` settings triad (mapping + `_at` share stamp + `_tomb` un-share tombstone).
describe('mergeDatabases — shared-circle status last-write-wins (shared_circle_for*)', () => {
  const T1 = 1785000000000; // older share
  const T2 = 1785500000000; // newer un-share tombstone
  const T3 = 1785900000000; // newest re-share

  const mapKey = (k: string) => `shared_circle_for:${k}`;
  const atKey = (k: string) => `shared_circle_for_at:${k}`;
  const tombKey = (k: string) => `shared_circle_for_tomb:${k}`;

  const settingsByKey = (rows: SettingRow[]): Record<string, string> =>
    Object.fromEntries(rows.map((s) => [s.key, s.value]));

  // A live personal circle row on both sides, so the merge sees `inner` as an existing circle.
  const innerLive = () => circleRow({ key: 'inner', label: 'Inner', shortLabel: 'In', position: 1 });

  it('should drop the shared mapping when an un-share tombstone is NEWER than the share (badge clears)', () => {
    const local = snapshot({ settings: [setting({ key: tombKey('inner'), value: String(T2) })], circles: [innerLive()] });
    const remote = snapshot({
      settings: [setting({ key: mapKey('inner'), value: 'sc1' }), setting({ key: atKey('inner'), value: String(T1) })],
      circles: [innerLive()],
    });

    const merged = settingsByKey(mergeDatabases(local, remote).merged.settings);

    expect(merged[mapKey('inner')]).toBeUndefined(); // un-shared: no mapping → no "shared" badge
    expect(merged[atKey('inner')]).toBeUndefined();
    expect(merged[tombKey('inner')]).toBe(String(T2)); // tombstone carried forward (grow-only)
  });

  it('should converge the un-share identically regardless of merge order', () => {
    const withTomb = snapshot({ settings: [setting({ key: tombKey('inner'), value: String(T2) })], circles: [innerLive()] });
    const withShare = snapshot({
      settings: [setting({ key: mapKey('inner'), value: 'sc1' }), setting({ key: atKey('inner'), value: String(T1) })],
      circles: [innerLive()],
    });

    const ab = settingsByKey(mergeDatabases(withTomb, withShare).merged.settings);
    const ba = settingsByKey(mergeDatabases(withShare, withTomb).merged.settings);

    expect(ab).toEqual(ba);
    expect(ab[mapKey('inner')]).toBeUndefined();
  });

  it('should RESTORE the shared mapping when a re-share is NEWER than the tombstone (both orderings)', () => {
    const withReshare = snapshot({
      settings: [setting({ key: mapKey('inner'), value: 'sc1' }), setting({ key: atKey('inner'), value: String(T3) })],
      circles: [innerLive()],
    });
    const withTomb = snapshot({ settings: [setting({ key: tombKey('inner'), value: String(T2) })], circles: [innerLive()] });

    const ab = settingsByKey(mergeDatabases(withReshare, withTomb).merged.settings);
    const ba = settingsByKey(mergeDatabases(withTomb, withReshare).merged.settings);

    expect(ab).toEqual(ba);
    expect(ab[mapKey('inner')]).toBe('sc1'); // re-shared: mapping restored
    expect(ab[atKey('inner')]).toBe(String(T3));
    expect(ab[tombKey('inner')]).toBe(String(T2)); // older tomb still carried (grow-only), but loses
  });

  it('should leave the circle SHARED when the tombstone is OLDER than the share', () => {
    const local = snapshot({
      settings: [
        setting({ key: mapKey('inner'), value: 'sc1' }),
        setting({ key: atKey('inner'), value: String(T3) }),
        setting({ key: tombKey('inner'), value: String(T1) }), // stale un-share
      ],
      circles: [innerLive()],
    });
    const remote = snapshot({ circles: [innerLive()] });

    const merged = settingsByKey(mergeDatabases(local, remote).merged.settings);

    expect(merged[mapKey('inner')]).toBe('sc1'); // newer share wins over the older tombstone
    expect(merged[atKey('inner')]).toBe(String(T3));
  });

  it('should converge the current-VCs case to PERSONAL (live personal side beats an undated legacy share)', () => {
    // Phone: still holds a LEGACY (undated, pre-timestamp) share mapping for VCs.
    const phone = snapshot({
      settings: [setting({ key: mapKey('vcs'), value: 'scVCS' })], // NO `_at` → undated legacy share
      circles: [circleRow({ key: 'vcs', label: 'VCs', shortLabel: 'VCs', position: 2, isBuiltin: 0 })],
    });
    // Desktop: hard-removed VCs before tombstones existed → a LIVE personal circle, no mapping, no tomb.
    const desktop = snapshot({
      circles: [circleRow({ key: 'vcs', label: 'VCs', shortLabel: 'VCs', position: 2, isBuiltin: 0 })],
    });

    const desktopLocal = settingsByKey(mergeDatabases(desktop, phone).merged.settings);
    const phoneLocal = settingsByKey(mergeDatabases(phone, desktop).merged.settings);

    expect(desktopLocal[mapKey('vcs')]).toBeUndefined(); // converges to PERSONAL
    expect(desktopLocal[tombKey('vcs')]).toBeUndefined(); // no fabricated tombstone
    expect(phoneLocal).toEqual(desktopLocal); // identical regardless of merge order
  });

  it('should keep a GENUINE recent share when the peer is merely personal-without-the-mapping', () => {
    // Symmetric guard: a real DATED share must NOT be wrongly un-shared just because the other device
    // hasn't learned it yet (it has the circle live + personal). The dated share (>0) beats implicit 0.
    const sharedRecently = snapshot({
      settings: [setting({ key: mapKey('inner'), value: 'sc9' }), setting({ key: atKey('inner'), value: String(T3) })],
      circles: [innerLive()],
    });
    const notYetAware = snapshot({ circles: [innerLive()] }); // live personal circle, no mapping/tomb

    const ab = settingsByKey(mergeDatabases(sharedRecently, notYetAware).merged.settings);
    const ba = settingsByKey(mergeDatabases(notYetAware, sharedRecently).merged.settings);

    expect(ab[mapKey('inner')]).toBe('sc9'); // genuine recent share propagates, stays shared
    expect(ba).toEqual(ab);
  });

  it('should propagate a USER-INITIATED un-share to a peer holding the old share mapping', () => {
    // Models exactly what `stopSharingCircle` leaves on the acting device: a fresh
    // un-share tombstone, NO mapping and NO share-at (both deleted), and the circle
    // still a live PERSONAL circle. The peer still holds the pre-un-share share
    // (mapping + an OLDER `_at`). The newer tomb must win on BOTH orderings, so the
    // peer drops the mapping — and thus the "shared" badge — after the sync.
    const acted = snapshot({
      settings: [setting({ key: tombKey('inner'), value: String(T2) })],
      circles: [innerLive()],
    });
    const peer = snapshot({
      settings: [
        setting({ key: mapKey('inner'), value: 'sc1' }),
        setting({ key: atKey('inner'), value: String(T1) }),
      ],
      circles: [innerLive()],
    });

    const onActed = settingsByKey(mergeDatabases(acted, peer).merged.settings);
    const onPeer = settingsByKey(mergeDatabases(peer, acted).merged.settings);

    expect(onActed).toEqual(onPeer); // converges regardless of which side merges
    expect(onPeer[mapKey('inner')]).toBeUndefined(); // peer drops the badge
    expect(onPeer[atKey('inner')]).toBeUndefined();
    expect(onPeer[tombKey('inner')]).toBe(String(T2)); // tomb carried grow-only
  });

  it('should union NON-shared settings unchanged (local-wins) while resolving the triad (regression)', () => {
    const local = snapshot({
      settings: [setting({ key: 'theme', value: 'dark' }), setting({ key: tombKey('inner'), value: String(T2) })],
      circles: [innerLive()],
    });
    const remote = snapshot({
      settings: [
        setting({ key: 'theme', value: 'light' }),
        setting({ key: 'hour', value: '9' }),
        setting({ key: mapKey('inner'), value: 'sc1' }),
        setting({ key: atKey('inner'), value: String(T1) }),
      ],
      circles: [innerLive()],
    });

    const merged = settingsByKey(mergeDatabases(local, remote).merged.settings);

    expect(merged.theme).toBe('dark'); // generic keys: local still wins on a clash (unchanged)
    expect(merged.hour).toBe('9'); // remote-only generic key carried
    expect(merged[mapKey('inner')]).toBeUndefined(); // triad resolved: newer tomb un-shares
  });
});

describe('mergeDatabases — shared-circle AUTO-JOIN across the user’s own paired devices', () => {
  // The device that HOLDS a shared circle hands its RELAY-only registry (the content KEY included) +
  // roster to the peer over the trusted device-sync snapshot, so the peer AUTO-JOINS. These prove the
  // union adopts a peer-only circle (both directions), preserves an existing circle's per-device cursor,
  // never fuses/duplicates a shared-on-both circle, and — critically — never resurrects a tombstoned one.
  const VCS_ID = 'JwHEBsfRn1q7wx02PGUfCbKG'; // the production circle id from the bug report

  const sharedCircle = (over: Partial<SharedCircleRow> = {}): SharedCircleRow => ({
    id: VCS_ID,
    name: 'VCs',
    createdBy: 'ownerPubKey',
    createdAt: NOW,
    myRole: 'owner',
    circleKey: 'BASE64_CONTENT_KEY',
    opCursor: 7,
    ...over,
  });

  const sharedMember = (over: Partial<SharedCircleMemberRow> = {}): SharedCircleMemberRow => ({
    id: `${VCS_ID}:ownerPubKey`,
    sharedCircleId: VCS_ID,
    participantId: 'ownerPubKey',
    displayName: 'Owner',
    publicKey: 'ownerVerifyKey',
    role: 'owner',
    status: 'active',
    joinedAt: NOW,
    ...over,
  });

  const deletedTomb = (id: string) => setting({ key: `shared_circle_deleted:${id}`, value: String(NOW) });

  // A local personal circle that is STILL MAPPED to the shared id — i.e. the device is actively
  // sharing VCs RIGHT NOW. Its presence (live) is what must override a stale delete tomb.
  const VCS_CIRCLE_KEY = 'circle_vcs';
  const mappedVcsCircle = (over: Partial<CircleRow> = {}) =>
    circleRow({ key: VCS_CIRCLE_KEY, label: 'VCs', shortLabel: 'VCs', position: 3, isBuiltin: 0, ...over });
  const forMapping = (id: string) => setting({ key: `shared_circle_for:${VCS_CIRCLE_KEY}`, value: id });

  it('should ADOPT a shared circle the peer has but this device lacks (registry + KEY), resetting opCursor to force a full relay re-pull', () => {
    const phoneLocal = snapshot({ sharedCircles: [], sharedCircleMembers: [] });
    const desktopRemote = snapshot({
      sharedCircles: [sharedCircle({ opCursor: 42 })],
      sharedCircleMembers: [sharedMember()],
    });

    const { merged } = mergeDatabases(phoneLocal, desktopRemote);
    const adopted = merged.sharedCircles?.find((c) => c.id === VCS_ID);
    const roster = merged.sharedCircleMembers?.filter((m) => m.sharedCircleId === VCS_ID) ?? [];

    expect(adopted?.circleKey).toBe('BASE64_CONTENT_KEY'); // the E2E key rode the trusted channel
    expect(adopted?.opCursor).toBe(0); // reset so the newly-joined device re-pulls every pooled op
    expect(roster).toHaveLength(1); // roster the board resolves pooled contributions THROUGH
  });

  it('should adopt in the OTHER direction too (peer-only circle lands when this device is the one that has it locally absent)', () => {
    // Symmetric proof: whichever snapshot is `remote`, its circle lands in the merged union.
    const hasCircle = snapshot({ sharedCircles: [sharedCircle()], sharedCircleMembers: [sharedMember()] });
    const lacksCircle = snapshot({ sharedCircles: [], sharedCircleMembers: [] });

    const merged = mergeDatabases(lacksCircle, hasCircle).merged;
    const ids = (merged.sharedCircles ?? []).map((c) => c.id);

    expect(ids).toEqual([VCS_ID]);
  });

  it('should keep THIS device’s row (and its per-device opCursor) on a collision — local-wins, no duplicate', () => {
    const phoneLocal = snapshot({ sharedCircles: [sharedCircle({ opCursor: 99 })] });
    const desktopRemote = snapshot({ sharedCircles: [sharedCircle({ opCursor: 3 })] });

    const merged = mergeDatabases(phoneLocal, desktopRemote).merged;
    const rows = (merged.sharedCircles ?? []).filter((c) => c.id === VCS_ID);

    expect(rows).toHaveLength(1); // unioned by id — never fused/duplicated
    expect(rows[0]?.opCursor).toBe(99); // local cursor preserved (never regressed by the peer's)
  });

  it('should NOT resurrect a tombstoned circle — a shared_circle_deleted:<id> in either side blocks auto-join', () => {
    const phoneLocal = snapshot({ settings: [deletedTomb(VCS_ID)] }); // phone deleted VCs
    const desktopRemote = snapshot({
      sharedCircles: [sharedCircle()],
      sharedCircleMembers: [sharedMember()],
    });

    const { merged } = mergeDatabases(phoneLocal, desktopRemote);
    const circles = (merged.sharedCircles ?? []).filter((c) => c.id === VCS_ID);
    const members = (merged.sharedCircleMembers ?? []).filter((m) => m.sharedCircleId === VCS_ID);
    const tomb = merged.settings.find((s) => s.key === `shared_circle_deleted:${VCS_ID}`);

    expect(circles).toHaveLength(0); // deleted circle stays gone — no auto-resurrect
    expect(members).toHaveLength(0); // and leaves no dangling roster
    expect(tomb?.value).toBe(String(NOW)); // the tombstone itself rides settings (grow-only) so both converge
  });

  it('should REVIVE + adopt a tombstoned circle the device is STILL actively sharing (a live local circle maps to it) and DROP the stale tomb', () => {
    // The production VCs bug: a transient `shared_circle_deleted:<id>` tomb (e.g. from a startup heal on
    // older local state) permanently vetoed auto-join even though the phone still has a LIVE local circle
    // mapped to that shared id — i.e. it IS currently shared. The fix: the live mapping overrides the tomb,
    // the registry + roster + KEY are adopted, and the stale tomb is dropped from the merged settings so
    // `applyMergedSnapshot` deletes it locally (otherwise `listSharedCircles` would keep hiding the circle).
    const phoneLocal = snapshot({
      circles: [mappedVcsCircle()],
      settings: [deletedTomb(VCS_ID), forMapping(VCS_ID)],
    });
    const desktopRemote = snapshot({
      sharedCircles: [sharedCircle()],
      sharedCircleMembers: [sharedMember()],
    });

    const { merged } = mergeDatabases(phoneLocal, desktopRemote);
    const adopted = merged.sharedCircles?.find((c) => c.id === VCS_ID);
    const roster = merged.sharedCircleMembers?.filter((m) => m.sharedCircleId === VCS_ID) ?? [];
    const tomb = merged.settings.find((s) => s.key === `shared_circle_deleted:${VCS_ID}`);

    expect(adopted?.circleKey).toBe('BASE64_CONTENT_KEY'); // registry + E2E key adopted despite the stale tomb
    expect(roster).toHaveLength(1); // roster the board resolves pooled contributions THROUGH
    expect(tomb).toBeUndefined(); // stale tomb dropped so both devices converge on "shared" (and it stops hiding)
  });

  it('should REVIVE regardless of merge order — the live mapping overrides the tomb whichever side holds the registry', () => {
    const withTombAndMapping = snapshot({
      circles: [mappedVcsCircle()],
      settings: [deletedTomb(VCS_ID), forMapping(VCS_ID)],
    });
    const withRegistry = snapshot({ sharedCircles: [sharedCircle()], sharedCircleMembers: [sharedMember()] });

    const ab = (mergeDatabases(withTombAndMapping, withRegistry).merged.sharedCircles ?? []).map((c) => c.id);
    const ba = (mergeDatabases(withRegistry, withTombAndMapping).merged.sharedCircles ?? []).map((c) => c.id);

    expect(ab).toContain(VCS_ID); // adopted when the tomb-side is local
    expect(ba).toContain(VCS_ID); // adopted when the registry-side is local
  });

  it('should still BLOCK a genuinely-deleted circle — a stale mapping to a SOFT-DELETED local circle is not "actively shared", so the tomb wins', () => {
    // Guards against over-reviving: the mapped local circle was DELETED, so it is NOT live — the tomb must
    // still block auto-join (mirrors the STyZ ghost in the bug report that should stay dead).
    const phoneLocal = snapshot({
      circles: [mappedVcsCircle({ deletedAt: NOW })], // the mapped local circle is soft-deleted
      settings: [deletedTomb(VCS_ID), forMapping(VCS_ID)],
    });
    const desktopRemote = snapshot({
      sharedCircles: [sharedCircle()],
      sharedCircleMembers: [sharedMember()],
    });

    const { merged } = mergeDatabases(phoneLocal, desktopRemote);
    const circles = (merged.sharedCircles ?? []).filter((c) => c.id === VCS_ID);
    const tomb = merged.settings.find((s) => s.key === `shared_circle_deleted:${VCS_ID}`);

    expect(circles).toHaveLength(0); // no live mapping ⇒ genuinely deleted ⇒ stays gone
    expect(tomb?.value).toBe(String(NOW)); // tomb preserved (converges as a real un-share)
  });

  it('should converge to the same SET of circles regardless of merge order (each device keeps its own cursor)', () => {
    const a = snapshot({ sharedCircles: [sharedCircle({ opCursor: 5 })], sharedCircleMembers: [sharedMember()] });
    const b = snapshot({ sharedCircles: [], sharedCircleMembers: [] });

    const ab = (mergeDatabases(a, b).merged.sharedCircles ?? []).map((c) => c.id).sort();
    const ba = (mergeDatabases(b, a).merged.sharedCircles ?? []).map((c) => c.id).sort();

    expect(ab).toEqual(ba); // same set of circles either way
  });
});

describe('mergeSharedCircles / mergeSharedCircleMembers — unit (tombstone-aware union)', () => {
  const circle = (id: string, over: Partial<SharedCircleRow> = {}): SharedCircleRow => ({
    id,
    name: id,
    createdBy: 'k',
    createdAt: NOW,
    myRole: 'member',
    circleKey: `key_${id}`,
    opCursor: 10,
    ...over,
  });

  it('drops tombstoned ids from both local and remote, adopts remote-only with a reset cursor, and keeps local rows verbatim', () => {
    const local = [circle('keep', { opCursor: 55 })];
    const remote = [circle('adopt', { opCursor: 20 }), circle('dead')];
    const deleted = new Set(['dead']);

    const result = mergeSharedCircles(local, remote, deleted);
    const byId = Object.fromEntries(result.map((c) => [c.id, c]));

    expect(Object.keys(byId).sort()).toEqual(['adopt', 'keep']); // 'dead' dropped by the tombstone
    expect(byId.keep.opCursor).toBe(55); // local kept verbatim
    expect(byId.adopt.opCursor).toBe(0); // remote-only adopted with a reset cursor
  });

  it('drops members of a tombstoned circle and local-wins on an id collision', () => {
    const member = (id: string, circleId: string, display: string): SharedCircleMemberRow => ({
      id,
      sharedCircleId: circleId,
      participantId: id,
      displayName: display,
      publicKey: 'pk',
      role: 'member',
      status: 'active',
      joinedAt: NOW,
    });
    const local = [member('m1', 'live', 'LOCAL')];
    const remote = [member('m1', 'live', 'REMOTE'), member('m2', 'dead', 'X')];
    const deleted = new Set(['dead']);

    const result = mergeSharedCircleMembers(local, remote, deleted);
    const byId = Object.fromEntries(result.map((m) => [m.id, m]));

    expect(Object.keys(byId).sort()).toEqual(['m1']); // m2 dropped (its circle is tombstoned)
    expect(byId.m1.displayName).toBe('LOCAL'); // local wins on collision
  });
});
