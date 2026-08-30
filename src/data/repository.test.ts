/// <reference types="jest" />
import { Platform } from 'react-native';

import type { AddedLocationPerson } from '@/data/repository';
import type { Person } from '@/data/types';

import {
  anyImportKeySuppressed,
  compositeSuppressionKey,
  contactPointKey,
  contactsIdKey,
  contactReimportUpdates,
  DEFAULT_CADENCE_DAYS,
  deriveToday,
  disconnectCalendar,
  excludeSelfPerson,
  importSuppressionKeys,
  infoAnswerIntakePatch,
  infoAnswerNameUpdate,
  infoAnswerPlacementPatch,
  infoAnswerUpdatedPatch,
  infoAnswerUpdates,
  applyInfoRequestAnswerByToken,
  applyInfoAnswerToPerson,
  classifyImportedTouchpointRepair,
  IMPORT_RUN_STAMP_EPSILON_MS,
  IMPORT_STAMP_ANCHOR_WINDOW_MS,
  importedTouchpointId,
  isRealImportContactDate,
  isUnverifiedContactImportAnchor,
  isSkipTouchpoint,
  isSocialSource,
  manualCircleMovePatch,
  mergeContactAnchor,
  newSuppressionKeys,
  parseManualEdits,
  personKeySet,
  planCalendarPeopleRemoval,
  resortCirclePatch,
  rowToPerson,
  sameAddedLocations,
  selectImportedTouchpointBackfillIds,
  selectImportStampAnchorRepairIds,
  selectSkipMasqueradeCorrectionIds,
  setPersonPhoto,
  SKIP_TOUCHPOINT_SOURCE,
  withManualEdits,
} from './repository';
import type { PersonRow } from '@/data/schema';
import { getVersion } from '@/data/store';
import { resolveStoredPhotoUri } from '@/lib/avatar-path';
import { INTAKE_CIRCLE_KEY } from '@/lib/circles';
import { initialsFromName } from '@/lib/format';
import { isDrifting, selectDailyNudgeTargets, selectNudges } from '@/lib/rhythm';
import { clearSelfPersonId, setSelfPersonId } from '@/hooks/use-self-person';

// The repository module imports the SQLite-backed db at load time, which has no
// native binding under Jest. `contactReimportUpdates` is pure and never touches
// the db, so stub the db module to null (matching the web/no-db path) so the
// pure helper can be imported and tested in isolation. `jest.mock` is hoisted
// above the import above by babel, so the stub is in place before it loads.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

describe('contactPointKey — normalized identity key for one contact point', () => {
  it('should key a phone by its last-10 digits regardless of formatting', () => {
    const formatted = contactPointKey('phone', '+1 (604) 555-1234');
    const bare = contactPointKey('phone', '6045551234');

    expect(formatted).toBe('phone:6045551234');
    expect(bare).toBe(formatted);
  });

  it('should key an email lowercased/trimmed', () => {
    const key = contactPointKey('email', '  Ada@Example.COM ');

    expect(key).toBe('email:ada@example.com');
  });

  it('should return null for an unusable value (too-short phone / non-email)', () => {
    expect(contactPointKey('phone', '123')).toBeNull();
    expect(contactPointKey('email', 'not-an-email')).toBeNull();
  });

  it('should key a contacts-id verbatim in its own namespace (never collides with a handle)', () => {
    const key = contactPointKey('contacts-id', 'ABC-123:ABPerson');

    // Stored verbatim (the id is already opaque + stable), namespaced so it can
    // never match a phone:/email: handle — this is the idempotent re-import anchor.
    expect(key).toBe('contacts-id:ABC-123:ABPerson');
  });
});

describe('contactsIdKey — stable source-identity match key', () => {
  it('should namespace a trimmed identifier and reject an empty one', () => {
    expect(contactsIdKey('  ABC-123  ')).toBe('contacts-id:ABC-123');
    expect(contactsIdKey('')).toBeNull();
    expect(contactsIdKey('   ')).toBeNull();
    expect(contactsIdKey(null)).toBeNull();
    expect(contactsIdKey(undefined)).toBeNull();
  });
});

describe('parseManualEdits / withManualEdits — field-level manual-edit stamps', () => {
  const NOW = 1_700_000_000_000;

  it('should read a legacy/empty/malformed blob as no manual edits', () => {
    expect(parseManualEdits(null)).toEqual({});
    expect(parseManualEdits(undefined)).toEqual({});
    expect(parseManualEdits('')).toEqual({});
    expect(parseManualEdits('not json')).toEqual({});
    expect(parseManualEdits('[1,2,3]')).toEqual({}); // non-object JSON
  });

  it('should keep only numeric field stamps', () => {
    const map = parseManualEdits(JSON.stringify({ phone: NOW, name: 'nope', email: NOW - 1 }));

    expect(map).toEqual({ phone: NOW, email: NOW - 1 });
  });

  it('should MERGE new stamps into an existing blob rather than clobbering it', () => {
    const first = withManualEdits(null, ['phone'], NOW - 10);
    const second = withManualEdits(first, ['email'], NOW);

    expect(parseManualEdits(second)).toEqual({ phone: NOW - 10, email: NOW });
  });

  it('should overwrite the same field with the newer stamp', () => {
    const blob = withManualEdits(JSON.stringify({ phone: NOW - 100 }), ['phone'], NOW);

    expect(parseManualEdits(blob).phone).toBe(NOW);
  });
});

describe('personKeySet — union of a person\u2019s primary + extra contact points', () => {
  it('should union the primary phone/email with every extra contact point', () => {
    const keys = personKeySet(
      { phone: '+16045551234', email: 'Ada@Example.com' },
      [
        { kind: 'phone', value: '(604) 555-9999' },
        { kind: 'email', value: 'ada.work@example.com' },
      ],
    );

    expect(keys).toEqual(
      new Set(['phone:6045551234', 'email:ada@example.com', 'phone:6045559999', 'email:ada.work@example.com']),
    );
  });

  it('should tolerate a person with only extras (no primary) and drop unusable values', () => {
    const keys = personKeySet(
      { phone: null, email: null },
      [
        { kind: 'phone', value: '416-000-1122' },
        { kind: 'phone', value: '12' },
      ],
    );

    expect(keys).toEqual(new Set(['phone:4160001122']));
  });

  it('should dedupe when an extra point repeats the primary in a different format', () => {
    const keys = personKeySet({ phone: '+16045551234', email: null }, [
      { kind: 'phone', value: '604.555.1234' },
    ]);

    // Same normalized key → the Set collapses the duplicate: identity matching
    // never double-counts a friend's number written two ways.
    expect(keys).toEqual(new Set(['phone:6045551234']));
  });
});

describe('manualCircleMovePatch / resortCirclePatch — circle last-write-wins stamping', () => {
  const NOW = 1_700_000_000_000;

  it('should stamp circleUpdatedAt and lock the circle on a manual move', () => {
    const patch = manualCircleMovePatch('inner', NOW);

    expect(patch.circle).toBe('inner');
    expect(patch.circleLocked).toBe(1);
    expect(patch.circleUpdatedAt).toBe(NOW);
  });

  it('should also stamp enteredNewAt when the manual move targets the intake (new) circle', () => {
    const patch = manualCircleMovePatch(INTAKE_CIRCLE_KEY, NOW);

    expect(patch.circleUpdatedAt).toBe(NOW);
    expect(patch.enteredNewAt).toBe(NOW);
  });

  it('should NOT stamp enteredNewAt for a non-intake manual move', () => {
    const patch = manualCircleMovePatch('close', NOW);

    expect(patch).not.toHaveProperty('enteredNewAt');
  });

  it('should default now to Date.now() when omitted', () => {
    const before = Date.now();
    const patch = manualCircleMovePatch('friends');
    const after = Date.now();

    expect(patch.circleUpdatedAt).toBeGreaterThanOrEqual(before);
    expect(patch.circleUpdatedAt).toBeLessThanOrEqual(after);
  });

  it('should NEVER stamp circleUpdatedAt nor lock in the auto-scoring resort patch', () => {
    const patch = resortCirclePatch('acquaintances');

    expect(patch.circle).toBe('acquaintances');
    expect(patch).not.toHaveProperty('circleUpdatedAt');
    expect(patch).not.toHaveProperty('circleLocked');
  });
});

