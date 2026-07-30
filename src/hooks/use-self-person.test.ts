/// <reference types="jest" />
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';

import {
  clearSelfPersonId,
  getSelfPersonId,
  loadSelfPersonIdSync,
  setSelfPersonId,
  useSelfPersonId,
} from './use-self-person';

// The module imports the repository, which opens the SQLite db at load time (no
// native binding under Jest). Stub the db to the no-db path and capture setting
// reads/writes through a plain map — the same pattern the linked-contact store
// test uses.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockSettings: Record<string, string | undefined> = {};
jest.mock('@/data/repository', () => ({
  ...jest.requireActual('@/data/repository'),
  getSettingSync: (key: string) => mockSettings[key],
  setSetting: jest.fn(async (key: string, value: string) => {
    mockSettings[key] = value;
  }),
}));

beforeEach(() => {
  clearSelfPersonId();
  for (const key of Object.keys(mockSettings)) delete mockSettings[key];
});

describe('self-person store', () => {
  it('should store, read, and persist the designated self-person id', () => {
    setSelfPersonId('p-42');

    const id = getSelfPersonId();

    expect(id).toBe('p-42');
    expect(mockSettings.user_self_person_id).toBe('p-42');
  });

  it('should load the saved id synchronously before the first render', () => {
    mockSettings.user_self_person_id = 'p-7';

    loadSelfPersonIdSync();

    const id = getSelfPersonId();

    expect(id).toBe('p-7');
  });

  it('should clear the id (and persist the empty value) when the card is un-designated', () => {
    setSelfPersonId('p-42');

    clearSelfPersonId();

    const id = getSelfPersonId();

    expect(id).toBe('');
    expect(mockSettings.user_self_person_id).toBe('');
  });

  it('should trim the id and ignore a no-op re-set', () => {
    const setSetting = jest.requireMock('@/data/repository').setSetting as jest.Mock;
    setSelfPersonId('  p-9  ');
    const writesAfterFirst = setSetting.mock.calls.length;

    setSelfPersonId('p-9');

    const id = getSelfPersonId();

    expect(id).toBe('p-9');
    // A no-op re-set (same trimmed value) writes nothing further.
    expect(setSetting.mock.calls.length).toBe(writesAfterFirst);
  });

  it('should expose the reactive id through useSelfPersonId and update on change', () => {
    const seen: string[] = [];
    function Probe() {
      seen.push(useSelfPersonId());
      return null;
    }

    act(() => {
      create(createElement(Probe));
    });

    act(() => {
      setSelfPersonId('p-1');
    });

    // First render sees the initial empty id; the update re-renders with the new id.
    expect(seen[0]).toBe('');
    expect(seen[seen.length - 1]).toBe('p-1');
  });
});
