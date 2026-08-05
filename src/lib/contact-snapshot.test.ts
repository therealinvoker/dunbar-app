/// <reference types="jest" />
import { diffSnapshot, parseSnapshot, serializeSnapshot, snapshotMembershipChanged } from './contact-snapshot';

// The module imports the runtime deps (contacts / notifications / repository)
// at load time; stub the ones that touch native / the db so the pure helpers
// run in isolation. `jest.mock` is hoisted above the import by babel.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));
jest.mock('expo-contacts/legacy', () => ({}));
jest.mock('expo-calendar/legacy', () => ({}));
jest.mock('expo-notifications', () => ({}));

describe('diffSnapshot', () => {
  it('should return the ids present now but not in the previous snapshot', () => {
    const { newIds } = diffSnapshot(new Set(['a', 'b']), ['a', 'b', 'c', 'd']);

    expect(newIds).toEqual(['c', 'd']);
  });

  it('should return nothing when the current set is a subset of the previous', () => {
    const { newIds } = diffSnapshot(new Set(['a', 'b', 'c']), ['a', 'b']);

    expect(newIds).toEqual([]);
  });

  it('should treat everything as new against an empty previous snapshot', () => {
    const { newIds } = diffSnapshot(new Set(), ['x', 'y']);

    expect(newIds).toEqual(['x', 'y']);
  });

  it('should de-duplicate and preserve first-seen order, ignoring empties', () => {
    const { newIds } = diffSnapshot(new Set(['a']), ['b', '', 'b', 'c', 'a']);

    expect(newIds).toEqual(['b', 'c']);
  });
});

describe('parseSnapshot / serializeSnapshot', () => {
  it('should round-trip a set of ids', () => {
    const raw = serializeSnapshot(['a', 'b', 'a', 'c']);
    const parsed = parseSnapshot(raw);

    expect([...parsed].sort()).toEqual(['a', 'b', 'c']);
  });

  it('should parse undefined / empty into an empty set', () => {
    const fromUndefined = parseSnapshot(undefined);
    const fromEmpty = parseSnapshot('');

    expect(fromUndefined.size).toBe(0);
    expect(fromEmpty.size).toBe(0);
  });

  it('should tolerate corrupt or non-array json', () => {
    const fromGarbage = parseSnapshot('not json');
    const fromObject = parseSnapshot('{"a":1}');

    expect(fromGarbage.size).toBe(0);
    expect(fromObject.size).toBe(0);
  });

  it('should ignore non-string array entries', () => {
    const parsed = parseSnapshot(JSON.stringify(['a', 1, null, 'b']));

    expect([...parsed].sort()).toEqual(['a', 'b']);
  });
});

/**
 * The gate that stops an UNCHANGED address book from re-persisting `contact_snapshot_ids` on every
 * foreground. `settings` rides the device-sync snapshot, so an identical rewrite still advances the
 * user-data counter the paired call-home reads to decide whether it may offer its cheap
 * `/sync-digest.json` probe — and because this routine runs off the same `AppState` → active event as the
 * call-home, a per-foreground rewrite re-dirtied that gate on every pass and the probe could never fire.
 */
describe('snapshotMembershipChanged', () => {
  it('should report unchanged when the book is identical', () => {
    const changed = snapshotMembershipChanged(new Set(['a', 'b']), ['a', 'b'], []);

    expect(changed).toBe(false);
  });

  it('should report unchanged when the same ids arrive in a different order', () => {
    // `fetchDeviceContactIds` pages the address book, and nothing guarantees a stable order between
    // reads. Comparing as SETS is what makes the unchanged case actually detectable — a plain string
    // compare of the serialized list would see a re-ordered page as a change and churn the gate anyway.
    const changed = snapshotMembershipChanged(new Set(['a', 'b', 'c']), ['c', 'a', 'b'], []);

    expect(changed).toBe(false);
  });

  it('should report changed when a contact was ADDED', () => {
    const changed = snapshotMembershipChanged(new Set(['a']), ['a', 'b'], ['b']);

    expect(changed).toBe(true);
  });

  it('should report changed when a contact was REMOVED', () => {
    // Removals produce no `newIds`, so the size comparison is what catches them — without it a deleted
    // contact would stay in the persisted snapshot forever and never be re-imported if it came back.
    const changed = snapshotMembershipChanged(new Set(['a', 'b']), ['a'], []);

    expect(changed).toBe(true);
  });

  it('should report changed when one contact was added and another removed', () => {
    // The size-only check would call this unchanged; `newIds` is non-empty, so the add carries it.
    const changed = snapshotMembershipChanged(new Set(['a', 'b']), ['a', 'c'], ['c']);

    expect(changed).toBe(true);
  });

  it('should ignore empty ids and duplicates when sizing the current book', () => {
    // `diffSnapshot` filters both out of `newIds`, so the size comparison has to filter identically or a
    // duplicated/blank id would masquerade as a membership change on every pass.
    const changed = snapshotMembershipChanged(new Set(['a', 'b']), ['a', '', 'b', 'b'], []);

    expect(changed).toBe(false);
  });

  it('should report changed for a first run against an empty snapshot', () => {
    const changed = snapshotMembershipChanged(new Set(), ['a', 'b'], ['a', 'b']);

    expect(changed).toBe(true);
  });
});