describe('contactReimportUpdates', () => {
  it('should refresh the photo when the device provides a changed uri', () => {
    const updates = contactReimportUpdates(
      { photoUri: '/old/path.png', contactNote: null },
      { photoUri: '/new/path.png' },
    );

    // Clearing the thumbnail is what makes the NEW photo actually show up —
    // it's regenerated from the new file by the backfill.
    expect(updates).toEqual({ photoUri: '/new/path.png', photoThumb: null });
  });

  it('should add the photo when the existing row has none', () => {
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: null },
      { photoUri: '/added/path.png' },
    );

    expect(updates).toEqual({ photoUri: '/added/path.png', photoThumb: null });
  });

  it('should not clobber a stored photo when the device provides none', () => {
    const updates = contactReimportUpdates(
      { photoUri: '/kept/path.png', contactNote: null },
      { photoUri: undefined },
    );

    expect(updates).toEqual({});
  });

  it('should do nothing when the incoming photo matches the stored one', () => {
    const updates = contactReimportUpdates(
      { photoUri: '/same/path.png', contactNote: null },
      { photoUri: '/same/path.png' },
    );

    expect(updates).toEqual({});
  });

  it('should refresh both the photo and the note when both changed', () => {
    const updates = contactReimportUpdates(
      { photoUri: '/old.png', contactNote: 'old note' },
      { photoUri: '/new.png', note: 'new note' },
    );

    expect(updates).toEqual({ photoUri: '/new.png', photoThumb: null, contactNote: 'new note' });
  });

  it('should not clobber a stored note with an empty incoming note', () => {
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: 'kept note' },
      { note: undefined },
    );

    expect(updates).toEqual({});
  });

  it('should backfill a birthday when the existing row has none', () => {
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: null, birthdayMonth: null, birthdayDay: null, birthdayYear: null },
      { birthday: { month: 3, day: 14 } },
    );

    expect(updates).toEqual({ birthdayMonth: 3, birthdayDay: 14, birthdayYear: null });
  });

  it('should update a birthday when the device provides a changed one', () => {
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: null, birthdayMonth: 3, birthdayDay: 14, birthdayYear: 1990 },
      { birthday: { month: 3, day: 15, year: 1990 } },
    );

    expect(updates).toEqual({ birthdayMonth: 3, birthdayDay: 15, birthdayYear: 1990 });
  });

  it('should do nothing when the incoming birthday matches the stored one', () => {
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: null, birthdayMonth: 3, birthdayDay: 14, birthdayYear: null },
      { birthday: { month: 3, day: 14 } },
    );

    expect(updates).toEqual({});
  });

  it('should not clobber a stored birthday when the device provides none', () => {
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: null, birthdayMonth: 3, birthdayDay: 14, birthdayYear: null },
      { photoUri: undefined },
    );

    expect(updates).toEqual({});
  });

  it('should backfill a mailing address when the existing row has none', () => {
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: null, mailingAddress: null },
      { mailingAddress: '1 Main St, Vancouver, BC V6B 1A1, Canada' },
    );

    expect(updates).toEqual({ mailingAddress: '1 Main St, Vancouver, BC V6B 1A1, Canada' });
  });

  it('should NOT overwrite a non-empty stored mailing address', () => {
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: null, mailingAddress: '99 User Entered Rd, Seattle, WA' },
      { mailingAddress: '1 Device Ave, Portland, OR' },
    );

    expect(updates).toEqual({});
  });

  it('should treat a blank stored mailing address as empty and fill it', () => {
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: null, mailingAddress: '   ' },
      { mailingAddress: '1 Device Ave, Portland, OR' },
    );

    expect(updates).toEqual({ mailingAddress: '1 Device Ave, Portland, OR' });
  });

  it('should not write a mailing address when the device provides none', () => {
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: null, mailingAddress: null },
      { mailingAddress: '   ' },
    );

    expect(updates).toEqual({});
  });

  // A2: a field the user manually edited in-app must not be overwritten by a (now-stale) re-import.
  it('should NOT overwrite a note the user manually edited, even when the device value differs', () => {
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: 'my edited note' },
      { note: 'stale device note' },
      { contactNote: 1_700_000_000_000 },
    );

    expect(updates).toEqual({});
  });

  it('should still refresh a note the user has NOT manually edited', () => {
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: 'old note' },
      { note: 'new device note' },
      {},
    );

    expect(updates).toEqual({ contactNote: 'new device note' });
  });

  it('should NOT overwrite a birthday the user manually edited', () => {
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: null, birthdayMonth: 3, birthdayDay: 14, birthdayYear: 1990 },
      { birthday: { month: 12, day: 25, year: 1990 } },
      { birthday: 1_700_000_000_000 },
    );

    expect(updates).toEqual({});
  });

  it('should still update a birthday the user has NOT manually edited', () => {
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: null, birthdayMonth: 3, birthdayDay: 14, birthdayYear: 1990 },
      { birthday: { month: 12, day: 25, year: 1990 } },
      {},
    );

    expect(updates).toEqual({ birthdayMonth: 12, birthdayDay: 25, birthdayYear: 1990 });
  });
});

describe('newSuppressionKeys', () => {
  it('should return only the keys not already present', () => {
    const added = newSuppressionKeys(
      ['phone:5551234567', 'email:jane@x.com', 'name:jane doe'],
      new Set(['email:jane@x.com']),
    );

    expect(added).toEqual(['phone:5551234567', 'name:jane doe']);
  });

  it('should return an empty array when every key already exists', () => {
    const added = newSuppressionKeys(
      ['phone:5551234567', 'email:jane@x.com'],
      new Set(['phone:5551234567', 'email:jane@x.com']),
    );

    expect(added).toEqual([]);
  });

  it('should return all keys when the suppressed set is empty', () => {
    const added = newSuppressionKeys(['phone:5551234567', 'email:jane@x.com'], new Set());

    expect(added).toEqual(['phone:5551234567', 'email:jane@x.com']);
  });

  it('should de-duplicate repeated keys, keeping first-seen order', () => {
    const added = newSuppressionKeys(
      ['email:jane@x.com', 'phone:5551234567', 'email:jane@x.com'],
      new Set(),
    );

    expect(added).toEqual(['email:jane@x.com', 'phone:5551234567']);
  });

  it('should return an empty array for no keys', () => {
    const added = newSuppressionKeys([], new Set(['email:jane@x.com']));

    expect(added).toEqual([]);
  });
});

describe('compositeSuppressionKey (name-keyed social sources)', () => {
  it('should build a source-scoped composite for Instagram / Messenger / Facebook', () => {
    const ig = compositeSuppressionKey({ name: 'Jane Doe', source: 'instagram' });
    const messenger = compositeSuppressionKey({ name: 'Jane Doe', source: 'messenger' });
    const fb = compositeSuppressionKey({ name: 'Jane Doe', source: 'facebook' });

    expect(ig).toBe('namesrc:jane doe@instagram');
    expect(messenger).toBe('namesrc:jane doe@messenger');
    expect(fb).toBe('namesrc:jane doe@facebook');
  });

  it('should normalize the name and lowercase the source', () => {
    const key = compositeSuppressionKey({ name: '  Cristiano   Ronaldo ', source: 'Instagram' });

    expect(key).toBe('namesrc:cristiano ronaldo@instagram');
  });

  it('should apply to single-word display names (Instagram handles-as-names)', () => {
    const key = compositeSuppressionKey({ name: 'cristiano', source: 'instagram' });

    expect(key).toBe('namesrc:cristiano@instagram');
  });

  it('should NOT apply to phone-keyed or non-social sources (whatsapp/contacts/import)', () => {
    const whatsapp = compositeSuppressionKey({ name: 'Jane Doe', source: 'whatsapp' });
    const contacts = compositeSuppressionKey({ name: 'Jane Doe', source: 'contacts' });
    const generic = compositeSuppressionKey({ name: 'Jane Doe', source: 'import' });
    const missing = compositeSuppressionKey({ name: 'Jane Doe' });

    expect(whatsapp).toBeNull();
    expect(contacts).toBeNull();
    expect(generic).toBeNull();
    expect(missing).toBeNull();
  });

  it('should return null when there is no usable name', () => {
    const key = compositeSuppressionKey({ name: '   ', source: 'instagram' });

    expect(key).toBeNull();
  });
});

describe('importSuppressionKeys', () => {
  it('should keep strong phone/email keys but drop the bare name-only key', () => {
    const keys = importSuppressionKeys({ name: 'Jane Doe', phone: '555-123-4567', email: 'j@x.com' });

    expect(keys).toContain('phone:5551234567');
    expect(keys).toContain('email:j@x.com');
    expect(keys).not.toContain('name:jane doe');
  });

  it('should include the namesrc composite for a name-keyed social row with no strong key', () => {
    const keys = importSuppressionKeys({ name: 'Jane Doe', source: 'instagram' });

    expect(keys).toEqual(['namesrc:jane doe@instagram']);
  });
});

