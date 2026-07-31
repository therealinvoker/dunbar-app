/// <reference types="jest" />
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';

import { bumpVersion } from '@/data/store';

import { type SharedCircleRosterMap, useSharedCircleRosters } from './use-shared-circle-rosters';

// The hook short-circuits without a db; report one so the resolve path is tested.
// A test flips this to exercise the no-db guard.
const dbHolder = { hasDatabase: true };
jest.mock('@/data/db', () => ({
  get hasDatabase() {
    return dbHolder.hasDatabase;
  },
}));

// `useFocusEffect` needs a navigation context the DOM-less renderer lacks — stub
// it to run its callback once as a mount effect.
jest.mock('expo-router', () => {
  const react = jest.requireActual('react');
  return { useFocusEffect: (cb: () => void) => react.useEffect(() => cb(), []) };
});

const mockListContributions = jest.fn();
jest.mock('@/data/shared-circles', () => ({
  listSharedCircleContributions: (...a: unknown[]) => mockListContributions(...a),
  // Real-shaped: the local half is everything from the 3rd colon-part onward.
  localContribIdOf: (rowId: string) => rowId.split(':').slice(2).join(':'),
}));

const mockIdentity = jest.fn();
jest.mock('@/lib/shared-circles/crypto', () => ({
  getOrCreateParticipantIdentity: (...a: unknown[]) => mockIdentity(...a),
}));

/** Render the hook via a probe and return a live handle to its LAST value. */
async function renderRosters(ids: readonly string[]): Promise<{ current: SharedCircleRosterMap }> {
  const handle = { current: {} as SharedCircleRosterMap };
  function Probe() {
    handle.current = useSharedCircleRosters(ids);
    return null;
  }
  await act(async () => {
    create(createElement(Probe));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  return handle;
}

beforeEach(() => {
  dbHolder.hasDatabase = true;
  mockIdentity.mockReset().mockResolvedValue({ participantId: 'me' });
  mockListContributions.mockReset().mockResolvedValue([
    {
      id: 'sc-1:me:p1',
      sharedCircleId: 'sc-1',
      contributorId: 'me',
      contributorLocalPersonId: 'p1',
      name: 'Ada Lovelace',
      phone: '555-1',
      email: null,
      note: 'note',
      photoThumb: 'data:image/jpeg;base64,AAAA',
      deleted: 0,
    },
    {
      id: 'sc-1:peer:x9',
      sharedCircleId: 'sc-1',
      contributorId: 'peer',
      contributorLocalPersonId: 'x9',
      name: 'Grace Hopper',
      phone: null,
      email: 'grace@navy.mil',
      note: null,
      photoThumb: null,
      deleted: 0,
    },
  ]);
});

describe('useSharedCircleRosters', () => {
  it('should flatten a circle’s live contributions and mark the local user’s own as mine', async () => {
    const handle = await renderRosters(['sc-1']);

    const roster = handle.current['sc-1'];

    expect(roster).toHaveLength(2);
    expect(roster[0]).toMatchObject({
      id: 'sc-1:me:p1',
      localContribId: 'p1',
      name: 'Ada Lovelace',
      mine: true,
    });
    expect(roster[1]).toMatchObject({ localContribId: 'x9', name: 'Grace Hopper', mine: false });
  });

  it('should expose the shared avatar thumbnail (for peers too) so cards show a face', async () => {
    const handle = await renderRosters(['sc-1']);

    const roster = handle.current['sc-1'];

    expect(roster[0].photoThumb).toBe('data:image/jpeg;base64,AAAA');
    expect(roster[1].photoThumb).toBeNull();
  });

  it('should load a roster for every requested shared-circle id', async () => {
    await renderRosters(['sc-1', 'sc-2']);

    expect(mockListContributions).toHaveBeenCalledWith('sc-1');
    expect(mockListContributions).toHaveBeenCalledWith('sc-2');
  });

  it('should reload when the store version bumps (a contribute/withdraw elsewhere)', async () => {
    await renderRosters(['sc-1']);
    // Ignore the mount/focus loads; only the post-bump reload matters here.
    mockListContributions.mockClear();

    await act(async () => {
      bumpVersion();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockListContributions).toHaveBeenCalledWith('sc-1');
  });

  it('should be inert with no database (empty map, no queries)', async () => {
    dbHolder.hasDatabase = false;

    const handle = await renderRosters(['sc-1']);

    expect(handle.current).toEqual({});
    expect(mockListContributions).not.toHaveBeenCalled();
  });
});
