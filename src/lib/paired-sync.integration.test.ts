/// <reference types="jest" />

/**
 * INTEGRATION test for the paired desktop → phone call-home, exercised end-to-end at the DATA layer
 * WITHOUT a live desktop, phone, LAN server, or DB. It wires the SAME three real pieces the paired
 * call-home orchestration uses (`paired-callhome.ts`):
 *
 *   real `computeDeviceMerge` (`db-handoff.ts`, which delegates to the pure `mergeDatabases` engine)
 *     → `hasSnapshotDelta` / `hasEnrichmentDelta` (`paired-sync.ts`)
 *     → `decideSyncAction` (`paired-sync.ts`)
 *
 * so the desktop→phone contract is verified against the SHIPPING merge behaviour rather than a
 * hand-rolled stub. The LOCAL (phone) and REMOTE (desktop) snapshots are built as plain
 * {@link DbSnapshot} fixtures — the same plain-object style `db-merge.test.ts` uses — matching the
 * JSON wire shape the desktop's `readSnapshotJson()` serves and the phone's `parseSnapshotPayload()`
 * parses.
 *
 * The cross-repo touchpoint-id contract (spec §7.1) is proven by replicating the desktop's
 * deterministic id formula INLINE — `tp_` + sha1_hex(`${source}:${guid}`), byte-for-byte the desktop's
 * `lib/touchpointId.js` — and asserting a desktop-derived touchpoint that ALSO exists on the phone
 * under that same id unions to a SINGLE row (no double-count).
 */

import { computeDeviceMerge } from './db-handoff';
import type {
  CircleRow,
  PersonRow,
  PersonTagRow,
  RelationshipRow,
  SettingRow,
  SuppressedIdentityRow,
  TouchpointRow,
} from '@/data/schema';
import type { CircleKey } from '@/constants/theme';
import type { CircleConflict, DbSnapshot } from './db-merge';
import {
  decideSyncAction,
  hasBlockingCircleConflict,
  hasEnrichmentDelta,
  hasSnapshotDelta,
} from './paired-sync';

// db-handoff imports the platform-resolved native LAN server + expo-file-system + the live DB client.
// The merge helpers under test are pure, so stub those modules to their no-op shape (same pattern as
// db-handoff.test.ts / db-merge.test.ts): the merge never touches a file, a socket, or the DB. Hoisted
// above the imports by babel so it's in place before the module graph loads.
jest.mock('expo-file-system', () => ({
  File: class {},
  Directory: class {},
  Paths: { document: { uri: 'file:///docs' }, cache: { uri: 'file:///cache' } },
}));
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// ── Deterministic touchpoint id — replicated INLINE from dunbar-desktop/lib/touchpointId.js ──────────
// Contract (spec §7.1): id = `tp_` + sha1_hex(`${source}:${guid}`). Same (source, guid) ⇒ same id on
// BOTH devices, so a desktop-derived interaction the phone also holds collapses to ONE row under
// `mergeTouchpoints`' union-by-id. Kept byte-for-byte identical to the desktop's `touchpointIdFor`.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const nodeCrypto = require('crypto') as {
  createHash(algorithm: string): { update(data: string, enc: string): { digest(enc: string): string } };
};
function derivedTouchpointId(source: string, guid: string): string {
  const key = `${String(source)}:${String(guid)}`;
  return `tp_${nodeCrypto.createHash('sha1').update(key, 'utf8').digest('hex')}`;
}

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
    id: 'ptag_p1_climbing',
    personId: 'p1',
    tag: 'Climbing',
    normalizedKey: 'climbing',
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

function suppressed(over: Partial<SuppressedIdentityRow> = {}): SuppressedIdentityRow {
  // `reason` defaults to 'delete' to match how a wire-parsed peer row (which
  // omits the local-only column) lands after `parseSuppressedIdentities`.
  return { key: 'email:x@y.com', kind: 'email', createdAt: NOW, reason: 'delete', ...over };
}

function snapshot(over: Partial<DbSnapshot> = {}): DbSnapshot {
  return {
    people: [],
    suppressed: [],
    touchpoints: [],
    circles: [],
    settings: [],
    contactPoints: [],
    relationships: [],
    ...over,
  };
}