describe('anyImportKeySuppressed', () => {
  it('should re-hide a re-imported IG-only person via the source-scoped composite key', () => {
    const set = new Set(['namesrc:jane doe@instagram']);

    const igReimport = anyImportKeySuppressed(set, { name: 'Jane Doe', source: 'instagram' });
    const differentSource = anyImportKeySuppressed(set, { name: 'Jane Doe', source: 'facebook' });
    const bareName = anyImportKeySuppressed(set, { name: 'Jane Doe' });

    expect(igReimport).toBe(true);
    // Same name from a DIFFERENT source is a different composite — not suppressed.
    expect(differentSource).toBe(false);
    // A bare shared name is never auto-hidden.
    expect(bareName).toBe(false);
  });

  it('should re-hide on a strong phone/email match regardless of source', () => {
    const set = new Set(['phone:5551234567']);

    const hit = anyImportKeySuppressed(set, { name: 'Whoever', phone: '+1 (555) 123-4567' });

    expect(hit).toBe(true);
  });

  it('should NOT re-hide a kept same-name person who carries a different strong key', () => {
    // "Jane Doe" was removed by phone; a DIFFERENT Jane Doe kept with her own email stays visible.
    const set = new Set(['phone:5559999999', 'name:jane doe']);

    const kept = anyImportKeySuppressed(set, {
      name: 'Jane Doe',
      email: 'kept.jane@x.com',
      phone: '555-000-1111',
    });

    expect(kept).toBe(false);
  });

  it('should be false against an empty suppressed set', () => {
    const none = anyImportKeySuppressed(new Set(), { name: 'Jane Doe', source: 'instagram' });

    expect(none).toBe(false);
  });
});

describe('isSkipTouchpoint', () => {
  it('should be true only for the neutral skip source', () => {
    const skip = isSkipTouchpoint(SKIP_TOUCHPOINT_SOURCE);

    expect(skip).toBe(true);
  });

  it('should be false for real touchpoint sources (so they still count as engagement)', () => {
    const manual = isSkipTouchpoint('manual');
    const calendar = isSkipTouchpoint('calendar');
    const seed = isSkipTouchpoint('seed');

    expect(manual).toBe(false);
    expect(calendar).toBe(false);
    expect(seed).toBe(false);
  });
});

describe('isSocialSource', () => {
  it('should be true for every Meta import origin label', () => {
    const instagram = isSocialSource('instagram');
    const messenger = isSocialSource('messenger');
    const facebook = isSocialSource('facebook');

    expect(instagram).toBe(true);
    expect(messenger).toBe(true);
    expect(facebook).toBe(true);
  });

  it('should be true for the WhatsApp import origin label', () => {
    const whatsapp = isSocialSource('whatsapp');

    expect(whatsapp).toBe(true);
  });

  it('should be false for non-social origins and empty values', () => {
    const generic = isSocialSource('import');
    const contacts = isSocialSource('contacts');
    const nullish = isSocialSource(null);
    const undefinedish = isSocialSource(undefined);

    expect(generic).toBe(false);
    expect(contacts).toBe(false);
    expect(nullish).toBe(false);
    expect(undefinedish).toBe(false);
  });
});

describe('planCalendarPeopleRemoval', () => {
  // `plan.remove` ids are hard-deleted by disconnectCalendar (not hidden), so a
  // later reconnect re-creates calendar-only people fresh for a full restore.
  // Convenience builder so each case only spells out the fields under test.
  const person = (
    id: string,
    over: Partial<{
      source: string;
      inContacts: boolean;
      messageCount: number;
      remainingTouchpoints: number;
    }> = {},
  ) => ({
    id,
    source: 'calendar',
    inContacts: false,
    messageCount: 0,
    remainingTouchpoints: 0,
    ...over,
  });

  it('should delete a calendar-only person left with no touchpoints', () => {
    const plan = planCalendarPeopleRemoval([person('cal_a')]);

    expect(plan.remove).toEqual(['cal_a']);
    expect(plan.keep).toEqual([]);
  });

  it('should keep a person merged into a contacts row (inContacts wins)', () => {
    const plan = planCalendarPeopleRemoval([person('c_1', { source: 'contacts', inContacts: true })]);

    expect(plan.remove).toEqual([]);
    expect(plan.keep).toEqual(['c_1']);
  });

  it('should keep a calendar person who is also messaged', () => {
    const plan = planCalendarPeopleRemoval([person('cal_b', { messageCount: 12 })]);

    expect(plan.keep).toEqual(['cal_b']);
    expect(plan.remove).toEqual([]);
  });

  it('should keep a calendar person who still has a non-calendar touchpoint', () => {
    const plan = planCalendarPeopleRemoval([person('cal_c', { remainingTouchpoints: 1 })]);

    expect(plan.keep).toEqual(['cal_c']);
    expect(plan.remove).toEqual([]);
  });

  it('should split a mixed batch by signal (delete calendar-only, keep the rest)', () => {
    const plan = planCalendarPeopleRemoval([
      person('cal_only'),
      person('merged', { source: 'contacts', inContacts: true }),
      person('messaged', { messageCount: 3 }),
      person('has_manual_tp', { remainingTouchpoints: 2 }),
    ]);

    expect(plan.remove).toEqual(['cal_only']);
    expect(plan.keep).toEqual(['merged', 'messaged', 'has_manual_tp']);
  });
});

describe('disconnectCalendar (no-db path)', () => {
  it('should resolve to an empty summary and never throw when keeping meetings', async () => {
    const summary = await disconnectCalendar({ removeMeetings: false });

    expect(summary).toEqual({ meetingsRemoved: 0, peopleRemoved: 0, peopleKept: 0 });
  });

  it('should resolve to an empty summary and never throw when removing meetings', async () => {
    const summary = await disconnectCalendar({ removeMeetings: true });

    expect(summary).toEqual({ meetingsRemoved: 0, peopleRemoved: 0, peopleKept: 0 });
  });
});

describe('deriveToday', () => {
  // A minimal Person for the nudge selectors — only the rhythm fields matter, so
  // the rest is cast to keep the fixture terse. `lastContactDays` drives due-ness
  // (progress = lastContactDays / intervalDays).
  const person = (id: string, lastContactDays: number, intervalDays = 10): Person =>
    ({
      id,
      name: id,
      circle: 'inner',
      cadence: 'Weekly',
      lastContactDays,
      intervalDays,
    }) as unknown as Person;

  it('should nudge an overdue person', () => {
    const { nudges, drifting } = deriveToday([person('ada', 40)]);

    expect(nudges.map((p) => p.id)).toEqual(['ada']);
    expect(drifting).toBe(1);
  });

  it('should drop a just-skipped person (reset anchor, 0 days) from nudges and drifting', () => {
    // A Skip re-anchors the person to now, so their lastContactDays is 0 and
    // progress falls well below the nudge threshold — no flat 14-day snooze.
    const { nudges, drifting } = deriveToday([person('grace', 0)]);

    expect(nudges).toEqual([]);
    expect(drifting).toBe(0);
  });

  it('should resurface a skipped person once their OWN cadence interval elapses', () => {
    // Skipped on a 10-day cadence, now 10 days on: due again on their own rhythm.
    const { nudges } = deriveToday([person('lin', 10, 10)]);

    expect(nudges.map((p) => p.id)).toEqual(['lin']);
  });
});

// The user's own "You" card is a real board row (it shows on Circles), but must
// never be surfaced as a reach-out recommendation. `getTodayData` /
// `getDailyNudgeNotificationData` run their candidate set through this filter.
describe('excludeSelfPerson', () => {
  const person = (id: string): Person =>
    ({ id, name: id, circle: 'inner', cadence: 'Weekly', lastContactDays: 40, intervalDays: 10 }) as unknown as Person;

  afterEach(() => {
    clearSelfPersonId();
  });

  it('should drop the designated self person and keep everyone else', () => {
    setSelfPersonId('me');

    const kept = excludeSelfPerson([person('me'), person('ada'), person('grace')]);

    expect(kept.map((p) => p.id)).toEqual(['ada', 'grace']);
  });

  it('should return the SAME array reference when no self is designated (cache-preserving)', () => {
    clearSelfPersonId();
    const people = [person('ada'), person('grace')];

    // Same reference so getTodayData's identity cache keeps hitting.
    expect(excludeSelfPerson(people)).toBe(people);
  });

  it('should return the same reference when the designated self is not in the set', () => {
    setSelfPersonId('someone-not-here');
    const people = [person('ada')];

    expect(excludeSelfPerson(people)).toBe(people);
  });
});

