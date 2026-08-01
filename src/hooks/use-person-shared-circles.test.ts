/// <reference types="jest" />
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';

import { bumpVersion } from '@/data/store';

import { type PersonSharedCircles, usePersonSharedCircles } from './use-person-shared-circles';

// The hook short-circuits without a db; report one so the resolve path is tested.
// Individual tests flip this to exercise the no-db guard.
const dbHolder = { hasDatabase: true };
jest.mock('@/data/db', () => ({
  get hasDatabase() {
    return dbHolder.hasDatabase;
  },
}));

// `useFocusEffect` needs a navigation context we don't have under the DOM-less
// renderer — stub it to run its callback once as a mount effect.
jest.mock('expo-router', () => {
  const react = jest.requireActual('react');
  return { useFocusEffect: (cb: () => void) => react.useEffect(() => cb(), []) };
});

const mockGetPerson = jest.fn();
jest.mock('@/data/repository', () => ({
  getPerson: (...a: unknown[]) => mockGetPerson(...a),
}));

const mockListCircles = jest.fn();
const mockGetContribution = jest.fn();
jest.mock('@/data/shared-circles', () => ({
  listSharedCircles: (...a: unknown[]) => mockListCircles(...a),
  getSharedCircleContribution: (...a: unknown[]) => mockGetContribution(...a),
}));

const mockSave = jest.fn();
const mockWithdraw = jest.fn();
jest.mock('@/lib/shared-circles/contributions', () => ({
  FULL_CONSENT: { name: true, phone: true, email: true, note: true },
  buildConsentedContribution: (
    src: { localContribId: string; name: string; phone?: string | null; email?: string | null; note?: string | null },
    _consent: unknown,
    now: number,
  ) => ({
    localContribId: src.localContribId,
    name: src.name,
    phone: src.phone ?? null,
    email: src.email ?? null,
    note: src.note ?? null,
    updatedAt: now,
    deleted: false,
  }),
  saveSharedContribution: (...a: unknown[]) => mockSave(...a),
  withdrawSharedContribution: (...a: unknown[]) => mockWithdraw(...a),
}));

const mockIdentity = jest.fn();
jest.mock('@/lib/shared-circles/crypto', () => ({
  getOrCreateParticipantIdentity: (...a: unknown[]) => mockIdentity(...a),
}));

/** Render the hook via a probe and return a live handle to its LAST value. */
async function renderPersonSharedCircles(
  personId: string | undefined,
): Promise<{ current: PersonSharedCircles }> {
  const handle = { current: {} as PersonSharedCircles };
  function Probe() {
    handle.current = usePersonSharedCircles(personId);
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
  mockGetPerson.mockReset().mockResolvedValue({
    id: 'p1',
    name: 'Jane Doe',
    phone: '555',
    email: 'j@x.io',
    contactNote: 'met at PyCon',
  });
  mockListCircles.mockReset().mockResolvedValue([
    { id: 'sc-a', name: 'Family' },
    { id: 'sc-b', name: 'Work' },
  ]);
  // Live in sc-a, absent from sc-b.
  mockGetContribution
    .mockReset()
    .mockImplementation(async (circleId: string) =>
      circleId === 'sc-a' ? { id: 'sc-a:me:p1', deleted: 0 } : null,
    );
  mockSave.mockReset().mockResolvedValue(true);
  mockWithdraw.mockReset().mockResolvedValue(true);
  mockIdentity.mockReset().mockResolvedValue({ participantId: 'me' });
});

describe('usePersonSharedCircles', () => {
  it('should list every shared circle with the person’s per-circle membership flag', async () => {
    const handle = await renderPersonSharedCircles('p1');

    const { links, ready } = handle.current;

    expect(ready).toBe(true);
    expect(links).toEqual([
      { sharedCircleId: 'sc-a', name: 'Family', isMember: true },
      { sharedCircleId: 'sc-b', name: 'Work', isMember: false },
    ]);
  });

  it('should look up membership with the circle-scoped wire id', async () => {
    await renderPersonSharedCircles('p1');

    expect(mockGetContribution).toHaveBeenCalledWith('sc-a', 'me:p1');
    expect(mockGetContribution).toHaveBeenCalledWith('sc-b', 'me:p1');
  });

  it('should treat a tombstoned contribution as NOT a member', async () => {
    mockGetContribution.mockImplementation(async (circleId: string) =>
      circleId === 'sc-a' ? { id: 'sc-a:me:p1', deleted: 1 } : null,
    );

    const handle = await renderPersonSharedCircles('p1');

    const { links } = handle.current;

    expect(links.find((l) => l.sharedCircleId === 'sc-a')?.isMember).toBe(false);
  });

  it('should contribute the person with ALL fields when toggled on', async () => {
    const handle = await renderPersonSharedCircles('p1');

    await act(async () => {
      handle.current.toggle('sc-b', true);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockSave).toHaveBeenCalledTimes(1);
    const [circleId, change] = mockSave.mock.calls[0];
    expect(circleId).toBe('sc-b');
    expect(change).toMatchObject({
      localContribId: 'p1',
      name: 'Jane Doe',
      phone: '555',
      email: 'j@x.io',
      note: 'met at PyCon',
    });
  });

  it('should withdraw only that circle when toggled off', async () => {
    const handle = await renderPersonSharedCircles('p1');

    await act(async () => {
      handle.current.toggle('sc-a', false);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockWithdraw).toHaveBeenCalledWith('sc-a', 'p1');
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('should reload when the store version bumps (a link made on the board drag path)', async () => {
    await renderPersonSharedCircles('p1');
    // Ignore the mount/focus loads; only the post-bump reload matters here.
    mockListCircles.mockClear();

    await act(async () => {
      bumpVersion();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockListCircles).toHaveBeenCalled();
  });

  it('should be inert with no database (empty links, ready, no writes)', async () => {
    dbHolder.hasDatabase = false;

    const handle = await renderPersonSharedCircles('p1');

    const { links, ready } = handle.current;

    expect(links).toEqual([]);
    expect(ready).toBe(true);

    await act(async () => {
      handle.current.toggle('sc-a', true);
      await Promise.resolve();
    });

    expect(mockSave).not.toHaveBeenCalled();
    expect(mockWithdraw).not.toHaveBeenCalled();
  });
});
