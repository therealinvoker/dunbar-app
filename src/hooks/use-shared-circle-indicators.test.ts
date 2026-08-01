/// <reference types="jest" />
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';

import { bumpVersion } from '@/data/store';

import { type SharedCircleIndicatorMap, useSharedCircleIndicators } from './use-shared-circle-indicators';

// The hook short-circuits without a db; report one so the resolve path is tested.
jest.mock('@/data/db', () => ({ db: {}, expoDb: {}, hasDatabase: true }));

// `useFocusEffect` needs a navigation context we don't have under the DOM-less
// renderer — stub it to run its callback once, as a mount effect (running it
// during render would loop: each reload's setState re-renders → re-invokes).
jest.mock('expo-router', () => {
  const react = jest.requireActual('react');
  return {
    useFocusEffect: (cb: () => void) => react.useEffect(() => cb(), []),
  };
});

const mockGetSetting = jest.fn();
jest.mock('@/data/repository', () => ({
  getSetting: (...a: unknown[]) => mockGetSetting(...a),
}));

const mockListMembers = jest.fn();
jest.mock('@/data/shared-circles', () => ({
  listSharedCircleMembers: (...a: unknown[]) => mockListMembers(...a),
}));

const mockIdentity = jest.fn();
jest.mock('@/lib/shared-circles/crypto', () => ({
  getOrCreateParticipantIdentity: (...a: unknown[]) => mockIdentity(...a),
}));

/** Render the hook via a probe and return the LAST map it produced. */
async function renderIndicators(keys: readonly string[]): Promise<SharedCircleIndicatorMap> {
  let last: SharedCircleIndicatorMap = {};
  function Probe() {
    last = useSharedCircleIndicators(keys);
    return null;
  }
  await act(async () => {
    create(createElement(Probe));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  return last;
}

beforeEach(() => {
  mockGetSetting.mockReset().mockResolvedValue(undefined);
  mockListMembers.mockReset().mockResolvedValue([]);
  mockIdentity.mockReset().mockResolvedValue({ participantId: 'me' });
});

describe('useSharedCircleIndicators', () => {
  it('should return an empty map when no circle is shared', async () => {
    const map = await renderIndicators(['inner', 'network']);

    expect(Object.keys(map)).toHaveLength(0);
  });

  it('should surface the OTHER members (excluding the local user) for a shared circle', async () => {
    mockGetSetting.mockImplementation(async (key: string) =>
      key === 'shared_circle_for:inner' ? 'sc-1' : undefined,
    );
    mockListMembers.mockResolvedValue([
      { participantId: 'me', displayName: 'Ryan', role: 'owner' },
      { participantId: 'other', displayName: 'Ada', role: 'member' },
    ]);

    const map = await renderIndicators(['inner', 'network']);

    const { inner, network } = map;

    expect(inner?.sharedCircleId).toBe('sc-1');
    expect(inner?.withNames).toEqual(['Ada']);
    expect(network).toBeUndefined();
  });

  it('should drop blank member names so a joinless share shows no phantom names', async () => {
    mockGetSetting.mockImplementation(async (key: string) =>
      key === 'shared_circle_for:inner' ? 'sc-1' : undefined,
    );
    mockListMembers.mockResolvedValue([
      { participantId: 'me', displayName: 'Ryan', role: 'owner' },
      { participantId: 'ghost', displayName: '   ', role: 'member' },
    ]);

    const map = await renderIndicators(['inner']);

    const { inner } = map;

    expect(inner).toBeDefined();
    expect(inner?.withNames).toEqual([]);
  });

  it('should reload when the store version bumps (a shared contribution written elsewhere)', async () => {
    mockGetSetting.mockImplementation(async (key: string) =>
      key === 'shared_circle_for:inner' ? 'sc-1' : undefined,
    );
    function Probe() {
      useSharedCircleIndicators(['inner']);
      return null;
    }
    await act(async () => {
      create(createElement(Probe));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    // Ignore the initial load; only the post-bump reload matters here.
    mockListMembers.mockClear();

    await act(async () => {
      bumpVersion();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockListMembers).toHaveBeenCalled();
  });
});