describe('rowToPerson (skip / anchor decoupling)', () => {
  const NOW = 1_700_000_000_000;
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
  const phaseOf = (p: Person): number => (p as unknown as { phase: number }).phase;

  const makeRow = (over: Partial<PersonRow> = {}): PersonRow => ({
    id: 'p1',
    name: 'Test Person',
    initials: 'TP',
    circle: 'inner',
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
    createdAt: NOW - WEEK_MS,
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
  });

  describe('photo precedence', () => {
    const THUMB = 'data:image/jpeg;base64,AAAA';

    // The "Updated" pill is derived here, and this is exactly where it went wrong: it read
    // `infoUpdatedAt`, which means "surface in New and Updated" and is set by things that are not
    // changes to a person's information (a refreshed avatar; until this was fixed, a plain message
    // exchange too). These pin the pill to the strict signal.
    it('should NOT badge someone who was merely surfaced — infoUpdatedAt alone is not an info change', () => {
      const row = makeRow({ infoUpdatedAt: NOW, infoFieldsUpdatedAt: null });

      const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS);

      expect(person.recentlyUpdated).toBe(false);
    });

    it('should badge someone whose information really did change', () => {
      const row = makeRow({ infoUpdatedAt: NOW, infoFieldsUpdatedAt: NOW });

      const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS);

      expect(person.recentlyUpdated).toBe(true);
    });

    it('should badge on the strict stamp even if the surfacing stamp is absent', () => {
      // The two are independent columns; the pill answers only "did their details change?".
      const row = makeRow({ infoUpdatedAt: null, infoFieldsUpdatedAt: NOW });

      const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS);

      expect(person.recentlyUpdated).toBe(true);
    });

    it('should clear the badge once the short window lapses', () => {
      const row = makeRow({ infoFieldsUpdatedAt: NOW - 2 * 60 * 60 * 1000 });

      const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS);

      expect(person.recentlyUpdated).toBe(false);
    });

    it('should render the inline thumbnail in preference to the on-disk photo', () => {
      const row = makeRow({ photoUri: 'contact-avatars/p1.png', photoThumb: THUMB });

      const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS);

      // Avatars everywhere read `photoUri`; the thumbnail is the only source
      // that exists on a device that received this row through a sync.
      expect(person.photoUri).toBe(THUMB);
    });

    it('should keep the on-disk original available for the enlarged viewer', () => {
      const row = makeRow({ photoUri: 'contact-avatars/p1.png', photoThumb: THUMB });

      const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS);

      expect(person.photoFullUri).toBe('contact-avatars/p1.png');
    });

    it('should fall back to the on-disk photo when no thumbnail has been generated', () => {
      const row = makeRow({ photoUri: 'contact-avatars/p1.png', photoThumb: null });

      const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS);

      expect(person.photoUri).toBe('contact-avatars/p1.png');
    });

    it('should treat the "could not encode" marker as no thumbnail at all', () => {
      const row = makeRow({ photoUri: 'contact-avatars/p1.png', photoThumb: '' });

      const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS);

      expect(person.photoUri).toBe('contact-avatars/p1.png');
    });

    it('should leave a person with no photo at all on initials', () => {
      const row = makeRow({ photoUri: null, photoThumb: null });

      const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS);

      expect(person.photoUri).toBeUndefined();
      expect(person.photoFullUri).toBeUndefined();
    });

    it('should surface the inline data: full photo when there is no thumbnail (the live synced-row shape)', () => {
      // Azim Jamal / Ambrosia Vertesi in the field: `photo_thumb` NULL, an inline
      // `data:` image in `photo_uri`. `photoUri` must be that loadable image so
      // the card renders a face (and the "Has photo" sort agrees).
      const row = makeRow({ photoUri: THUMB, photoThumb: null });

      const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS);

      expect(person.photoUri).toBe(THUMB);
      expect(resolveStoredPhotoUri(person.photoUri)).toBe(THUMB);
      expect(person.photoFullUri).toBe(THUMB);
    });

    // On desktop web the thumbnail column can hold a phone-only `contact-avatars/…`
    // ref the browser can't load, while the full column carries the inline image.
    // The DISPLAY source must be the loadable one so "Has photo" never diverges
    // from what renders; the enlarged viewer still keeps the raw full uri.
    describe('on web / Mac desktop', () => {
      const originalOS = Platform.OS;

      beforeEach(() => {
        (Platform as { OS: string }).OS = 'web';
      });

      afterEach(() => {
        (Platform as { OS: string }).OS = originalOS;
      });

      it('should fall through an unloadable file-ref thumb to the loadable data: full', () => {
        const row = makeRow({ photoUri: THUMB, photoThumb: 'contact-avatars/p1.png' });

        const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS);

        expect(person.photoUri).toBe(THUMB);
        expect(resolveStoredPhotoUri(person.photoUri)).toBe(THUMB);
        expect(person.photoFullUri).toBe(THUMB);
      });

      it('should leave the raw ref (initials on web) when neither column is loadable here', () => {
        const row = makeRow({ photoUri: 'contact-avatars/full.png', photoThumb: 'contact-avatars/p1.png' });

        const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS);

        expect(resolveStoredPhotoUri(person.photoUri)).toBeUndefined();
      });
    });
  });

  it('should expose the true createdAt, distinct from the rhythm anchor', () => {
    const created = NOW - 30 * 24 * 60 * 60 * 1000;

    const person = rowToPerson(makeRow({ createdAt: created, lastContactAt: NOW }), NOW, DEFAULT_CADENCE_DAYS);

    expect(person.createdAt).toBe(created);
    expect(person.lastContactAt).toBe(NOW);
  });

  it('should treat a skipped person as NOT a real contact yet still reset the rhythm (phase 0, progress 0)', () => {
    // A skip-only placeholder person: no real contact, phase pinned to 0.
    const row = makeRow({ lastContactAt: NOW, contactAnchorReal: 0, anchorPhaseZero: 1 });

    const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS);

    expect(person.hasRealContact).toBe(false);
    expect(phaseOf(person)).toBe(0);
    expect(person.rhythmProgress).toBe(0);
  });

  // Felix Maldifassi in the field: a genuinely-real (but years-old) contact on a
  // Yearly cadence who keeps getting Skipped, yet kept resurfacing because the
  // rhythm read the stale row anchor and never the skip. The durable fix reads the
  // newest skip touchpoint as the rhythm anchor.
  const OLD_REAL = NOW - 3000 * 24 * 60 * 60 * 1000; // ~8 years ago

  it('should reset the rhythm from a recent Skip even when the row still holds an OLD real anchor', () => {
    const row = makeRow({
      circle: 'acquaintances',
      cadence: 'Yearly',
      lastContactAt: OLD_REAL,
      contactAnchorReal: 1,
      anchorPhaseZero: 1,
    });

    const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS, false, NOW);

    expect(person.rhythmProgress).toBe(0);
    expect(phaseOf(person)).toBe(0);
  });

  it('should NOT let a Skip masquerade as a real contact: lastContactAt + hasRealContact stay the real anchor', () => {
    const row = makeRow({
      circle: 'acquaintances',
      cadence: 'Yearly',
      lastContactAt: OLD_REAL,
      contactAnchorReal: 1,
      anchorPhaseZero: 1,
    });

    const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS, false, NOW);

    expect(person.lastContactAt).toBe(OLD_REAL);
    expect(person.hasRealContact).toBe(true);
  });

  it('should exclude an old-real-anchor person with a recent Skip from nudges, daily targets, and drifting', () => {
    const row = makeRow({
      id: 'felix',
      circle: 'acquaintances',
      cadence: 'Yearly',
      lastContactAt: OLD_REAL,
      contactAnchorReal: 1,
      anchorPhaseZero: 1,
    });

    const skipped = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS, false, NOW);

    expect(selectNudges([skipped])).toEqual([]);
    expect(selectDailyNudgeTargets([skipped]).due).toEqual([]);
    expect(isDrifting(skipped)).toBe(false);
  });

  it('should keep nudging the SAME old-real-anchor person when there is NO skip (proves the skip is the reset)', () => {
    const row = makeRow({
      id: 'felix',
      circle: 'acquaintances',
      cadence: 'Yearly',
      lastContactAt: OLD_REAL,
      contactAnchorReal: 1,
      anchorPhaseZero: 1,
    });

    const drifting = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS, false, null);

    expect(selectNudges([drifting]).map((p) => p.id)).toEqual(['felix']);
    expect(isDrifting(drifting)).toBe(true);
  });

  it('should ignore a Skip OLDER than the real anchor (the real contact still governs the clock)', () => {
    const staleSkip = OLD_REAL - 24 * 60 * 60 * 1000;
    const row = makeRow({
      circle: 'acquaintances',
      cadence: 'Yearly',
      lastContactAt: OLD_REAL,
      contactAnchorReal: 1,
      anchorPhaseZero: 1,
    });

    const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS, false, staleSkip);

    expect(isDrifting(person)).toBe(true);
  });

  it('should stagger a placeholder anchor (no clean reset) with a deterministic non-zero phase', () => {
    const row = makeRow({ contactAnchorReal: 0, anchorPhaseZero: 0 });

    const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS);

    expect(person.hasRealContact).toBe(false);
    expect(phaseOf(person)).toBeGreaterThan(0);
  });

  it('should mark a real contact and pin the phase to 0', () => {
    const row = makeRow({ contactAnchorReal: 1, anchorPhaseZero: 1 });

    const person = rowToPerson(row, NOW, DEFAULT_CADENCE_DAYS);

    expect(person.hasRealContact).toBe(true);
    expect(phaseOf(person)).toBe(0);
  });

  it('should flag hasSocial for a Meta-sourced person', () => {
    const person = rowToPerson(makeRow({ source: 'messenger' }), NOW, DEFAULT_CADENCE_DAYS);

    expect(person.hasSocial).toBe(true);
  });

  it('should not flag hasSocial for a non-social origin', () => {
    const contacts = rowToPerson(makeRow({ source: 'contacts' }), NOW, DEFAULT_CADENCE_DAYS);
    const genericImport = rowToPerson(makeRow({ source: 'import' }), NOW, DEFAULT_CADENCE_DAYS);

    expect(contacts.hasSocial).toBe(false);
    expect(genericImport.hasSocial).toBe(false);
  });
});

