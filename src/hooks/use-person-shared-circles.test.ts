/// <reference types="jest" />
import { createElement, useState } from 'react';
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
const mockListMappings = jest.fn();
const mockListEvictions = jest.fn();
jest.mock('@/data/shared-circles', () => ({
  listSharedCircles: (...a: unknown[]) => mockListCircles(...a),
  getSharedCircleContribution: (...a: unknown[]) => mockGetContribution(...a),
  listLiveSharedCircleMappings: (...a: unknown[]) => mockListMappings(...a),
  listSharedCircleEvictions: (circleId: string) => mockListEvictions(circleId),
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
  // Nobody has removed anything by default; the eviction tests drive their own.
  mockListEvictions.mockReset().mockResolvedValue([]);
  // Both registry circles are also mapped from a local circle — the ordinary joined case, which
  // must add no extra links. Tests that care drive an UNJOINED mapping explicitly.
  mockListMappings.mockReset().mockResolvedValue([
    { circleKey: 'inner', label: 'Inner', sharedCircleId: 'sc-a' },
    { circleKey: 'close', label: 'Close', sharedCircleId: 'sc-b' },
  ]);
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
      {
        sharedCircleId: 'sc-a',
        name: 'Family',
        isMember: true,
        localCircleKey: 'inner',
        onThisDevice: true,
      },
      {
        sharedCircleId: 'sc-b',
        name: 'Work',
        isMember: false,
        localCircleKey: 'close',
        onThisDevice: true,
      },
    ]);
  });

  // The local circle behind a shared one is what lets the person-detail picker fold the circle's two
  // identities into ONE row instead of listing it under both Personal and Shared.
  it('should report the local circle a shared circle is mapped from', async () => {
    const handle = await renderPersonSharedCircles('p1');

    const { links } = handle.current;

    expect(links.find((l) => l.sharedCircleId === 'sc-a')?.localCircleKey).toBe('inner');
  });

  it('should leave the local circle unset for a shared circle nothing maps to', async () => {
    mockListMappings.mockResolvedValue([]);

    const handle = await renderPersonSharedCircles('p1');

    const { links } = handle.current;

    expect(links.find((l) => l.sharedCircleId === 'sc-a')?.localCircleKey).toBeUndefined();
  });

  it('should surface a shared-but-unjoined circle as a read-only link named for its local circle', async () => {
    mockListMappings.mockResolvedValue([
      { circleKey: 'inner', label: 'Inner', sharedCircleId: 'sc-a' },
      { circleKey: 'cabin', label: 'Cabin crew', sharedCircleId: 'sc-z' },
    ]);

    const handle = await renderPersonSharedCircles('p1');

    const { links } = handle.current;

    // `sc-z` has no registry row on this device, so `listSharedCircles` can't see it — it still
    // shows, flagged so the UI can explain rather than dead-end.
    expect(links).toContainEqual({
      sharedCircleId: 'sc-z',
      name: 'Cabin crew',
      isMember: false,
      localCircleKey: 'cabin',
      onThisDevice: false,
    });
  });

  it('should never contribute to or withdraw from a circle that is not on this device', async () => {
    mockListMappings.mockResolvedValue([
      { circleKey: 'cabin', label: 'Cabin crew', sharedCircleId: 'sc-z' },
    ]);
    const handle = await renderPersonSharedCircles('p1');

    await act(async () => {
      handle.current.toggle('sc-z', true);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockSave).not.toHaveBeenCalled();
    expect(mockWithdraw).not.toHaveBeenCalled();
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

  it('should treat a live contribution a peer has EVICTED as NOT a member, so the picker offers to add it back', async () => {
    mockGetContribution.mockImplementation(async (circleId: string) =>
      circleId === 'sc-a' ? { id: 'sc-a:me:p1', deleted: 0, reAddedAt: null } : null,
    );
    mockListEvictions.mockImplementation(async (circleId: string) =>
      circleId === 'sc-a'
        ? [
            {
              id: 'sc-a:peer:ev1',
              sharedCircleId: 'sc-a',
              contributorId: 'peer',
              targetContributionId: 'me:p1',
              updatedAt: 900,
              revoked: 0,
            },
          ]
        : [],
    );

    const handle = await renderPersonSharedCircles('p1');

    const { links } = handle.current;

    expect(links.find((l) => l.sharedCircleId === 'sc-a')?.isMember).toBe(false);
  });

  it("should count the person as a member again once their author's re-add out-ranks the eviction", async () => {
    mockGetContribution.mockImplementation(async (circleId: string) =>
      circleId === 'sc-a' ? { id: 'sc-a:me:p1', deleted: 0, reAddedAt: 1500 } : null,
    );
    mockListEvictions.mockImplementation(async (circleId: string) =>
      circleId === 'sc-a'
        ? [
            {
              id: 'sc-a:peer:ev1',
              sharedCircleId: 'sc-a',
              contributorId: 'peer',
              targetContributionId: 'me:p1',
              updatedAt: 900,
              revoked: 0,
            },
          ]
        : [],
    );

    const handle = await renderPersonSharedCircles('p1');

    const { links } = handle.current;

    expect(links.find((l) => l.sharedCircleId === 'sc-a')?.isMember).toBe(true);
  });

  it('should mark a toggle-on as a DELIBERATE add, which is what clears an eviction', async () => {
    const handle = await renderPersonSharedCircles('p1');

    await act(async () => {
      handle.current.toggle('sc-b', true);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const [, , options] = mockSave.mock.calls[0];

    expect(options).toEqual({ deliberateAdd: true });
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

  it('should withdraw the POOLED contribution only, leaving the person record untouched', async () => {
    const handle = await renderPersonSharedCircles('p1');
    mockGetPerson.mockClear();

    await act(async () => {
      handle.current.toggle('sc-a', false);
      await Promise.resolve();
      await Promise.resolve();
    });

    // A withdraw is a tombstone on one circle's contribution row — it never reads or rewrites the
    // person (whose personal circle assignment therefore cannot change), and never touches sc-b.
    expect(mockWithdraw).toHaveBeenCalledTimes(1);
    expect(mockWithdraw).toHaveBeenCalledWith('sc-a', 'p1');
    expect(mockGetPerson).not.toHaveBeenCalled();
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

  // Callers can SWAP subjects mid-life: the Today deck resolves a card's pools only while its
  // picker is open, so the id goes undefined → id. `ready` used to latch true, so the settled
  // "nothing to resolve" answer for NO subject read as a settled "no shared circles" for the real
  // one — and the picker flashed an empty state at someone who is in several pools.
  it('should report not-ready again when the subject changes', async () => {
    const handle = { current: {} as PersonSharedCircles };
    let setPersonId!: (id: string | undefined) => void;
    function Probe() {
      const [personId, setId] = useState<string | undefined>(undefined);
      setPersonId = setId;
      handle.current = usePersonSharedCircles(personId);
      return null;
    }
    await act(async () => {
      create(createElement(Probe));
      await Promise.resolve();
    });

    const withNoSubject = handle.current.ready;

    act(() => {
      setPersonId('p1');
    });

    const rightAfterSwap = handle.current.ready;

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const onceResolved = handle.current;

    expect(withNoSubject).toBe(true);
    expect(rightAfterSwap).toBe(false);
    expect(onceResolved.ready).toBe(true);
    expect(onceResolved.links).toHaveLength(2);
  });

  // PERF. The links are the circle picker's `sharedCircles` prop, and the React
  // Compiler memoizes the picker's entire sheet — and the person card's Circle row
  // — against their identity. Background polls bump the store constantly, so a
  // fresh array per bump meant rebuilding both, for every mounted picker, over and
  // over, for an answer that had not changed.
  it('should keep the SAME links array when a reload resolves to the same answer', async () => {
    const handle = await renderPersonSharedCircles('p1');

    const before = handle.current.links;
    mockListCircles.mockClear();

    await act(async () => {
      bumpVersion();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const after = handle.current.links;

    // The bump really did re-resolve — the identity held because the ANSWER was
    // the same, not because nothing ran.
    expect(mockListCircles).toHaveBeenCalled();
    expect(after).toBe(before);
  });

  it('should publish a new links array once the answer actually changes', async () => {
    const handle = await renderPersonSharedCircles('p1');
    const before = handle.current.links;
    // The person has since been pooled into sc-b as well — a real change the picker
    // must see, so the identity check can never mask one.
    mockGetContribution.mockImplementation(async () => ({ id: 'x', deleted: 0 }));

    await act(async () => {
      bumpVersion();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const after = handle.current.links;

    expect(after).not.toBe(before);
    expect(after.every((link) => link.isMember)).toBe(true);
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