/**
 * The full decision the paired call-home would reach for a (paired) dry-run merge — wired EXACTLY like
 * `paired-callhome.ts`, which feeds `decideSyncAction` a BLOCKING-conflict signal (not the raw count)
 * so a one-sided circle move auto-applies rather than prompting.
 */
function decideFromMerge(local: DbSnapshot, merged: DbSnapshot, conflicts: CircleConflict[]) {
  return decideSyncAction({
    paired: true,
    emptyDelta: !hasSnapshotDelta(local, merged),
    hasConflicts: hasBlockingCircleConflict(conflicts),
    hasEnrichment: hasEnrichmentDelta(local, merged),
  });
}

// A stable message guid the desktop miner would derive an id from, shared across the union scenarios.
// NB: `'imessage'` here is the deterministic-id HASH NAMESPACE (`touchpointIdFor(source, guid)` on the
// desktop), NOT the stored `touchpoints.source` value — mined iMessage/WhatsApp interactions are stored
// with `source: 'self-update'` (desktop `selfUpdatePoll.js`), which is what the fixtures below use.
const SHARED_GUID = 'A1B2C3D4-1111-2222-3333-444455556666';
const SHARED_TP_ID = derivedTouchpointId('imessage', SHARED_GUID);

describe('paired sync integration — desktop → phone (computeDeviceMerge + decideSyncAction)', () => {
  describe('interactions union — deterministic touchpoint ids dedupe (spec §7.1)', () => {
    it('should collapse a desktop-derived touchpoint the phone ALSO holds to a SINGLE row (no double-count)', () => {
      // The SAME real iMessage interaction, derived on both devices via the SAME formula, so it carries
      // the SAME deterministic id on each side.
      const shared = touchpoint({ id: SHARED_TP_ID, source: 'self-update', occurredAt: NOW - 2 * DAY });
      const local = snapshot({ people: [person({ id: 'p1' })], touchpoints: [shared] });
      const remote = snapshot({ people: [person({ id: 'p1' })], touchpoints: [{ ...shared }] });

      const { merged, stats } = computeDeviceMerge(local, remote);
      const withSharedId = (merged.touchpoints ?? []).filter((t) => t.id === SHARED_TP_ID);

      expect(SHARED_TP_ID).toMatch(/^tp_[0-9a-f]{40}$/);
      expect(withSharedId).toHaveLength(1);
      expect(merged.touchpoints).toHaveLength(1);
      expect(stats.touchpointsMerged).toBe(1);
    });

    it('should ADD a touchpoint id present only on the desktop (remote)', () => {
      const shared = touchpoint({ id: SHARED_TP_ID, source: 'self-update', occurredAt: NOW - 2 * DAY });
      const remoteOnly = touchpoint({
        id: derivedTouchpointId('imessage', 'REMOTE-ONLY-GUID-9999'),
        source: 'self-update',
        occurredAt: NOW - DAY,
      });
      const local = snapshot({ people: [person({ id: 'p1' })], touchpoints: [shared] });
      const remote = snapshot({ people: [person({ id: 'p1' })], touchpoints: [{ ...shared }, remoteOnly] });

      const { merged } = computeDeviceMerge(local, remote);
      const ids = new Set((merged.touchpoints ?? []).map((t) => t.id));

      expect(merged.touchpoints).toHaveLength(2);
      expect(ids.has(SHARED_TP_ID)).toBe(true);
      expect(ids.has(remoteOnly.id)).toBe(true);
    });

    it('should keep a demote tombstone STICKY, resolved to the EARLIEST (min) stamp on either side', () => {
      // Same shared id, but each side stamped `demotedAt` at a different time; the union must keep the
      // earliest (min) so the tombstone can never oscillate across a re-sync.
      const localTp = touchpoint({ id: SHARED_TP_ID, source: 'self-update', demotedAt: NOW });
      const remoteTp = touchpoint({ id: SHARED_TP_ID, source: 'self-update', demotedAt: NOW - DAY });
      const local = snapshot({ people: [person({ id: 'p1' })], touchpoints: [localTp] });
      const remote = snapshot({ people: [person({ id: 'p1' })], touchpoints: [remoteTp] });

      const { merged } = computeDeviceMerge(local, remote);
      const [only] = merged.touchpoints ?? [];

      expect(merged.touchpoints).toHaveLength(1);
      expect(only.demotedAt).toBe(NOW - DAY);
    });
  });

  describe('unambiguous delta (interactions + new contact + contact edit) → AUTO-APPLY', () => {
    it('should auto-apply when the desktop brings a new touchpoint, a new contact, and a contact edit with no conflicts/enrichment', () => {
      const shared = touchpoint({ id: SHARED_TP_ID, source: 'self-update', occurredAt: NOW - 3 * DAY });
      // (d) an edited existing contact: same identity (shared id), desktop wrote a fresher phone.
      const localSam = person({ id: 'p1', email: 'sam@x.com', phone: '+15550001111', infoUpdatedAt: NOW - 5 * DAY });
      const remoteSam = person({ id: 'p1', email: 'sam@x.com', phone: '+15550002222', infoUpdatedAt: NOW });
      const local = snapshot({
        people: [localSam],
        touchpoints: [shared],
        circles: [circleRow()],
      });
      const remote = snapshot({
        people: [
          remoteSam,
          // (c) a brand-new contact only the desktop has.
          person({ id: 'p2', name: 'New Person', email: 'new@x.com' }),
        ],
        // (b) a brand-new touchpoint id only on the desktop.
        touchpoints: [{ ...shared }, touchpoint({ id: derivedTouchpointId('imessage', 'NEW-GUID-8888'), occurredAt: NOW - DAY })],
        circles: [circleRow()],
      });

      const { merged, stats, conflicts } = computeDeviceMerge(local, remote);
      const mergedSam = (merged.people ?? []).find((p) => p.id === 'p1');
      const decision = decideFromMerge(local, merged, conflicts);

      // interactions union dedupes (shared → 1) + adds the remote-only one.
      expect(merged.touchpoints).toHaveLength(2);
      // new contact imported.
      expect(stats.peopleImported).toBe(1);
      expect((merged.people ?? []).map((p) => p.id).sort()).toEqual(['p1', 'p2']);
      // contact edit propagated (fresher desktop phone wins).
      expect(mergedSam?.phone).toBe('+15550002222');
      // nothing needs a human → silent auto-apply.
      expect(decision).toBe('auto-apply');
    });
  });

  describe('circle-structure disagreement → PROMPT-CONFLICTS (spec §7.2)', () => {
    it('should surface a conflict and route to the resolver (over auto-apply) when the two devices place the same person in different circles', () => {
      // Same person (grouped by shared id + shared email), different circle, neither side pinned.
      // A neither-pinned divergence is a BLOCKING conflict (the user should confirm), so it routes to
      // the resolver whether or not the merge also carries an unambiguous delta (here a new desktop
      // contact). It is no longer hidden by the empty-delta guard — the blocking-conflict check now
      // runs first (see the "resolves to local" test below).
      const local = snapshot({ people: [person({ id: 'p1', email: 'sam@x.com', circle: 'inner' as CircleKey })] });
      const remote = snapshot({
        people: [
          person({ id: 'p1', email: 'sam@x.com', circle: 'friends' as CircleKey }),
          person({ id: 'p2', name: 'New Person', email: 'new@x.com' }),
        ],
      });

      const { merged, conflicts } = computeDeviceMerge(local, remote);
      const decision = decideFromMerge(local, merged, conflicts);

      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].localCircle).toBe('inner');
      expect(conflicts[0].remoteCircle).toBe('friends');
      expect(hasSnapshotDelta(local, merged)).toBe(true);
      expect(decision).toBe('prompt-conflicts');
    });

    it('should STILL prompt a both-pinned conflict that resolves to the local circle (empty delta, never a silent noop)', () => {
      // Both devices PINNED the same friend to different circles. The deterministic tie-break keeps the
      // innermost (local 'inner' over remote 'friends'), so the merged snapshot equals local — an empty
      // delta. This used to be dropped as a silent `noop`; it must now route to the resolver because the
      // blocking-conflict check runs before the empty-delta short-circuit.
      const local = snapshot({
        people: [person({ id: 'p1', email: 'sam@x.com', circle: 'inner' as CircleKey, circleLocked: 1 })],
      });
      const remote = snapshot({
        people: [person({ id: 'p1', email: 'sam@x.com', circle: 'friends' as CircleKey, circleLocked: 1 })],
      });

      const { merged, conflicts } = computeDeviceMerge(local, remote);
      const decision = decideFromMerge(local, merged, conflicts);

      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].locked).toBe('both');
      // Tie-break kept the innermost circle, which is the LOCAL one → nothing to write.
      expect(hasSnapshotDelta(local, merged)).toBe(false);
      expect(decision).toBe('prompt-conflicts');
    });
  });

  describe('desktop-only circle move (one side pinned) → AUTO-APPLY (symptom #2)', () => {
    it('should silently adopt the mover\u2019s circle when only the desktop pinned the friend', () => {
      // The user moved a friend to a new circle on the DESKTOP (remote). setCircle pins it
      // (circleLocked = 1) there; the phone (local) never pinned it. The merge resolves to the mover's
      // side, producing a one-sided conflict whose `suggested` is the remote side — which is NOT
      // blocking — so the phone auto-applies the new circle instead of stranding the move behind a prompt.
      const local = snapshot({
        people: [person({ id: 'p1', email: 'sam@x.com', circle: 'network' as CircleKey, circleLocked: 0 })],
      });
      const remote = snapshot({
        people: [person({ id: 'p1', email: 'sam@x.com', circle: 'inner' as CircleKey, circleLocked: 1 })],
      });

      const { merged, conflicts } = computeDeviceMerge(local, remote);
      const mergedP1 = (merged.people ?? []).find((p) => p.id === 'p1');
      const decision = decideFromMerge(local, merged, conflicts);

      // The disagreement is surfaced as a conflict, but it is auto-resolvable (one side pinned) …
      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].suggested).toBe('remote');
      expect(hasBlockingCircleConflict(conflicts)).toBe(false);
      // … so the merged circle is the desktop's, there IS a delta, and the call-home auto-applies it.
      expect(mergedP1?.circle).toBe('inner');
      expect(hasSnapshotDelta(local, merged)).toBe(true);
      expect(decision).toBe('auto-apply');
    });
  });

  describe('both-sides circle move (last-write-wins) → AUTO-APPLY (no prompt)', () => {
    it('should silently adopt the more-recent manual move when BOTH devices moved the same friend', () => {
      // The user moved the friend to different circles on BOTH devices, each a manual move stamped at a
      // different time. Last-write-wins resolves to the more-recent side with NO conflict, so the phone
      // auto-applies it instead of prompting — the whole point of the change.
      const olderMove = NOW - 5 * DAY;
      const newerMove = NOW - DAY;
      const local = snapshot({
        people: [person({ id: 'p1', email: 'sam@x.com', circle: 'network' as CircleKey, circleLocked: 1, circleUpdatedAt: olderMove })],
      });
      const remote = snapshot({
        people: [person({ id: 'p1', email: 'sam@x.com', circle: 'inner' as CircleKey, circleLocked: 1, circleUpdatedAt: newerMove })],
      });

      const { merged, conflicts } = computeDeviceMerge(local, remote);
      const mergedP1 = (merged.people ?? []).find((p) => p.id === 'p1');
      const decision = decideFromMerge(local, merged, conflicts);

      // Decidable by recency → NO conflict at all, so nothing is blocking …
      expect(conflicts).toHaveLength(0);
      expect(hasBlockingCircleConflict(conflicts)).toBe(false);
      // … the newer (remote) move wins, there IS a delta, and the call-home auto-applies it silently.
      expect(mergedP1?.circle).toBe('inner');
      expect(mergedP1?.circleUpdatedAt).toBe(newerMove);
      expect(hasSnapshotDelta(local, merged)).toBe(true);
      expect(decision).toBe('auto-apply');
    });
  });

  describe('enrichment-only delta (Assistant relationship) → PROMPT-ENRICHMENT (spec §6)', () => {
    it('should route to the enrichment review when the only new thing is a relationship row the phone lacked', () => {
      const sam = person({ id: 'p1', email: 'sam@x.com' });
      const local = snapshot({ people: [sam], relationships: [] });
      const remote = snapshot({
        people: [{ ...sam }],
        relationships: [relationship({ id: 'rel_p1_jamie_wife', personId: 'p1' })],
      });

      const { merged, conflicts } = computeDeviceMerge(local, remote);
      const enriched = hasEnrichmentDelta(local, merged);
      const decision = decideFromMerge(local, merged, conflicts);

      expect(enriched).toBe(true);
      expect(conflicts).toHaveLength(0);
      expect(decision).toBe('prompt-enrichment');
    });
  });

  describe('person-tag-only delta → AUTO-APPLY (never a silent noop)', () => {
    it('should auto-apply when the only thing the desktop brings is a person tag', () => {
      // `person_tags` rides the snapshot and `mergePersonTags` unions it, but `hasSnapshotDelta` used to
      // omit the table. The dry-run merge is the ONLY thing that ran by the time `decideSyncAction` is
      // consulted, so reading this as an empty delta resolved to `noop` and the pass returned without
      // ever calling `commit` — the tag was never written locally.
      const sam = person({ id: 'p1', email: 'sam@x.com' });
      const local = snapshot({ people: [sam], personTags: [] });
      const remote = snapshot({ people: [{ ...sam }], personTags: [personTag()] });

      const { merged, conflicts } = computeDeviceMerge(local, remote);
      const decision = decideFromMerge(local, merged, conflicts);

      // The merge really did adopt the tag …
      expect(merged.personTags).toHaveLength(1);
      expect(merged.personTags?.[0].tag).toBe('Climbing');
      // … so the delta is non-empty and the pass commits it silently — no conflict, no enrichment, and
      // therefore no navigation to `import.tsx`.
      expect(hasSnapshotDelta(local, merged)).toBe(true);
      expect(conflicts).toHaveLength(0);
      expect(hasEnrichmentDelta(local, merged)).toBe(false);
      expect(decision).toBe('auto-apply');
    });

    it('should stay a NOOP when both devices already hold the same person tag', () => {
      // Adding the table to the comparison must not cost the short-circuit: an idle pass over identical
      // tags still reads empty, which is what keeps an unchanged pass at ~90 bytes.
      const sam = person({ id: 'p1', email: 'sam@x.com' });
      const local = snapshot({ people: [sam], personTags: [personTag()] });
      const remote = snapshot({ people: [{ ...sam }], personTags: [personTag()] });

      const { merged, conflicts } = computeDeviceMerge(local, remote);
      const decision = decideFromMerge(local, merged, conflicts);

      expect(merged.personTags).toHaveLength(1);
      expect(hasSnapshotDelta(local, merged)).toBe(false);
      expect(decision).toBe('noop');
    });
  });

  describe('empty delta (already up to date) → NOOP', () => {
    it('should do nothing when the desktop snapshot is identical to the phone (order-independent)', () => {
      const people = [person({ id: 'p1', email: 'sam@x.com' }), person({ id: 'p2', email: 'kai@x.com' })];
      const tps = [touchpoint({ id: SHARED_TP_ID, source: 'self-update' })];
      const local = snapshot({ people, touchpoints: tps, suppressed: [suppressed()], settings: [setting()] });
      // Same data, arrays in a different order — the union must still read as "nothing to apply".
      const remote = snapshot({
        people: [people[1], people[0]],
        touchpoints: [{ ...tps[0] }],
        suppressed: [suppressed()],
        settings: [setting()],
      });

      const { merged, conflicts } = computeDeviceMerge(local, remote);
      const decision = decideFromMerge(local, merged, conflicts);

      expect(hasSnapshotDelta(local, merged)).toBe(false);
      expect(decision).toBe('noop');
    });
  });
});