describe('selectSkipMasqueradeCorrectionIds (one-time skip correction)', () => {
  it('should flip a skip-only person still flagged as a real contact', () => {
    const toFix = selectSkipMasqueradeCorrectionIds(['a'], [], ['a']);

    expect(toFix).toEqual(['a']);
  });

  it('should never touch a person who also has a real (non-skip) touchpoint', () => {
    const toFix = selectSkipMasqueradeCorrectionIds(['a', 'b'], ['b'], ['a', 'b']);

    expect(toFix).toEqual(['a']);
  });

  it('should be idempotent: once corrected (no longer flagged real) it returns nothing', () => {
    const firstPass = selectSkipMasqueradeCorrectionIds(['a'], [], ['a']);
    // After the first pass flips `contact_anchor_real` to 0, `a` drops out of the
    // still-real set — a re-run on the SAME skip touchpoints is a no-op.
    const secondPass = selectSkipMasqueradeCorrectionIds(['a'], [], []);

    expect(firstPass).toEqual(['a']);
    expect(secondPass).toEqual([]);
  });

  it('should de-duplicate repeated skip person ids', () => {
    const toFix = selectSkipMasqueradeCorrectionIds(['a', 'a', 'a'], [], ['a']);

    expect(toFix).toEqual(['a']);
  });
});

describe('mergeContactAnchor (import/merge anchor semantics)', () => {
  const NOW = 1_700_000_000_000;
  const DAY = 24 * 60 * 60 * 1000;
  const importStamp = NOW; // a placeholder "now" from a date-less import
  const realDate = NOW - 45 * DAY; // a genuine, older interaction date

  it('should keep a date-less import a placeholder (real=0, staggered), anchored on the newest stamp', () => {
    const merged = mergeContactAnchor(
      { lastContactAt: NOW - DAY, contactAnchorReal: 0, anchorPhaseZero: 0 },
      { lastContactAt: NOW, contactAnchorReal: 0, anchorPhaseZero: 0 },
    );

    expect(merged.contactAnchorReal).toBe(0);
    expect(merged.anchorPhaseZero).toBe(0);
    expect(merged.lastContactAt).toBe(NOW);
  });

  it('should mark a real-dated import real and anchor on its real date', () => {
    const merged = mergeContactAnchor(
      { lastContactAt: realDate, contactAnchorReal: 1, anchorPhaseZero: 1 },
      { lastContactAt: realDate, contactAnchorReal: 1, anchorPhaseZero: 1 },
    );

    expect(merged.contactAnchorReal).toBe(1);
    expect(merged.lastContactAt).toBe(realDate);
  });

  it('should PROMOTE a placeholder to real on a genuine dated interaction WITHOUT letting the import stamp win', () => {
    // The bug: placeholder `now` is the larger value, so a naive max() kept it
    // as the anchor while OR'ing real=1 → "last connected <import date>".
    const placeholder = { lastContactAt: importStamp, contactAnchorReal: 0, anchorPhaseZero: 0 };
    const dated = { lastContactAt: realDate, contactAnchorReal: 1, anchorPhaseZero: 1 };

    const merged = mergeContactAnchor(placeholder, dated);

    expect(merged.contactAnchorReal).toBe(1);
    expect(merged.anchorPhaseZero).toBe(1);
    // Anchored on the REAL date, not the newer placeholder import stamp.
    expect(merged.lastContactAt).toBe(realDate);
  });

  it('should NEVER demote a real date to a placeholder when a date-less side merges in', () => {
    const dated = { lastContactAt: realDate, contactAnchorReal: 1, anchorPhaseZero: 1 };
    const placeholder = { lastContactAt: importStamp, contactAnchorReal: 0, anchorPhaseZero: 0 };

    const merged = mergeContactAnchor(dated, placeholder);

    expect(merged.contactAnchorReal).toBe(1);
    expect(merged.lastContactAt).toBe(realDate);
  });

  it('should take the NEWEST real date when both sides are real', () => {
    const older = { lastContactAt: NOW - 90 * DAY, contactAnchorReal: 1, anchorPhaseZero: 1 };
    const newer = { lastContactAt: NOW - 10 * DAY, contactAnchorReal: 1, anchorPhaseZero: 1 };

    const merged = mergeContactAnchor(older, newer);

    expect(merged.lastContactAt).toBe(NOW - 10 * DAY);
  });

  it('should preserve a clean-reset phase (Skip) across a merge with a plain placeholder', () => {
    const skipReset = { lastContactAt: NOW, contactAnchorReal: 0, anchorPhaseZero: 1 };
    const plain = { lastContactAt: NOW - DAY, contactAnchorReal: 0, anchorPhaseZero: 0 };

    const merged = mergeContactAnchor(skipReset, plain);

    expect(merged.contactAnchorReal).toBe(0);
    expect(merged.anchorPhaseZero).toBe(1);
  });

  // Demote-aware convergence (item C): the phone DEMOTED an unverified import
  // anchor (real=0, lastContactAt=createdAt, real date D stashed in
  // demotedLastContactAt); the desktop peer still holds the STALE real date D.
  // The old promote-only rule re-promoted the phone back to D every sync; the
  // demote must now win and both sides converge to the placeholder.
  it('should NOT re-promote a demoted anchor from a peer holding the stale real date', () => {
    const createdAt = NOW - 20 * DAY;
    const demoted = { lastContactAt: createdAt, contactAnchorReal: 0, anchorPhaseZero: 0, demotedLastContactAt: realDate };
    const stalePeer = { lastContactAt: realDate, contactAnchorReal: 1, anchorPhaseZero: 1 };

    const merged = mergeContactAnchor(demoted, stalePeer);

    expect(merged.contactAnchorReal).toBe(0);
    expect(merged.lastContactAt).toBe(createdAt);
  });

  it('should be order-independent for the demote-vs-stale-real merge', () => {
    const createdAt = NOW - 20 * DAY;
    const demoted = { lastContactAt: createdAt, contactAnchorReal: 0, anchorPhaseZero: 0, demotedLastContactAt: realDate };
    const stalePeer = { lastContactAt: realDate, contactAnchorReal: 1, anchorPhaseZero: 1 };

    const merged = mergeContactAnchor(stalePeer, demoted);

    expect(merged.contactAnchorReal).toBe(0);
    expect(merged.lastContactAt).toBe(createdAt);
  });

  it('should still promote a GENUINE real date that was never demoted', () => {
    const createdAt = NOW - 20 * DAY;
    const placeholder = { lastContactAt: createdAt, contactAnchorReal: 0, anchorPhaseZero: 0 };
    const genuinelyReal = { lastContactAt: realDate, contactAnchorReal: 1, anchorPhaseZero: 1 };

    const merged = mergeContactAnchor(placeholder, genuinelyReal);

    expect(merged.contactAnchorReal).toBe(1);
    expect(merged.lastContactAt).toBe(realDate);
  });

  it('should keep a real date that differs from the demoted date (demote only suppresses its OWN date)', () => {
    const createdAt = NOW - 20 * DAY;
    const otherRealDate = NOW - 5 * DAY;
    const demoted = { lastContactAt: createdAt, contactAnchorReal: 0, anchorPhaseZero: 0, demotedLastContactAt: realDate };
    const peerWithDifferentReal = { lastContactAt: otherRealDate, contactAnchorReal: 1, anchorPhaseZero: 1 };

    const merged = mergeContactAnchor(demoted, peerWithDifferentReal);

    expect(merged.contactAnchorReal).toBe(1);
    expect(merged.lastContactAt).toBe(otherRealDate);
  });
});

