/// <reference types="jest" />
import { diffSnapshot, parseSnapshot, serializeSnapshot } from './contact-snapshot';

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