describe('selectImportStampAnchorRepairIds (one-time stranded-anchor repair)', () => {
  const NOW = 1_700_000_000_000;
  const DAY = 24 * 60 * 60 * 1000;
  const createdAt = NOW - 20 * DAY; // imported ~20 days ago

  it('should flip a real-flagged row with no real touchpoint whose anchor is the import stamp', () => {
    const toFix = selectImportStampAnchorRepairIds(
      [{ id: 'a', lastContactAt: createdAt, createdAt }],
      [],
      IMPORT_STAMP_ANCHOR_WINDOW_MS,
    );

    expect(toFix).toEqual(['a']);
  });

  it('should never touch a row that has a real touchpoint (genuinely connected)', () => {
    const toFix = selectImportStampAnchorRepairIds(
      [
        { id: 'a', lastContactAt: createdAt, createdAt },
        { id: 'b', lastContactAt: createdAt, createdAt },
      ],
      ['b'],
      IMPORT_STAMP_ANCHOR_WINDOW_MS,
    );

    expect(toFix).toEqual(['a']);
  });

  it('should never touch a row whose lastContactAt sits clearly apart from createdAt (a genuine dated interaction)', () => {
    const toFix = selectImportStampAnchorRepairIds(
      [{ id: 'a', lastContactAt: NOW - 45 * DAY, createdAt: NOW }],
      [],
      IMPORT_STAMP_ANCHOR_WINDOW_MS,
    );

    expect(toFix).toEqual([]);
  });

  it('should treat an anchor within the window as the import stamp (fuzzy match)', () => {
    const toFix = selectImportStampAnchorRepairIds(
      [{ id: 'a', lastContactAt: createdAt + DAY, createdAt }],
      [],
      IMPORT_STAMP_ANCHOR_WINDOW_MS,
    );

    expect(toFix).toEqual(['a']);
  });

  it('should be idempotent: a re-run over the now-smaller candidate set is a no-op', () => {
    const candidates = [{ id: 'a', lastContactAt: createdAt, createdAt }];
    const firstPass = selectImportStampAnchorRepairIds(candidates, [], IMPORT_STAMP_ANCHOR_WINDOW_MS);
    // After the flip, `a` is no longer contactAnchorReal=1, so it leaves the
    // candidate set entirely — the second launch scans an empty candidate list.
    const secondPass = selectImportStampAnchorRepairIds([], [], IMPORT_STAMP_ANCHOR_WINDOW_MS);

    expect(firstPass).toEqual(['a']);
    expect(secondPass).toEqual([]);
  });

  it('should de-duplicate repeated candidate ids', () => {
    const toFix = selectImportStampAnchorRepairIds(
      [
        { id: 'a', lastContactAt: createdAt, createdAt },
        { id: 'a', lastContactAt: createdAt, createdAt },
      ],
      [],
      IMPORT_STAMP_ANCHOR_WINDOW_MS,
    );

    expect(toFix).toEqual(['a']);
  });
});

describe('selectImportedTouchpointBackfillIds (one-time imported-touchpoint backfill)', () => {
  it('should backfill a real-anchored person with no touchpoints', () => {
    const toFill = selectImportedTouchpointBackfillIds(['a'], []);

    expect(toFill).toEqual(['a']);
  });

  it('should never touch a real-anchored person who already has a touchpoint', () => {
    const toFill = selectImportedTouchpointBackfillIds(['a', 'b'], ['b']);

    expect(toFill).toEqual(['a']);
  });

  it('should be idempotent: once backfilled (now has a touchpoint) a re-run is a no-op', () => {
    const firstPass = selectImportedTouchpointBackfillIds(['a'], []);
    // After the first pass inserts `import_a`, `a` now has a touchpoint, so the
    // next launch sees it in the "already has a touchpoint" set and skips it.
    const secondPass = selectImportedTouchpointBackfillIds(['a'], ['a']);

    expect(firstPass).toEqual(['a']);
    expect(secondPass).toEqual([]);
  });

  it('should de-duplicate repeated real-anchor ids', () => {
    const toFill = selectImportedTouchpointBackfillIds(['a', 'a', 'a'], []);

    expect(toFill).toEqual(['a']);
  });

  it('should return nothing when there are no real-anchored people', () => {
    const toFill = selectImportedTouchpointBackfillIds([], ['a']);

    expect(toFill).toEqual([]);
  });
});

describe('classifyImportedTouchpointRepair (anchor = real interaction date, never import date)', () => {
  const NOW = 1_700_000_000_000;
  const DAY = 24 * 60 * 60 * 1000;
  const createdAt = NOW - 10 * DAY; // imported 10 days ago
  const genuineDate = NOW - 90 * DAY; // a real interaction 3 months ago

  it('should KEEP a genuine anchor whose touchpoint is already dated at lastContactAt', () => {
    const action = classifyImportedTouchpointRepair(
      { contactAnchorReal: 1, lastContactAt: genuineDate, createdAt, occurredAt: genuineDate },
      IMPORT_STAMP_ANCHOR_WINDOW_MS,
    );

    expect(action).toBe('keep');
  });

  it('should REDATE a genuine anchor whose touchpoint drifted off lastContactAt', () => {
    const action = classifyImportedTouchpointRepair(
      { contactAnchorReal: 1, lastContactAt: genuineDate, createdAt, occurredAt: genuineDate + DAY },
      IMPORT_STAMP_ANCHOR_WINDOW_MS,
    );

    expect(action).toBe('redate');
  });

  it('should DEMOTE an anchor sitting within a day of the import/createdAt moment (import stamp)', () => {
    const action = classifyImportedTouchpointRepair(
      { contactAnchorReal: 1, lastContactAt: createdAt + DAY, createdAt, occurredAt: createdAt + DAY },
      IMPORT_STAMP_ANCHOR_WINDOW_MS,
    );

    expect(action).toBe('demote');
  });

  it('should DELETE-ORPHAN a stale import touchpoint on a now-placeholder person', () => {
    const action = classifyImportedTouchpointRepair(
      { contactAnchorReal: 0, lastContactAt: genuineDate, createdAt, occurredAt: genuineDate },
      IMPORT_STAMP_ANCHOR_WINDOW_MS,
    );

    expect(action).toBe('delete-orphan');
  });

  it('should be idempotent: a kept/re-dated genuine row classifies as keep on re-run', () => {
    const firstPass = classifyImportedTouchpointRepair(
      { contactAnchorReal: 1, lastContactAt: genuineDate, createdAt, occurredAt: genuineDate + DAY },
      IMPORT_STAMP_ANCHOR_WINDOW_MS,
    );
    // After the re-date moves occurredAt onto lastContactAt, a second launch sees
    // them equal and leaves it alone.
    const secondPass = classifyImportedTouchpointRepair(
      { contactAnchorReal: 1, lastContactAt: genuineDate, createdAt, occurredAt: genuineDate },
      IMPORT_STAMP_ANCHOR_WINDOW_MS,
    );

    expect(firstPass).toBe('redate');
    expect(secondPass).toBe('keep');
  });
});

describe('isRealImportContactDate (never anchor to the import run / a future date)', () => {
  const NOW = 1_700_000_000_000;

  it('should accept a genuine past message date (older than the run epsilon)', () => {
    const real = isRealImportContactDate(NOW - 90 * 24 * 60 * 60 * 1000, NOW);

    expect(real).toBe(true);
  });

  it('should REJECT a date equal to the import run moment (the export stamp, e.g. William)', () => {
    const real = isRealImportContactDate(NOW, NOW);

    expect(real).toBe(false);
  });

  it('should REJECT a date within the run-stamp epsilon just before now (clock skew / latency)', () => {
    const real = isRealImportContactDate(NOW - (IMPORT_RUN_STAMP_EPSILON_MS - 1), NOW);

    expect(real).toBe(false);
  });

  it('should REJECT a future date outright', () => {
    const real = isRealImportContactDate(NOW + 60_000, NOW);

    expect(real).toBe(false);
  });

  it('should REJECT a missing / non-positive timestamp', () => {
    const zero = isRealImportContactDate(0, NOW);

    expect(zero).toBe(false);
  });

  it('should accept a date exactly at the epsilon boundary in the past', () => {
    const real = isRealImportContactDate(NOW - IMPORT_RUN_STAMP_EPSILON_MS, NOW);

    expect(real).toBe(true);
  });
});

describe('isUnverifiedContactImportAnchor (re-import stamp the createdAt window misses)', () => {
  it("should demote William's shape: a real-flagged contacts row backed only by the import touchpoint", () => {
    const unverified = isUnverifiedContactImportAnchor({
      contactAnchorReal: 1,
      source: 'contacts',
      hasGenuineTouchpoint: false,
    });

    expect(unverified).toBe(true);
  });

  it('should NOT demote a contacts row corroborated by a genuine interaction touchpoint', () => {
    const unverified = isUnverifiedContactImportAnchor({
      contactAnchorReal: 1,
      source: 'contacts',
      hasGenuineTouchpoint: true,
    });

    expect(unverified).toBe(false);
  });

  it('should NOT demote a genuine social/messages-origin row (source is not contacts)', () => {
    const unverified = isUnverifiedContactImportAnchor({
      contactAnchorReal: 1,
      source: 'import',
      hasGenuineTouchpoint: false,
    });

    expect(unverified).toBe(false);
  });

  it('should NOT demote a placeholder contacts row (already not a real anchor)', () => {
    const unverified = isUnverifiedContactImportAnchor({
      contactAnchorReal: 0,
      source: 'contacts',
      hasGenuineTouchpoint: false,
    });

    expect(unverified).toBe(false);
  });
});

describe('importedTouchpointId', () => {
  it('should build a stable per-person id so re-imports/backfill upsert one row', () => {
    const first = importedTouchpointId('person-123');
    const second = importedTouchpointId('person-123');

    expect(first).toBe('import_person-123');
    expect(second).toBe(first);
  });
});

describe('infoAnswerUpdates', () => {
  it('should map a well-formed birthday object and flag it as applied', () => {
    const { updates, birthdayApplied } = infoAnswerUpdates({
      birthday: { month: 3, day: 14, year: 1990 },
    });

    expect(birthdayApplied).toBe(true);
    expect(updates.birthdayMonth).toBe(3);
    expect(updates.birthdayDay).toBe(14);
    expect(updates.birthdayYear).toBe(1990);
  });

  it('should accept a birthday with a null year', () => {
    const { updates, birthdayApplied } = infoAnswerUpdates({
      birthday: { month: 7, day: 4, year: null },
    });

    expect(birthdayApplied).toBe(true);
    expect(updates.birthdayYear).toBeNull();
  });

  it('should ignore a malformed birthday rather than storing garbage', () => {
    const { updates, birthdayApplied } = infoAnswerUpdates({
      birthday: { month: 13, day: 99 },
    });

    expect(birthdayApplied).toBe(false);
    expect(updates.birthdayMonth).toBeUndefined();
  });

  it('should trim a mailing address and set it', () => {
    const { updates } = infoAnswerUpdates({ mailing_address: '  1 Main St  ' });

    expect(updates.mailingAddress).toBe('1 Main St');
  });

  it('should fill an EMPTY address from a website answer (fill-empty)', () => {
    const { updates } = infoAnswerUpdates(
      { mailing_address: '5 Website Rd, Vancouver' },
      { existingMailingAddress: null, mailingAddressProtected: false },
    );

    expect(updates.mailingAddress).toBe('5 Website Rd, Vancouver');
  });

  it('should OVERWRITE an imported (unprotected/addressbook) address — website > addressbook', () => {
    const { updates } = infoAnswerUpdates(
      { mailing_address: '5 Website Rd, Vancouver' },
      { existingMailingAddress: '9 Contacts Ave, Portland', mailingAddressProtected: false },
    );

    expect(updates.mailingAddress).toBe('5 Website Rd, Vancouver');
  });

  it('should NOT overwrite a manually-protected address — manual > website', () => {
    const { updates } = infoAnswerUpdates(
      { mailing_address: '5 Website Rd, Vancouver' },
      { existingMailingAddress: '9 User Entered Ave, Seattle', mailingAddressProtected: true },
    );

    expect(updates.mailingAddress).toBeUndefined();
  });

  it('should still fill an empty address even when the manual-protected flag is set (nothing to protect)', () => {
    const { updates } = infoAnswerUpdates(
      { mailing_address: '5 Website Rd, Vancouver' },
      { existingMailingAddress: '', mailingAddressProtected: true },
    );

    expect(updates.mailingAddress).toBe('5 Website Rd, Vancouver');
  });

  it('should skip blank and non-string answers', () => {
    const { updates, birthdayApplied } = infoAnswerUpdates({
      mailing_address: '   ',
      email: 42,
      phone: '',
    });

    expect(updates).toEqual({});
    expect(birthdayApplied).toBe(false);
  });

  it('should OVERWRITE email/phone/birthday for a friend answer when not manually protected (ladder: friend > addressbook)', () => {
    const { updates, birthdayApplied } = infoAnswerUpdates(
      { email: 'new@x.com', phone: '+14155550100', birthday: { month: 5, day: 6 } },
      { emailProtected: false, phoneProtected: false, birthdayProtected: false },
    );

    expect(updates.email).toBe('new@x.com');
    expect(updates.phone).toBe('+14155550100');
    expect(birthdayApplied).toBe(true);
    expect(updates.birthdayMonth).toBe(5);
  });

  it('should NOT overwrite a manually-protected email/phone/birthday (manual > friend)', () => {
    const { updates, birthdayApplied } = infoAnswerUpdates(
      { email: 'new@x.com', phone: '+14155550100', birthday: { month: 5, day: 6 } },
      { emailProtected: true, phoneProtected: true, birthdayProtected: true },
    );

    expect(updates.email).toBeUndefined();
    expect(updates.phone).toBeUndefined();
    expect(birthdayApplied).toBe(false);
    expect(updates.birthdayMonth).toBeUndefined();
  });

  it('should gate each field independently (protect email only)', () => {
    const { updates } = infoAnswerUpdates(
      { email: 'new@x.com', phone: '+14155550100' },
      { emailProtected: true, phoneProtected: false },
    );

    expect(updates.email).toBeUndefined();
    expect(updates.phone).toBe('+14155550100');
  });
});

describe('applyInfoRequestAnswerByToken (contract)', () => {
  // The suite mocks @/data/db to null, so this exercises the null-DB + empty-token guards: the
  // thin token→row wrapper must never throw and returns a boolean (found + applied) — full DB
  // provenance is covered identically by the pure `infoAnswerUpdates` tests (the single seam).
  it('should resolve false (never throw) with no DB', async () => {
    const found = await applyInfoRequestAnswerByToken('tok1', { email: 'x@y.com' });

    expect(found).toBe(false);
  });

  it('should resolve false for an empty/whitespace token', async () => {
    const found = await applyInfoRequestAnswerByToken('   ', { email: 'x@y.com' });

    expect(found).toBe(false);
  });

  it('should normalize an email answer', () => {
    const { updates } = infoAnswerUpdates({ email: '  Test@Example.COM ' });

    expect(updates.email).toBe('test@example.com');
  });

  it('should ignore an always-allowed name extra (name is not a requested field)', () => {
    const { updates, birthdayApplied } = infoAnswerUpdates({ name: 'Sam Rivera' });

    expect(updates).toEqual({});
    expect(birthdayApplied).toBe(false);
  });
});

describe('applyInfoAnswerToPerson (token-less contract)', () => {
  // The token-less sibling for unsolicited vCard updates. With the suite's null-DB mock this exercises
  // the null-DB + empty-personId guards; the actual field application is the SAME pure `infoAnswerUpdates`
  // seam already covered above (a shared card and a text-back reply land byte-for-byte the same).
  it('should resolve false (never throw) with no DB', async () => {
    const found = await applyInfoAnswerToPerson('p1', { email: 'x@y.com' });

    expect(found).toBe(false);
  });

  it('should resolve false for an empty/whitespace personId', async () => {
    const found = await applyInfoAnswerToPerson('   ', { email: 'x@y.com' });

    expect(found).toBe(false);
  });
});

describe('infoAnswerNameUpdate', () => {
  it('should return a rename patch when the submitted name differs', () => {
    const patch = infoAnswerNameUpdate({ name: 'Samuel Rivera' }, 'Sam Rivera');

    expect(patch).toEqual({ name: 'Samuel Rivera', initials: initialsFromName('Samuel Rivera') });
  });

  it('should trim the submitted name before comparing and storing', () => {
    const patch = infoAnswerNameUpdate({ name: '  Samuel Rivera  ' }, 'Sam Rivera');

    expect(patch?.name).toBe('Samuel Rivera');
  });

  it('should return null when the name is unchanged (idempotent re-apply)', () => {
    const patch = infoAnswerNameUpdate({ name: '  Sam Rivera ' }, 'Sam Rivera');

    expect(patch).toBeNull();
  });

  it('should return null for an empty or whitespace-only submitted name', () => {
    const blank = infoAnswerNameUpdate({ name: '   ' }, 'Sam Rivera');
    const missing = infoAnswerNameUpdate({}, 'Sam Rivera');

    expect(blank).toBeNull();
    expect(missing).toBeNull();
  });

  it('should return null when the submitted name is not a string', () => {
    const patch = infoAnswerNameUpdate({ name: 42 }, 'Sam Rivera');

    expect(patch).toBeNull();
  });
});

describe('infoAnswerIntakePatch', () => {
  it('should move an updated contact into the New intake circle', () => {
    const patch = infoAnswerIntakePatch(1_000);

    expect(patch.circle).toBe('new');
    expect(patch.enteredNewAt).toBe(1_000);
  });

  it('should leave the row unlocked so it can be re-scored after ageing out', () => {
    const patch = infoAnswerIntakePatch(1_000);

    expect(patch.circleLocked).toBe(0);
  });

  it('should stamp a cadence word for the intake circle', () => {
    const patch = infoAnswerIntakePatch(1_000);

    expect(typeof patch.cadence).toBe('string');
  });
});

describe('infoAnswerUpdatedPatch', () => {
  it('should stamp only infoUpdatedAt for an in-place update', () => {
    const patch = infoAnswerUpdatedPatch(1_000);

    expect(patch).toEqual({ infoUpdatedAt: 1_000 });
  });
});

describe('infoAnswerPlacementPatch', () => {
  it('should resurface an intake (new) contact: re-stamp new + enteredNewAt AND set infoUpdatedAt', () => {
    const patch = infoAnswerPlacementPatch('new', 1_000);

    expect(patch).toEqual({ ...infoAnswerIntakePatch(1_000), infoUpdatedAt: 1_000 });
    expect(patch).toMatchObject({ circle: 'new', enteredNewAt: 1_000, circleLocked: 0 });
  });

  it('should keep an already-sorted contact in place: only set infoUpdatedAt', () => {
    const patch = infoAnswerPlacementPatch('inner', 1_000);

    expect(patch).toEqual({ infoUpdatedAt: 1_000 });
    expect(patch).not.toHaveProperty('circle');
    expect(patch).not.toHaveProperty('cadence');
    expect(patch).not.toHaveProperty('circleLocked');
    expect(patch).not.toHaveProperty('enteredNewAt');
  });

  it('should not touch the circle for a Network contact (only infoUpdatedAt)', () => {
    const patch = infoAnswerPlacementPatch('network', 1_000);

    expect(patch).toEqual({ infoUpdatedAt: 1_000 });
  });

  it('should treat an unknown/missing circle as sorted (in-place, no resurface)', () => {
    const missing = infoAnswerPlacementPatch(undefined, 1_000);
    const empty = infoAnswerPlacementPatch(null, 1_000);

    expect(missing).toEqual({ infoUpdatedAt: 1_000 });
    expect(empty).toEqual({ infoUpdatedAt: 1_000 });
  });
});

describe('setPersonPhoto (db write)', () => {
  // The file-level mock stubs the db to null (the no-db path), so the setters
  // short-circuit. To exercise the actual column write, swap in a chainable fake
  // db on the mocked module (named imports stay live) that mirrors the
  // update()/set()/where()/run() chain the neighboring single-field setters use,
  // then restore the null db so the surrounding no-db-path tests are unaffected.
  const dbMock = jest.requireMock('@/data/db') as { db: unknown };

  function fakeDb() {
    const run = jest.fn();
    const where = jest.fn((_condition: unknown) => ({ run }));
    const set = jest.fn((_values: Record<string, unknown>) => ({ where }));
    const update = jest.fn((_table: unknown) => ({ set }));
    return { db: { update }, update, set, where, run };
  }

  afterEach(() => {
    dbMock.db = null;
  });

  it('should write the localized uri to the photo column and bump the store', async () => {
    const { db, set, run } = fakeDb();
    dbMock.db = db;
    const before = getVersion();

    await setPersonPhoto('p1', 'file:///persisted.png');

    const [payload] = set.mock.calls[0];

    // The thumbnail is cleared alongside the write: it depicts the OLD photo,
    // and avatars prefer the thumbnail, so leaving it would hide the new one.
    expect(payload).toEqual({ photoUri: 'file:///persisted.png', photoThumb: null });
    expect(run).toHaveBeenCalledTimes(1);
    expect(getVersion()).toBe(before + 1);
  });

  it('should clear the photo column (NULL) for an empty/whitespace uri', async () => {
    const { db, set } = fakeDb();
    dbMock.db = db;

    await setPersonPhoto('p1', '   ');

    const [payload] = set.mock.calls[0];

    expect(payload).toEqual({ photoUri: null, photoThumb: null });
  });
});

/**
 * The Where map's pin list reloads on EVERY store bump — the always-on background polls and every
 * unrelated write included — but a circle move, a skip, or a touchpoint cannot move a pin. Publishing a
 * fresh array for that non-answer re-rendered the whole map surface as part of the reload cascade a
 * single pick pays for, so an unchanged rescan now hands back the previous array and React bails out of
 * the `setValue`. This is the comparison that decides "unchanged", so it has to be exact in both
 * directions: a missed difference silently freezes a pin at a stale place.
 */
describe('sameAddedLocations', () => {
  const pin = (over: Partial<AddedLocationPerson> = {}): AddedLocationPerson => ({
    id: 'p1',
    name: 'Ada Lovelace',
    initials: 'AL',
    lat: 51.5,
    lng: -0.12,
    ...over,
  });

  it('should treat an identical rescan as unchanged', () => {
    // Arrange: two separately-built lists with the same contents, as consecutive scans produce.
    const before = [pin(), pin({ id: 'p2', name: 'Grace Hopper', initials: 'GH' })];
    const after = [pin(), pin({ id: 'p2', name: 'Grace Hopper', initials: 'GH' })];

    // Act / Assert: value-equal, so the map has nothing to redraw.
    expect(sameAddedLocations(before, after)).toBe(true);
  });

  it('should notice a moved pin', () => {
    // Arrange: same person, new coordinates.
    const before = [pin()];

    // Act / Assert: both axes must count, or a pin would stick at its old place.
    expect(sameAddedLocations(before, [pin({ lat: 40.7 })])).toBe(false);
    expect(sameAddedLocations(before, [pin({ lng: -74 })])).toBe(false);
  });

  it('should notice a renamed pin', () => {
    // Arrange: the label and its initials are both drawn on the map.
    const before = [pin()];

    // Act / Assert.
    expect(sameAddedLocations(before, [pin({ name: 'Ada Byron' })])).toBe(false);
    expect(sameAddedLocations(before, [pin({ initials: 'AB' })])).toBe(false);
  });

  it('should notice a pin added, removed, or swapped for a different person', () => {
    // Arrange.
    const before = [pin()];

    // Act / Assert: length changes and same-length substitutions both have to fail.
    expect(sameAddedLocations(before, [])).toBe(false);
    expect(sameAddedLocations(before, [pin(), pin({ id: 'p2' })])).toBe(false);
    expect(sameAddedLocations(before, [pin({ id: 'p2' })])).toBe(false);
  });

  it('should call two empty lists unchanged', () => {
    // Arrange / Act / Assert: a device with no pinned locations must settle, not churn every bump.
    expect(sameAddedLocations([], [])).toBe(true);
  });
});
